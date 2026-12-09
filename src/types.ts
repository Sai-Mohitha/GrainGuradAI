export type GrainType = 'Wheat' | 'Rice';

export type RiskCategory = 'Normal' | 'Warning' | 'Critical';

export type ModelKey = 'random_forest' | 'logistic_regression' | 'gradient_boosting';

export interface StorageUnit {
  id: string;
  code: string;
  name: string;
  location: string;
  grain_type: GrainType;
  capacity_tonnes: number;
  current_quantity_tonnes: number;
  manager_name: string;
  is_simulated: boolean;
}

export interface SensorReading {
  id: number;
  unit_id: string;
  unit_code?: string;
  unit_name?: string;
  grain_type?: GrainType;
  timestamp: string;
  temperature: number;
  humidity: number;
  moisture: number;
  co2: number | null;
  storage_days: number;
  temp_delta_24h?: number;
  humidity_delta_24h?: number;
  moisture_delta_24h?: number;
  risk_label: RiskCategory;
  is_simulated: boolean;
  source: string;
}

export interface UnitSummary extends StorageUnit {
  latest_reading: SensorReading | null;
  predicted_risk: RiskCategory;
  risk_probabilities: Record<RiskCategory, number>;
  anomaly_score: number;
  is_anomaly: boolean;
  reading_count: number;
}

export interface StorageAlert {
  id: number;
  unit_id: string;
  unit_code: string;
  unit_name: string;
  grain_type: GrainType;
  reading_id: number | null;
  severity: 'Warning' | 'Critical';
  title: string;
  message: string;
  created_at: string;
  acknowledged: boolean;
  is_simulated: boolean;
}

export interface OverviewResponse {
  totals: {
    total_units: number;
    total_quantity_tonnes: number;
    total_capacity_tonnes: number;
    normal_units: number;
    warning_units: number;
    critical_units: number;
    latest_timestamp: string | null;
    total_readings: number;
    simulated_readings: number;
    user_readings: number;
  };
  units: UnitSummary[];
  recent_alerts: StorageAlert[];
  trend_series: Array<{
    date: string;
    avg_temperature: number;
    avg_humidity: number;
    avg_moisture: number;
    max_temperature: number;
  }>;
  risk_distribution: Array<{
    category: RiskCategory;
    count: number;
    percentage: number;
  }>;
  telegram_configured: boolean;
}

export interface ClassMetrics {
  category: RiskCategory;
  precision: number;
  recall: number;
  f1: number;
  support: number;
  roc_auc: number;
}

export interface RocPoint {
  fpr: number;
  tpr: number;
}

export interface ModelEvaluation {
  model_key: ModelKey;
  model_name: string;
  role: string;
  accuracy: number;
  macro_precision: number;
  macro_recall: number;
  macro_f1: number;
  weighted_f1: number;
  macro_roc_auc: number;
  confusion_matrix: number[][]; // 3x3 rows=actual [Normal,Warning,Critical], cols=predicted
  per_class: ClassMetrics[];
  roc_curves: Record<RiskCategory, RocPoint[]>;
}

export interface IsolationForestSummary {
  contamination_threshold: number;
  test_anomalies_detected: number;
  total_test_samples: number;
  anomaly_rate: number;
  mean_normal_score: number;
  mean_anomaly_score: number;
  recent_anomalies: Array<{
    reading_id: number;
    unit_code: string;
    grain_type: GrainType;
    timestamp: string;
    temperature: number;
    humidity: number;
    moisture: number;
    co2: number | null;
    anomaly_score: number;
    reason: string;
  }>;
}

export interface ForecastPoint {
  horizon_hours: number;
  label: string;
  predicted_temperature: number;
  predicted_moisture: number;
  predicted_risk_score: number;
  projected_category: RiskCategory;
}

export interface ForecastSummary {
  unit_id: string;
  unit_code: string;
  grain_type: GrainType;
  regressor_r2_temp: number;
  regressor_mae_temp: number;
  regressor_r2_moisture: number;
  regressor_mae_moisture: number;
  points: ForecastPoint[];
}

export interface TrainingSummary {
  trained_at: string;
  dataset_total: number;
  train_size: number;
  test_size: number;
  split_method: string;
  data_source_notice: string;
  feature_names: string[];
  models: ModelEvaluation[];
  isolation_forest: IsolationForestSummary;
  active_primary_model: ModelKey;
}

export interface PredictionInput {
  grain_type: GrainType;
  temperature: number;
  humidity: number;
  moisture: number;
  co2: number | null;
  storage_days: number;
  temp_delta_24h: number;
  humidity_delta_24h: number;
  moisture_delta_24h: number;
  model_key?: ModelKey;
}

export interface FeatureShapContribution {
  feature: string;
  label: string;
  value: number;
  display_value: string;
  shap_value: number;
  abs_shap: number;
  direction: 'increases_risk' | 'reduces_risk' | 'neutral';
}

export interface IndividualShapExplanation {
  model_key: ModelKey;
  model_name: string;
  target_class: RiskCategory;
  predicted_risk: RiskCategory;
  probabilities: Record<RiskCategory, number>;
  base_value: number;
  predicted_value: number;
  reconstruction_error: number;
  anomaly_score: number;
  is_anomaly: boolean;
  contributions: FeatureShapContribution[];
  plain_language_summary: string;
  top_drivers: string[];
  method_note: string;
}

export interface GlobalShapSummary {
  model_key: ModelKey;
  model_name: string;
  target_class: RiskCategory;
  sample_count: number;
  global_importance: Array<{
    feature: string;
    label: string;
    mean_abs_shap: number;
  }>;
  beeswarm_points: Array<{
    feature: string;
    label: string;
    feature_index: number;
    shap_value: number;
    normalized_feature_value: number; // 0..1 for color scale
    raw_value: number;
    unit_code: string;
  }>;
}

export interface RetrievedGuideline {
  id: string;
  title: string;
  source: string;
  grain_scope: 'Wheat' | 'Rice' | 'General';
  category: string;
  content: string;
  similarity_score: number;
  matched_terms: string[];
}

export interface AssistantResponse {
  answer: string;
  mode: 'gemini' | 'rule_based_fallback';
  model_used: string;
  fallback_reason?: string;
  unit_context: {
    unit_id: string;
    unit_code: string;
    unit_name: string;
    grain_type: GrainType;
    latest_reading: SensorReading | null;
    predicted_risk: RiskCategory;
    probabilities: Record<RiskCategory, number>;
    is_anomaly: boolean;
    anomaly_score: number;
    top_shap_factors: FeatureShapContribution[];
  };
  retrieved_guidelines: RetrievedGuideline[];
  recommended_actions: Array<{
    priority: 'Immediate' | 'Scheduled' | 'Monitoring';
    action: string;
    rationale: string;
  }>;
}
