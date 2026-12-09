import { useState } from 'react';
import {
  ArrowRight,
  Bell,
  Check,
  RefreshCw,
  Send,
  X,
} from 'lucide-react';
import {
  Bar,
  BarChart,
  CartesianGrid,
  Cell,
  Legend,
  Line,
  LineChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import type { OverviewResponse } from '../types';
import { RiskIndicator } from './RiskText';

interface OverviewPageProps {
  data: OverviewResponse | null;
  loading: boolean;
  onRefresh: () => void;
  onAcknowledgeAlert: (alertId: number) => Promise<void>;
  onNavigate: (page: 'monitoring' | 'prediction' | 'explainability' | 'assistant', unitId?: string) => void;
}

const RISK_BAR_COLORS: Record<string, string> = {
  Normal: '#15803D',
  Warning: '#D97706',
  Critical: '#DC2626',
};

function formatTimestamp(iso: string | null): string {
  if (!iso) return 'No readings';
  const d = new Date(iso);
  return d.toLocaleString('en-US', {
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  });
}

export function OverviewPage({
  data,
  loading,
  onRefresh,
  onAcknowledgeAlert,
  onNavigate,
}: OverviewPageProps) {
  const [telegramModal, setTelegramModal] = useState<{
    loading: boolean;
    payload?: string;
    statusText?: string;
    dispatched?: boolean;
  } | null>(null);
  const [ackBusyId, setAckBusyId] = useState<number | null>(null);

  async function handleTelegramDispatch(alertId: number) {
    setTelegramModal({ loading: true });
    try {
      const res = await fetch('/api/alerts/telegram-notify', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ alert_id: alertId }),
      });
      const json = await res.json();
      setTelegramModal({
        loading: false,
        payload: json.formatted_payload,
        statusText: json.message || json.error || 'Prepared alert message.',
        dispatched: Boolean(json.dispatched),
      });
    } catch {
      setTelegramModal({
        loading: false,
        statusText: 'Unable to reach notification service.',
      });
    }
  }

  async function handleAck(id: number) {
    setAckBusyId(id);
    try {
      await onAcknowledgeAlert(id);
    } finally {
      setAckBusyId(null);
    }
  }

  if (loading && !data) {
    return (
      <div className="space-y-6">
        <div className="grid grid-cols-2 lg:grid-cols-6 gap-4">
          {Array.from({ length: 6 }).map((_, i) => (
            <div key={i} className="h-24 bg-white border border-[#E5E7E1] rounded-xl animate-pulse" />
          ))}
        </div>
        <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
          <div className="lg:col-span-2 h-80 bg-white border border-[#E5E7E1] rounded-xl animate-pulse" />
          <div className="h-80 bg-white border border-[#E5E7E1] rounded-xl animate-pulse" />
        </div>
      </div>
    );
  }

  if (!data) {
    return (
      <div className="bg-white border border-[#E5E7E1] rounded-xl p-10 text-center">
        <p className="text-base font-medium text-[#17211B]">Unable to load warehouse overview.</p>
        <p className="text-sm text-[#5A675F] mt-1">Verify the server connection and try reloading.</p>
        <button
          onClick={onRefresh}
          className="mt-4 inline-flex items-center gap-2 px-4 py-2 text-sm font-medium text-white bg-[#1B5E3A] rounded-lg hover:bg-[#14482C] transition-colors"
        >
          <RefreshCw className="w-4 h-4" />
          Retry
        </button>
      </div>
    );
  }

  const { totals, units, recent_alerts, trend_series, risk_distribution } = data;
  const utilizationPct =
    totals.total_capacity_tonnes > 0
      ? ((totals.total_quantity_tonnes / totals.total_capacity_tonnes) * 100).toFixed(1)
      : '0';

  return (
    <div className="space-y-8">
      {/* Data provenance & academic risk distinction strip */}
      <div className="flex flex-wrap items-center justify-between gap-4 pb-4 border-b border-[#E5E7E1] text-xs text-[#526057]">
        <div className="flex flex-wrap items-center gap-2">
          <span className="font-medium text-[#17211B]">Dataset Composition:</span>
          <span className="font-mono tabular-nums">{totals.simulated_readings} simulated baseline readings</span>
          <span aria-hidden="true">·</span>
          <span className="font-mono tabular-nums">{totals.user_readings} operator-supplied readings</span>
          <span aria-hidden="true">·</span>
          <span>Risk labels indicate environmental storage-condition risk, not confirmed physical spoilage</span>
        </div>
        <button
          onClick={onRefresh}
          className="inline-flex items-center gap-1.5 text-xs font-medium text-[#1B5E3A] hover:text-[#132A1E] transition-colors whitespace-nowrap shrink-0 cursor-pointer"
        >
          <RefreshCw className="w-3.5 h-3.5" />
          Refresh Overview
        </button>
      </div>

      {/* KPI Strip — 6 primary metrics in single-elevation unified container */}
      <section aria-label="Storage Fleet Summary" className="bg-white border border-[#E5E7E1] rounded-xl overflow-hidden">
        <div className="grid grid-cols-2 md:grid-cols-3 xl:grid-cols-6 divide-y md:divide-y-0 md:divide-x divide-[#ECEEE8]">
          <div className="p-5">
            <p className="text-xs font-medium text-[#5A675F]">Monitored Units</p>
            <p className="mt-2 text-2xl font-semibold font-mono tabular-nums text-[#17211B]">
              {totals.total_units}
            </p>
            <p className="mt-1 text-xs text-[#6B7870]">Wheat &amp; Rice facilities</p>
          </div>

          <div className="p-5">
            <p className="text-xs font-medium text-[#5A675F]">Total Grain Quantity</p>
            <p className="mt-2 text-2xl font-semibold font-mono tabular-nums text-[#17211B]">
              {totals.total_quantity_tonnes.toLocaleString()} <span className="text-sm font-normal text-[#5A675F]">t</span>
            </p>
            <p className="mt-1 text-xs text-[#6B7870] font-mono tabular-nums">
              {utilizationPct}% of {totals.total_capacity_tonnes.toLocaleString()} t cap.
            </p>
          </div>

          <div className="p-5">
            <p className="text-xs font-medium text-[#5A675F]">Normal Units</p>
            <p className="mt-2 text-2xl font-semibold font-mono tabular-nums text-[#15803D]">
              {totals.normal_units}
            </p>
            <p className="mt-1 text-xs text-[#6B7870]">Within safe thresholds</p>
          </div>

          <div className="p-5">
            <p className="text-xs font-medium text-[#5A675F]">Warning Units</p>
            <p className="mt-2 text-2xl font-semibold font-mono tabular-nums text-[#B45309]">
              {totals.warning_units}
            </p>
            <p className="mt-1 text-xs text-[#6B7870]">Preventive aeration advised</p>
          </div>

          <div className="p-5">
            <p className="text-xs font-medium text-[#5A675F]">Critical Units</p>
            <p className="mt-2 text-2xl font-semibold font-mono tabular-nums text-[#B91C1C]">
              {totals.critical_units}
            </p>
            <p className="mt-1 text-xs text-[#6B7870]">Immediate inspection due</p>
          </div>

          <div className="p-5">
            <p className="text-xs font-medium text-[#5A675F]">Latest Reading</p>
            <p className="mt-2 text-base font-semibold font-mono tabular-nums text-[#17211B] leading-snug">
              {formatTimestamp(totals.latest_timestamp)}
            </p>
            <p className="mt-1 text-xs text-[#6B7870] font-mono tabular-nums">
              {totals.total_readings} total logs
            </p>
          </div>
        </div>
      </section>

      {/* Primary Charts Row: Environmental Trends (2/3) + Risk Distribution (1/3) */}
      <div className="grid grid-cols-1 lg:grid-cols-3 gap-6 items-stretch">
        <section className="lg:col-span-2 bg-white border border-[#E5E7E1] rounded-xl p-6 flex flex-col">
          <div className="flex flex-wrap items-baseline justify-between gap-2 mb-5">
            <div>
              <h2 className="text-lg font-semibold text-[#17211B]">
                Temperature &amp; Relative Humidity Trends
              </h2>
              <p className="text-xs text-[#5A675F] mt-0.5">
                Daily fleet averages across monitored wheat and rice units (includes simulated baseline)
              </p>
            </div>
            <button
              onClick={() => onNavigate('monitoring')}
              className="text-xs font-medium text-[#1B5E3A] hover:underline inline-flex items-center gap-1 cursor-pointer whitespace-nowrap"
            >
              Open full telemetry
              <ArrowRight className="w-3.5 h-3.5" />
            </button>
          </div>

          <div className="h-72 w-full mt-auto">
            <ResponsiveContainer width="100%" height="100%">
              <LineChart data={trend_series} margin={{ top: 8, right: 16, left: 0, bottom: 4 }}>
                <CartesianGrid strokeDasharray="3 3" stroke="#ECEEE8" />
                <XAxis
                  dataKey="date"
                  tick={{ fontSize: 11, fill: '#5A675F', fontFamily: 'IBM Plex Mono' }}
                  tickFormatter={(v: string) => v.slice(5)}
                />
                <YAxis
                  yAxisId="temp"
                  domain={['auto', 'auto']}
                  tick={{ fontSize: 11, fill: '#5A675F', fontFamily: 'IBM Plex Mono' }}
                  unit="°C"
                />
                <YAxis
                  yAxisId="hum"
                  orientation="right"
                  domain={[40, 95]}
                  tick={{ fontSize: 11, fill: '#5A675F', fontFamily: 'IBM Plex Mono' }}
                  unit="%"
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
                  yAxisId="temp"
                  type="monotone"
                  dataKey="avg_temperature"
                  name="Avg Temp (°C)"
                  stroke="#1B5E3A"
                  strokeWidth={2.2}
                  dot={{ r: 2.5 }}
                />
                <Line
                  yAxisId="temp"
                  type="monotone"
                  dataKey="max_temperature"
                  name="Peak Temp (°C)"
                  stroke="#B91C1C"
                  strokeWidth={1.6}
                  strokeDasharray="4 3"
                  dot={false}
                />
                <Line
                  yAxisId="hum"
                  type="monotone"
                  dataKey="avg_humidity"
                  name="Avg Humidity (%)"
                  stroke="#B45309"
                  strokeWidth={2}
                  dot={{ r: 2.5 }}
                />
              </LineChart>
            </ResponsiveContainer>
          </div>
        </section>

        <section className="bg-white border border-[#E5E7E1] rounded-xl p-6 flex flex-col">
          <h2 className="text-lg font-semibold text-[#17211B]">Overall Storage Risk Distribution</h2>
          <p className="text-xs text-[#5A675F] mt-0.5 mb-5">
            Share of historical readings by condition risk category
          </p>

          <div className="h-48 w-full">
            <ResponsiveContainer width="100%" height="100%">
              <BarChart
                data={risk_distribution}
                layout="vertical"
                margin={{ top: 4, right: 20, left: 8, bottom: 4 }}
              >
                <CartesianGrid strokeDasharray="3 3" horizontal={false} stroke="#ECEEE8" />
                <XAxis
                  type="number"
                  tick={{ fontSize: 11, fill: '#5A675F', fontFamily: 'IBM Plex Mono' }}
                />
                <YAxis
                  type="category"
                  dataKey="category"
                  width={62}
                  tick={{ fontSize: 12, fill: '#17211B', fontWeight: 500 }}
                />
                <Tooltip
                  formatter={(value: unknown) => [`${value} readings`, 'Count']}
                  contentStyle={{
                    backgroundColor: '#FFFFFF',
                    borderColor: '#D6DDD4',
                    borderRadius: '8px',
                    fontSize: '12px',
                    fontFamily: 'IBM Plex Mono',
                  }}
                />
                <Bar dataKey="count" radius={[0, 4, 4, 0]} barSize={22}>
                  {risk_distribution.map((entry) => (
                    <Cell key={entry.category} fill={RISK_BAR_COLORS[entry.category]} />
                  ))}
                </Bar>
              </BarChart>
            </ResponsiveContainer>
          </div>

          <div className="mt-4 pt-4 border-t border-[#ECEEE8] space-y-2.5 text-sm">
            {risk_distribution.map((item) => (
              <div key={item.category} className="flex items-center justify-between">
                <RiskIndicator risk={item.category} compact />
                <span className="font-mono tabular-nums text-xs text-[#414E46]">
                  {item.count} logs · {item.percentage}%
                </span>
              </div>
            ))}
          </div>
        </section>
      </div>

      {/* Monitored Storage Units Status Table */}
      <section className="bg-white border border-[#E5E7E1] rounded-xl overflow-hidden">
        <div className="px-6 py-5 border-b border-[#ECEEE8] flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="text-lg font-semibold text-[#17211B]">Monitored Storage Units</h2>
            <p className="text-xs text-[#5A675F] mt-0.5">
              Live Random Forest risk classification and Isolation Forest screening on each unit’s latest reading
            </p>
          </div>
          <button
            onClick={() => onNavigate('prediction')}
            className="text-xs font-medium text-[#1B5E3A] hover:underline inline-flex items-center gap-1 cursor-pointer whitespace-nowrap"
          >
            Inspect ML Models
            <ArrowRight className="w-3.5 h-3.5" />
          </button>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse">
            <thead>
              <tr className="border-b border-[#ECEEE8] bg-[#FAFBFA] text-xs font-medium text-[#5A675F]">
                <th className="py-3 px-5">Storage Unit</th>
                <th className="py-3 px-4">Grain</th>
                <th className="py-3 px-4 text-right">Quantity</th>
                <th className="py-3 px-4 text-right">Temp</th>
                <th className="py-3 px-4 text-right">Humidity</th>
                <th className="py-3 px-4 text-right">Moisture</th>
                <th className="py-3 px-4 text-right">CO₂</th>
                <th className="py-3 px-4">Predicted Risk</th>
                <th className="py-3 px-5 text-right">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[#F0F2ED] text-sm">
              {units.map((u) => {
                const r = u.latest_reading;
                const conf = u.risk_probabilities[u.predicted_risk];
                return (
                  <tr key={u.id} className="hover:bg-[#F8FAF7] transition-colors">
                    <td className="py-3.5 px-5">
                      <div className="font-medium text-[#17211B]">{u.code}</div>
                      <div className="text-xs text-[#5A675F] truncate max-w-[230px]">
                        {u.name} · {r?.is_simulated ? 'Simulated' : 'Operator data'}
                      </div>
                    </td>
                    <td className="py-3.5 px-4 text-xs text-[#344038] font-medium">{u.grain_type}</td>
                    <td className="py-3.5 px-4 text-right font-mono tabular-nums text-xs text-[#344038]">
                      {u.current_quantity_tonnes} t
                    </td>
                    <td className="py-3.5 px-4 text-right font-mono tabular-nums text-xs text-[#17211B]">
                      {r ? `${r.temperature.toFixed(1)}°C` : '—'}
                    </td>
                    <td className="py-3.5 px-4 text-right font-mono tabular-nums text-xs text-[#17211B]">
                      {r ? `${r.humidity.toFixed(1)}%` : '—'}
                    </td>
                    <td className="py-3.5 px-4 text-right font-mono tabular-nums text-xs text-[#17211B]">
                      {r ? `${r.moisture.toFixed(2)}%` : '—'}
                    </td>
                    <td className="py-3.5 px-4 text-right font-mono tabular-nums text-xs text-[#17211B]">
                      {r && r.co2 !== null ? `${Math.round(r.co2)} ppm` : 'N/A'}
                    </td>
                    <td className="py-3.5 px-4">
                      <div className="flex flex-col gap-0.5">
                        <RiskIndicator risk={u.predicted_risk} confidence={conf} compact />
                        {u.is_anomaly && (
                          <span className="text-[11px] font-medium text-[#9A3412]">
                            Anomaly flagged ({u.anomaly_score.toFixed(2)})
                          </span>
                        )}
                      </div>
                    </td>
                    <td className="py-3.5 px-5 text-right">
                      <div className="inline-flex items-center gap-3 text-xs font-medium">
                        <button
                          onClick={() => onNavigate('explainability', u.id)}
                          className="text-[#1B5E3A] hover:underline cursor-pointer whitespace-nowrap"
                        >
                          Explain SHAP
                        </button>
                        <button
                          onClick={() => onNavigate('assistant', u.id)}
                          className="text-[#344038] hover:text-[#17211B] hover:underline cursor-pointer whitespace-nowrap"
                        >
                          Ask AI
                        </button>
                      </div>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </section>

      {/* Recent Alerts & Telegram Bot Notification Panel */}
      <section className="bg-white border border-[#E5E7E1] rounded-xl overflow-hidden">
        <div className="px-6 py-5 border-b border-[#ECEEE8] flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2.5">
            <Bell className="w-4 h-4 text-[#1B5E3A]" />
            <div>
              <h2 className="text-lg font-semibold text-[#17211B]">Recent Storage-Condition Alerts</h2>
              <p className="text-xs text-[#5A675F]">
                Automated risk notifications · Telegram Bot API:{' '}
                {data.telegram_configured ? 'Configured on server' : 'Preview mode (server env optional)'}
              </p>
            </div>
          </div>
        </div>

        {recent_alerts.length === 0 ? (
          <div className="p-8 text-center text-sm text-[#5A675F]">
            No warning or critical alerts recorded yet.
          </div>
        ) : (
          <div className="divide-y divide-[#F0F2ED]">
            {recent_alerts.map((alert) => (
              <div
                key={alert.id}
                className="px-6 py-4 flex flex-col md:flex-row md:items-center justify-between gap-4 hover:bg-[#FAFBF9] transition-colors"
              >
                <div className="space-y-1 max-w-3xl">
                  <div className="flex flex-wrap items-center gap-2 text-xs text-[#5A675F]">
                    <RiskIndicator risk={alert.severity} compact />
                    <span aria-hidden="true">·</span>
                    <span className="font-medium text-[#17211B]">{alert.unit_code}</span>
                    <span aria-hidden="true">·</span>
                    <span>{alert.grain_type}</span>
                    <span aria-hidden="true">·</span>
                    <span className="font-mono tabular-nums">{formatTimestamp(alert.created_at)}</span>
                    {alert.is_simulated && (
                      <>
                        <span aria-hidden="true">·</span>
                        <span>Simulated baseline</span>
                      </>
                    )}
                  </div>
                  <p className="text-sm font-medium text-[#17211B]">{alert.title}</p>
                  <p className="text-xs text-[#526057] leading-relaxed">{alert.message}</p>
                </div>

                <div className="flex items-center gap-2 shrink-0">
                  <button
                    onClick={() => handleTelegramDispatch(alert.id)}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-[#1B5E3A] border border-[#D4DFD7] rounded-lg hover:bg-[#F0F5F1] transition-colors whitespace-nowrap cursor-pointer"
                  >
                    <Send className="w-3.5 h-3.5" />
                    Telegram Alert
                  </button>
                  {alert.acknowledged ? (
                    <span className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs text-[#5A675F] whitespace-nowrap">
                      <Check className="w-3.5 h-3.5 text-[#15803D]" />
                      Acknowledged
                    </span>
                  ) : (
                    <button
                      onClick={() => handleAck(alert.id)}
                      disabled={ackBusyId === alert.id}
                      className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-[#17211B] bg-[#F2F4F0] hover:bg-[#E5EAE3] rounded-lg transition-colors whitespace-nowrap cursor-pointer disabled:opacity-50"
                    >
                      Acknowledge
                    </button>
                  )}
                </div>
              </div>
            ))}
          </div>
        )}
      </section>

      {/* Telegram Notification Preview / Status Modal */}
      {telegramModal && (
        <div
          className="fixed inset-0 z-50 bg-black/40 flex items-center justify-center p-4"
          role="dialog"
          aria-modal="true"
          aria-label="Telegram Alert Notification"
        >
          <div className="bg-white border border-[#E5E7E1] rounded-xl max-w-lg w-full p-6 shadow-lg">
            <div className="flex items-center justify-between pb-3 border-b border-[#ECEEE8]">
              <h3 className="text-base font-semibold text-[#17211B]">Telegram Bot Alert Notification</h3>
              <button
                onClick={() => setTelegramModal(null)}
                className="p-1 text-[#5A675F] hover:text-[#17211B] cursor-pointer"
                aria-label="Close dialog"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            {telegramModal.loading ? (
              <p className="py-8 text-sm text-[#5A675F] text-center">Preparing Telegram alert payload...</p>
            ) : (
              <div className="mt-4 space-y-4">
                <p className="text-xs text-[#414E46] leading-relaxed">{telegramModal.statusText}</p>
                {telegramModal.payload && (
                  <pre className="p-4 bg-[#F6F8F5] border border-[#E5E7E1] rounded-lg text-xs font-mono text-[#17211B] whitespace-pre-wrap leading-relaxed">
                    {telegramModal.payload}
                  </pre>
                )}
                <div className="flex justify-end">
                  <button
                    onClick={() => setTelegramModal(null)}
                    className="px-4 py-2 text-xs font-medium text-white bg-[#1B5E3A] rounded-lg hover:bg-[#14482C] transition-colors cursor-pointer"
                  >
                    Close
                  </button>
                </div>
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
