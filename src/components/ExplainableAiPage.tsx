import { useEffect, useState } from 'react';
import { HelpCircle, Info } from 'lucide-react';
import {
  Bar,
  BarChart,
  CartesianGrid,
  Cell,
  ReferenceLine,
  ResponsiveContainer,
  Scatter,
  ScatterChart,
  Tooltip,
  XAxis,
  YAxis,
  ZAxis,
} from 'recharts';
import type {
  GlobalShapSummary,
  GrainType,
  IndividualShapExplanation,
  ModelKey,
  RiskCategory,
  SensorReading,
  UnitSummary,
} from '../types';
import { RiskIndicator } from './RiskText';

export interface CustomExplainInputs {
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
}

interface ExplainableAiPageProps {
  units: UnitSummary[];
  initialUnitId?: string;
  customInputs?: CustomExplainInputs | null;
  onClearCustomInputs: () => void;
}

function interpolateFeatureColor(norm: number): string {
  // Smooth botanical-teal (low feature value) -> amber (mid) -> crimson (high feature value)
  const clamped = Math.max(0, Math.min(1, norm));
  if (clamped < 0.5) {
    const t = clamped * 2;
    const r = Math.round(21 + t * (217 - 21));
    const g = Math.round(128 + t * (119 - 128));
    const b = Math.round(97 + t * (6 - 97));
    return `rgb(${r}, ${g}, ${b})`;
  }
  const t = (clamped - 0.5) * 2;
  const r = Math.round(217 + t * (185 - 217));
  const g = Math.round(119 + t * (28 - 119));
  const b = Math.round(6 + t * (28 - 6));
  return `rgb(${r}, ${g}, ${b})`;
}

export function ExplainableAiPage({
  units,
  initialUnitId,
  customInputs,
  onClearCustomInputs,
}: ExplainableAiPageProps) {
  const defaultUnit = initialUnitId || units.find((u) => u.predicted_risk === 'Critical')?.id || units[0]?.id || 'unit-w3';

  const [selectedUnitId, setSelectedUnitId] = useState<string>(defaultUnit);
  const [modelKey, setModelKey] = useState<ModelKey>(customInputs?.model_key ?? 'random_forest');
  const [targetClass, setTargetClass] = useState<RiskCategory>('Critical');

  const [individual, setIndividual] = useState<IndividualShapExplanation | null>(null);
  const [sourceReading, setSourceReading] = useState<SensorReading | null>(null);
  const [globalShap, setGlobalShap] = useState<GlobalShapSummary | null>(null);
  const [loadingLocal, setLoadingLocal] = useState<boolean>(true);
  const [loadingGlobal, setLoadingGlobal] = useState<boolean>(true);

  useEffect(() => {
    if (initialUnitId) setSelectedUnitId(initialUnitId);
  }, [initialUnitId]);

  useEffect(() => {
    if (customInputs?.model_key) setModelKey(customInputs.model_key);
  }, [customInputs]);

  useEffect(() => {
    let cancelled = false;
    setLoadingLocal(true);
    const body = customInputs
      ? { ...customInputs, model_key: modelKey, target_class: targetClass }
      : { unit_id: selectedUnitId, model_key: modelKey, target_class: targetClass };

    fetch('/api/xai/explain', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    })
      .then((r) => r.json())
      .then((data) => {
        if (!cancelled && data.explanation) {
          setIndividual(data.explanation);
          setSourceReading(data.source_reading ?? null);
        }
      })
      .finally(() => {
        if (!cancelled) setLoadingLocal(false);
      });

    return () => {
      cancelled = true;
    };
  }, [selectedUnitId, modelKey, targetClass, customInputs]);

  useEffect(() => {
    let cancelled = false;
    setLoadingGlobal(true);
    fetch(`/api/xai/global?model=${encodeURIComponent(modelKey)}&targetClass=${encodeURIComponent(targetClass)}`)
      .then((r) => r.json())
      .then((data) => {
        if (!cancelled && data.global_importance) {
          setGlobalShap(data);
        }
      })
      .finally(() => {
        if (!cancelled) setLoadingGlobal(false);
      });

    return () => {
      cancelled = true;
    };
  }, [modelKey, targetClass]);

  const waterfallData =
    individual?.contributions.map((c) => ({
      label: `${c.label.split(' (')[0]} (${c.display_value})`,
      shortName: c.label,
      shapPct: Number((c.shap_value * 100).toFixed(2)),
      shapRaw: c.shap_value,
      displayValue: c.display_value,
    })) ?? [];

  const featureLabelsOrdered = globalShap?.global_importance.map((g) => g.label.split(' (')[0]) ?? [];
  const totalFeatures = featureLabelsOrdered.length;

  // Map beeswarm y-coordinate with deterministic slight jitter so overlapping dots separate cleanly
  const beeswarmData =
    globalShap?.beeswarm_points.map((pt, idx) => {
      const jitter = (((idx * 37) % 11) - 5) * 0.045;
      return {
        x: Number((pt.shap_value * 100).toFixed(2)),
        y: totalFeatures - 1 - pt.feature_index + jitter,
        featureLabel: pt.label,
        rawValue: pt.raw_value,
        unitCode: pt.unit_code,
        color: interpolateFeatureColor(pt.normalized_feature_value),
      };
    }) ?? [];

  return (
    <div className="space-y-8">
      {/* Control Bar */}
      <section className="bg-white border border-[#E5E7E1] rounded-xl p-5">
        <div className="grid grid-cols-1 md:grid-cols-3 gap-4 items-end">
          <div>
            <label className="block text-xs font-medium text-[#5A675F] mb-1.5">
              Explained Instance (Storage Unit Latest Reading)
            </label>
            <div className="flex items-center gap-2">
              <select
                value={selectedUnitId}
                onChange={(e) => {
                  onClearCustomInputs();
                  setSelectedUnitId(e.target.value);
                }}
                className="w-full h-10 px-3 text-sm bg-[#FAFBFA] border border-[#D4DBD2] rounded-lg text-[#17211B]"
              >
                {units.map((u) => (
                  <option key={u.id} value={u.id}>
                    {u.code} ({u.grain_type}) — {u.predicted_risk}
                  </option>
                ))}
              </select>
            </div>
            {customInputs && (
              <div className="mt-1.5 flex items-center justify-between text-[11px] text-[#1B5E3A]">
                <span>Explaining custom scenario from ML Prediction page</span>
                <button onClick={onClearCustomInputs} className="underline cursor-pointer">
                  Switch to unit
                </button>
              </div>
            )}
          </div>

          <div>
            <label className="block text-xs font-medium text-[#5A675F] mb-1.5">Model Explained</label>
            <select
              value={modelKey}
              onChange={(e) => setModelKey(e.target.value as ModelKey)}
              className="w-full h-10 px-3 text-sm bg-[#FAFBFA] border border-[#D4DBD2] rounded-lg text-[#17211B]"
            >
              <option value="random_forest">Random Forest Classifier</option>
              <option value="gradient_boosting">Gradient Boosting Classifier</option>
              <option value="logistic_regression">Logistic Regression (Multinomial)</option>
            </select>
          </div>

          <div>
            <span className="block text-xs font-medium text-[#5A675F] mb-1.5">SHAP Target Risk Class</span>
            <div className="flex items-center gap-1 p-1 bg-[#F1F3EE] rounded-lg h-10">
              {(['Critical', 'Warning', 'Normal'] as RiskCategory[]).map((cls) => (
                <button
                  key={cls}
                  type="button"
                  onClick={() => setTargetClass(cls)}
                  className={`flex-1 h-8 text-xs font-medium rounded-md transition-colors cursor-pointer ${
                    targetClass === cls ? 'bg-white text-[#17211B] shadow-xs' : 'text-[#5A675F]'
                  }`}
                >
                  {cls}
                </button>
              ))}
            </div>
          </div>
        </div>
      </section>

      {/* Required Section: "Why was this risk detected?" */}
      <section className="bg-white border border-[#E5E7E1] rounded-xl p-6 space-y-4">
        <div className="flex flex-wrap items-start justify-between gap-4 pb-4 border-b border-[#ECEEE8]">
          <div className="flex items-start gap-2.5">
            <HelpCircle className="w-5 h-5 text-[#1B5E3A] mt-0.5 shrink-0" />
            <div>
              <h2 className="text-lg font-semibold text-[#17211B]">Why was this risk detected?</h2>
              <p className="text-xs text-[#5A675F] mt-0.5">
                Plain-language interpretation derived directly from exact Shapley feature attributions
              </p>
            </div>
          </div>

          {individual && (
            <div className="flex items-center gap-3 text-xs">
              <span className="text-[#5A675F]">Predicted Risk:</span>
              <RiskIndicator
                risk={individual.predicted_risk}
                confidence={individual.probabilities[individual.predicted_risk]}
              />
            </div>
          )}
        </div>

        {loadingLocal || !individual ? (
          <div className="h-28 bg-[#F6F8F5] rounded-lg animate-pulse" />
        ) : (
          <>
            <p className="text-sm text-[#1F2D24] leading-relaxed">{individual.plain_language_summary}</p>

            {/* Mathematical Shapley Accounting Strip */}
            <div className="grid grid-cols-2 md:grid-cols-4 gap-4 pt-3 border-t border-[#ECEEE8] text-xs">
              <div>
                <span className="text-[#5A675F] block">Expected Baseline E[f(X)]</span>
                <span className="font-mono tabular-nums text-sm font-semibold text-[#17211B]">
                  {(individual.base_value * 100).toFixed(2)}%
                </span>
              </div>
              <div>
                <span className="text-[#5A675F] block">Predicted P({individual.target_class})</span>
                <span className="font-mono tabular-nums text-sm font-semibold text-[#17211B]">
                  {(individual.predicted_value * 100).toFixed(2)}%
                </span>
              </div>
              <div>
                <span className="text-[#5A675F] block">SHAP Efficiency Error</span>
                <span className="font-mono tabular-nums text-sm font-semibold text-[#15803D]">
                  {individual.reconstruction_error.toFixed(6)}
                </span>
              </div>
              <div>
                <span className="text-[#5A675F] block">Reading Provenance</span>
                <span className="text-sm font-medium text-[#17211B]">
                  {customInputs
                    ? 'Custom Scenario'
                    : sourceReading?.is_simulated
                      ? `${sourceReading.unit_code} · Simulated`
                      : `${sourceReading?.unit_code ?? 'Unit'} · Operator`}
                </span>
              </div>
            </div>

            {/* Mandatory Epistemic Boundary Note */}
            <div className="flex items-start gap-2.5 p-3.5 bg-[#F7F9F5] border border-[#E2E8DF] rounded-lg text-xs text-[#3F4D44] leading-relaxed">
              <Info className="w-4 h-4 text-[#1B5E3A] shrink-0 mt-0.5" />
              <div>
                <strong className="text-[#17211B]">Interpretability Scope:</strong> SHAP explains the{' '}
                <em>machine learning model’s mathematical feature attributions</em>—not the physical or biological cause
                of grain deterioration. Elevated predicted risk indicates environmental conditions correlated with
                spoilage risk in the dataset, not confirmed grain damage. ({individual.method_note})
              </div>
            </div>
          </>
        )}
      </section>

      {/* Individual Prediction SHAP Contributions */}
      <section className="bg-white border border-[#E5E7E1] rounded-xl p-6">
        <div className="flex flex-wrap items-baseline justify-between gap-2 mb-5">
          <div>
            <h2 className="text-base font-semibold text-[#17211B]">
              Individual Prediction Explanation (Positive &amp; Negative SHAP Contributions)
            </h2>
            <p className="text-xs text-[#5A675F] mt-0.5">
              Contribution of each input feature in percentage points (pp) to P({targetClass}) relative to training baseline
            </p>
          </div>
          <div className="flex items-center gap-4 text-xs text-[#5A675F]">
            <span className="inline-flex items-center gap-1.5">
              <span className="w-3 h-2.5 rounded-xs bg-[#C2410C] inline-block" />
              Pushes P({targetClass}) higher
            </span>
            <span className="inline-flex items-center gap-1.5">
              <span className="w-3 h-2.5 rounded-xs bg-[#1B5E3A] inline-block" />
              Pushes P({targetClass}) lower
            </span>
          </div>
        </div>

        {loadingLocal || !individual ? (
          <div className="h-80 bg-[#F6F8F5] rounded-lg animate-pulse" />
        ) : (
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
            <div className="lg:col-span-8 h-80">
              <ResponsiveContainer width="100%" height="100%">
                <BarChart
                  data={waterfallData}
                  layout="vertical"
                  margin={{ top: 4, right: 24, left: 20, bottom: 4 }}
                >
                  <CartesianGrid strokeDasharray="3 3" horizontal={false} stroke="#ECEEE8" />
                  <XAxis
                    type="number"
                    tick={{ fontSize: 11, fill: '#5A675F', fontFamily: 'IBM Plex Mono' }}
                    unit=" pp"
                  />
                  <YAxis
                    type="category"
                    dataKey="label"
                    width={190}
                    tick={{ fontSize: 11, fill: '#17211B' }}
                  />
                  <Tooltip
                    formatter={(val: unknown) => {
                      const num = Number(val);
                      return [`${num >= 0 ? '+' : ''}${num.toFixed(2)} percentage points`, 'SHAP Value'];
                    }}
                    contentStyle={{
                      backgroundColor: '#FFFFFF',
                      borderColor: '#D6DDD4',
                      borderRadius: '8px',
                      fontSize: '12px',
                      fontFamily: 'IBM Plex Mono',
                    }}
                  />
                  <ReferenceLine x={0} stroke="#475569" strokeWidth={1.2} />
                  <Bar dataKey="shapPct" radius={[3, 3, 3, 3]} barSize={18}>
                    {waterfallData.map((entry, idx) => (
                      <Cell key={idx} fill={entry.shapPct >= 0 ? '#C2410C' : '#1B5E3A'} />
                    ))}
                  </Bar>
                </BarChart>
              </ResponsiveContainer>
            </div>

            <div className="lg:col-span-4 lg:border-l lg:border-[#ECEEE8] lg:pl-6 space-y-2.5">
              <h3 className="text-xs font-semibold text-[#17211B] pb-1 border-b border-[#ECEEE8]">
                Ranked Factor Breakdown
              </h3>
              {individual.contributions.slice(0, 7).map((c) => (
                <div key={c.feature} className="flex items-center justify-between text-xs py-1 border-b border-[#F4F6F2]">
                  <div>
                    <p className="font-medium text-[#17211B]">{c.label.split(' (')[0]}</p>
                    <p className="text-[11px] font-mono tabular-nums text-[#5A675F]">{c.display_value}</p>
                  </div>
                  <span
                    className={`font-mono tabular-nums font-semibold ${
                      c.shap_value > 0.005
                        ? 'text-[#C2410C]'
                        : c.shap_value < -0.005
                          ? 'text-[#15803D]'
                          : 'text-[#6B7870]'
                    }`}
                  >
                    {c.shap_value >= 0 ? '+' : ''}
                    {(c.shap_value * 100).toFixed(2)} pp
                  </span>
                </div>
              ))}
            </div>
          </div>
        )}
      </section>

      {/* Global SHAP Importance + SHAP Summary Beeswarm Plot */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6 items-stretch">
        <section className="bg-white border border-[#E5E7E1] rounded-xl p-6 flex flex-col">
          <h2 className="text-base font-semibold text-[#17211B]">
            Global Feature Importance (Mean |SHAP|)
          </h2>
          <p className="text-xs text-[#5A675F] mt-0.5 mb-5">
            Average absolute impact on P({targetClass}) across {globalShap?.sample_count ?? 0} held-out test instances
          </p>

          {loadingGlobal || !globalShap ? (
            <div className="h-72 bg-[#F6F8F5] rounded-lg animate-pulse" />
          ) : (
            <div className="h-72 w-full mt-auto">
              <ResponsiveContainer width="100%" height="100%">
                <BarChart
                  data={globalShap.global_importance.map((g) => ({
                    name: g.label.split(' (')[0],
                    importance: Number((g.mean_abs_shap * 100).toFixed(2)),
                  }))}
                  layout="vertical"
                  margin={{ top: 4, right: 20, left: 10, bottom: 4 }}
                >
                  <CartesianGrid strokeDasharray="3 3" horizontal={false} stroke="#ECEEE8" />
                  <XAxis
                    type="number"
                    tick={{ fontSize: 11, fill: '#5A675F', fontFamily: 'IBM Plex Mono' }}
                    unit=" pp"
                  />
                  <YAxis
                    type="category"
                    dataKey="name"
                    width={145}
                    tick={{ fontSize: 11, fill: '#17211B' }}
                  />
                  <Tooltip
                    formatter={(v: unknown) => [`${Number(v).toFixed(2)} pp`, 'Mean |SHAP|']}
                    contentStyle={{
                      backgroundColor: '#FFFFFF',
                      borderColor: '#D6DDD4',
                      borderRadius: '8px',
                      fontSize: '12px',
                      fontFamily: 'IBM Plex Mono',
                    }}
                  />
                  <Bar dataKey="importance" fill="#1B5E3A" radius={[0, 4, 4, 0]} barSize={16} />
                </BarChart>
              </ResponsiveContainer>
            </div>
          )}
        </section>

        <section className="bg-white border border-[#E5E7E1] rounded-xl p-6 flex flex-col">
          <div className="flex flex-wrap items-baseline justify-between gap-2 mb-4">
            <div>
              <h2 className="text-base font-semibold text-[#17211B]">
                SHAP Summary Plot (Beeswarm Distribution)
              </h2>
              <p className="text-xs text-[#5A675F] mt-0.5">
                Each point represents one held-out reading colored by feature value
              </p>
            </div>
            <div className="flex items-center gap-2 text-[11px] text-[#5A675F]">
              <span>Low value</span>
              <span
                className="w-16 h-2 rounded-full inline-block"
                style={{ background: 'linear-gradient(90deg, #158061 0%, #D97706 50%, #B91C1C 100%)' }}
              />
              <span>High value</span>
            </div>
          </div>

          {loadingGlobal || !globalShap ? (
            <div className="h-72 bg-[#F6F8F5] rounded-lg animate-pulse" />
          ) : (
            <div className="h-72 w-full mt-auto">
              <ResponsiveContainer width="100%" height="100%">
                <ScatterChart margin={{ top: 8, right: 16, left: 10, bottom: 8 }}>
                  <CartesianGrid strokeDasharray="3 3" stroke="#ECEEE8" />
                  <XAxis
                    type="number"
                    dataKey="x"
                    name="SHAP Value"
                    unit=" pp"
                    tick={{ fontSize: 11, fill: '#5A675F', fontFamily: 'IBM Plex Mono' }}
                  />
                  <YAxis
                    type="number"
                    dataKey="y"
                    domain={[-0.6, Math.max(1, totalFeatures - 0.4)]}
                    ticks={Array.from({ length: totalFeatures }, (_, i) => i)}
                    tickFormatter={(val: number) => featureLabelsOrdered[totalFeatures - 1 - val] ?? ''}
                    width={135}
                    tick={{ fontSize: 11, fill: '#17211B' }}
                  />
                  <ZAxis range={[28, 28]} />
                  <ReferenceLine x={0} stroke="#475569" strokeDasharray="3 3" />
                  <Tooltip
                    cursor={{ strokeDasharray: '3 3' }}
                    content={({ active, payload }) => {
                      if (!active || !payload?.length) return null;
                      const pt = payload[0].payload as (typeof beeswarmData)[number];
                      return (
                        <div className="bg-white border border-[#D6DDD4] rounded-lg p-2.5 text-xs shadow-sm">
                          <p className="font-semibold text-[#17211B]">{pt.featureLabel}</p>
                          <p className="font-mono tabular-nums text-[#414E46] mt-0.5">
                            Unit: {pt.unitCode} · Raw Value: {pt.rawValue}
                          </p>
                          <p className="font-mono tabular-nums text-[#17211B]">
                            SHAP: {pt.x >= 0 ? '+' : ''}
                            {pt.x} pp
                          </p>
                        </div>
                      );
                    }}
                  />
                  <Scatter data={beeswarmData}>
                    {beeswarmData.map((pt, idx) => (
                      <Cell key={idx} fill={pt.color} fillOpacity={0.82} />
                    ))}
                  </Scatter>
                </ScatterChart>
              </ResponsiveContainer>
            </div>
          )}
        </section>
      </div>
    </div>
  );
}
