import type {
  FeatureShapContribution,
  ForecastPoint,
  ForecastSummary,
  GlobalShapSummary,
  GrainType,
  IndividualShapExplanation,
  ModelEvaluation,
  ModelKey,
  PredictionInput,
  RiskCategory,
  SensorReading,
  TrainingSummary,
} from '../../src/types.ts';
import { queryReadings } from '../db/database.ts';
import {
  createSeededRng,
  evaluateMultiClass,
  GradientBoostingClassifier,
  indexToRisk,
  IsolationForest,
  MultinomialLogisticRegression,
  RandomForestClassifier,
  RandomForestRegressor,
  regressionMetrics,
  riskToIndex,
  StandardScaler,
} from './models.ts';

export const FEATURE_METADATA = [
  { key: 'temperature', label: 'Temperature (°C)', unit: '°C' },
  { key: 'humidity', label: 'Relative Humidity (%)', unit: '%' },
  { key: 'moisture', label: 'Grain Moisture (%)', unit: '%' },
  { key: 'co2', label: 'CO₂ Concentration (ppm)', unit: 'ppm' },
  { key: 'storage_days', label: 'Storage Duration (days)', unit: 'd' },
  { key: 'temp_delta_24h', label: '24h Temp Change (°C)', unit: '°C' },
  { key: 'humidity_delta_24h', label: '24h Humidity Change (%)', unit: '%' },
  { key: 'moisture_delta_24h', label: '24h Moisture Change (%)', unit: '%' },
  { key: 'grain_is_rice', label: 'Grain Type (Rice vs Wheat)', unit: '' },
] as const;

const NUM_FEATURES = FEATURE_METADATA.length;

// Precomputed Shapley weights for M = 9 features: w(|S|) = |S|! * (M - |S| - 1)! / M!
const FACTORIALS = [1, 1, 2, 6, 24, 120, 720, 5040, 40320, 362880];
const SHAPLEY_WEIGHTS = Array.from({ length: NUM_FEATURES }, (_, s) => {
  return (FACTORIALS[s] * FACTORIALS[NUM_FEATURES - s - 1]) / FACTORIALS[NUM_FEATURES];
});

interface TrainedPipeline {
  trainedAt: string;
  scaler: StandardScaler;
  logistic: MultinomialLogisticRegression;
  randomForest: RandomForestClassifier;
  gradientBoosting: GradientBoostingClassifier;
  isolationForest: IsolationForest;
  tempRegressor: RandomForestRegressor;
  moistureRegressor: RandomForestRegressor;
  tempRegMetrics: { r2: number; mae: number };
  moistureRegMetrics: { r2: number; mae: number };
  summary: TrainingSummary;
  backgroundRaw: number[][];
  testReadings: SensorReading[];
  testRawX: number[][];
  featureMins: number[];
  featureMaxs: number[];
  globalShapCache: Map<string, GlobalShapSummary>;
}

let cachedPipeline: TrainedPipeline | null = null;

export function invalidateMlCache(): void {
  cachedPipeline = null;
}

function readingToRawVector(r: SensorReading, co2Fallback: number): number[] {
  return [
    r.temperature,
    r.humidity,
    r.moisture,
    r.co2 !== null && Number.isFinite(r.co2) ? r.co2 : co2Fallback,
    r.storage_days,
    r.temp_delta_24h ?? 0,
    r.humidity_delta_24h ?? 0,
    r.moisture_delta_24h ?? 0,
    r.grain_type === 'Rice' ? 1 : 0,
  ];
}

function inputToRawVector(input: PredictionInput, co2Fallback: number): number[] {
  return [
    input.temperature,
    input.humidity,
    input.moisture,
    input.co2 !== null && Number.isFinite(input.co2) ? input.co2 : co2Fallback,
    input.storage_days,
    input.temp_delta_24h,
    input.humidity_delta_24h,
    input.moisture_delta_24h,
    input.grain_type === 'Rice' ? 1 : 0,
  ];
}

function formatFeatureDisplay(featureIndex: number, rawVal: number, co2WasMissing = false): string {
  switch (featureIndex) {
    case 0:
      return `${rawVal.toFixed(1)}°C`;
    case 1:
      return `${rawVal.toFixed(1)}%`;
    case 2:
      return `${rawVal.toFixed(2)}%`;
    case 3:
      return co2WasMissing ? `${Math.round(rawVal)} ppm (imputed)` : `${Math.round(rawVal)} ppm`;
    case 4:
      return `${Math.round(rawVal)} days`;
    case 5:
      return `${rawVal >= 0 ? '+' : ''}${rawVal.toFixed(1)}°C`;
    case 6:
      return `${rawVal >= 0 ? '+' : ''}${rawVal.toFixed(1)}%`;
    case 7:
      return `${rawVal >= 0 ? '+' : ''}${rawVal.toFixed(2)}%`;
    case 8:
      return rawVal >= 0.5 ? 'Rice' : 'Wheat';
    default:
      return String(rawVal);
  }
}

/**
 * Stratified 75% / 25% split by risk class so all 3 classes are faithfully represented
 * in both train and test partitions without any leakage across scaler/imputation/fitting.
 */
function stratifiedSplit(readings: SensorReading[], testRatio = 0.25, seed = 2026): {
  train: SensorReading[];
  test: SensorReading[];
} {
  const rng = createSeededRng(seed);
  const buckets: Record<RiskCategory, SensorReading[]> = {
    Normal: [],
    Warning: [],
    Critical: [],
  };
  for (const r of readings) buckets[r.risk_label].push(r);

  const train: SensorReading[] = [];
  const test: SensorReading[] = [];

  for (const cat of ['Normal', 'Warning', 'Critical'] as RiskCategory[]) {
    const arr = [...buckets[cat]];
    // Deterministic Fisher-Yates shuffle per class
    for (let i = arr.length - 1; i > 0; i--) {
      const j = Math.floor(rng() * (i + 1));
      const tmp = arr[i];
      arr[i] = arr[j];
      arr[j] = tmp;
    }
    const testCount = Math.max(1, Math.round(arr.length * testRatio));
    for (let i = 0; i < arr.length; i++) {
      if (i < testCount && arr.length > 2) test.push(arr[i]);
      else train.push(arr[i]);
    }
  }

  return { train, test };
}

function describeAnomalyReason(r: SensorReading): string {
  const reasons: string[] = [];
  if (r.co2 !== null && r.co2 >= 1350) reasons.push(`elevated CO₂ (${Math.round(r.co2)} ppm)`);
  if (r.temperature >= 32) reasons.push(`high temperature (${r.temperature.toFixed(1)}°C)`);
  if (r.moisture >= 15.2) reasons.push(`high moisture (${r.moisture.toFixed(1)}%)`);
  if ((r.temp_delta_24h ?? 0) >= 3.0) reasons.push(`rapid 24h heating (+${(r.temp_delta_24h ?? 0).toFixed(1)}°C)`);
  if (r.humidity >= 80) reasons.push(`extreme RH (${r.humidity.toFixed(1)}%)`);
  if (reasons.length === 0) reasons.push('unusual multivariate combination of environmental readings');
  return reasons.join(', ');
}

export function getOrTrainPipeline(forceRetrain = false): TrainedPipeline {
  if (cachedPipeline && !forceRetrain) {
    return cachedPipeline;
  }

  const allReadings = queryReadings();
  const { train, test } = stratifiedSplit(allReadings, 0.25, 2026);

  // Fit median CO2 strictly on training fold to avoid test-set data leakage
  const trainCo2 = train.map((r) => r.co2).filter((v): v is number => v !== null && Number.isFinite(v));
  const sortedTrainCo2 = [...trainCo2].sort((a, b) => a - b);
  const trainCo2Median = sortedTrainCo2.length > 0 ? sortedTrainCo2[Math.floor(sortedTrainCo2.length / 2)] : 600;

  const trainRawX = train.map((r) => readingToRawVector(r, trainCo2Median));
  const trainY = train.map((r) => riskToIndex(r.risk_label));

  const testRawX = test.map((r) => readingToRawVector(r, trainCo2Median));
  const testY = test.map((r) => riskToIndex(r.risk_label));

  // StandardScaler fit strictly on training split
  const scaler = new StandardScaler();
  scaler.fit(trainRawX, trainCo2);
  const trainScaledX = scaler.transform(trainRawX);
  const testScaledX = scaler.transform(testRawX);

  // 1. Logistic Regression (Baseline — uses scaled features)
  const logistic = new MultinomialLogisticRegression();
  logistic.fit(trainScaledX, trainY, 450, 0.14, 0.015);
  const logProbs = testScaledX.map((x) => logistic.predictProbaOne(x));
  const logEval = evaluateMultiClass(testY, logProbs);

  // 2. Random Forest Classifier (Primary Candidate — tree-based on raw features)
  const randomForest = new RandomForestClassifier();
  randomForest.fit(trainRawX, trainY, 35, 7, 5, 42);
  const rfProbs = testRawX.map((x) => randomForest.predictProbaOne(x));
  const rfEval = evaluateMultiClass(testY, rfProbs);

  // 3. Gradient Boosting Classifier (Comparison Candidate)
  const gradientBoosting = new GradientBoostingClassifier();
  gradientBoosting.fit(trainRawX, trainY, 26, 0.14, 3, 108);
  const gbProbs = testRawX.map((x) => gradientBoosting.predictProbaOne(x));
  const gbEval = evaluateMultiClass(testY, gbProbs);

  // 4. Isolation Forest (Anomaly Detection on standardized environmental readings)
  const isolationForest = new IsolationForest();
  isolationForest.fit(trainScaledX, 45, Math.min(128, trainScaledX.length), 0.08, 777);
  const testIsoScores = testScaledX.map((x) => isolationForest.scoreOne(x));
  const testAnomFlags = testIsoScores.map((s) => s >= isolationForest.threshold);

  const normalScores = testIsoScores.filter((_, i) => !testAnomFlags[i]);
  const anomScores = testIsoScores.filter((_, i) => testAnomFlags[i]);

  // Identify top anomalies across all readings for inspection
  const allScored = allReadings.map((r) => {
    const scaled = scaler.transformOne(readingToRawVector(r, trainCo2Median));
    const score = isolationForest.scoreOne(scaled);
    return { reading: r, score, isAnomaly: score >= isolationForest.threshold };
  });

  const recentAnomalies = allScored
    .filter((item) => item.isAnomaly)
    .sort((a, b) => b.score - a.score)
    .slice(0, 8)
    .map((item) => ({
      reading_id: item.reading.id,
      unit_code: item.reading.unit_code ?? item.reading.unit_id,
      grain_type: (item.reading.grain_type ?? 'Wheat') as GrainType,
      timestamp: item.reading.timestamp,
      temperature: item.reading.temperature,
      humidity: item.reading.humidity,
      moisture: item.reading.moisture,
      co2: item.reading.co2,
      anomaly_score: item.score,
      reason: describeAnomalyReason(item.reading),
    }));

  // 5. Random Forest Regressors for 24h-ahead temperature and moisture forecasting
  // Build strict chronological (t -> t+4 steps = 24h) pairs per unit, split 75/25 chronologically per unit (zero leakage)
  const byUnit = new Map<string, SensorReading[]>();
  for (const r of allReadings) {
    const arr = byUnit.get(r.unit_id) ?? [];
    arr.push(r);
    byUnit.set(r.unit_id, arr);
  }
  const regTrainX: number[][] = [];
  const regTrainTempY: number[] = [];
  const regTrainMoistY: number[] = [];
  const regTestX: number[][] = [];
  const regTestTempY: number[] = [];
  const regTestMoistY: number[] = [];

  for (const list of byUnit.values()) {
    const pairsCount = Math.max(0, list.length - 4);
    const cutoff = Math.floor(pairsCount * 0.75);
    for (let i = 0; i < pairsCount; i++) {
      const xVec = readingToRawVector(list[i], trainCo2Median);
      const next = list[i + 4];
      if (i < cutoff) {
        regTrainX.push(xVec);
        regTrainTempY.push(next.temperature);
        regTrainMoistY.push(next.moisture);
      } else {
        regTestX.push(xVec);
        regTestTempY.push(next.temperature);
        regTestMoistY.push(next.moisture);
      }
    }
  }

  const tempRegressor = new RandomForestRegressor();
  tempRegressor.fit(regTrainX, regTrainTempY, 24, 6, 4, 909);
  const moistureRegressor = new RandomForestRegressor();
  moistureRegressor.fit(regTrainX, regTrainMoistY, 24, 6, 4, 910);

  const tempRegMetrics = regressionMetrics(
    regTestTempY,
    regTestX.map((x) => tempRegressor.predictOne(x))
  );
  const moistureRegMetrics = regressionMetrics(
    regTestMoistY,
    regTestX.map((x) => moistureRegressor.predictOne(x))
  );

  // Build representative background dataset (20 stratified training rows) for exact Shapley expectations
  const bgRng = createSeededRng(31415);
  const bgIndices = Array.from({ length: trainRawX.length }, (_, i) => i);
  for (let i = bgIndices.length - 1; i > 0; i--) {
    const j = Math.floor(bgRng() * (i + 1));
    [bgIndices[i], bgIndices[j]] = [bgIndices[j], bgIndices[i]];
  }
  const backgroundRaw = bgIndices.slice(0, Math.min(20, bgIndices.length)).map((i) => trainRawX[i]);

  // Min/max per feature from training split for beeswarm color normalization
  const featureMins = new Array(NUM_FEATURES).fill(Infinity);
  const featureMaxs = new Array(NUM_FEATURES).fill(-Infinity);
  for (const row of trainRawX) {
    for (let j = 0; j < NUM_FEATURES; j++) {
      if (row[j] < featureMins[j]) featureMins[j] = row[j];
      if (row[j] > featureMaxs[j]) featureMaxs[j] = row[j];
    }
  }

  const simulatedCount = allReadings.filter((r) => r.is_simulated).length;
  const userCount = allReadings.length - simulatedCount;
  const dataSourceNotice =
    userCount === 0
      ? `Metrics evaluated on a held-out 25% stratified test split (${test.length} samples) of the Simulated Baseline Dataset (${allReadings.length} total readings). These figures validate model pipeline performance on simulated trajectories and do not represent unvalidated real-world field accuracy.`
      : `Metrics evaluated on a held-out 25% stratified test split (${test.length} samples) combining ${userCount} operator-supplied readings and ${simulatedCount} simulated baseline readings. Scalers and CO₂ median imputation are fit strictly on the training split to prevent data leakage.`;

  const models: ModelEvaluation[] = [
    {
      model_key: 'random_forest',
      model_name: 'Random Forest Classifier',
      role: 'Primary Model Candidate',
      ...rfEval,
    },
    {
      model_key: 'gradient_boosting',
      model_name: 'Gradient Boosting Classifier',
      role: 'Ensemble Comparison',
      ...gbEval,
    },
    {
      model_key: 'logistic_regression',
      model_name: 'Logistic Regression (Multinomial)',
      role: 'Interpretable Baseline',
      ...logEval,
    },
  ];

  const trainedAt = new Date().toISOString();

  const summary: TrainingSummary = {
    trained_at: trainedAt,
    dataset_total: allReadings.length,
    train_size: train.length,
    test_size: test.length,
    split_method: 'Stratified 75% Train / 25% Held-Out Test (Zero-Leakage Scaling & Imputation)',
    data_source_notice: dataSourceNotice,
    feature_names: FEATURE_METADATA.map((f) => f.label),
    models,
    isolation_forest: {
      contamination_threshold: isolationForest.threshold,
      test_anomalies_detected: anomScores.length,
      total_test_samples: test.length,
      anomaly_rate: Number((test.length > 0 ? anomScores.length / test.length : 0).toFixed(4)),
      mean_normal_score: Number(
        (normalScores.length > 0 ? normalScores.reduce((a, b) => a + b, 0) / normalScores.length : 0.45).toFixed(4)
      ),
      mean_anomaly_score: Number(
        (anomScores.length > 0 ? anomScores.reduce((a, b) => a + b, 0) / anomScores.length : isolationForest.threshold).toFixed(4)
      ),
      recent_anomalies: recentAnomalies,
    },
    active_primary_model: 'random_forest',
  };

  cachedPipeline = {
    trainedAt,
    scaler,
    logistic,
    randomForest,
    gradientBoosting,
    isolationForest,
    tempRegressor,
    moistureRegressor,
    tempRegMetrics,
    moistureRegMetrics,
    summary,
    backgroundRaw,
    testReadings: test,
    testRawX,
    featureMins,
    featureMaxs,
    globalShapCache: new Map(),
  };

  return cachedPipeline;
}

function predictModelProbs(pipeline: TrainedPipeline, modelKey: ModelKey, rawX: number[]): number[] {
  if (modelKey === 'logistic_regression') {
    return pipeline.logistic.predictProbaOne(pipeline.scaler.transformOne(rawX));
  }
  if (modelKey === 'gradient_boosting') {
    return pipeline.gradientBoosting.predictProbaOne(rawX);
  }
  return pipeline.randomForest.predictProbaOne(rawX);
}

function getModelDisplayName(modelKey: ModelKey): string {
  if (modelKey === 'logistic_regression') return 'Logistic Regression (Multinomial)';
  if (modelKey === 'gradient_boosting') return 'Gradient Boosting Classifier';
  return 'Random Forest Classifier';
}

export function predictSingle(input: PredictionInput): {
  predicted_risk: RiskCategory;
  probabilities: Record<RiskCategory, number>;
  anomaly_score: number;
  is_anomaly: boolean;
  co2_imputed: boolean;
} {
  const pipeline = getOrTrainPipeline();
  const modelKey = input.model_key ?? 'random_forest';
  const rawX = inputToRawVector(input, pipeline.scaler.co2Median);
  const probs = predictModelProbs(pipeline, modelKey, rawX);

  let bestIdx = 0;
  if (probs[1] > probs[bestIdx]) bestIdx = 1;
  if (probs[2] > probs[bestIdx]) bestIdx = 2;

  const scaledX = pipeline.scaler.transformOne(rawX);
  const anomalyScore = pipeline.isolationForest.scoreOne(scaledX);

  return {
    predicted_risk: indexToRisk(bestIdx),
    probabilities: {
      Normal: Number(probs[0].toFixed(4)),
      Warning: Number(probs[1].toFixed(4)),
      Critical: Number(probs[2].toFixed(4)),
    },
    anomaly_score: anomalyScore,
    is_anomaly: anomalyScore >= pipeline.isolationForest.threshold,
    co2_imputed: input.co2 === null,
  };
}

/**
 * Exact Shapley Value computation across all 2^9 = 512 feature coalitions against
 * the training-fold background distribution. Guarantees exact Local Accuracy:
 *   f(x) = E[f(X)] + sum(phi_i)
 * Target output explained: combined elevated risk probability P(Warning) + P(Critical)
 * (or specific requested class probability).
 */
function computeExactShapVector(
  pipeline: TrainedPipeline,
  modelKey: ModelKey,
  rawX: number[],
  targetClassIndex: number, // 0=Normal, 1=Warning, 2=Critical, or -1 for Elevated Risk (Warning+Critical)
  backgroundSubset: number[][]
): { shapValues: number[]; baseValue: number; predictedValue: number } {
  const evalScalar = (vec: number[]): number => {
    const p = predictModelProbs(pipeline, modelKey, vec);
    if (targetClassIndex === -1) return p[1] + p[2];
    return p[targetClassIndex];
  };

  const numMasks = 1 << NUM_FEATURES; // 512
  const coalitionVal = new Float64Array(numMasks);
  const bgLen = backgroundSubset.length;
  const hybrid = new Array<number>(NUM_FEATURES);

  for (let mask = 0; mask < numMasks; mask++) {
    let sum = 0;
    for (let b = 0; b < bgLen; b++) {
      const bg = backgroundSubset[b];
      for (let j = 0; j < NUM_FEATURES; j++) {
        hybrid[j] = (mask & (1 << j)) !== 0 ? rawX[j] : bg[j];
      }
      sum += evalScalar(hybrid);
    }
    coalitionVal[mask] = sum / bgLen;
  }

  const shapValues = new Array<number>(NUM_FEATURES).fill(0);
  for (let i = 0; i < NUM_FEATURES; i++) {
    const bit = 1 << i;
    let phi = 0;
    for (let mask = 0; mask < numMasks; mask++) {
      if ((mask & bit) !== 0) continue;
      // Popcount of mask = |S|
      let s = 0;
      let tmp = mask;
      while (tmp > 0) {
        s += tmp & 1;
        tmp >>= 1;
      }
      phi += SHAPLEY_WEIGHTS[s] * (coalitionVal[mask | bit] - coalitionVal[mask]);
    }
    shapValues[i] = Number(phi.toFixed(5));
  }

  return {
    shapValues,
    baseValue: Number(coalitionVal[0].toFixed(5)),
    predictedValue: Number(coalitionVal[numMasks - 1].toFixed(5)),
  };
}

export function explainIndividualPrediction(
  input: PredictionInput,
  targetClass?: RiskCategory
): IndividualShapExplanation {
  const pipeline = getOrTrainPipeline();
  const modelKey = input.model_key ?? 'random_forest';
  const rawX = inputToRawVector(input, pipeline.scaler.co2Median);
  const probs = predictModelProbs(pipeline, modelKey, rawX);

  let predIdx = 0;
  if (probs[1] > probs[predIdx]) predIdx = 1;
  if (probs[2] > probs[predIdx]) predIdx = 2;
  const predictedRisk = indexToRisk(predIdx);

  // Explain the requested target class, or default to the predicted class (if Normal, still explain Critical/Warning risk or predicted class cleanly)
  const resolvedTarget: RiskCategory = targetClass ?? (predictedRisk === 'Normal' ? 'Normal' : predictedRisk);
  const targetIdx = riskToIndex(resolvedTarget);

  const { shapValues, baseValue, predictedValue } = computeExactShapVector(
    pipeline,
    modelKey,
    rawX,
    targetIdx,
    pipeline.backgroundRaw
  );

  const scaledX = pipeline.scaler.transformOne(rawX);
  const anomalyScore = pipeline.isolationForest.scoreOne(scaledX);
  const isAnomaly = anomalyScore >= pipeline.isolationForest.threshold;

  const contributions: FeatureShapContribution[] = FEATURE_METADATA.map((meta, idx) => {
    const val = shapValues[idx];
    const direction: FeatureShapContribution['direction'] =
      val > 0.005 ? 'increases_risk' : val < -0.005 ? 'reduces_risk' : 'neutral';
    return {
      feature: meta.key,
      label: meta.label,
      value: rawX[idx],
      display_value: formatFeatureDisplay(idx, rawX[idx], idx === 3 && input.co2 === null),
      shap_value: val,
      abs_shap: Number(Math.abs(val).toFixed(5)),
      direction,
    };
  }).sort((a, b) => b.abs_shap - a.abs_shap);

  const sumShap = shapValues.reduce((a, b) => a + b, 0);
  const reconstructionError = Number(Math.abs(predictedValue - (baseValue + sumShap)).toFixed(6));

  const positives = contributions.filter((c) => c.shap_value > 0.01).slice(0, 3);
  const negatives = contributions.filter((c) => c.shap_value < -0.01).slice(0, 2);

  const topDrivers = positives.map(
    (c) => `${c.label} at ${c.display_value} (${c.shap_value >= 0 ? '+' : ''}${(c.shap_value * 100).toFixed(1)} pp)`
  );

  let plainLanguage = '';
  if (resolvedTarget === 'Normal') {
    const supportive = positives
      .map((c) => `${c.label.toLowerCase()} (${c.display_value})`)
      .join(', ');
    plainLanguage =
      `The ${getModelDisplayName(modelKey)} estimates a ${(predictedValue * 100).toFixed(1)}% probability of Normal storage conditions (compared with the dataset baseline of ${(baseValue * 100).toFixed(1)}%). ` +
      (supportive
        ? `This stable classification is primarily supported by ${supportive}. `
        : 'All measured environmental inputs remain close to safe storage thresholds. ') +
      (isAnomaly
        ? 'However, the Isolation Forest anomaly detector flagged an unusual multivariate combination; verify sensor calibration. '
        : '') +
      'Note: SHAP explains how the machine learning model weighted these features to compute its risk score—it does not establish physical or biological causation of grain spoilage.';
  } else {
    const incText = positives
      .map((c) => `${c.label.toLowerCase()} (${c.display_value}, +${(c.shap_value * 100).toFixed(1)} percentage points)`)
      .join(', ');
    const decText = negatives
      .map((c) => `${c.label.toLowerCase()} (${c.display_value}, ${(c.shap_value * 100).toFixed(1)} pp)`)
      .join(' and ');

    plainLanguage =
      `The ${getModelDisplayName(modelKey)} predicts a ${predictedRisk} storage-condition risk with ${(probs[predIdx] * 100).toFixed(1)}% confidence. ` +
      `For the ${resolvedTarget} risk class, the predicted probability moved from the training baseline of ${(baseValue * 100).toFixed(1)}% to ${(predictedValue * 100).toFixed(1)}%. ` +
      (incText
        ? `The primary upward contributors were ${incText}. `
        : 'Multiple borderline environmental factors combined to elevate the predicted probability. ') +
      (decText ? `Partially offsetting this risk were ${decText}. ` : '') +
      (isAnomaly
        ? `Additionally, Isolation Forest assigned an elevated anomaly score (${anomalyScore.toFixed(3)}), indicating an atypical sensor pattern. `
        : '') +
      'Important: This indicates elevated storage-condition risk—not confirmed physical grain spoilage. SHAP attributes the model’s mathematical prediction to input features rather than proving physical causation.';
  }

  return {
    model_key: modelKey,
    model_name: getModelDisplayName(modelKey),
    target_class: resolvedTarget,
    predicted_risk: predictedRisk,
    probabilities: {
      Normal: Number(probs[0].toFixed(4)),
      Warning: Number(probs[1].toFixed(4)),
      Critical: Number(probs[2].toFixed(4)),
    },
    base_value: baseValue,
    predicted_value: predictedValue,
    reconstruction_error: reconstructionError,
    anomaly_score: anomalyScore,
    is_anomaly: isAnomaly,
    contributions,
    plain_language_summary: plainLanguage,
    top_drivers: topDrivers,
    method_note:
      'Exact Coalition Shapley Values (2⁹ = 512 coalitions) evaluated against a 20-sample stratified training background distribution. Satisfies SHAP Local Accuracy (f(x) = E[f(X)] + Σφᵢ).',
  };
}

export function computeGlobalShapSummary(
  modelKey: ModelKey = 'random_forest',
  targetClass: RiskCategory = 'Critical'
): GlobalShapSummary {
  const pipeline = getOrTrainPipeline();
  const cacheKey = `${modelKey}:${targetClass}`;
  const cached = pipeline.globalShapCache.get(cacheKey);
  if (cached) return cached;

  const targetIdx = riskToIndex(targetClass);
  // Use up to 36 held-out test samples + 10 representative background points for fast exact global SHAP
  const sampleCount = Math.min(36, pipeline.testRawX.length);
  const bgSubset = pipeline.backgroundRaw.slice(0, 10);

  const absSums = new Array<number>(NUM_FEATURES).fill(0);
  const beeswarmPoints: GlobalShapSummary['beeswarm_points'] = [];

  for (let s = 0; s < sampleCount; s++) {
    const rawX = pipeline.testRawX[s];
    const reading = pipeline.testReadings[s];
    const { shapValues } = computeExactShapVector(pipeline, modelKey, rawX, targetIdx, bgSubset);

    for (let j = 0; j < NUM_FEATURES; j++) {
      absSums[j] += Math.abs(shapValues[j]);
      const span = Math.max(1e-6, pipeline.featureMaxs[j] - pipeline.featureMins[j]);
      const normVal = Math.max(0, Math.min(1, (rawX[j] - pipeline.featureMins[j]) / span));

      beeswarmPoints.push({
        feature: FEATURE_METADATA[j].key,
        label: FEATURE_METADATA[j].label,
        feature_index: j,
        shap_value: Number(shapValues[j].toFixed(4)),
        normalized_feature_value: Number(normVal.toFixed(3)),
        raw_value: Number(rawX[j].toFixed(2)),
        unit_code: reading.unit_code ?? reading.unit_id,
      });
    }
  }

  const globalImportance = FEATURE_METADATA.map((meta, idx) => ({
    feature: meta.key,
    label: meta.label,
    mean_abs_shap: Number((sampleCount > 0 ? absSums[idx] / sampleCount : 0).toFixed(4)),
  })).sort((a, b) => b.mean_abs_shap - a.mean_abs_shap);

  // Re-index beeswarm points by ranked importance order for clean plot ordering
  const rankMap = new Map<string, number>();
  globalImportance.forEach((item, rank) => rankMap.set(item.feature, rank));
  for (const pt of beeswarmPoints) {
    pt.feature_index = rankMap.get(pt.feature) ?? pt.feature_index;
  }

  const result: GlobalShapSummary = {
    model_key: modelKey,
    model_name: getModelDisplayName(modelKey),
    target_class: targetClass,
    sample_count: sampleCount,
    global_importance: globalImportance,
    beeswarm_points: beeswarmPoints,
  };

  pipeline.globalShapCache.set(cacheKey, result);
  return result;
}

export function forecastUnitConditions(unitId: string): ForecastSummary | null {
  const pipeline = getOrTrainPipeline();
  const unitReadings = queryReadings({ unitId });
  if (unitReadings.length === 0) return null;

  const latest = unitReadings[unitReadings.length - 1];
  const grainType = (latest.grain_type ?? 'Wheat') as GrainType;

  // Iteratively roll 24h Random Forest Regressor forecasts forward for +24h, +48h, +72h
  let curTemp = latest.temperature;
  let curMoist = latest.moisture;
  let curHum = latest.humidity;
  let curCo2 = latest.co2 ?? pipeline.scaler.co2Median;
  let curDays = latest.storage_days;
  let curTempDelta = latest.temp_delta_24h ?? 0;
  let curMoistDelta = latest.moisture_delta_24h ?? 0;
  const curHumDelta = latest.humidity_delta_24h ?? 0;

  const points: ForecastPoint[] = [];

  for (let step = 1; step <= 3; step++) {
    const rawVec = [
      curTemp,
      curHum,
      curMoist,
      curCo2,
      curDays,
      curTempDelta,
      curHumDelta,
      curMoistDelta,
      grainType === 'Rice' ? 1 : 0,
    ];

    const nextTemp = Number(pipeline.tempRegressor.predictOne(rawVec).toFixed(2));
    const nextMoist = Number(pipeline.moistureRegressor.predictOne(rawVec).toFixed(2));
    const nextHum = Number(Math.max(35, Math.min(95, curHum + curHumDelta * 0.45)).toFixed(2));
    const nextCo2 = Math.round(Math.max(400, Math.min(3200, curCo2 + (nextTemp - curTemp) * 28 + (nextMoist - curMoist) * 110)));

    const nextVec = [
      nextTemp,
      nextHum,
      nextMoist,
      nextCo2,
      curDays + 1,
      nextTemp - curTemp,
      nextHum - curHum,
      nextMoist - curMoist,
      grainType === 'Rice' ? 1 : 0,
    ];

    const probs = pipeline.randomForest.predictProbaOne(nextVec);
    let predIdx = 0;
    if (probs[1] > probs[predIdx]) predIdx = 1;
    if (probs[2] > probs[predIdx]) predIdx = 2;
    const riskScore = Number(((probs[1] * 0.5 + probs[2]) * 100).toFixed(1));

    points.push({
      horizon_hours: step * 24,
      label: `+${step * 24}h`,
      predicted_temperature: nextTemp,
      predicted_moisture: nextMoist,
      predicted_risk_score: riskScore,
      projected_category: indexToRisk(predIdx),
    });

    curTempDelta = nextTemp - curTemp;
    curMoistDelta = nextMoist - curMoist;
    curTemp = nextTemp;
    curMoist = nextMoist;
    curHum = nextHum;
    curCo2 = nextCo2;
    curDays += 1;
  }

  return {
    unit_id: unitId,
    unit_code: latest.unit_code ?? unitId,
    grain_type: grainType,
    regressor_r2_temp: pipeline.tempRegMetrics.r2,
    regressor_mae_temp: pipeline.tempRegMetrics.mae,
    regressor_r2_moisture: pipeline.moistureRegMetrics.r2,
    regressor_mae_moisture: pipeline.moistureRegMetrics.mae,
    points,
  };
}
