import { useEffect, useState, type FormEvent } from 'react';
import { Download, PlusCircle, Upload } from 'lucide-react';
import {
  CartesianGrid,
  Legend,
  Line,
  LineChart,
  ReferenceLine,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import type { GrainType, SensorReading, StorageUnit } from '../types';
import { RiskIndicator } from './RiskText';

interface MonitoringPageProps {
  units: StorageUnit[];
  initialUnitId?: string;
  onDataMutated: () => void;
}

const SAMPLE_CSV = `timestamp,temperature,humidity,moisture,co2,storage_days
2026-12-08T06:00:00Z,24.2,63.5,12.9,610,45
2026-12-08T12:00:00Z,26.8,68.2,13.4,780,45
2026-12-08T18:00:00Z,29.4,74.1,14.1,1050,46
2026-12-09T00:00:00Z,31.6,78.5,14.8,1380,46`;

export function MonitoringPage({ units, initialUnitId, onDataMutated }: MonitoringPageProps) {
  const [selectedUnitId, setSelectedUnitId] = useState<string>(initialUnitId || units[0]?.id || 'all');
  const [grainFilter, setGrainFilter] = useState<'All' | GrainType>('All');
  const [startDate, setStartDate] = useState<string>('');
  const [endDate, setEndDate] = useState<string>('');

  const [readings, setReadings] = useState<SensorReading[]>([]);
  const [loading, setLoading] = useState<boolean>(true);
  const [entryMode, setEntryMode] = useState<'manual' | 'csv'>('manual');

  // Manual entry form state
  const [formUnitId, setFormUnitId] = useState<string>(initialUnitId || units[0]?.id || '');
  const [temperature, setTemperature] = useState<string>('25.4');
  const [humidity, setHumidity] = useState<string>('66.0');
  const [moisture, setMoisture] = useState<string>('13.4');
  const [co2, setCo2] = useState<string>('740');
  const [co2Unavailable, setCo2Unavailable] = useState<boolean>(false);
  const [storageDays, setStorageDays] = useState<string>('52');
  const [submitFeedback, setSubmitFeedback] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);
  const [submitting, setSubmitting] = useState<boolean>(false);

  // CSV upload state
  const [csvText, setCsvText] = useState<string>('');
  const [csvFilename, setCsvFilename] = useState<string>('operator_readings.csv');

  useEffect(() => {
    if (initialUnitId) {
      setSelectedUnitId(initialUnitId);
      setFormUnitId(initialUnitId);
    } else if (units.length > 0 && !formUnitId) {
      setFormUnitId(units[0].id);
    }
  }, [initialUnitId, units, formUnitId]);

  async function fetchReadings() {
    setLoading(true);
    try {
      const qs = new URLSearchParams();
      if (selectedUnitId && selectedUnitId !== 'all') qs.set('unitId', selectedUnitId);
      if (grainFilter !== 'All') qs.set('grainType', grainFilter);
      if (startDate) qs.set('startDate', startDate);
      if (endDate) qs.set('endDate', endDate);

      const res = await fetch(`/api/readings?${qs.toString()}`);
      const json = await res.json();
      setReadings(json.readings ?? []);
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    fetchReadings();
  }, [selectedUnitId, grainFilter, startDate, endDate]);

  async function handleManualSubmit(e: FormEvent) {
    e.preventDefault();
    setSubmitting(true);
    setSubmitFeedback(null);
    try {
      const res = await fetch('/api/readings', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          unit_id: formUnitId || units[0]?.id,
          temperature: Number(temperature),
          humidity: Number(humidity),
          moisture: Number(moisture),
          co2: co2Unavailable || co2.trim() === '' ? null : Number(co2),
          storage_days: Math.round(Number(storageDays)),
        }),
      });
      const json = await res.json();
      if (!res.ok) {
        setSubmitFeedback({ type: 'err', text: json.error || 'Validation failed.' });
      } else {
        setSubmitFeedback({
          type: 'ok',
          text: `Saved reading to SQLite. Predicted storage-condition risk: ${json.prediction.predicted_risk} (${(json.prediction.probabilities[json.prediction.predicted_risk] * 100).toFixed(1)}%).`,
        });
        await fetchReadings();
        onDataMutated();
      }
    } catch {
      setSubmitFeedback({ type: 'err', text: 'Failed to submit reading.' });
    } finally {
      setSubmitting(false);
    }
  }

  async function handleCsvUpload(e: FormEvent) {
    e.preventDefault();
    if (!csvText.trim()) {
      setSubmitFeedback({ type: 'err', text: 'Select a CSV file or paste CSV rows first.' });
      return;
    }
    setSubmitting(true);
    setSubmitFeedback(null);
    try {
      const res = await fetch('/api/readings/upload-csv', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          unit_id: formUnitId || units[0]?.id,
          csv_text: csvText,
          filename: csvFilename,
        }),
      });
      const json = await res.json();
      if (!res.ok) {
        setSubmitFeedback({ type: 'err', text: json.error || 'CSV upload failed.' });
      } else {
        setSubmitFeedback({
          type: 'ok',
          text: `Imported ${json.inserted} readings into SQLite (${json.skipped} skipped, ${json.alerts_generated} alerts generated). ML models automatically refreshed.`,
        });
        setCsvText('');
        await fetchReadings();
        onDataMutated();
      }
    } catch {
      setSubmitFeedback({ type: 'err', text: 'Failed to upload CSV.' });
    } finally {
      setSubmitting(false);
    }
  }

  function handleFileSelected(file: File | null) {
    if (!file) return;
    setCsvFilename(file.name);
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result === 'string') {
        setCsvText(reader.result);
      }
    };
    reader.readAsText(file);
  }

  function downloadSampleCsv() {
    const blob = new Blob([SAMPLE_CSV], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'grainguard_sample_readings.csv';
    a.click();
    URL.revokeObjectURL(url);
  }

  const activeUnit = units.find((u) => u.id === selectedUnitId);
  const activeGrain: GrainType = activeUnit?.grain_type ?? (grainFilter === 'Rice' ? 'Rice' : 'Wheat');
  const moistureLimit = activeGrain === 'Wheat' ? 13.0 : 14.0;
  const tempLimit = activeGrain === 'Wheat' ? 25.0 : 27.0;

  const chartData = readings.slice(-60).map((r) => ({
    label: new Date(r.timestamp).toLocaleDateString('en-US', { month: 'short', day: 'numeric' }),
    fullTime: new Date(r.timestamp).toLocaleString('en-US', {
      month: 'short',
      day: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
      hour12: false,
    }),
    temperature: r.temperature,
    humidity: r.humidity,
    moisture: r.moisture,
    co2: r.co2,
  }));

  const sortedTableRows = [...readings].reverse().slice(0, 60);

  return (
    <div className="space-y-8">
      {/* Filter Bar */}
      <section className="bg-white border border-[#E5E7E1] rounded-xl p-5">
        <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-5 gap-4 items-end">
          <div className="xl:col-span-2">
            <label htmlFor="unit-select" className="block text-xs font-medium text-[#5A675F] mb-1.5">
              Warehouse / Storage Unit
            </label>
            <select
              id="unit-select"
              value={selectedUnitId}
              onChange={(e) => {
                setSelectedUnitId(e.target.value);
                if (e.target.value !== 'all') setFormUnitId(e.target.value);
              }}
              className="w-full h-10 px-3 text-sm bg-[#FAFBFA] border border-[#D4DBD2] rounded-lg text-[#17211B] focus:outline-none focus:ring-2 focus:ring-[#1B5E3A]/30"
            >
              <option value="all">All Storage Units ({units.length})</option>
              {units.map((u) => (
                <option key={u.id} value={u.id}>
                  {u.code} — {u.name} ({u.grain_type})
                </option>
              ))}
            </select>
          </div>

          <div>
            <span className="block text-xs font-medium text-[#5A675F] mb-1.5">Grain Type</span>
            <div className="flex items-center gap-1 p-1 bg-[#F1F3EE] rounded-lg h-10">
              {(['All', 'Wheat', 'Rice'] as const).map((g) => (
                <button
                  key={g}
                  type="button"
                  onClick={() => setGrainFilter(g)}
                  className={`flex-1 h-8 text-xs font-medium rounded-md transition-colors cursor-pointer whitespace-nowrap ${
                    grainFilter === g
                      ? 'bg-white text-[#17211B] shadow-xs'
                      : 'text-[#5A675F] hover:text-[#17211B]'
                  }`}
                >
                  {g}
                </button>
              ))}
            </div>
          </div>

          <div>
            <label htmlFor="start-date" className="block text-xs font-medium text-[#5A675F] mb-1.5">
              From Date
            </label>
            <input
              id="start-date"
              type="date"
              value={startDate}
              onChange={(e) => setStartDate(e.target.value)}
              className="w-full h-10 px-3 text-sm font-mono bg-[#FAFBFA] border border-[#D4DBD2] rounded-lg text-[#17211B] focus:outline-none focus:ring-2 focus:ring-[#1B5E3A]/30"
            />
          </div>

          <div>
            <label htmlFor="end-date" className="block text-xs font-medium text-[#5A675F] mb-1.5">
              To Date
            </label>
            <input
              id="end-date"
              type="date"
              value={endDate}
              onChange={(e) => setEndDate(e.target.value)}
              className="w-full h-10 px-3 text-sm font-mono bg-[#FAFBFA] border border-[#D4DBD2] rounded-lg text-[#17211B] focus:outline-none focus:ring-2 focus:ring-[#1B5E3A]/30"
            />
          </div>
        </div>
      </section>

      {/* Telemetry Charts Grid: Temp & Humidity + Moisture & CO2 */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        <section className="bg-white border border-[#E5E7E1] rounded-xl p-6">
          <div className="mb-4">
            <h2 className="text-base font-semibold text-[#17211B]">
              Temperature &amp; Relative Humidity History
            </h2>
            <p className="text-xs text-[#5A675F] mt-0.5">
              Safe reference lines for {activeGrain}: {tempLimit}°C max temperature · 65% max RH
            </p>
          </div>
          {loading ? (
            <div className="h-64 bg-[#F6F8F5] rounded-lg animate-pulse" />
          ) : chartData.length === 0 ? (
            <div className="h-64 flex items-center justify-center text-sm text-[#5A675F]">
              No sensor readings match the active date or unit filter.
            </div>
          ) : (
            <div className="h-64 w-full">
              <ResponsiveContainer width="100%" height="100%">
                <LineChart data={chartData} margin={{ top: 8, right: 12, left: 0, bottom: 4 }}>
                  <CartesianGrid strokeDasharray="3 3" stroke="#ECEEE8" />
                  <XAxis dataKey="label" tick={{ fontSize: 11, fill: '#5A675F', fontFamily: 'IBM Plex Mono' }} />
                  <YAxis yAxisId="t" tick={{ fontSize: 11, fill: '#5A675F', fontFamily: 'IBM Plex Mono' }} unit="°C" />
                  <YAxis
                    yAxisId="h"
                    orientation="right"
                    domain={[35, 95]}
                    tick={{ fontSize: 11, fill: '#5A675F', fontFamily: 'IBM Plex Mono' }}
                    unit="%"
                  />
                  <Tooltip
                    labelFormatter={(_label, payload) => payload?.[0]?.payload?.fullTime ?? ''}
                    contentStyle={{
                      backgroundColor: '#FFFFFF',
                      borderColor: '#D6DDD4',
                      borderRadius: '8px',
                      fontSize: '12px',
                      fontFamily: 'IBM Plex Mono',
                    }}
                  />
                  <Legend wrapperStyle={{ fontSize: '12px' }} />
                  <ReferenceLine yAxisId="t" y={tempLimit} stroke="#B91C1C" strokeDasharray="4 4" />
                  <Line
                    yAxisId="t"
                    type="monotone"
                    dataKey="temperature"
                    name="Temp (°C)"
                    stroke="#1B5E3A"
                    strokeWidth={2}
                    dot={false}
                  />
                  <Line
                    yAxisId="h"
                    type="monotone"
                    dataKey="humidity"
                    name="Humidity (%)"
                    stroke="#B45309"
                    strokeWidth={2}
                    dot={false}
                  />
                </LineChart>
              </ResponsiveContainer>
            </div>
          )}
        </section>

        <section className="bg-white border border-[#E5E7E1] rounded-xl p-6">
          <div className="mb-4">
            <h2 className="text-base font-semibold text-[#17211B]">
              Grain Moisture Content &amp; CO₂ Respiration
            </h2>
            <p className="text-xs text-[#5A675F] mt-0.5">
              FAO/FCI safe moisture limit for {activeGrain}: ≤ {moistureLimit.toFixed(1)}% wet basis
            </p>
          </div>
          {loading ? (
            <div className="h-64 bg-[#F6F8F5] rounded-lg animate-pulse" />
          ) : chartData.length === 0 ? (
            <div className="h-64 flex items-center justify-center text-sm text-[#5A675F]">
              No sensor readings match the active filter.
            </div>
          ) : (
            <div className="h-64 w-full">
              <ResponsiveContainer width="100%" height="100%">
                <LineChart data={chartData} margin={{ top: 8, right: 12, left: 0, bottom: 4 }}>
                  <CartesianGrid strokeDasharray="3 3" stroke="#ECEEE8" />
                  <XAxis dataKey="label" tick={{ fontSize: 11, fill: '#5A675F', fontFamily: 'IBM Plex Mono' }} />
                  <YAxis
                    yAxisId="m"
                    domain={[9, 19]}
                    tick={{ fontSize: 11, fill: '#5A675F', fontFamily: 'IBM Plex Mono' }}
                    unit="%"
                  />
                  <YAxis
                    yAxisId="c"
                    orientation="right"
                    domain={[350, 2200]}
                    tick={{ fontSize: 11, fill: '#5A675F', fontFamily: 'IBM Plex Mono' }}
                  />
                  <Tooltip
                    labelFormatter={(_label, payload) => payload?.[0]?.payload?.fullTime ?? ''}
                    contentStyle={{
                      backgroundColor: '#FFFFFF',
                      borderColor: '#D6DDD4',
                      borderRadius: '8px',
                      fontSize: '12px',
                      fontFamily: 'IBM Plex Mono',
                    }}
                  />
                  <Legend wrapperStyle={{ fontSize: '12px' }} />
                  <ReferenceLine yAxisId="m" y={moistureLimit} stroke="#B91C1C" strokeDasharray="4 4" />
                  <Line
                    yAxisId="m"
                    type="monotone"
                    dataKey="moisture"
                    name="Moisture (%)"
                    stroke="#0F766E"
                    strokeWidth={2.2}
                    dot={false}
                  />
                  <Line
                    yAxisId="c"
                    type="monotone"
                    dataKey="co2"
                    name="CO₂ (ppm)"
                    stroke="#6D28D9"
                    strokeWidth={1.8}
                    connectNulls
                    dot={false}
                  />
                </LineChart>
              </ResponsiveContainer>
            </div>
          )}
        </section>
      </div>

      {/* Data Ingestion Panel: Manual Entry + CSV Upload */}
      <section className="bg-white border border-[#E5E7E1] rounded-xl p-6">
        <div className="flex flex-wrap items-center justify-between gap-4 pb-5 border-b border-[#ECEEE8]">
          <div>
            <h2 className="text-lg font-semibold text-[#17211B]">Record Storage Telemetry</h2>
            <p className="text-xs text-[#5A675F] mt-0.5">
              Entries persist to the SQLite database and are labeled as operator data distinct from the simulated baseline
            </p>
          </div>
          <div className="flex items-center gap-1 p-1 bg-[#F1F3EE] rounded-lg">
            <button
              type="button"
              onClick={() => {
                setEntryMode('manual');
                setSubmitFeedback(null);
              }}
              className={`inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-md transition-colors cursor-pointer whitespace-nowrap ${
                entryMode === 'manual' ? 'bg-white text-[#17211B] shadow-xs' : 'text-[#5A675F] hover:text-[#17211B]'
              }`}
            >
              <PlusCircle className="w-3.5 h-3.5" />
              Manual Entry
            </button>
            <button
              type="button"
              onClick={() => {
                setEntryMode('csv');
                setSubmitFeedback(null);
              }}
              className={`inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-md transition-colors cursor-pointer whitespace-nowrap ${
                entryMode === 'csv' ? 'bg-white text-[#17211B] shadow-xs' : 'text-[#5A675F] hover:text-[#17211B]'
              }`}
            >
              <Upload className="w-3.5 h-3.5" />
              Upload CSV
            </button>
          </div>
        </div>

        {entryMode === 'manual' ? (
          <form onSubmit={handleManualSubmit} className="mt-5 space-y-5">
            <div className="grid grid-cols-1 md:grid-cols-3 xl:grid-cols-6 gap-4">
              <div className="md:col-span-2">
                <label className="block text-xs font-medium text-[#5A675F] mb-1.5">Target Storage Unit</label>
                <select
                  value={formUnitId}
                  onChange={(e) => setFormUnitId(e.target.value)}
                  className="w-full h-10 px-3 text-sm bg-[#FAFBFA] border border-[#D4DBD2] rounded-lg text-[#17211B]"
                >
                  {units.map((u) => (
                    <option key={u.id} value={u.id}>
                      {u.code} ({u.grain_type})
                    </option>
                  ))}
                </select>
              </div>

              <div>
                <label className="block text-xs font-medium text-[#5A675F] mb-1.5">Temperature (°C)</label>
                <input
                  type="number"
                  step="0.1"
                  required
                  value={temperature}
                  onChange={(e) => setTemperature(e.target.value)}
                  className="w-full h-10 px-3 text-sm font-mono tabular-nums bg-[#FAFBFA] border border-[#D4DBD2] rounded-lg"
                />
              </div>

              <div>
                <label className="block text-xs font-medium text-[#5A675F] mb-1.5">Humidity (% RH)</label>
                <input
                  type="number"
                  step="0.1"
                  required
                  value={humidity}
                  onChange={(e) => setHumidity(e.target.value)}
                  className="w-full h-10 px-3 text-sm font-mono tabular-nums bg-[#FAFBFA] border border-[#D4DBD2] rounded-lg"
                />
              </div>

              <div>
                <label className="block text-xs font-medium text-[#5A675F] mb-1.5">Moisture (%)</label>
                <input
                  type="number"
                  step="0.05"
                  required
                  value={moisture}
                  onChange={(e) => setMoisture(e.target.value)}
                  className="w-full h-10 px-3 text-sm font-mono tabular-nums bg-[#FAFBFA] border border-[#D4DBD2] rounded-lg"
                />
              </div>

              <div>
                <label className="block text-xs font-medium text-[#5A675F] mb-1.5">Storage Days</label>
                <input
                  type="number"
                  min="0"
                  required
                  value={storageDays}
                  onChange={(e) => setStorageDays(e.target.value)}
                  className="w-full h-10 px-3 text-sm font-mono tabular-nums bg-[#FAFBFA] border border-[#D4DBD2] rounded-lg"
                />
              </div>
            </div>

            <div className="flex flex-wrap items-end justify-between gap-4">
              <div className="flex flex-wrap items-center gap-4">
                <div className="w-48">
                  <label className="block text-xs font-medium text-[#5A675F] mb-1.5">CO₂ (ppm, optional)</label>
                  <input
                    type="number"
                    disabled={co2Unavailable}
                    value={co2}
                    onChange={(e) => setCo2(e.target.value)}
                    className="w-full h-10 px-3 text-sm font-mono tabular-nums bg-[#FAFBFA] border border-[#D4DBD2] rounded-lg disabled:opacity-50"
                  />
                </div>
                <label className="inline-flex items-center gap-2 text-xs text-[#414E46] pt-5 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={co2Unavailable}
                    onChange={(e) => setCo2Unavailable(e.target.checked)}
                    className="rounded border-[#C5CEC3] text-[#1B5E3A] focus:ring-[#1B5E3A]"
                  />
                  CO₂ sensor unavailable for this reading
                </label>
              </div>

              <button
                type="submit"
                disabled={submitting}
                className="px-5 py-2.5 text-sm font-medium text-white bg-[#1B5E3A] hover:bg-[#14482C] rounded-lg transition-colors cursor-pointer disabled:opacity-50 whitespace-nowrap"
              >
                {submitting ? 'Saving...' : 'Save Sensor Reading'}
              </button>
            </div>
          </form>
        ) : (
          <form onSubmit={handleCsvUpload} className="mt-5 space-y-4">
            <div className="grid grid-cols-1 md:grid-cols-3 gap-4 items-end">
              <div>
                <label className="block text-xs font-medium text-[#5A675F] mb-1.5">Target Storage Unit</label>
                <select
                  value={formUnitId}
                  onChange={(e) => setFormUnitId(e.target.value)}
                  className="w-full h-10 px-3 text-sm bg-[#FAFBFA] border border-[#D4DBD2] rounded-lg text-[#17211B]"
                >
                  {units.map((u) => (
                    <option key={u.id} value={u.id}>
                      {u.code} — {u.grain_type}
                    </option>
                  ))}
                </select>
              </div>

              <div>
                <label className="block text-xs font-medium text-[#5A675F] mb-1.5">Select CSV File</label>
                <input
                  type="file"
                  accept=".csv,text/csv"
                  onChange={(e) => handleFileSelected(e.target.files?.[0] ?? null)}
                  className="block w-full text-xs text-[#414E46] file:mr-3 file:py-2 file:px-3 file:rounded-lg file:border file:border-[#D4DBD2] file:text-xs file:font-medium file:bg-[#FAFBFA] file:text-[#17211B] hover:file:bg-[#EFF2EC]"
                />
              </div>

              <div className="flex justify-end">
                <button
                  type="button"
                  onClick={downloadSampleCsv}
                  className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium text-[#1B5E3A] border border-[#D4DFD7] rounded-lg hover:bg-[#F0F5F1] transition-colors cursor-pointer whitespace-nowrap"
                >
                  <Download className="w-3.5 h-3.5" />
                  Download CSV Template
                </button>
              </div>
            </div>

            <div>
              <label className="block text-xs font-medium text-[#5A675F] mb-1.5">
                CSV Preview / Direct Paste (Required columns: temperature, humidity, moisture; optional: timestamp, co2, storage_days)
              </label>
              <textarea
                rows={4}
                value={csvText}
                onChange={(e) => setCsvText(e.target.value)}
                placeholder={SAMPLE_CSV}
                className="w-full p-3 text-xs font-mono bg-[#FAFBFA] border border-[#D4DBD2] rounded-lg text-[#17211B] focus:outline-none focus:ring-2 focus:ring-[#1B5E3A]/30"
              />
            </div>

            <div className="flex items-center justify-between gap-4">
              <button
                type="button"
                onClick={() => {
                  setCsvText(SAMPLE_CSV);
                  setCsvFilename('sample_batch_demo.csv');
                }}
                className="text-xs font-medium text-[#5A675F] hover:text-[#17211B] underline cursor-pointer"
              >
                Load sample CSV snippet into editor
              </button>
              <button
                type="submit"
                disabled={submitting}
                className="px-5 py-2.5 text-sm font-medium text-white bg-[#1B5E3A] hover:bg-[#14482C] rounded-lg transition-colors cursor-pointer disabled:opacity-50 whitespace-nowrap"
              >
                {submitting ? 'Importing...' : 'Import CSV to SQLite'}
              </button>
            </div>
          </form>
        )}

        {submitFeedback && (
          <div
            className={`mt-4 px-4 py-3 rounded-lg text-xs border ${
              submitFeedback.type === 'ok'
                ? 'bg-[#F0F7F2] border-[#CBE3D2] text-[#14532D]'
                : 'bg-[#FEF2F2] border-[#FECACA] text-[#991B1B]'
            }`}
          >
            {submitFeedback.text}
          </div>
        )}
      </section>

      {/* Historical Readings Table */}
      <section className="bg-white border border-[#E5E7E1] rounded-xl overflow-hidden">
        <div className="px-6 py-4 border-b border-[#ECEEE8] flex flex-wrap items-center justify-between gap-2">
          <div>
            <h2 className="text-base font-semibold text-[#17211B]">Historical Sensor Readings</h2>
            <p className="text-xs text-[#5A675F]">
              Showing latest {sortedTableRows.length} of {readings.length} filtered records from SQLite
            </p>
          </div>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse">
            <thead>
              <tr className="border-b border-[#ECEEE8] bg-[#FAFBFA] text-xs font-medium text-[#5A675F]">
                <th className="py-3 px-5">Timestamp</th>
                <th className="py-3 px-4">Unit</th>
                <th className="py-3 px-4">Grain</th>
                <th className="py-3 px-4 text-right">Temp</th>
                <th className="py-3 px-4 text-right">Humidity</th>
                <th className="py-3 px-4 text-right">Moisture</th>
                <th className="py-3 px-4 text-right">CO₂</th>
                <th className="py-3 px-4 text-right">Days</th>
                <th className="py-3 px-4">Condition Risk</th>
                <th className="py-3 px-5">Data Source</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[#F0F2ED] text-xs">
              {sortedTableRows.map((r) => (
                <tr key={r.id} className="hover:bg-[#F8FAF7]">
                  <td className="py-3 px-5 font-mono tabular-nums text-[#344038] whitespace-nowrap">
                    {new Date(r.timestamp).toLocaleString('en-US', {
                      month: 'short',
                      day: 'numeric',
                      hour: '2-digit',
                      minute: '2-digit',
                      hour12: false,
                    })}
                  </td>
                  <td className="py-3 px-4 font-medium text-[#17211B] whitespace-nowrap">{r.unit_code}</td>
                  <td className="py-3 px-4 text-[#414E46]">{r.grain_type}</td>
                  <td className="py-3 px-4 text-right font-mono tabular-nums text-[#17211B]">
                    {r.temperature.toFixed(1)}°C
                  </td>
                  <td className="py-3 px-4 text-right font-mono tabular-nums text-[#17211B]">
                    {r.humidity.toFixed(1)}%
                  </td>
                  <td className="py-3 px-4 text-right font-mono tabular-nums text-[#17211B]">
                    {r.moisture.toFixed(2)}%
                  </td>
                  <td className="py-3 px-4 text-right font-mono tabular-nums text-[#17211B]">
                    {r.co2 !== null ? `${Math.round(r.co2)} ppm` : 'Missing'}
                  </td>
                  <td className="py-3 px-4 text-right font-mono tabular-nums text-[#414E46]">
                    {r.storage_days} d
                  </td>
                  <td className="py-3 px-4">
                    <RiskIndicator risk={r.risk_label} compact />
                  </td>
                  <td className="py-3 px-5 text-[#5A675F] whitespace-nowrap">
                    {r.is_simulated ? 'Simulated Baseline' : r.source}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>
    </div>
  );
}
