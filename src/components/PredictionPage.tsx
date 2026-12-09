import { useEffect, useState, type FormEvent } from 'react';
import { RefreshCw, SlidersHorizontal, TrendingUp } from 'lucide-react';
import {
  CartesianGrid,
  Legend,
  Line,
  LineChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import type {
  ForecastSummary,
  GrainType,
  ModelKey,
  RiskCategory,
  TrainingSummary,
  UnitSummary,
} from '../types';
import { RiskIndicator } from './RiskText';

interface PredictionPageProps {
  units: UnitSummary[];
  onExplainInputs: (inputs: {
    grain_type: GrainType;
    temperature: number;
    humidity: number;
    moisture: number;
    co2: number | null;
    storage_days: number;
    temp_delta_24h: number;
    humidity_delta_24h: number;
    moisture_delta_24h: number;
    model_key: ModelKey;
  }) => void;
}

const CLASS_ORDER: RiskCategory[] = ['Normal', 'Warning', 'Critical'];

export function PredictionPage({ units, onExplainInputs }: PredictionPageProps) {
  const [summary, setSummary] = useState<TrainingSummary | null>(null);
  const [loadingSummary, setLoadingSummary] = useState<boolean>(true);
  const [retraining, setRetraining] = useState<boolean>(false);
  const [selectedEvalModel, setSelectedEvalModel] = useState<ModelKey>('random_forest');

  // Interactive Predictor Form
  const [modelKey, setModelKey] = useState<ModelKey>('random_forest');
  const [grainType, setGrainType] = useState<GrainType>('Wheat');
  const [temperature, setTemperature] = useState<number>(28.5);
  const [humidity, setHumidity] = useState<number>(72.0);
  const [moisture, setMoisture] = useState<number>(14.2);
  const [co2, setCo2] = useState<number>(1080);
  const [co2Missing, setCo2Missing] = useState<boolean>(false);
  const [storageDays, setStorageDays] = useState<number>(95);
  const [tempDelta24h, setTempDelta24h] = useState<number>(1.8);
  const [humidityDelta24h, setHumidityDelta24h] = useState<number>(3.5);
  const [moistureDelta24h, setMoistureDelta24h] = useState<number>(0.4);

  const [prediction, setPrediction] = useState<{
    predicted_risk: RiskCategory;
    probabilities: Record<RiskCategory, number>;
    anomaly_score: number;
    is_anomaly: boolean;
    co2_imputed: boolean;
  } | null>(null);
  const [predicting, setPredicting] = useState<boolean>(false);

  // Random Forest Regressor Forecast state
  const [forecastUnitId, setForecastUnitId] = useState<string>(units[2]?.id || units[0]?.id || 'unit-w3');
  const [forecast, setForecast] = useState<ForecastSummary | null>(null);

  async function fetchSummary() {
    setLoadingSummary(true);
    try {
      const res = await fetch('/api/ml/summary');
      const json = await res.json();
      setSummary(json);
    } finally {
      setLoadingSummary(false);
    }
  }

  async function handleRetrain() {
    setRetraining(true);
    try {
      const res = await fetch('/api/ml/retrain', { method: 'POST' });
      const json = await res.json();
      setSummary(json);
      await runPredict();
    } finally {
      setRetraining(false);
    }
  }

  async function runPredict(e?: FormEvent) {
    if (e) e.preventDefault();
    setPredicting(true);
    try {
      const res = await fetch('/api/ml/predict', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          grain_type: grainType,
          temperature,
          humidity,
          moisture,
          co2: co2Missing ? null : co2,
          storage_days: storageDays,
          temp_delta_24h: tempDelta24h,
          humidity_delta_24h: humidityDelta24h,
          moisture_delta_24h: moistureDelta24h,
          model_key: modelKey,
        }),
      });
      if (res.ok) {
        const json = await res.json();
        setPrediction(json);
      }
    } finally {
      setPredicting(false);
    }
  }

  function loadUnitTelemetry(unitId: string) {
    const u = units.find((item) => item.id === unitId);
    if (!u || !u.latest_reading) return;
    setGrainType(u.grain_type);
    setTemperature(Number(u.latest_reading.temperature.toFixed(1)));
    setHumidity(Number(u.latest_reading.humidity.toFixed(1)));
    setMoisture(Number(u.latest_reading.moisture.toFixed(2)));
    if (u.latest_reading.co2 === null) {
      setCo2Missing(true);
    } else {
      setCo2Missing(false);
      setCo2(Math.round(u.latest_reading.co2));
    }
    setStorageDays(u.latest_reading.storage_days);
    setTempDelta24h(Number((u.latest_reading.temp_delta_24h ?? 0).toFixed(1)));
    setHumidityDelta24h(Number((u.latest_reading.humidity_delta_24h ?? 0).toFixed(1)));
    setMoistureDelta24h(Number((u.latest_reading.moisture_delta_24h ?? 0).toFixed(2)));
  }

  useEffect(() => {
    fetchSummary();
    runPredict();
  }, []);

  useEffect(() => {
    if (!forecastUnitId) return;
    fetch(`/api/ml/forecast/${encodeURIComponent(forecastUnitId)}`)
      .then((r) => (r.ok ? r.json() : null))
      .then((data) => setForecast(data))
      .catch(() => setForecast(null));
  }, [forecastUnitId]);

  const activeEval = summary?.models.find((m) => m.model_key === selectedEvalModel) ?? summary?.models[0];

  // Build aligned multi-class ROC curve chart points (sampled onto 0..1 FPR grid)
  const rocChartData = (() => {
    if (!activeEval) return [];
    const grid = Array.from({ length: 21 }, (_, idx) => Number((idx * 0.05).toFixed(2)));
    const interp = (pts: Array<{ fpr: number; tpr: number }>, targetFpr: number) => {
      if (pts.length === 0) return targetFpr;
      let bestTpr = 0;
      for (const p of pts) {
        if (p.fpr <= targetFpr + 0.001 && p.tpr > bestTpr) bestTpr = p.tpr;
      }
      return Number(bestTpr.toFixed(3));
    };
    return grid.map((fpr) => ({
      fpr,
      baseline: fpr,
      Normal: interp(activeEval.roc_curves.Normal, fpr),
      Warning: interp(activeEval.roc_curves.Warning, fpr),
      Critical: interp(activeEval.roc_curves.Critical, fpr),
    }));
  })();

  return (
    <div className="space-y-8">
      {/* Interactive Risk Prediction & Anomaly Workbench */}
      <section className="bg-white border border-[#E5E7E1] rounded-xl p-6">
        <div className="flex flex-wrap items-start justify-between gap-4 pb-5 border-b border-[#ECEEE8]">
          <div className="flex items-start gap-2.5">
            <SlidersHorizontal className="w-4 h-4 text-[#1B5E3A] mt-1 shrink-0" />
            <div>
              <h2 className="text-lg font-semibold text-[#17211B]">
                Live Storage-Condition Risk Predictor &amp; Anomaly Screening
              </h2>
              <p className="text-xs text-[#5A675F] mt-0.5">
                Evaluate environmental parameters with trained classifiers and Isolation Forest anomaly detection
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <select
              aria-label="Prefill from storage unit"
              onChange={(e) => {
                if (e.target.value) loadUnitTelemetry(e.target.value);
              }}
              defaultValue=""
              className="h-9 px-3 text-xs bg-[#FAFBFA] border border-[#D4DBD2] rounded-lg text-[#17211B]"
            >
              <option value="" disabled>
                Prefill from storage unit...
              </option>
              {units.map((u) => (
                <option key={u.id} value={u.id}>
                  {u.code} ({u.grain_type}) — {u.predicted_risk}
                </option>
              ))}
            </select>
          </div>
        </div>

        <div className="mt-6 grid grid-cols-1 lg:grid-cols-12 gap-8 items-start">
          {/* Input Parameters (7 cols) */}
          <form onSubmit={runPredict} className="lg:col-span-7 space-y-5">
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div>
                <label className="block text-xs font-medium text-[#5A675F] mb-1.5">ML Model Candidate</label>
                <select
                  value={modelKey}
                  onChange={(e) => setModelKey(e.target.value as ModelKey)}
                  className="w-full h-10 px-3 text-sm bg-[#FAFBFA] border border-[#D4DBD2] rounded-lg text-[#17211B]"
                >
                  <option value="random_forest">Random Forest Classifier (Primary)</option>
                  <option value="gradient_boosting">Gradient Boosting Classifier (Comparison)</option>
                  <option value="logistic_regression">Logistic Regression (Baseline)</option>
                </select>
              </div>

              <div>
                <span className="block text-xs font-medium text-[#5A675F] mb-1.5">Stored Commodity</span>
                <div className="flex items-center gap-1 p-1 bg-[#F1F3EE] rounded-lg h-10">
                  {(['Wheat', 'Rice'] as GrainType[]).map((g) => (
                    <button
                      key={g}
                      type="button"
                      onClick={() => setGrainType(g)}
                      className={`flex-1 h-8 text-xs font-medium rounded-md transition-colors cursor-pointer ${
                        grainType === g ? 'bg-white text-[#17211B] shadow-xs' : 'text-[#5A675F]'
                      }`}
                    >
                      {g}
                    </button>
                  ))}
                </div>
              </div>
            </div>

            <div className="grid grid-cols-2 sm:grid-cols-3 gap-4">
              <div>
                <label className="block text-xs font-medium text-[#5A675F] mb-1">Temperature (°C)</label>
                <input
                  type="number"
                  step="0.1"
                  value={temperature}
                  onChange={(e) => setTemperature(Number(e.target.value))}
                  className="w-full h-10 px-3 text-sm font-mono tabular-nums bg-[#FAFBFA] border border-[#D4DBD2] rounded-lg"
                />
              </div>

              <div>
                <label className="block text-xs font-medium text-[#5A675F] mb-1">Relative Humidity (%)</label>
                <input
                  type="number"
                  step="0.5"
                  value={humidity}
                  onChange={(e) => setHumidity(Number(e.target.value))}
                  className="w-full h-10 px-3 text-sm font-mono tabular-nums bg-[#FAFBFA] border border-[#D4DBD2] rounded-lg"
                />
              </div>

              <div>
                <label className="block text-xs font-medium text-[#5A675F] mb-1">Grain Moisture (%)</label>
                <input
                  type="number"
                  step="0.1"
                  value={moisture}
                  onChange={(e) => setMoisture(Number(e.target.value))}
                  className="w-full h-10 px-3 text-sm font-mono tabular-nums bg-[#FAFBFA] border border-[#D4DBD2] rounded-lg"
                />
              </div>

              <div>
                <label className="block text-xs font-medium text-[#5A675F] mb-1">CO₂ (ppm)</label>
                <input
                  type="number"
                  step="10"
                  disabled={co2Missing}
                  value={co2}
                  onChange={(e) => setCo2(Number(e.target.value))}
                  className="w-full h-10 px-3 text-sm font-mono tabular-nums bg-[#FAFBFA] border border-[#D4DBD2] rounded-lg disabled:opacity-50"
                />
              </div>

              <div>
                <label className="block text-xs font-medium text-[#5A675F] mb-1">Storage Duration (days)</label>
                <input
                  type="number"
                  value={storageDays}
                  onChange={(e) => setStorageDays(Number(e.target.value))}
                  className="w-full h-10 px-3 text-sm font-mono tabular-nums bg-[#FAFBFA] border border-[#D4DBD2] rounded-lg"
                />
              </div>

              <div>
                <label className="block text-xs font-medium text-[#5A675F] mb-1">24h Temp Change (°C)</label>
                <input
                  type="number"
                  step="0.1"
                  value={tempDelta24h}
                  onChange={(e) => setTempDelta24h(Number(e.target.value))}
                  className="w-full h-10 px-3 text-sm font-mono tabular-nums bg-[#FAFBFA] border border-[#D4DBD2] rounded-lg"
                />
              </div>

              <div>
                <label className="block text-xs font-medium text-[#5A675F] mb-1">24h RH Change (%)</label>
                <input
                  type="number"
                  step="0.5"
                  value={humidityDelta24h}
                  onChange={(e) => setHumidityDelta24h(Number(e.target.value))}
                  className="w-full h-10 px-3 text-sm font-mono tabular-nums bg-[#FAFBFA] border border-[#D4DBD2] rounded-lg"
                />
              </div>

              <div>
                <label className="block text-xs font-medium text-[#5A675F] mb-1">24h Moisture Change (%)</label>
                <input
                  type="number"
                  step="0.05"
                  value={moistureDelta24h}
                  onChange={(e) => setMoistureDelta24h(Number(e.target.value))}
                  className="w-full h-10 px-3 text-sm font-mono tabular-nums bg-[#FAFBFA] border border-[#D4DBD2] rounded-lg"
                />
              </div>

              <div className="flex items-end pb-2">
                <label className="inline-flex items-center gap-2 text-xs text-[#414E46] cursor-pointer">
                  <input
                    type="checkbox"
                    checked={co2Missing}
                    onChange={(e) => setCo2Missing(e.target.checked)}
                    className="rounded border-[#C5CEC3]"
                  />
                  CO₂ unavailable
                </label>
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-3 pt-1">
              <button
                type="submit"
                disabled={predicting}
                className="px-5 py-2.5 text-sm font-medium text-white bg-[#1B5E3A] hover:bg-[#14482C] rounded-lg transition-colors cursor-pointer disabled:opacity-50 whitespace-nowrap"
              >
                {predicting ? 'Running Model...' : 'Run Risk Prediction'}
              </button>
              <button
                type="button"
                onClick={() =>
                  onExplainInputs({
                    grain_type: grainType,
                    temperature,
                    humidity,
                    moisture,
                    co2: co2Missing ? null : co2,
                    storage_days: storageDays,
                    temp_delta_24h: tempDelta24h,
                    humidity_delta_24h: humidityDelta24h,
                    moisture_delta_24h: moistureDelta24h,
                    model_key: modelKey,
                  })
                }
                className="px-4 py-2.5 text-sm font-medium text-[#1B5E3A] border border-[#C9D8CD] hover:bg-[#F0F5F1] rounded-lg transition-colors cursor-pointer whitespace-nowrap"
              >
                Explain This Input with SHAP
              </button>
            </div>
          </form>

          {/* Prediction Result Readout (5 cols — clean hairline separation, no nested card) */}
          <div className="lg:col-span-5 lg:pl-8 lg:border-l lg:border-[#ECEEE8] space-y-5">
            {prediction ? (
              <>
                <div>
                  <p className="text-xs font-medium text-[#5A675F]">Predicted Storage-Condition Risk</p>
                  <div className="mt-2 flex items-baseline justify-between gap-2">
                    <RiskIndicator
                      risk={prediction.predicted_risk}
                      confidence={prediction.probabilities[prediction.predicted_risk]}
                    />
                    <span className="text-xs font-mono tabular-nums text-[#5A675F]">
                      {grainType}
                    </span>
                  </div>
                </div>

                {/* Calibrated Class Probabilities */}
                <div className="space-y-3 pt-2 border-t border-[#ECEEE8]">
                  <p className="text-xs font-medium text-[#5A675F]">Class Probability Distribution</p>
                  {CLASS_ORDER.map((cat) => {
                    const prob = prediction.probabilities[cat];
                    const barColor =
                      cat === 'Critical' ? '#DC2626' : cat === 'Warning' ? '#D97706' : '#15803D';
                    return (
                      <div key={cat} className="space-y-1">
                        <div className="flex justify-between text-xs">
                          <span className="font-medium text-[#27332C]">{cat}</span>
                          <span className="font-mono tabular-nums text-[#414E46]">
                            {(prob * 100).toFixed(1)}%
                          </span>
                        </div>
                        <div className="h-2 w-full bg-[#ECEEE8] rounded-full overflow-hidden">
                          <div
                            className="h-full rounded-full transition-all duration-200"
                            style={{ width: `${Math.max(1, prob * 100)}%`, backgroundColor: barColor }}
                          />
                        </div>
                      </div>
                    );
                  })}
                </div>

                {/* Isolation Forest Output */}
                <div className="pt-3 border-t border-[#ECEEE8] space-y-1.5">
                  <div className="flex items-center justify-between text-xs">
                    <span className="font-medium text-[#5A675F]">Isolation Forest Anomaly Score</span>
                    <span
                      className={`font-mono tabular-nums font-semibold ${
                        prediction.is_anomaly ? 'text-[#B91C1C]' : 'text-[#15803D]'
                      }`}
                    >
                      {prediction.anomaly_score.toFixed(4)} ·{' '}
                      {prediction.is_anomaly ? 'Abnormal Reading' : 'Normal Pattern'}
                    </span>
                  </div>
                  {prediction.co2_imputed && (
                    <p className="text-xs text-[#5A675F]">
                      CO₂ was imputed using the training-fold median (zero test leakage).
                    </p>
                  )}
                </div>

                <p className="text-xs text-[#526057] leading-relaxed pt-3 border-t border-[#ECEEE8]">
                  <strong className="text-[#17211B]">Scientific Distinction:</strong> This classification estimates
                  environmental storage-condition risk favorable to deterioration. Confirming actual physical grain
                  spoilage requires multi-depth probe sampling and physical/laboratory inspection.
                </p>
              </>
            ) : (
              <p className="text-sm text-[#5A675F]">Run the model to view predicted probabilities and anomaly score.</p>
            )}
          </div>
        </div>
      </section>

      {/* Random Forest Regressor 72-Hour Forecast */}
      <section className="bg-white border border-[#E5E7E1] rounded-xl p-6">
        <div className="flex flex-wrap items-center justify-between gap-4 pb-4 border-b border-[#ECEEE8]">
          <div className="flex items-center gap-2.5">
            <TrendingUp className="w-4 h-4 text-[#1B5E3A]" />
            <div>
              <h2 className="text-base font-semibold text-[#17211B]">
                72-Hour Condition Forecasting (Random Forest Regressor)
              </h2>
              <p className="text-xs text-[#5A675F]">
                Iterative 24h-step temperature &amp; moisture projection trained on chronological unit sequences
              </p>
            </div>
          </div>

          <select
            value={forecastUnitId}
            onChange={(e) => setForecastUnitId(e.target.value)}
            className="h-9 px-3 text-xs bg-[#FAFBFA] border border-[#D4DBD2] rounded-lg text-[#17211B]"
          >
            {units.map((u) => (
              <option key={u.id} value={u.id}>
                {u.code} ({u.grain_type})
              </option>
            ))}
          </select>
        </div>

        {forecast ? (
          <div className="mt-5 grid grid-cols-1 lg:grid-cols-12 gap-6 items-center">
            <div className="lg:col-span-8 grid grid-cols-1 sm:grid-cols-3 divide-y sm:divide-y-0 sm:divide-x divide-[#ECEEE8] border border-[#ECEEE8] rounded-lg">
              {forecast.points.map((pt) => (
                <div key={pt.horizon_hours} className="p-4 space-y-2">
                  <div className="flex items-center justify-between text-xs text-[#5A675F]">
                    <span className="font-mono font-semibold text-[#17211B]">{pt.label} Horizon</span>
                    <RiskIndicator risk={pt.projected_category} compact />
                  </div>
                  <div className="text-xs space-y-1 font-mono tabular-nums text-[#344038]">
                    <div className="flex justify-between">
                      <span className="font-sans text-[#5A675F]">Projected Temp</span>
                      <span>{pt.predicted_temperature.toFixed(1)}°C</span>
                    </div>
                    <div className="flex justify-between">
                      <span className="font-sans text-[#5A675F]">Projected Moisture</span>
                      <span>{pt.predicted_moisture.toFixed(2)}%</span>
                    </div>
                    <div className="flex justify-between">
                      <span className="font-sans text-[#5A675F]">Risk Index</span>
                      <span>{pt.predicted_risk_score.toFixed(1)} / 100</span>
                    </div>
                  </div>
                </div>
              ))}
            </div>

            <div className="lg:col-span-4 space-y-2 text-xs text-[#414E46]">
              <p className="font-medium text-[#17211B]">Chronological Held-Out Regressor Metrics</p>
              <div className="flex justify-between py-1 border-b border-[#F0F2ED]">
                <span>Temp Regressor (R² / MAE)</span>
                <span className="font-mono tabular-nums">
                  {forecast.regressor_r2_temp.toFixed(3)} / {forecast.regressor_mae_temp.toFixed(2)}°C
                </span>
              </div>
              <div className="flex justify-between py-1 border-b border-[#F0F2ED]">
                <span>Moisture Regressor (R² / MAE)</span>
                <span className="font-mono tabular-nums">
                  {forecast.regressor_r2_moisture.toFixed(3)} / {forecast.regressor_mae_moisture.toFixed(2)}%
                </span>
              </div>
              <p className="text-[11px] text-[#6B7870] pt-1">
                Evaluated strictly on the final 25% chronological window of each storage unit.
              </p>
            </div>
          </div>
        ) : (
          <p className="mt-4 text-xs text-[#5A675F]">Loading forecast...</p>
        )}
      </section>

      {/* Model Comparison & Held-Out Evaluation Suite */}
      <section className="bg-white border border-[#E5E7E1] rounded-xl p-6 space-y-6">
        <div className="flex flex-wrap items-start justify-between gap-4 pb-4 border-b border-[#ECEEE8]">
          <div>
            <h2 className="text-lg font-semibold text-[#17211B]">
              Model Evaluation &amp; Benchmark Comparison
            </h2>
            {summary && (
              <p className="text-xs text-[#5A675F] mt-1 max-w-3xl leading-relaxed">
                {summary.split_method} · Train: <span className="font-mono tabular-nums">{summary.train_size}</span> ·
                Test: <span className="font-mono tabular-nums">{summary.test_size}</span> · Total:{' '}
                <span className="font-mono tabular-nums">{summary.dataset_total}</span>
              </p>
            )}
          </div>
          <button
            onClick={handleRetrain}
            disabled={retraining}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium text-[#1B5E3A] border border-[#C9D8CD] rounded-lg hover:bg-[#F0F5F1] transition-colors cursor-pointer disabled:opacity-50 whitespace-nowrap"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${retraining ? 'animate-spin' : ''}`} />
            {retraining ? 'Retraining...' : 'Retrain Pipeline'}
          </button>
        </div>

        {summary && (
          <p className="text-xs text-[#414E46] bg-[#F7F9F5] border border-[#E2E8DF] rounded-lg px-4 py-3 leading-relaxed">
            <strong className="text-[#17211B]">Evaluation Disclosure:</strong> {summary.data_source_notice}
          </p>
        )}

        {loadingSummary || !summary ? (
          <div className="h-44 bg-[#F6F8F5] rounded-lg animate-pulse" />
        ) : (
          <>
            {/* Benchmark Metrics Table */}
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse">
                <thead>
                  <tr className="border-b border-[#ECEEE8] bg-[#FAFBFA] text-xs font-medium text-[#5A675F]">
                    <th className="py-3 px-4">Model</th>
                    <th className="py-3 px-4">Role</th>
                    <th className="py-3 px-4 text-right">Accuracy</th>
                    <th className="py-3 px-4 text-right">Macro Precision</th>
                    <th className="py-3 px-4 text-right">Macro Recall</th>
                    <th className="py-3 px-4 text-right">Macro F1</th>
                    <th className="py-3 px-4 text-right">Macro ROC-AUC</th>
                    <th className="py-3 px-4 text-right">Inspect</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#F0F2ED] text-sm">
                  {summary.models.map((m) => {
                    const isSelected = m.model_key === selectedEvalModel;
                    return (
                      <tr
                        key={m.model_key}
                        className={isSelected ? 'bg-[#F2F7F3]' : 'hover:bg-[#FAFBF9]'}
                      >
                        <td className="py-3 px-4 font-medium text-[#17211B]">{m.model_name}</td>
                        <td className="py-3 px-4 text-xs text-[#5A675F]">{m.role}</td>
                        <td className="py-3 px-4 text-right font-mono tabular-nums text-xs font-semibold text-[#17211B]">
                          {(m.accuracy * 100).toFixed(1)}%
                        </td>
                        <td className="py-3 px-4 text-right font-mono tabular-nums text-xs">
                          {(m.macro_precision * 100).toFixed(1)}%
                        </td>
                        <td className="py-3 px-4 text-right font-mono tabular-nums text-xs">
                          {(m.macro_recall * 100).toFixed(1)}%
                        </td>
                        <td className="py-3 px-4 text-right font-mono tabular-nums text-xs font-medium">
                          {(m.macro_f1 * 100).toFixed(1)}%
                        </td>
                        <td className="py-3 px-4 text-right font-mono tabular-nums text-xs">
                          {m.macro_roc_auc.toFixed(3)}
                        </td>
                        <td className="py-3 px-4 text-right">
                          <button
                            type="button"
                            onClick={() => setSelectedEvalModel(m.model_key)}
                            className={`text-xs font-medium cursor-pointer whitespace-nowrap ${
                              isSelected ? 'text-[#14482C] underline' : 'text-[#1B5E3A] hover:underline'
                            }`}
                          >
                            {isSelected ? 'Selected' : 'View Matrix & ROC'}
                          </button>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>

            {/* Confusion Matrix + Multi-Class ROC Curves */}
            {activeEval && (
              <div className="grid grid-cols-1 lg:grid-cols-2 gap-8 pt-4 border-t border-[#ECEEE8]">
                {/* 3x3 Confusion Matrix */}
                <div>
                  <h3 className="text-sm font-semibold text-[#17211B]">
                    Confusion Matrix — {activeEval.model_name}
                  </h3>
                  <p className="text-xs text-[#5A675F] mt-0.5 mb-4">
                    Rows: Actual Held-Out Class · Columns: Predicted Class
                  </p>

                  <div className="overflow-x-auto">
                    <table className="w-full text-center border-collapse border border-[#E5E7E1]">
                      <thead>
                        <tr className="bg-[#FAFBFA] text-xs font-medium text-[#5A675F]">
                          <th className="p-2.5 border border-[#E5E7E1] text-left">Actual \ Pred</th>
                          {CLASS_ORDER.map((c) => (
                            <th key={c} className="p-2.5 border border-[#E5E7E1]">
                              {c}
                            </th>
                          ))}
                        </tr>
                      </thead>
                      <tbody>
                        {activeEval.confusion_matrix.map((row, rIdx) => (
                          <tr key={CLASS_ORDER[rIdx]}>
                            <td className="p-2.5 border border-[#E5E7E1] text-left text-xs font-medium text-[#17211B] bg-[#FAFBFA]">
                              {CLASS_ORDER[rIdx]}
                            </td>
                            {row.map((val, cIdx) => {
                              const isDiag = rIdx === cIdx;
                              const bg = isDiag
                                ? 'bg-[#E5F2E9] text-[#14532D] font-semibold'
                                : val > 0
                                  ? 'bg-[#FEF3C7] text-[#92400E]'
                                  : 'bg-white text-[#7D8A82]';
                              return (
                                <td
                                  key={cIdx}
                                  className={`p-3 border border-[#E5E7E1] font-mono tabular-nums text-sm ${bg}`}
                                >
                                  {val}
                                </td>
                              );
                            })}
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>

                  {/* Per-class Precision / Recall / F1 / AUC */}
                  <div className="mt-4 grid grid-cols-3 gap-3 text-xs">
                    {activeEval.per_class.map((cls) => (
                      <div key={cls.category} className="p-3 bg-[#FAFBFA] border border-[#ECEEE8] rounded-lg space-y-1">
                        <RiskIndicator risk={cls.category} compact />
                        <div className="font-mono tabular-nums text-[11px] text-[#414E46] space-y-0.5 pt-1">
                          <div>P: {(cls.precision * 100).toFixed(0)}% · R: {(cls.recall * 100).toFixed(0)}%</div>
                          <div>F1: {(cls.f1 * 100).toFixed(1)}% · AUC: {cls.roc_auc.toFixed(2)}</div>
                          <div className="text-[#6B7870]">Support: {cls.support}</div>
                        </div>
                      </div>
                    ))}
                  </div>
                </div>

                {/* One-vs-Rest Multi-Class ROC Curves */}
                <div>
                  <h3 className="text-sm font-semibold text-[#17211B]">
                    Multi-Class ROC Curves (One-vs-Rest) — {activeEval.model_name}
                  </h3>
                  <p className="text-xs text-[#5A675F] mt-0.5 mb-4">
                    Macro ROC-AUC: <span className="font-mono tabular-nums font-medium">{activeEval.macro_roc_auc.toFixed(3)}</span>
                  </p>
                  <div className="h-64 w-full">
                    <ResponsiveContainer width="100%" height="100%">
                      <LineChart data={rocChartData} margin={{ top: 8, right: 16, left: 0, bottom: 8 }}>
                        <CartesianGrid strokeDasharray="3 3" stroke="#ECEEE8" />
                        <XAxis
                          dataKey="fpr"
                          type="number"
                          domain={[0, 1]}
                          tick={{ fontSize: 11, fill: '#5A675F', fontFamily: 'IBM Plex Mono' }}
                          label={{ value: 'False Positive Rate', position: 'insideBottom', offset: -4, fontSize: 11 }}
                        />
                        <YAxis
                          domain={[0, 1]}
                          tick={{ fontSize: 11, fill: '#5A675F', fontFamily: 'IBM Plex Mono' }}
                          label={{ value: 'True Positive Rate', angle: -90, position: 'insideLeft', fontSize: 11 }}
                        />
                        <Tooltip
                          contentStyle={{
                            backgroundColor: '#FFFFFF',
                            borderColor: '#D6DDD4',
                            borderRadius: '8px',
                            fontSize: '12px',
                            fontFamily: 'IBM Plex Mono',
                          }}
                        />
                        <Legend wrapperStyle={{ fontSize: '12px', paddingTop: '8px' }} />
                        <Line
                          type="linear"
                          dataKey="baseline"
                          name="Chance (AUC 0.50)"
                          stroke="#9CA3AF"
                          strokeDasharray="4 4"
                          dot={false}
                        />
                        <Line type="stepAfter" dataKey="Normal" stroke="#15803D" strokeWidth={2} dot={false} />
                        <Line type="stepAfter" dataKey="Warning" stroke="#D97706" strokeWidth={2} dot={false} />
                        <Line type="stepAfter" dataKey="Critical" stroke="#DC2626" strokeWidth={2} dot={false} />
                      </LineChart>
                    </ResponsiveContainer>
                  </div>
                </div>
              </div>
            )}

            {/* Isolation Forest Anomalies Table */}
            <div className="pt-5 border-t border-[#ECEEE8]">
              <div className="flex flex-wrap items-baseline justify-between gap-2 mb-3">
                <div>
                  <h3 className="text-sm font-semibold text-[#17211B]">
                    Isolation Forest Anomaly Detection (Unsupervised)
                  </h3>
                  <p className="text-xs text-[#5A675F] mt-0.5">
                    Calibrated threshold: <span className="font-mono tabular-nums">{summary.isolation_forest.contamination_threshold.toFixed(3)}</span> ·
                    Test anomalies flagged:{' '}
                    <span className="font-mono tabular-nums">
                      {summary.isolation_forest.test_anomalies_detected}/{summary.isolation_forest.total_test_samples}
                    </span>{' '}
                    ({(summary.isolation_forest.anomaly_rate * 100).toFixed(1)}%)
                  </p>
                </div>
              </div>

              <div className="overflow-x-auto">
                <table className="w-full text-left border-collapse">
                  <thead>
                    <tr className="border-b border-[#ECEEE8] bg-[#FAFBFA] text-xs font-medium text-[#5A675F]">
                      <th className="py-2.5 px-4">Unit</th>
                      <th className="py-2.5 px-3">Timestamp</th>
                      <th className="py-2.5 px-3 text-right">Temp / RH / Moist / CO₂</th>
                      <th className="py-2.5 px-3 text-right">Anomaly Score</th>
                      <th className="py-2.5 px-4">Flagged Signal</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[#F0F2ED] text-xs">
                    {summary.isolation_forest.recent_anomalies.map((a) => (
                      <tr key={a.reading_id} className="hover:bg-[#FAFBF9]">
                        <td className="py-2.5 px-4 font-medium text-[#17211B] whitespace-nowrap">
                          {a.unit_code} · {a.grain_type}
                        </td>
                        <td className="py-2.5 px-3 font-mono tabular-nums text-[#5A675F] whitespace-nowrap">
                          {new Date(a.timestamp).toLocaleString('en-US', {
                            month: 'short',
                            day: 'numeric',
                            hour: '2-digit',
                            minute: '2-digit',
                            hour12: false,
                          })}
                        </td>
                        <td className="py-2.5 px-3 text-right font-mono tabular-nums text-[#17211B] whitespace-nowrap">
                          {a.temperature.toFixed(1)}°C / {a.humidity.toFixed(0)}% / {a.moisture.toFixed(1)}% /{' '}
                          {a.co2 !== null ? `${Math.round(a.co2)} ppm` : 'N/A'}
                        </td>
                        <td className="py-2.5 px-3 text-right font-mono tabular-nums font-semibold text-[#B91C1C]">
                          {a.anomaly_score.toFixed(4)}
                        </td>
                        <td className="py-2.5 px-4 text-[#414E46]">{a.reason}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          </>
        )}
      </section>
    </div>
  );
}
