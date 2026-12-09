import type { ClassMetrics, RiskCategory, RocPoint } from '../../src/types.ts';

export const RISK_CLASSES: RiskCategory[] = ['Normal', 'Warning', 'Critical'];

export function riskToIndex(label: RiskCategory): number {
  return label === 'Normal' ? 0 : label === 'Warning' ? 1 : 2;
}

export function indexToRisk(idx: number): RiskCategory {
  return idx === 0 ? 'Normal' : idx === 1 ? 'Warning' : 'Critical';
}

export function createSeededRng(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s += 0x6d2b79f5;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t ^= t + Math.imul(t ^ (t >>> 7), 61 | t);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// ============================================================================
// Feature Standardizer (fit strictly on training split to prevent data leakage)
// ============================================================================
export class StandardScaler {
  means: number[] = [];
  stds: number[] = [];
  co2Median = 600;

  fit(rawX: number[][], trainCo2Values: number[]): void {
    if (trainCo2Values.length > 0) {
      const sorted = [...trainCo2Values].sort((a, b) => a - b);
      this.co2Median = sorted[Math.floor(sorted.length / 2)];
    }
    const n = rawX.length;
    const d = rawX[0]?.length ?? 0;
    this.means = new Array(d).fill(0);
    this.stds = new Array(d).fill(1);
    if (n === 0 || d === 0) return;

    for (let j = 0; j < d; j++) {
      let sum = 0;
      for (let i = 0; i < n; i++) sum += rawX[i][j];
      const mean = sum / n;
      this.means[j] = mean;

      let sq = 0;
      for (let i = 0; i < n; i++) {
        const diff = rawX[i][j] - mean;
        sq += diff * diff;
      }
      const std = Math.sqrt(sq / Math.max(1, n));
      this.stds[j] = std > 1e-8 ? std : 1;
    }
  }

  transformOne(x: number[]): number[] {
    return x.map((v, j) => (v - this.means[j]) / this.stds[j]);
  }

  transform(X: number[][]): number[][] {
    return X.map((row) => this.transformOne(row));
  }
}

function softmax(logits: number[]): number[] {
  const maxVal = Math.max(...logits);
  const exps = logits.map((v) => Math.exp(v - maxVal));
  const sum = exps.reduce((a, b) => a + b, 0) || 1;
  return exps.map((e) => e / sum);
}

// ============================================================================
// 1. Multinomial Logistic Regression (Baseline Model)
// ============================================================================
export class MultinomialLogisticRegression {
  private weights: number[][] = [];
  private bias: number[] = [];
  private readonly numClasses = 3;

  fit(X: number[][], y: number[], epochs = 450, lr = 0.14, l2 = 0.015): void {
    const n = X.length;
    const d = X[0]?.length ?? 0;
    this.weights = Array.from({ length: this.numClasses }, () => new Array(d).fill(0));
    this.bias = new Array(this.numClasses).fill(0);
    if (n === 0 || d === 0) return;

    // Class-balanced weights so minority Critical/Warning classes are well-calibrated
    const counts = [0, 0, 0];
    for (const label of y) counts[label]++;
    const classWeights = counts.map((c) => (c > 0 ? n / (this.numClasses * c) : 1));

    for (let ep = 0; ep < epochs; ep++) {
      const gradW = Array.from({ length: this.numClasses }, () => new Array(d).fill(0));
      const gradB = new Array(this.numClasses).fill(0);

      for (let i = 0; i < n; i++) {
        const xi = X[i];
        const logits = [0, 0, 0];
        for (let c = 0; c < this.numClasses; c++) {
          let z = this.bias[c];
          for (let j = 0; j < d; j++) z += this.weights[c][j] * xi[j];
          logits[c] = z;
        }
        const probs = softmax(logits);
        const wSample = classWeights[y[i]];

        for (let c = 0; c < this.numClasses; c++) {
          const err = (probs[c] - (y[i] === c ? 1 : 0)) * wSample;
          gradB[c] += err;
          for (let j = 0; j < d; j++) {
            gradW[c][j] += err * xi[j];
          }
        }
      }

      const step = lr / (1 + ep * 0.002);
      for (let c = 0; c < this.numClasses; c++) {
        this.bias[c] -= step * (gradB[c] / n);
        for (let j = 0; j < d; j++) {
          this.weights[c][j] -= step * (gradW[c][j] / n + l2 * this.weights[c][j]);
        }
      }
    }
  }

  predictProbaOne(x: number[]): number[] {
    const logits = this.weights.map((w, c) => {
      let z = this.bias[c];
      for (let j = 0; j < x.length; j++) z += w[j] * x[j];
      return z;
    });
    return softmax(logits);
  }
}

// ============================================================================
// CART Classification Tree (for Random Forest)
// ============================================================================
interface ClfTreeNode {
  isLeaf: boolean;
  probs: number[];
  featureIdx?: number;
  threshold?: number;
  left?: ClfTreeNode;
  right?: ClfTreeNode;
}

function giniImpurity(counts: number[], total: number): number {
  if (total === 0) return 0;
  let sumSq = 0;
  for (let c = 0; c < counts.length; c++) {
    const p = counts[c] / total;
    sumSq += p * p;
  }
  return 1 - sumSq;
}

function buildClfTree(
  X: number[][],
  y: number[],
  indices: number[],
  depth: number,
  maxDepth: number,
  minSamplesSplit: number,
  maxFeatures: number,
  rng: () => number
): ClfTreeNode {
  const counts = [0, 0, 0];
  for (const idx of indices) counts[y[idx]]++;
  const n = indices.length;
  const probs = counts.map((c) => (n > 0 ? c / n : 1 / 3));

  const nonZeroClasses = counts.filter((c) => c > 0).length;
  if (depth >= maxDepth || n < minSamplesSplit || nonZeroClasses <= 1) {
    return { isLeaf: true, probs };
  }

  const d = X[0].length;
  const featurePool = Array.from({ length: d }, (_, idx) => idx);
  // Fisher-Yates partial shuffle for random feature subspace
  for (let i = 0; i < Math.min(maxFeatures, d); i++) {
    const swapIdx = i + Math.floor(rng() * (d - i));
    const tmp = featurePool[i];
    featurePool[i] = featurePool[swapIdx];
    featurePool[swapIdx] = tmp;
  }
  const candidateFeatures = featurePool.slice(0, Math.min(maxFeatures, d));

  const parentGini = giniImpurity(counts, n);
  let bestGain = 0;
  let bestFeature = -1;
  let bestThreshold = 0;
  let bestLeft: number[] = [];
  let bestRight: number[] = [];

  for (const f of candidateFeatures) {
    const pairs = indices.map((idx) => ({ val: X[idx][f], label: y[idx], idx }));
    pairs.sort((a, b) => a.val - b.val);

    const leftCounts = [0, 0, 0];
    const rightCounts = [...counts];

    for (let i = 0; i < pairs.length - 1; i++) {
      const lbl = pairs[i].label;
      leftCounts[lbl]++;
      rightCounts[lbl]--;

      if (pairs[i].val === pairs[i + 1].val) continue;
      const leftN = i + 1;
      const rightN = n - leftN;
      if (leftN < 2 || rightN < 2) continue;

      const weightedGini =
        (leftN / n) * giniImpurity(leftCounts, leftN) +
        (rightN / n) * giniImpurity(rightCounts, rightN);
      const gain = parentGini - weightedGini;

      if (gain > bestGain) {
        bestGain = gain;
        bestFeature = f;
        bestThreshold = (pairs[i].val + pairs[i + 1].val) / 2;
      }
    }
  }

  if (bestFeature === -1 || bestGain < 1e-5) {
    return { isLeaf: true, probs };
  }

  bestLeft = [];
  bestRight = [];
  for (const idx of indices) {
    if (X[idx][bestFeature] <= bestThreshold) bestLeft.push(idx);
    else bestRight.push(idx);
  }

  if (bestLeft.length === 0 || bestRight.length === 0) {
    return { isLeaf: true, probs };
  }

  return {
    isLeaf: false,
    probs,
    featureIdx: bestFeature,
    threshold: bestThreshold,
    left: buildClfTree(X, y, bestLeft, depth + 1, maxDepth, minSamplesSplit, maxFeatures, rng),
    right: buildClfTree(X, y, bestRight, depth + 1, maxDepth, minSamplesSplit, maxFeatures, rng),
  };
}

function predictClfTree(node: ClfTreeNode, x: number[]): number[] {
  let cur = node;
  while (!cur.isLeaf && cur.featureIdx !== undefined && cur.threshold !== undefined) {
    cur = x[cur.featureIdx] <= cur.threshold ? cur.left! : cur.right!;
  }
  return cur.probs;
}

// ============================================================================
// 2. Random Forest Classifier (Primary Model Candidate)
// ============================================================================
export class RandomForestClassifier {
  private trees: ClfTreeNode[] = [];

  fit(
    X: number[][],
    y: number[],
    numTrees = 35,
    maxDepth = 7,
    minSamplesSplit = 5,
    seed = 42
  ): void {
    const n = X.length;
    const d = X[0]?.length ?? 1;
    const maxFeatures = Math.max(2, Math.round(Math.sqrt(d)));
    const rng = createSeededRng(seed);
    this.trees = [];
    if (n === 0) return;

    for (let t = 0; t < numTrees; t++) {
      const sampleIndices: number[] = new Array(n);
      for (let i = 0; i < n; i++) {
        sampleIndices[i] = Math.floor(rng() * n);
      }
      const tree = buildClfTree(X, y, sampleIndices, 0, maxDepth, minSamplesSplit, maxFeatures, rng);
      this.trees.push(tree);
    }
  }

  predictProbaOne(x: number[]): number[] {
    if (this.trees.length === 0) return [1 / 3, 1 / 3, 1 / 3];
    const agg = [0, 0, 0];
    for (const tree of this.trees) {
      const p = predictClfTree(tree, x);
      agg[0] += p[0];
      agg[1] += p[1];
      agg[2] += p[2];
    }
    const inv = 1 / this.trees.length;
    return [agg[0] * inv, agg[1] * inv, agg[2] * inv];
  }
}

// ============================================================================
// CART Regression Tree (used by Gradient Boosting & Random Forest Regressor)
// ============================================================================
interface RegTreeNode {
  isLeaf: boolean;
  value: number;
  featureIdx?: number;
  threshold?: number;
  left?: RegTreeNode;
  right?: RegTreeNode;
}

function buildRegTree(
  X: number[][],
  y: number[],
  indices: number[],
  depth: number,
  maxDepth: number,
  minSamplesSplit: number,
  maxFeatures: number,
  rng: () => number
): RegTreeNode {
  const n = indices.length;
  let sum = 0;
  for (const idx of indices) sum += y[idx];
  const mean = n > 0 ? sum / n : 0;

  if (depth >= maxDepth || n < minSamplesSplit) {
    return { isLeaf: true, value: mean };
  }

  let totalVar = 0;
  for (const idx of indices) {
    const diff = y[idx] - mean;
    totalVar += diff * diff;
  }
  if (totalVar < 1e-8) {
    return { isLeaf: true, value: mean };
  }

  const d = X[0].length;
  const featurePool = Array.from({ length: d }, (_, idx) => idx);
  for (let i = 0; i < Math.min(maxFeatures, d); i++) {
    const swapIdx = i + Math.floor(rng() * (d - i));
    const tmp = featurePool[i];
    featurePool[i] = featurePool[swapIdx];
    featurePool[swapIdx] = tmp;
  }
  const candidateFeatures = featurePool.slice(0, Math.min(maxFeatures, d));

  let bestReduction = 0;
  let bestFeature = -1;
  let bestThreshold = 0;

  for (const f of candidateFeatures) {
    const pairs = indices.map((idx) => ({ val: X[idx][f], target: y[idx] }));
    pairs.sort((a, b) => a.val - b.val);

    let leftSum = 0;
    let leftSq = 0;
    let rightSum = sum;
    let rightSq = 0;
    for (const p of pairs) rightSq += p.target * p.target;

    for (let i = 0; i < pairs.length - 1; i++) {
      const t = pairs[i].target;
      leftSum += t;
      leftSq += t * t;
      rightSum -= t;
      rightSq -= t * t;

      if (pairs[i].val === pairs[i + 1].val) continue;
      const leftN = i + 1;
      const rightN = n - leftN;
      if (leftN < 2 || rightN < 2) continue;

      const leftSse = Math.max(0, leftSq - (leftSum * leftSum) / leftN);
      const rightSse = Math.max(0, rightSq - (rightSum * rightSum) / rightN);
      const reduction = totalVar - (leftSse + rightSse);

      if (reduction > bestReduction) {
        bestReduction = reduction;
        bestFeature = f;
        bestThreshold = (pairs[i].val + pairs[i + 1].val) / 2;
      }
    }
  }

  if (bestFeature === -1 || bestReduction < 1e-7) {
    return { isLeaf: true, value: mean };
  }

  const leftIdx: number[] = [];
  const rightIdx: number[] = [];
  for (const idx of indices) {
    if (X[idx][bestFeature] <= bestThreshold) leftIdx.push(idx);
    else rightIdx.push(idx);
  }
  if (leftIdx.length === 0 || rightIdx.length === 0) {
    return { isLeaf: true, value: mean };
  }

  return {
    isLeaf: false,
    value: mean,
    featureIdx: bestFeature,
    threshold: bestThreshold,
    left: buildRegTree(X, y, leftIdx, depth + 1, maxDepth, minSamplesSplit, maxFeatures, rng),
    right: buildRegTree(X, y, rightIdx, depth + 1, maxDepth, minSamplesSplit, maxFeatures, rng),
  };
}

function predictRegTree(node: RegTreeNode, x: number[]): number {
  let cur = node;
  while (!cur.isLeaf && cur.featureIdx !== undefined && cur.threshold !== undefined) {
    cur = x[cur.featureIdx] <= cur.threshold ? cur.left! : cur.right!;
  }
  return cur.value;
}

// ============================================================================
// 3. Gradient Boosting Classifier (Comparison Model)
// ============================================================================
export class GradientBoostingClassifier {
  private initLogits: number[] = [0, 0, 0];
  private stageTrees: RegTreeNode[][] = []; // [stage][class]
  private learningRate = 0.14;

  fit(
    X: number[][],
    y: number[],
    nEstimators = 26,
    learningRate = 0.14,
    maxDepth = 3,
    seed = 108
  ): void {
    const n = X.length;
    const d = X[0]?.length ?? 1;
    const rng = createSeededRng(seed);
    this.learningRate = learningRate;
    this.stageTrees = [];
    if (n === 0) return;

    const counts = [1, 1, 1];
    for (const lbl of y) counts[lbl]++;
    const total = counts[0] + counts[1] + counts[2];
    this.initLogits = counts.map((c) => Math.log(c / total));

    const F: number[][] = Array.from({ length: n }, () => [...this.initLogits]);
    const allIndices = Array.from({ length: n }, (_, i) => i);

    for (let m = 0; m < nEstimators; m++) {
      const probs = F.map((row) => softmax(row));
      const treesForStage: RegTreeNode[] = [];

      for (let c = 0; c < 3; c++) {
        // Negative gradient of multinomial log-loss: y_ic - p_ic
        const residuals = new Array(n);
        for (let i = 0; i < n; i++) {
          residuals[i] = (y[i] === c ? 1 : 0) - probs[i][c];
        }
        const tree = buildRegTree(X, residuals, allIndices, 0, maxDepth, 6, d, rng);
        treesForStage.push(tree);

        for (let i = 0; i < n; i++) {
          F[i][c] += learningRate * predictRegTree(tree, X[i]);
        }
      }
      this.stageTrees.push(treesForStage);
    }
  }

  predictProbaOne(x: number[]): number[] {
    const logits = [...this.initLogits];
    for (const stage of this.stageTrees) {
      for (let c = 0; c < 3; c++) {
        logits[c] += this.learningRate * predictRegTree(stage[c], x);
      }
    }
    return softmax(logits);
  }
}

// ============================================================================
// 4. Isolation Forest (Unsupervised Anomaly Detection)
// ============================================================================
interface IsoNode {
  isExternal: boolean;
  size: number;
  splitFeature?: number;
  splitValue?: number;
  left?: IsoNode;
  right?: IsoNode;
}

function harmonicC(n: number): number {
  if (n <= 1) return 0;
  if (n === 2) return 1;
  const euler = 0.5772156649;
  return 2 * (Math.log(n - 1) + euler) - (2 * (n - 1)) / n;
}

function buildIsoTree(
  X: number[][],
  indices: number[],
  currentDepth: number,
  heightLimit: number,
  rng: () => number
): IsoNode {
  const n = indices.length;
  if (currentDepth >= heightLimit || n <= 1) {
    return { isExternal: true, size: n };
  }

  const d = X[0].length;
  const f = Math.floor(rng() * d);
  let minVal = Infinity;
  let maxVal = -Infinity;
  for (const idx of indices) {
    const v = X[idx][f];
    if (v < minVal) minVal = v;
    if (v > maxVal) maxVal = v;
  }

  if (maxVal - minVal < 1e-9) {
    return { isExternal: true, size: n };
  }

  const splitVal = minVal + rng() * (maxVal - minVal);
  const leftIdx: number[] = [];
  const rightIdx: number[] = [];
  for (const idx of indices) {
    if (X[idx][f] < splitVal) leftIdx.push(idx);
    else rightIdx.push(idx);
  }

  return {
    isExternal: false,
    size: n,
    splitFeature: f,
    splitValue: splitVal,
    left: buildIsoTree(X, leftIdx, currentDepth + 1, heightLimit, rng),
    right: buildIsoTree(X, rightIdx, currentDepth + 1, heightLimit, rng),
  };
}

function isoPathLength(node: IsoNode, x: number[], depth = 0): number {
  if (node.isExternal || node.splitFeature === undefined || node.splitValue === undefined) {
    return depth + harmonicC(node.size);
  }
  if (x[node.splitFeature] < node.splitValue) {
    return isoPathLength(node.left!, x, depth + 1);
  }
  return isoPathLength(node.right!, x, depth + 1);
}

export class IsolationForest {
  private trees: IsoNode[] = [];
  private sampleSize = 128;
  threshold = 0.62;

  fit(X: number[][], numTrees = 45, sampleSize = 128, contamination = 0.08, seed = 777): void {
    const n = X.length;
    if (n === 0) return;
    const rng = createSeededRng(seed);
    this.sampleSize = Math.min(sampleSize, n);
    const heightLimit = Math.ceil(Math.log2(Math.max(2, this.sampleSize)));
    this.trees = [];

    for (let t = 0; t < numTrees; t++) {
      const subIndices: number[] = [];
      const used = new Set<number>();
      while (subIndices.length < this.sampleSize) {
        const pick = Math.floor(rng() * n);
        if (!used.has(pick)) {
          used.add(pick);
          subIndices.push(pick);
        }
      }
      this.trees.push(buildIsoTree(X, subIndices, 0, heightLimit, rng));
    }

    // Calibrate contamination threshold strictly on training fold scores
    const trainScores = X.map((row) => this.scoreOne(row)).sort((a, b) => a - b);
    const qIdx = Math.min(trainScores.length - 1, Math.floor(trainScores.length * (1 - contamination)));
    this.threshold = Math.max(0.57, Number(trainScores[qIdx].toFixed(4)));
  }

  scoreOne(x: number[]): number {
    if (this.trees.length === 0) return 0.5;
    let totalPath = 0;
    for (const tree of this.trees) {
      totalPath += isoPathLength(tree, x, 0);
    }
    const avgPath = totalPath / this.trees.length;
    const cVal = harmonicC(this.sampleSize);
    if (cVal <= 0) return 0.5;
    return Number(Math.pow(2, -avgPath / cVal).toFixed(4));
  }

  isAnomaly(x: number[]): boolean {
    return this.scoreOne(x) >= this.threshold;
  }
}

// ============================================================================
// 5. Random Forest Regressor (Short-Term Temperature & Moisture Forecasting)
// ============================================================================
export class RandomForestRegressor {
  private trees: RegTreeNode[] = [];

  fit(X: number[][], y: number[], numTrees = 24, maxDepth = 6, minSamplesSplit = 5, seed = 909): void {
    const n = X.length;
    const d = X[0]?.length ?? 1;
    const maxFeatures = Math.max(2, Math.round(Math.sqrt(d)));
    const rng = createSeededRng(seed);
    this.trees = [];
    if (n === 0) return;

    for (let t = 0; t < numTrees; t++) {
      const sampleIndices: number[] = new Array(n);
      for (let i = 0; i < n; i++) sampleIndices[i] = Math.floor(rng() * n);
      this.trees.push(buildRegTree(X, y, sampleIndices, 0, maxDepth, minSamplesSplit, maxFeatures, rng));
    }
  }

  predictOne(x: number[]): number {
    if (this.trees.length === 0) return 0;
    let sum = 0;
    for (const tree of this.trees) sum += predictRegTree(tree, x);
    return sum / this.trees.length;
  }
}

// ============================================================================
// Held-Out Multi-Class Evaluation Metrics (Accuracy, Precision, Recall, F1, ROC-AUC)
// ============================================================================
export function computeBinaryRoc(yTrueBinary: number[], yScores: number[]): { auc: number; points: RocPoint[] } {
  const pairs = yTrueBinary.map((label, i) => ({ label, score: yScores[i] }));
  pairs.sort((a, b) => b.score - a.score);

  const totalPos = pairs.filter((p) => p.label === 1).length;
  const totalNeg = pairs.length - totalPos;
  if (totalPos === 0 || totalNeg === 0) {
    return { auc: 0.5, points: [{ fpr: 0, tpr: 0 }, { fpr: 1, tpr: 1 }] };
  }

  const points: RocPoint[] = [{ fpr: 0, tpr: 0 }];
  let tp = 0;
  let fp = 0;
  for (let i = 0; i < pairs.length; i++) {
    if (pairs[i].label === 1) tp++;
    else fp++;
    if (i === pairs.length - 1 || pairs[i].score !== pairs[i + 1].score) {
      points.push({
        fpr: Number((fp / totalNeg).toFixed(4)),
        tpr: Number((tp / totalPos).toFixed(4)),
      });
    }
  }

  // Trapezoidal integration for exact AUC
  let auc = 0;
  for (let i = 1; i < points.length; i++) {
    auc += (points[i].fpr - points[i - 1].fpr) * ((points[i].tpr + points[i - 1].tpr) / 2);
  }

  return { auc: Number(auc.toFixed(4)), points };
}

export function evaluateMultiClass(
  yTrue: number[],
  yProbs: number[][]
): {
  accuracy: number;
  macro_precision: number;
  macro_recall: number;
  macro_f1: number;
  weighted_f1: number;
  macro_roc_auc: number;
  confusion_matrix: number[][];
  per_class: ClassMetrics[];
  roc_curves: Record<RiskCategory, RocPoint[]>;
} {
  const cm = [
    [0, 0, 0],
    [0, 0, 0],
    [0, 0, 0],
  ];
  let correct = 0;
  const n = yTrue.length;

  for (let i = 0; i < n; i++) {
    const probs = yProbs[i];
    let pred = 0;
    if (probs[1] > probs[pred]) pred = 1;
    if (probs[2] > probs[pred]) pred = 2;
    cm[yTrue[i]][pred]++;
    if (pred === yTrue[i]) correct++;
  }

  const perClass: ClassMetrics[] = [];
  const rocCurves: Record<RiskCategory, RocPoint[]> = {
    Normal: [],
    Warning: [],
    Critical: [],
  };

  let sumP = 0;
  let sumR = 0;
  let sumF1 = 0;
  let sumWeightedF1 = 0;
  let sumAuc = 0;

  for (let c = 0; c < 3; c++) {
    const tp = cm[c][c];
    const fn = cm[c][0] + cm[c][1] + cm[c][2] - tp;
    const fp = cm[0][c] + cm[1][c] + cm[2][c] - tp;
    const support = tp + fn;

    const precision = tp + fp > 0 ? tp / (tp + fp) : 0;
    const recall = tp + fn > 0 ? tp / (tp + fn) : 0;
    const f1 = precision + recall > 0 ? (2 * precision * recall) / (precision + recall) : 0;

    const yBin = yTrue.map((lbl) => (lbl === c ? 1 : 0));
    const cScores = yProbs.map((p) => p[c]);
    const roc = computeBinaryRoc(yBin, cScores);

    const cat = indexToRisk(c);
    rocCurves[cat] = roc.points;
    perClass.push({
      category: cat,
      precision: Number(precision.toFixed(4)),
      recall: Number(recall.toFixed(4)),
      f1: Number(f1.toFixed(4)),
      support,
      roc_auc: roc.auc,
    });

    sumP += precision;
    sumR += recall;
    sumF1 += f1;
    sumWeightedF1 += f1 * support;
    sumAuc += roc.auc;
  }

  return {
    accuracy: Number((n > 0 ? correct / n : 0).toFixed(4)),
    macro_precision: Number((sumP / 3).toFixed(4)),
    macro_recall: Number((sumR / 3).toFixed(4)),
    macro_f1: Number((sumF1 / 3).toFixed(4)),
    weighted_f1: Number((n > 0 ? sumWeightedF1 / n : 0).toFixed(4)),
    macro_roc_auc: Number((sumAuc / 3).toFixed(4)),
    confusion_matrix: cm,
    per_class: perClass,
    roc_curves: rocCurves,
  };
}

export function regressionMetrics(yTrue: number[], yPred: number[]): { r2: number; mae: number } {
  const n = yTrue.length;
  if (n === 0) return { r2: 0, mae: 0 };
  const mean = yTrue.reduce((a, b) => a + b, 0) / n;
  let ssRes = 0;
  let ssTot = 0;
  let absErr = 0;
  for (let i = 0; i < n; i++) {
    const err = yTrue[i] - yPred[i];
    ssRes += err * err;
    absErr += Math.abs(err);
    const diff = yTrue[i] - mean;
    ssTot += diff * diff;
  }
  const r2 = ssTot > 1e-8 ? 1 - ssRes / ssTot : 0;
  return {
    r2: Number(Math.max(-1, Math.min(1, r2)).toFixed(4)),
    mae: Number((absErr / n).toFixed(3)),
  };
}
