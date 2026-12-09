import 'dotenv/config';
import express, { type Request, type Response } from 'express';
import fs from 'fs';
import path from 'path';
import { createServer as createViteServer } from 'vite';
import { z } from 'zod';
import type { GrainType, ModelKey, OverviewResponse, RiskCategory, UnitSummary } from './src/types.ts';
import {
  acknowledgeAlert,
  getDb,
  insertManualReading,
  listRecentAlerts,
  listStorageUnits,
  queryReadings,
  resetToSimulatedBaseline,
} from './server/db/database.ts';
import {
  computeGlobalShapSummary,
  explainIndividualPrediction,
  forecastUnitConditions,
  getOrTrainPipeline,
  invalidateMlCache,
  predictSingle,
} from './server/ml/engine.ts';
import { runGrainGuardAssistant } from './server/rag/agent.ts';
import { guidelineRetriever } from './server/rag/tfidf.ts';

const PORT = 3000;
const app = express();

app.use(express.json({ limit: '2mb' }));

// Initialize SQLite database & pre-warm ML pipeline on server startup
getDb();
getOrTrainPipeline();

// ============================================================================
// Validation Schemas
// ============================================================================
const ManualReadingSchema = z.object({
  unit_id: z.string().min(1).max(64),
  timestamp: z.string().optional(),
  temperature: z.number().min(-5).max(65),
  humidity: z.number().min(5).max(100),
  moisture: z.number().min(5).max(35),
  co2: z.number().min(250).max(10000).nullable().optional(),
  storage_days: z.number().int().min(0).max(1500),
});

const CsvUploadSchema = z.object({
  unit_id: z.string().min(1).max(64),
  csv_text: z.string().min(10).max(1_200_000),
  filename: z.string().max(160).optional(),
});

const PredictSchema = z.object({
  grain_type: z.enum(['Wheat', 'Rice']),
  temperature: z.number().min(-5).max(65),
  humidity: z.number().min(5).max(100),
  moisture: z.number().min(5).max(35),
  co2: z.number().min(250).max(10000).nullable(),
  storage_days: z.number().min(0).max(1500),
  temp_delta_24h: z.number().min(-25).max(25).default(0),
  humidity_delta_24h: z.number().min(-60).max(60).default(0),
  moisture_delta_24h: z.number().min(-10).max(10).default(0),
  model_key: z.enum(['random_forest', 'logistic_regression', 'gradient_boosting']).optional(),
  target_class: z.enum(['Normal', 'Warning', 'Critical']).optional(),
});

const AssistantSchema = z.object({
  unit_id: z.string().min(1).max(64),
  question: z.string().min(3).max(1200),
  model_key: z.enum(['random_forest', 'logistic_regression', 'gradient_boosting']).optional(),
  prefer_rule_fallback: z.boolean().optional(),
});

const TelegramAlertSchema = z.object({
  alert_id: z.number().int().positive(),
});

// ============================================================================
// API Routes
// ============================================================================

app.get('/api/overview', (_req: Request, res: Response) => {
  try {
    const units = listStorageUnits();
    const allReadings = queryReadings();
    const recentAlerts = listRecentAlerts(10);

    const byUnit = new Map<string, typeof allReadings>();
    for (const r of allReadings) {
      const list = byUnit.get(r.unit_id) ?? [];
      list.push(r);
      byUnit.set(r.unit_id, list);
    }

    const unitSummaries: UnitSummary[] = units.map((u) => {
      const list = byUnit.get(u.id) ?? [];
      const latest = list[list.length - 1] ?? null;

      if (!latest) {
        return {
          ...u,
          latest_reading: null,
          predicted_risk: 'Normal',
          risk_probabilities: { Normal: 1, Warning: 0, Critical: 0 },
          anomaly_score: 0.4,
          is_anomaly: false,
          reading_count: 0,
        };
      }

      const pred = predictSingle({
        grain_type: u.grain_type,
        temperature: latest.temperature,
        humidity: latest.humidity,
        moisture: latest.moisture,
        co2: latest.co2,
        storage_days: latest.storage_days,
        temp_delta_24h: latest.temp_delta_24h ?? 0,
        humidity_delta_24h: latest.humidity_delta_24h ?? 0,
        moisture_delta_24h: latest.moisture_delta_24h ?? 0,
        model_key: 'random_forest',
      });

      return {
        ...u,
        latest_reading: latest,
        predicted_risk: pred.predicted_risk,
        risk_probabilities: pred.probabilities,
        anomaly_score: pred.anomaly_score,
        is_anomaly: pred.is_anomaly,
        reading_count: list.length,
      };
    });

    const normalUnits = unitSummaries.filter((u) => u.predicted_risk === 'Normal').length;
    const warningUnits = unitSummaries.filter((u) => u.predicted_risk === 'Warning').length;
    const criticalUnits = unitSummaries.filter((u) => u.predicted_risk === 'Critical').length;

    const totalQty = units.reduce((acc, u) => acc + u.current_quantity_tonnes, 0);
    const totalCap = units.reduce((acc, u) => acc + u.capacity_tonnes, 0);
    const latestTimestamp = allReadings.length > 0 ? allReadings[allReadings.length - 1].timestamp : null;
    const simCount = allReadings.filter((r) => r.is_simulated).length;

    // Daily aggregated temperature, humidity & moisture trend across all units
    const dailyMap = new Map<
      string,
      { tempSum: number; humSum: number; moistSum: number; maxTemp: number; count: number }
    >();
    for (const r of allReadings) {
      const dayKey = r.timestamp.slice(0, 10);
      const bucket = dailyMap.get(dayKey) ?? { tempSum: 0, humSum: 0, moistSum: 0, maxTemp: -Infinity, count: 0 };
      bucket.tempSum += r.temperature;
      bucket.humSum += r.humidity;
      bucket.moistSum += r.moisture;
      if (r.temperature > bucket.maxTemp) bucket.maxTemp = r.temperature;
      bucket.count++;
      dailyMap.set(dayKey, bucket);
    }

    const trendSeries = Array.from(dailyMap.entries())
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([date, b]) => ({
        date,
        avg_temperature: Number((b.tempSum / b.count).toFixed(2)),
        avg_humidity: Number((b.humSum / b.count).toFixed(2)),
        avg_moisture: Number((b.moistSum / b.count).toFixed(2)),
        max_temperature: Number(b.maxTemp.toFixed(2)),
      }));

    // Risk distribution across all historical readings
    const riskCounts: Record<RiskCategory, number> = { Normal: 0, Warning: 0, Critical: 0 };
    for (const r of allReadings) riskCounts[r.risk_label]++;
    const totalR = Math.max(1, allReadings.length);
    const riskDistribution: OverviewResponse['risk_distribution'] = (['Normal', 'Warning', 'Critical'] as RiskCategory[]).map(
      (cat) => ({
        category: cat,
        count: riskCounts[cat],
        percentage: Number(((riskCounts[cat] / totalR) * 100).toFixed(1)),
      })
    );

    const telegramConfigured = Boolean(
      process.env.TELEGRAM_BOT_TOKEN?.trim() && process.env.TELEGRAM_CHAT_ID?.trim()
    );

    const payload: OverviewResponse = {
      totals: {
        total_units: units.length,
        total_quantity_tonnes: totalQty,
        total_capacity_tonnes: totalCap,
        normal_units: normalUnits,
        warning_units: warningUnits,
        critical_units: criticalUnits,
        latest_timestamp: latestTimestamp,
        total_readings: allReadings.length,
        simulated_readings: simCount,
        user_readings: allReadings.length - simCount,
      },
      units: unitSummaries,
      recent_alerts: recentAlerts,
      trend_series: trendSeries,
      risk_distribution: riskDistribution,
      telegram_configured: telegramConfigured,
    };

    res.json(payload);
  } catch (err) {
    console.error('Overview error:', err);
    res.status(500).json({ error: 'Failed to load overview dashboard.' });
  }
});

app.get('/api/units', (_req: Request, res: Response) => {
  res.json({ units: listStorageUnits() });
});

app.get('/api/readings', (req: Request, res: Response) => {
  try {
    const unitId = typeof req.query.unitId === 'string' ? req.query.unitId : undefined;
    const grainRaw = typeof req.query.grainType === 'string' ? req.query.grainType : undefined;
    const grainType: GrainType | undefined = grainRaw === 'Wheat' || grainRaw === 'Rice' ? grainRaw : undefined;
    const startDate = typeof req.query.startDate === 'string' && req.query.startDate ? req.query.startDate : undefined;
    const endDate = typeof req.query.endDate === 'string' && req.query.endDate ? req.query.endDate : undefined;

    const readings = queryReadings({ unitId, grainType, startDate, endDate });
    res.json({ readings, total: readings.length });
  } catch (err) {
    console.error('Readings query error:', err);
    res.status(500).json({ error: 'Failed to retrieve historical readings.' });
  }
});

app.post('/api/readings', (req: Request, res: Response) => {
  const parsed = ManualReadingSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Invalid sensor reading values.', details: parsed.error.flatten() });
    return;
  }

  try {
    const { reading, alertCreated } = insertManualReading({
      unit_id: parsed.data.unit_id,
      timestamp: parsed.data.timestamp,
      temperature: parsed.data.temperature,
      humidity: parsed.data.humidity,
      moisture: parsed.data.moisture,
      co2: parsed.data.co2 ?? null,
      storage_days: parsed.data.storage_days,
      source: 'Manual Operator Entry',
    });

    invalidateMlCache();
    const prediction = predictSingle({
      grain_type: (reading.grain_type ?? 'Wheat') as GrainType,
      temperature: reading.temperature,
      humidity: reading.humidity,
      moisture: reading.moisture,
      co2: reading.co2,
      storage_days: reading.storage_days,
      temp_delta_24h: reading.temp_delta_24h ?? 0,
      humidity_delta_24h: reading.humidity_delta_24h ?? 0,
      moisture_delta_24h: reading.moisture_delta_24h ?? 0,
      model_key: 'random_forest',
    });

    res.status(201).json({ reading, alert: alertCreated, prediction });
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'Failed to save reading.';
    res.status(400).json({ error: msg });
  }
});

app.post('/api/readings/upload-csv', (req: Request, res: Response) => {
  const parsed = CsvUploadSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Invalid CSV upload payload.' });
    return;
  }

  try {
    const lines = parsed.data.csv_text
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter((l) => l.length > 0);

    if (lines.length < 2) {
      res.status(400).json({ error: 'CSV must include a header row and at least one data row.' });
      return;
    }

    if (lines.length > 501) {
      res.status(400).json({ error: 'CSV upload is capped at 500 rows per batch.' });
      return;
    }

    const headers = lines[0].split(',').map((h) => h.trim().toLowerCase().replace(/[^a-z0-9_]/g, ''));
    const idxTemp = headers.findIndex((h) => h.includes('temp'));
    const idxHum = headers.findIndex((h) => h.includes('hum') || h === 'rh');
    const idxMoist = headers.findIndex((h) => h.includes('moist'));
    const idxCo2 = headers.findIndex((h) => h.includes('co2'));
    const idxDays = headers.findIndex((h) => h.includes('day') || h.includes('duration'));
    const idxTs = headers.findIndex((h) => h.includes('time') || h.includes('date'));

    if (idxTemp === -1 || idxHum === -1 || idxMoist === -1) {
      res.status(400).json({
        error: 'CSV header must include temperature, humidity, and moisture columns (optional: timestamp, co2, storage_days).',
      });
      return;
    }

    const cleanFilename = (parsed.data.filename ?? 'uploaded.csv').replace(/[^a-zA-Z0-9._-]/g, '_');
    let insertedCount = 0;
    let skippedCount = 0;
    let alertsGenerated = 0;

    for (let i = 1; i < lines.length; i++) {
      const cols = lines[i].split(',').map((c) => c.trim());
      const temp = Number(cols[idxTemp]);
      const hum = Number(cols[idxHum]);
      const moist = Number(cols[idxMoist]);
      const co2Raw = idxCo2 !== -1 && cols[idxCo2] !== '' && cols[idxCo2] !== undefined ? Number(cols[idxCo2]) : null;
      const days = idxDays !== -1 && cols[idxDays] !== '' ? Math.round(Number(cols[idxDays])) : 30;
      const tsRaw = idxTs !== -1 && cols[idxTs] ? cols[idxTs] : undefined;

      const rowCheck = ManualReadingSchema.safeParse({
        unit_id: parsed.data.unit_id,
        timestamp: tsRaw,
        temperature: temp,
        humidity: hum,
        moisture: moist,
        co2: co2Raw !== null && Number.isFinite(co2Raw) ? co2Raw : null,
        storage_days: Number.isFinite(days) ? days : 30,
      });

      if (!rowCheck.success) {
        skippedCount++;
        continue;
      }

      const result = insertManualReading({
        unit_id: rowCheck.data.unit_id,
        timestamp: rowCheck.data.timestamp,
        temperature: rowCheck.data.temperature,
        humidity: rowCheck.data.humidity,
        moisture: rowCheck.data.moisture,
        co2: rowCheck.data.co2 ?? null,
        storage_days: rowCheck.data.storage_days,
        source: `CSV Upload (${cleanFilename})`,
      });
      insertedCount++;
      if (result.alertCreated) alertsGenerated++;
    }

    if (insertedCount === 0) {
      res.status(400).json({ error: 'No valid numeric rows found in the uploaded CSV.' });
      return;
    }

    invalidateMlCache();
    res.status(201).json({
      inserted: insertedCount,
      skipped: skippedCount,
      alerts_generated: alertsGenerated,
      source: `CSV Upload (${cleanFilename})`,
    });
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'Failed to process CSV upload.';
    res.status(400).json({ error: msg });
  }
});

app.post('/api/alerts/:id/acknowledge', (req: Request, res: Response) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id <= 0) {
    res.status(400).json({ error: 'Invalid alert ID.' });
    return;
  }
  const ok = acknowledgeAlert(id);
  if (!ok) {
    res.status(404).json({ error: 'Alert not found.' });
    return;
  }
  res.json({ acknowledged: true, id });
});

app.post('/api/alerts/telegram-notify', async (req: Request, res: Response) => {
  const parsed = TelegramAlertSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Valid alert_id is required.' });
    return;
  }

  const alerts = listRecentAlerts(50);
  const alert = alerts.find((a) => a.id === parsed.data.alert_id);
  if (!alert) {
    res.status(404).json({ error: 'Alert not found.' });
    return;
  }

  const formattedMessage = [
    `[GrainGuard AI — ${alert.severity.toUpperCase()} STORAGE RISK]`,
    `Unit: ${alert.unit_code} (${alert.unit_name})`,
    `Commodity: ${alert.grain_type}`,
    `Summary: ${alert.message}`,
    `Timestamp: ${new Date(alert.created_at).toLocaleString('en-US', { timeZone: 'UTC' })} UTC`,
    `Note: Indicates environmental storage-condition risk; verify via physical grain probe sampling.`,
  ].join('\n');

  const botToken = process.env.TELEGRAM_BOT_TOKEN?.trim();
  const chatId = process.env.TELEGRAM_CHAT_ID?.trim();

  if (!botToken || !chatId) {
    res.json({
      dispatched: false,
      configured: false,
      message: 'Telegram Bot credentials are not configured in server environment variables. Generated formatted alert payload for preview.',
      formatted_payload: formattedMessage,
    });
    return;
  }

  try {
    // Fixed official Telegram Bot API endpoint (no user-controlled host)
    const tgRes = await fetch(`https://api.telegram.org/bot${encodeURIComponent(botToken)}/sendMessage`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        chat_id: chatId,
        text: formattedMessage,
      }),
    });

    if (!tgRes.ok) {
      res.status(502).json({
        dispatched: false,
        configured: true,
        error: `Telegram API returned HTTP ${tgRes.status}.`,
        formatted_payload: formattedMessage,
      });
      return;
    }

    res.json({
      dispatched: true,
      configured: true,
      message: 'Alert dispatched via Telegram Bot API.',
      formatted_payload: formattedMessage,
    });
  } catch (err) {
    res.status(502).json({
      dispatched: false,
      configured: true,
      error: err instanceof Error ? err.message : 'Telegram request failed.',
      formatted_payload: formattedMessage,
    });
  }
});

app.post('/api/demo/reset', (_req: Request, res: Response) => {
  try {
    resetToSimulatedBaseline();
    invalidateMlCache();
    const pipeline = getOrTrainPipeline(true);
    res.json({ reset: true, dataset_total: pipeline.summary.dataset_total });
  } catch (err) {
    console.error('Reset error:', err);
    res.status(500).json({ error: 'Failed to reset simulated baseline dataset.' });
  }
});

// ============================================================================
// ML Prediction, Evaluation & Forecasting Routes
// ============================================================================
app.get('/api/ml/summary', (_req: Request, res: Response) => {
  try {
    const pipeline = getOrTrainPipeline(false);
    res.json(pipeline.summary);
  } catch (err) {
    console.error('ML summary error:', err);
    res.status(500).json({ error: 'Failed to retrieve ML evaluation summary.' });
  }
});

app.post('/api/ml/retrain', (_req: Request, res: Response) => {
  try {
    const pipeline = getOrTrainPipeline(true);
    res.json(pipeline.summary);
  } catch (err) {
    console.error('Retrain error:', err);
    res.status(500).json({ error: 'Failed to retrain ML pipeline.' });
  }
});

app.post('/api/ml/predict', (req: Request, res: Response) => {
  const parsed = PredictSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Invalid environmental inputs.', details: parsed.error.flatten() });
    return;
  }

  try {
    const prediction = predictSingle(parsed.data);
    res.json(prediction);
  } catch (err) {
    console.error('Predict error:', err);
    res.status(500).json({ error: 'Failed to compute ML prediction.' });
  }
});

app.get('/api/ml/forecast/:unitId', (req: Request, res: Response) => {
  try {
    const unitId = String(req.params.unitId || '');
    const forecast = forecastUnitConditions(unitId);
    if (!forecast) {
      res.status(404).json({ error: 'Storage unit not found or has no readings.' });
      return;
    }
    res.json(forecast);
  } catch (err) {
    console.error('Forecast error:', err);
    res.status(500).json({ error: 'Failed to compute Random Forest Regressor forecast.' });
  }
});

// ============================================================================
// Explainable AI (Exact SHAP) Routes
// ============================================================================
app.get('/api/xai/global', (req: Request, res: Response) => {
  try {
    const modelRaw = typeof req.query.model === 'string' ? req.query.model : 'random_forest';
    const modelKey: ModelKey =
      modelRaw === 'logistic_regression' || modelRaw === 'gradient_boosting' ? modelRaw : 'random_forest';
    const targetRaw = typeof req.query.targetClass === 'string' ? req.query.targetClass : 'Critical';
    const targetClass: RiskCategory =
      targetRaw === 'Normal' || targetRaw === 'Warning' || targetRaw === 'Critical' ? targetRaw : 'Critical';

    const globalShap = computeGlobalShapSummary(modelKey, targetClass);
    res.json(globalShap);
  } catch (err) {
    console.error('Global SHAP error:', err);
    res.status(500).json({ error: 'Failed to compute global SHAP summary.' });
  }
});

app.post('/api/xai/explain', (req: Request, res: Response) => {
  // Supports either { unit_id, model_key, target_class } or explicit environmental inputs
  if (typeof req.body?.unit_id === 'string' && req.body.unit_id.length > 0) {
    const unitId = req.body.unit_id;
    const modelRaw = req.body.model_key;
    const modelKey: ModelKey =
      modelRaw === 'logistic_regression' || modelRaw === 'gradient_boosting' ? modelRaw : 'random_forest';
    const targetRaw = req.body.target_class;
    const targetClass: RiskCategory | undefined =
      targetRaw === 'Normal' || targetRaw === 'Warning' || targetRaw === 'Critical' ? targetRaw : undefined;

    const readings = queryReadings({ unitId });
    const latest = readings[readings.length - 1];
    if (!latest) {
      res.status(404).json({ error: 'No readings found for selected storage unit.' });
      return;
    }

    const explanation = explainIndividualPrediction(
      {
        grain_type: (latest.grain_type ?? 'Wheat') as GrainType,
        temperature: latest.temperature,
        humidity: latest.humidity,
        moisture: latest.moisture,
        co2: latest.co2,
        storage_days: latest.storage_days,
        temp_delta_24h: latest.temp_delta_24h ?? 0,
        humidity_delta_24h: latest.humidity_delta_24h ?? 0,
        moisture_delta_24h: latest.moisture_delta_24h ?? 0,
        model_key: modelKey,
      },
      targetClass
    );
    res.json({ explanation, source_reading: latest });
    return;
  }

  const parsed = PredictSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Invalid SHAP explanation inputs.', details: parsed.error.flatten() });
    return;
  }

  try {
    const explanation = explainIndividualPrediction(parsed.data, parsed.data.target_class);
    res.json({ explanation, source_reading: null });
  } catch (err) {
    console.error('Individual SHAP error:', err);
    res.status(500).json({ error: 'Failed to compute individual SHAP explanation.' });
  }
});

// ============================================================================
// RAG & GrainGuard AI Assistant Routes
// ============================================================================
app.get('/api/rag/search', (req: Request, res: Response) => {
  const query = typeof req.query.q === 'string' ? req.query.q : 'wheat safe moisture aeration';
  const grainRaw = typeof req.query.grainType === 'string' ? req.query.grainType : undefined;
  const grainType: GrainType | undefined = grainRaw === 'Wheat' || grainRaw === 'Rice' ? grainRaw : undefined;
  const results = guidelineRetriever.search(query, 4, grainType);
  res.json({ query, results });
});

app.post('/api/assistant/ask', async (req: Request, res: Response) => {
  const parsed = AssistantSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Please provide a valid unit_id and question.', details: parsed.error.flatten() });
    return;
  }

  try {
    const response = await runGrainGuardAssistant({
      unitId: parsed.data.unit_id,
      question: parsed.data.question,
      modelKey: parsed.data.model_key,
      preferRuleFallback: parsed.data.prefer_rule_fallback,
    });
    res.json(response);
  } catch (err) {
    console.error('Assistant error:', err);
    res.status(500).json({ error: err instanceof Error ? err.message : 'Assistant request failed.' });
  }
});

// ============================================================================
// Vite Dev Middleware / Static Production Serving
// ============================================================================
async function startServer() {
  const isProd = process.env.NODE_ENV === 'production';

  if (!isProd) {
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(process.cwd(), 'dist');
    app.use(express.static(distDir));
    app.get('*', (req: Request, res: Response) => {
      if (req.path.startsWith('/api')) {
        res.status(404).json({ error: 'API route not found.' });
        return;
      }
      const indexFile = path.join(distDir, 'index.html');
      if (fs.existsSync(indexFile)) {
        res.sendFile(indexFile);
      } else {
        res.status(404).send('Build output not found. Run npm run build.');
      }
    });
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`GrainGuard AI server listening on http://0.0.0.0:${PORT}`);
  });
}

startServer();
