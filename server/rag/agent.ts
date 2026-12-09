import { GoogleGenAI, ThinkingLevel } from '@google/genai';
import type {
  AssistantResponse,
  FeatureShapContribution,
  GrainType,
  ModelKey,
  RetrievedGuideline,
  RiskCategory,
  SensorReading,
} from '../../src/types.ts';
import { listStorageUnits, queryReadings } from '../db/database.ts';
import { explainIndividualPrediction } from '../ml/engine.ts';
import { guidelineRetriever } from './tfidf.ts';

function getGeminiClient(): GoogleGenAI | null {
  const apiKey = process.env.GEMINI_API_KEY?.trim();
  if (!apiKey || apiKey === 'MY_GEMINI_API_KEY') {
    return null;
  }
  return new GoogleGenAI({
    apiKey,
    httpOptions: {
      headers: {
        'User-Agent': 'aistudio-build',
      },
    },
  });
}

function buildRecommendedActions(params: {
  grainType: GrainType;
  reading: SensorReading;
  predictedRisk: RiskCategory;
  isAnomaly: boolean;
  topShap: FeatureShapContribution[];
}): AssistantResponse['recommended_actions'] {
  const { grainType, reading, predictedRisk, isAnomaly } = params;
  const actions: AssistantResponse['recommended_actions'] = [];

  const moistLimit = grainType === 'Wheat' ? 13.0 : 14.0;
  const tempLimit = grainType === 'Wheat' ? 25.0 : 27.0;

  if (predictedRisk === 'Critical') {
    actions.push({
      priority: 'Immediate',
      action: 'Initiate targeted aeration during cool, dry ambient hours and collect multi-depth composite grain probe samples.',
      rationale: `Predicted Critical storage-condition risk (${reading.temperature.toFixed(1)}°C, ${reading.moisture.toFixed(1)}% moisture) requires verifying physical grain condition before escalation.`,
    });
  } else if (predictedRisk === 'Warning') {
    actions.push({
      priority: 'Scheduled',
      action: 'Schedule preventive aeration cycle and inspect upper headspace layers for moisture condensation.',
      rationale: `Environmental parameters are drifting into the ${grainType} warning window (target moisture ≤ ${moistLimit}%, temp ≤ ${tempLimit}°C).`,
    });
  }

  if (reading.moisture > moistLimit) {
    actions.push({
      priority: reading.moisture > moistLimit + 1.5 ? 'Immediate' : 'Scheduled',
      action: `Reduce ${grainType.toLowerCase()} moisture content toward ≤ ${moistLimit}% via dry-air aeration or controlled batch drying.`,
      rationale: `Measured moisture (${reading.moisture.toFixed(2)}%) exceeds the safe FAO/FCI threshold for extended ${grainType.toLowerCase()} storage.`,
    });
  }

  if (reading.co2 !== null && reading.co2 >= 820) {
    actions.push({
      priority: reading.co2 >= 1200 ? 'Immediate' : 'Scheduled',
      action: 'Perform localized hot-spot probing and inspect for insect activity or fungal respiration; verify CO₂ probe zero-calibration.',
      rationale: `CO₂ concentration (${Math.round(reading.co2)} ppm) exceeds normal intergranular baseline (400–600 ppm).`,
    });
  }

  if (isAnomaly) {
    actions.push({
      priority: 'Immediate',
      action: 'Audit sensor hardware calibration and cross-check with handheld thermo-hygrometer/moisture meter.',
      rationale: 'Isolation Forest flagged an anomalous multivariate reading relative to normal warehouse trajectories.',
    });
  }

  if (reading.storage_days >= 90) {
    actions.push({
      priority: 'Monitoring',
      action: 'Prioritize this lot in FIFO dispatch rotation and increase physical sampling frequency to twice weekly.',
      rationale: `Extended storage duration (${reading.storage_days} days) narrows the safety margin during seasonal humidity shifts.`,
    });
  }

  if (actions.length === 0) {
    actions.push({
      priority: 'Monitoring',
      action: 'Maintain routine monitoring schedule and weekly headspace condensation checks.',
      rationale: `Current ${grainType.toLowerCase()} storage readings remain within recommended FAO/ASABE safe thresholds.`,
    });
  }

  return actions.slice(0, 4);
}

function generateRuleBasedResponse(params: {
  question: string;
  unitCode: string;
  unitName: string;
  grainType: GrainType;
  reading: SensorReading;
  predictedRisk: RiskCategory;
  probabilities: Record<RiskCategory, number>;
  isAnomaly: boolean;
  anomalyScore: number;
  topShap: FeatureShapContribution[];
  guidelines: RetrievedGuideline[];
  actions: AssistantResponse['recommended_actions'];
}): string {
  const {
    question,
    unitCode,
    unitName,
    grainType,
    reading,
    predictedRisk,
    probabilities,
    isAnomaly,
    anomalyScore,
    topShap,
    guidelines,
    actions,
  } = params;

  const conf = (probabilities[predictedRisk] * 100).toFixed(1);
  const topDriverLines = topShap
    .slice(0, 3)
    .map(
      (c) =>
        `- **${c.label}** (${c.display_value}): SHAP contribution ${c.shap_value >= 0 ? '+' : ''}${(c.shap_value * 100).toFixed(1)} pp (${c.direction === 'increases_risk' ? 'elevates predicted probability' : c.direction === 'reduces_risk' ? 'reduces predicted probability' : 'minimal effect'})`
    )
    .join('\n');

  const guidelineLines = guidelines
    .slice(0, 3)
    .map((g) => `- **${g.title}** [${g.id}, similarity ${(g.similarity_score * 100).toFixed(0)}%]: ${g.source}`)
    .join('\n');

  const actionLines = actions
    .map((a, idx) => `${idx + 1}. **[${a.priority}]** ${a.action} — *${a.rationale}*`)
    .join('\n');

  return [
    `### Storage Assessment for ${unitCode} (${unitName})`,
    `In response to: *"${question}"*`,
    '',
    `**1. Latest Sensor Telemetry (${reading.is_simulated ? 'Simulated Baseline' : reading.source})**`,
    `- Grain Type: **${grainType}** | Storage Duration: **${reading.storage_days} days**`,
    `- Temperature: **${reading.temperature.toFixed(1)}°C** (24h change: ${(reading.temp_delta_24h ?? 0) >= 0 ? '+' : ''}${(reading.temp_delta_24h ?? 0).toFixed(1)}°C) | Relative Humidity: **${reading.humidity.toFixed(1)}%**`,
    `- Grain Moisture: **${reading.moisture.toFixed(2)}%** | CO₂: **${reading.co2 !== null ? `${Math.round(reading.co2)} ppm` : 'Not available (imputed for model)'}**`,
    '',
    `**2. ML Prediction & Anomaly Screening**`,
    `- Predicted Storage-Condition Risk: **${predictedRisk}** (${conf}% probability — Normal ${(probabilities.Normal * 100).toFixed(1)}%, Warning ${(probabilities.Warning * 100).toFixed(1)}%, Critical ${(probabilities.Critical * 100).toFixed(1)}%).`,
    `- Isolation Forest Anomaly Score: **${anomalyScore.toFixed(3)}** (${isAnomaly ? 'Anomalous pattern flagged — verify sensor & check hot spots' : 'Within expected multivariate distribution'}).`,
    `- *Important Distinction:* This score reflects **environmental storage-condition risk**, not confirmed physical grain spoilage. Physical probe sampling is required to confirm actual grain deterioration.`,
    '',
    `**3. Top SHAP Model Attributions**`,
    topDriverLines,
    `*Note: SHAP explains how the machine learning model weighted each input feature; it does not establish physical causation.*`,
    '',
    `**4. Guideline-Grounded Preventive Recommendations**`,
    actionLines,
    '',
    `**5. Retrieved Verified Guidelines (TF-IDF + Cosine Similarity)**`,
    guidelineLines,
  ].join('\n');
}

export async function runGrainGuardAssistant(params: {
  unitId: string;
  question: string;
  modelKey?: ModelKey;
  preferRuleFallback?: boolean;
}): Promise<AssistantResponse> {
  const units = listStorageUnits();
  const unit = units.find((u) => u.id === params.unitId) ?? units[0];
  if (!unit) {
    throw new Error('No storage units found in database.');
  }

  const readings = queryReadings({ unitId: unit.id });
  const latest = readings[readings.length - 1] ?? null;
  if (!latest) {
    throw new Error(`No sensor readings available for ${unit.code}.`);
  }

  const modelKey: ModelKey = params.modelKey ?? 'random_forest';
  const shapExplanation = explainIndividualPrediction({
    grain_type: unit.grain_type,
    temperature: latest.temperature,
    humidity: latest.humidity,
    moisture: latest.moisture,
    co2: latest.co2,
    storage_days: latest.storage_days,
    temp_delta_24h: latest.temp_delta_24h ?? 0,
    humidity_delta_24h: latest.humidity_delta_24h ?? 0,
    moisture_delta_24h: latest.moisture_delta_24h ?? 0,
    model_key: modelKey,
  });

  const topShap = shapExplanation.contributions.slice(0, 4);

  // Enrich TF-IDF retrieval query with domain context + top SHAP drivers
  const driverKeywords = topShap.slice(0, 3).map((c) => c.label).join(' ');
  const ragQuery = `${params.question} ${unit.grain_type} ${shapExplanation.predicted_risk} ${driverKeywords} ${
    shapExplanation.is_anomaly ? 'anomaly hot spot verification sampling' : ''
  }`;
  const retrievedGuidelines = guidelineRetriever.search(ragQuery, 4, unit.grain_type);

  const recommendedActions = buildRecommendedActions({
    grainType: unit.grain_type,
    reading: latest,
    predictedRisk: shapExplanation.predicted_risk,
    isAnomaly: shapExplanation.is_anomaly,
    topShap,
  });

  const unitContext: AssistantResponse['unit_context'] = {
    unit_id: unit.id,
    unit_code: unit.code,
    unit_name: unit.name,
    grain_type: unit.grain_type,
    latest_reading: latest,
    predicted_risk: shapExplanation.predicted_risk,
    probabilities: shapExplanation.probabilities,
    is_anomaly: shapExplanation.is_anomaly,
    anomaly_score: shapExplanation.anomaly_score,
    top_shap_factors: topShap,
  };

  const fallbackText = generateRuleBasedResponse({
    question: params.question,
    unitCode: unit.code,
    unitName: unit.name,
    grainType: unit.grain_type,
    reading: latest,
    predictedRisk: shapExplanation.predicted_risk,
    probabilities: shapExplanation.probabilities,
    isAnomaly: shapExplanation.is_anomaly,
    anomalyScore: shapExplanation.anomaly_score,
    topShap,
    guidelines: retrievedGuidelines,
    actions: recommendedActions,
  });

  // Explicit rule-based fallback mode requested by operator
  if (params.preferRuleFallback) {
    return {
      answer: fallbackText,
      mode: 'rule_based_fallback',
      model_used: 'Deterministic Guideline Rule Engine',
      fallback_reason: 'Operator selected Rule-Based Fallback mode for deterministic verification.',
      unit_context: unitContext,
      retrieved_guidelines: retrievedGuidelines,
      recommended_actions: recommendedActions,
    };
  }

  const ai = getGeminiClient();
  if (!ai) {
    return {
      answer: fallbackText,
      mode: 'rule_based_fallback',
      model_used: 'Deterministic Guideline Rule Engine',
      fallback_reason: 'LLM API key is not configured on the server; using verified TF-IDF rule-based fallback.',
      unit_context: unitContext,
      retrieved_guidelines: retrievedGuidelines,
      recommended_actions: recommendedActions,
    };
  }

  // Construct structured grounded prompt for Gemini
  const guidelinesBlock = retrievedGuidelines
    .map(
      (g, i) =>
        `[${i + 1}] (${g.id} | Cosine Similarity: ${g.similarity_score.toFixed(3)}) ${g.title} — ${g.source}\n${g.content}`
    )
    .join('\n\n');

  const shapBlock = shapExplanation.contributions
    .slice(0, 6)
    .map(
      (c) =>
        `- ${c.label}: value=${c.display_value}, SHAP=${c.shap_value >= 0 ? '+' : ''}${(c.shap_value * 100).toFixed(2)} pp`
    )
    .join('\n');

  const prompt = `Operator Question: ${params.question}

=== SELECTED STORAGE UNIT CONTEXT ===
Unit: ${unit.code} (${unit.name})
Location: ${unit.location}
Grain Type: ${unit.grain_type}
Stored Quantity: ${unit.current_quantity_tonnes} / ${unit.capacity_tonnes} tonnes
Data Source: ${latest.is_simulated ? 'Simulated Baseline Dataset' : latest.source}
Timestamp: ${latest.timestamp}
Temperature: ${latest.temperature.toFixed(1)} °C (24h change: ${latest.temp_delta_24h ?? 0} °C)
Relative Humidity: ${latest.humidity.toFixed(1)} % (24h change: ${latest.humidity_delta_24h ?? 0} %)
Grain Moisture: ${latest.moisture.toFixed(2)} % (24h change: ${latest.moisture_delta_24h ?? 0} %)
CO2 Concentration: ${latest.co2 !== null ? `${latest.co2} ppm` : 'Missing (imputed using training median)'}
Storage Duration: ${latest.storage_days} days

=== MACHINE LEARNING RISK ASSESSMENT ===
Model: ${shapExplanation.model_name}
Predicted Storage-Condition Risk: ${shapExplanation.predicted_risk}
Probabilities: Normal=${(shapExplanation.probabilities.Normal * 100).toFixed(1)}%, Warning=${(shapExplanation.probabilities.Warning * 100).toFixed(1)}%, Critical=${(shapExplanation.probabilities.Critical * 100).toFixed(1)}%
Isolation Forest Anomaly Score: ${shapExplanation.anomaly_score.toFixed(4)} (${shapExplanation.is_anomaly ? 'ANOMALY FLAGGED' : 'Normal pattern'})

=== EXACT SHAP EXPLANATION (Target Class: ${shapExplanation.target_class}) ===
Baseline E[f(X)]: ${(shapExplanation.base_value * 100).toFixed(1)}% -> Predicted f(x): ${(shapExplanation.predicted_value * 100).toFixed(1)}%
Top Feature Contributions:
${shapBlock}

=== RETRIEVED VERIFIED GRAIN STORAGE GUIDELINES (TF-IDF + Cosine Similarity) ===
${guidelinesBlock}

Provide a clear, structured, actionable engineering response for the warehouse operator.`;

  const systemInstruction = `You are GrainGuard AI, an expert post-harvest agricultural engineering and grain storage decision-support assistant.
Follow these strict scientific and safety rules:
1. Always ground recommendations in the provided sensor telemetry, ML probabilities, SHAP feature attributions, and retrieved verified guidelines (cite guideline IDs like [FAO-WHEAT-01] or [IRRI-RICE-02]).
2. Clearly distinguish PREDICTED STORAGE-CONDITION RISK from CONFIRMED PHYSICAL GRAIN SPOILAGE. Never claim grain is definitely spoiled based solely on sensor readings—recommend physical probe inspection/sampling to confirm.
3. When discussing SHAP values, state clearly that SHAP explains the machine learning model's feature attributions rather than establishing physical causation.
4. Keep responses concise (220-350 words), well-structured with clean markdown headings and bullet points, and directly address the operator's question.
5. Never invent sensor readings or thresholds outside the provided data and retrieved guidelines.`;

  try {
    const response = await ai.models.generateContent({
      model: 'gemini-4-hydrogen',
      contents: prompt,
      config: {
        systemInstruction,
        thinkingConfig: { thinkingLevel: ThinkingLevel.LOW },
      },
    });

    const text = response.text?.trim();
    if (!text) {
      throw new Error('Empty response returned by Gemini API.');
    }

    return {
      answer: text,
      mode: 'gemini',
      model_used: 'Gemini 4 Flash (Guideline-Grounded RAG)',
      unit_context: unitContext,
      retrieved_guidelines: retrievedGuidelines,
      recommended_actions: recommendedActions,
    };
  } catch (err) {
    const errMsg = err instanceof Error ? err.message : 'Upstream LLM request failed.';
    return {
      answer: fallbackText,
      mode: 'rule_based_fallback',
      model_used: 'Deterministic Guideline Rule Engine',
      fallback_reason: `LLM request unavailable (${errMsg}). Switched transparently to verified TF-IDF rule-based fallback.`,
      unit_context: unitContext,
      retrieved_guidelines: retrievedGuidelines,
      recommended_actions: recommendedActions,
    };
  }
}
