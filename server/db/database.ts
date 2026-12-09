import Database from 'better-sqlite3';
import fs from 'fs';
import path from 'path';
import type { GrainType, RiskCategory, SensorReading, StorageAlert, StorageUnit } from '../../src/types.ts';

const DATA_DIR = path.resolve(process.cwd(), 'data');
const DB_PATH = path.join(DATA_DIR, 'grainguard.db');

let dbInstance: Database.Database | null = null;

// Deterministic PRNG (Mulberry32) so seeded simulated data is reproducible for academic demos
function createRng(seed: number) {
  let state = seed >>> 0;
  return () => {
    state += 0x6d2b79f5;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t ^= t + Math.imul(t ^ (t >>> 7), 61 | t);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function gaussianNoise(rng: () => number, mean = 0, std = 1): number {
  const u1 = Math.max(1e-7, rng());
  const u2 = rng();
  const z = Math.sqrt(-2.0 * Math.log(u1)) * Math.cos(2.0 * Math.PI * u2);
  return mean + z * std;
}

/**
 * Computes scientifically grounded storage-condition risk label for Wheat and Rice
 * based on FAO / FCI / ASABE equilibrium moisture, temperature, humidity, CO2 respiration,
 * storage duration, and rate-of-change dynamics.
 * NOTE: Labels reflect environmental storage-condition risk, NOT confirmed physical spoilage.
 */
export function assessConditionRiskLabel(params: {
  grainType: GrainType;
  temperature: number;
  humidity: number;
  moisture: number;
  co2: number | null;
  storageDays: number;
  tempDelta24h: number;
  moistureDelta24h: number;
  noiseJitter?: number;
}): RiskCategory {
  const {
    grainType,
    temperature,
    humidity,
    moisture,
    co2,
    storageDays,
    tempDelta24h,
    moistureDelta24h,
    noiseJitter = 0,
  } = params;

  const moistureWarn = grainType === 'Wheat' ? 13.2 : 14.0;
  const moistureCrit = grainType === 'Wheat' ? 14.6 : 15.5;
  const tempWarn = grainType === 'Wheat' ? 26.0 : 28.0;
  const tempCrit = grainType === 'Wheat' ? 31.0 : 33.0;

  let riskIndex = 0;

  // Moisture is the primary hygroscopic driver of fungal/mold activity
  if (moisture >= moistureCrit) riskIndex += 2.6 + (moisture - moistureCrit) * 0.7;
  else if (moisture >= moistureWarn) riskIndex += 1.15 + ((moisture - moistureWarn) / (moistureCrit - moistureWarn)) * 1.25;
  else riskIndex += Math.max(0, (moisture - (moistureWarn - 2.0)) * 0.25);

  // Temperature accelerates insect & fungal metabolism
  if (temperature >= tempCrit) riskIndex += 2.1 + (temperature - tempCrit) * 0.28;
  else if (temperature >= tempWarn) riskIndex += 0.9 + ((temperature - tempWarn) / (tempCrit - tempWarn)) * 1.1;
  else riskIndex += Math.max(0, (temperature - 18) * 0.06);

  // Relative humidity governs equilibrium moisture uptake
  if (humidity >= 76) riskIndex += 1.65 + (humidity - 76) * 0.09;
  else if (humidity >= 66) riskIndex += 0.7 + ((humidity - 66) / 10) * 0.85;

  // CO2 respiration indicates biological activity when sensor is present
  if (co2 !== null && Number.isFinite(co2)) {
    if (co2 >= 1250) riskIndex += 2.1 + (co2 - 1250) * 0.0015;
    else if (co2 >= 820) riskIndex += 0.85 + ((co2 - 820) / 430) * 1.05;
  }

  // Synergistic moisture x heat interaction
  if (moisture >= moistureWarn && temperature >= tempWarn) {
    riskIndex += 0.75;
  }

  // Storage duration & rapid upward trend amplifiers
  if (storageDays > 120) riskIndex += 0.45;
  else if (storageDays > 75) riskIndex += 0.2;

  if (tempDelta24h > 2.2) riskIndex += 0.55;
  if (moistureDelta24h > 0.6) riskIndex += 0.6;

  riskIndex += noiseJitter;

  if (riskIndex >= 4.4) return 'Critical';
  if (riskIndex >= 2.1) return 'Warning';
  return 'Normal';
}

export function getDb(): Database.Database {
  if (dbInstance) return dbInstance;

  if (!fs.existsSync(DATA_DIR)) {
    fs.mkdirSync(DATA_DIR, { recursive: true });
  }

  const db = new Database(DB_PATH);
  db.pragma('journal_mode = WAL');
  db.pragma('foreign_keys = ON');

  db.exec(`
    CREATE TABLE IF NOT EXISTS storage_units (
      id TEXT PRIMARY KEY,
      code TEXT NOT NULL UNIQUE,
      name TEXT NOT NULL,
      location TEXT NOT NULL,
      grain_type TEXT NOT NULL CHECK (grain_type IN ('Wheat', 'Rice')),
      capacity_tonnes REAL NOT NULL,
      current_quantity_tonnes REAL NOT NULL,
      manager_name TEXT NOT NULL,
      is_simulated INTEGER NOT NULL DEFAULT 1
    );

    CREATE TABLE IF NOT EXISTS sensor_readings (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      unit_id TEXT NOT NULL,
      timestamp TEXT NOT NULL,
      temperature REAL NOT NULL,
      humidity REAL NOT NULL,
      moisture REAL NOT NULL,
      co2 REAL,
      storage_days INTEGER NOT NULL,
      risk_label TEXT NOT NULL CHECK (risk_label IN ('Normal', 'Warning', 'Critical')),
      is_simulated INTEGER NOT NULL DEFAULT 1,
      source TEXT NOT NULL DEFAULT 'Simulated Baseline Dataset',
      FOREIGN KEY (unit_id) REFERENCES storage_units(id) ON DELETE CASCADE
    );

    CREATE INDEX IF NOT EXISTS idx_readings_unit_time ON sensor_readings(unit_id, timestamp);

    CREATE TABLE IF NOT EXISTS alerts (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      unit_id TEXT NOT NULL,
      reading_id INTEGER,
      severity TEXT NOT NULL CHECK (severity IN ('Warning', 'Critical')),
      title TEXT NOT NULL,
      message TEXT NOT NULL,
      created_at TEXT NOT NULL,
      acknowledged INTEGER NOT NULL DEFAULT 0,
      is_simulated INTEGER NOT NULL DEFAULT 1,
      FOREIGN KEY (unit_id) REFERENCES storage_units(id) ON DELETE CASCADE,
      FOREIGN KEY (reading_id) REFERENCES sensor_readings(id) ON DELETE SET NULL
    );
  `);

  dbInstance = db;

  const countRow = db.prepare('SELECT COUNT(*) as cnt FROM storage_units').get() as { cnt: number };
  if (countRow.cnt === 0) {
    seedSimulatedData(db);
  }

  return db;
}

export function seedSimulatedData(db: Database.Database): void {
  const rng = createRng(20260419);

  const units: Array<Omit<StorageUnit, 'is_simulated'> & { is_simulated: number }> = [
    {
      id: 'unit-w1',
      code: 'SILO-W1',
      name: 'North Bin A1 — Milling Wheat',
      location: 'Ludhiana Grain Terminal, Sector 4',
      grain_type: 'Wheat',
      capacity_tonnes: 500,
      current_quantity_tonnes: 420,
      manager_name: 'R. Singh',
      is_simulated: 1,
    },
    {
      id: 'unit-w2',
      code: 'SILO-W2',
      name: 'North Bin A2 — Hard Red Wheat',
      location: 'Ludhiana Grain Terminal, Sector 4',
      grain_type: 'Wheat',
      capacity_tonnes: 500,
      current_quantity_tonnes: 465,
      manager_name: 'R. Singh',
      is_simulated: 1,
    },
    {
      id: 'unit-w3',
      code: 'GODOWN-W3',
      name: 'Bulk Shed W3 — Durum Wheat',
      location: 'Karnal Depot, Bay 2',
      grain_type: 'Wheat',
      capacity_tonnes: 350,
      current_quantity_tonnes: 290,
      manager_name: 'A. Deshmukh',
      is_simulated: 1,
    },
    {
      id: 'unit-r1',
      code: 'WAREHOUSE-R1',
      name: 'Central Bay R1 — Basmati Paddy',
      location: 'Karnal Depot, Bay 1',
      grain_type: 'Rice',
      capacity_tonnes: 600,
      current_quantity_tonnes: 510,
      manager_name: 'A. Deshmukh',
      is_simulated: 1,
    },
    {
      id: 'unit-r2',
      code: 'WAREHOUSE-R2',
      name: 'East Bay R2 — Parboiled Rice',
      location: 'Vijayawada Agro Park, Block C',
      grain_type: 'Rice',
      capacity_tonnes: 450,
      current_quantity_tonnes: 395,
      manager_name: 'P. Rao',
      is_simulated: 1,
    },
    {
      id: 'unit-r3',
      code: 'SILO-R3',
      name: 'South Bin R3 — Long-Grain Paddy',
      location: 'Vijayawada Agro Park, Block D',
      grain_type: 'Rice',
      capacity_tonnes: 400,
      current_quantity_tonnes: 340,
      manager_name: 'P. Rao',
      is_simulated: 1,
    },
  ];

  // Scenario profiles for each storage unit across 48 readings (12 days at 6-hour intervals = 288 rows)
  // Carefully varied so ML models see balanced Normal, Warning, and Critical trajectories plus anomalies
  type UnitScenario = {
    unitId: string;
    grainType: GrainType;
    baseTemp: number;
    tempDrift: number;
    baseHumidity: number;
    humidityDrift: number;
    baseMoisture: number;
    moistureDrift: number;
    baseCo2: number;
    co2Drift: number;
    startDays: number;
    hasSpikeAt?: number[];
    co2MissingRate: number;
  };

  const scenarios: UnitScenario[] = [
    {
      // Stable optimal wheat silo (Normal)
      unitId: 'unit-w1',
      grainType: 'Wheat',
      baseTemp: 20.5,
      tempDrift: 0.02,
      baseHumidity: 55.0,
      humidityDrift: 0.04,
      baseMoisture: 11.7,
      moistureDrift: 0.005,
      baseCo2: 470,
      co2Drift: 1.0,
      startDays: 34,
      co2MissingRate: 0.05,
    },
    {
      // Gradual moisture ingress & warming in wheat silo -> Warning
      unitId: 'unit-w2',
      grainType: 'Wheat',
      baseTemp: 22.8,
      tempDrift: 0.075,
      baseHumidity: 61.0,
      humidityDrift: 0.16,
      baseMoisture: 12.5,
      moistureDrift: 0.024,
      baseCo2: 560,
      co2Drift: 6.2,
      startDays: 78,
      hasSpikeAt: [34],
      co2MissingRate: 0.08,
    },
    {
      // Critical heating + high moisture pocket developing in bulk wheat shed -> Critical
      unitId: 'unit-w3',
      grainType: 'Wheat',
      baseTemp: 25.0,
      tempDrift: 0.21,
      baseHumidity: 67.0,
      humidityDrift: 0.34,
      baseMoisture: 13.1,
      moistureDrift: 0.058,
      baseCo2: 680,
      co2Drift: 21.0,
      startDays: 118,
      hasSpikeAt: [31, 44],
      co2MissingRate: 0.06,
    },
    {
      // Well-aerated Basmati Paddy warehouse (Normal)
      unitId: 'unit-r1',
      grainType: 'Rice',
      baseTemp: 22.8,
      tempDrift: 0.015,
      baseHumidity: 58.0,
      humidityDrift: 0.03,
      baseMoisture: 12.6,
      moistureDrift: 0.006,
      baseCo2: 495,
      co2Drift: 1.2,
      startDays: 26,
      co2MissingRate: 0.1,
    },
    {
      // Humid coastal rice warehouse escalating into Critical storage-condition risk
      unitId: 'unit-r2',
      grainType: 'Rice',
      baseTemp: 26.8,
      tempDrift: 0.18,
      baseHumidity: 69.5,
      humidityDrift: 0.31,
      baseMoisture: 13.7,
      moistureDrift: 0.056,
      baseCo2: 720,
      co2Drift: 22.0,
      startDays: 105,
      hasSpikeAt: [26, 46],
      co2MissingRate: 0.05,
    },
    {
      // Moderate monsoon humidity exposure -> Warning
      unitId: 'unit-r3',
      grainType: 'Rice',
      baseTemp: 24.8,
      tempDrift: 0.065,
      baseHumidity: 63.0,
      humidityDrift: 0.14,
      baseMoisture: 13.3,
      moistureDrift: 0.019,
      baseCo2: 590,
      co2Drift: 5.8,
      startDays: 64,
      hasSpikeAt: [36],
      co2MissingRate: 0.12,
    },
  ];

  const insertUnit = db.prepare(`
    INSERT INTO storage_units (id, code, name, location, grain_type, capacity_tonnes, current_quantity_tonnes, manager_name, is_simulated)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);

  const insertReading = db.prepare(`
    INSERT INTO sensor_readings (unit_id, timestamp, temperature, humidity, moisture, co2, storage_days, risk_label, is_simulated, source)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, 1, 'Simulated Baseline Dataset')
  `);

  const insertAlert = db.prepare(`
    INSERT INTO alerts (unit_id, reading_id, severity, title, message, created_at, acknowledged, is_simulated)
    VALUES (?, ?, ?, ?, ?, ?, ?, 1)
  `);

  const now = new Date();
  // Round to nearest hour for tidy timestamps
  now.setMinutes(0, 0, 0);
  const totalSteps = 48; // 48 * 6h = 12 days of simulated telemetry

  const seedTx = db.transaction(() => {
    for (const u of units) {
      insertUnit.run(
        u.id,
        u.code,
        u.name,
        u.location,
        u.grain_type,
        u.capacity_tonnes,
        u.current_quantity_tonnes,
        u.manager_name,
        u.is_simulated
      );
    }

    for (const sc of scenarios) {
      const unitObj = units.find((u) => u.id === sc.unitId)!;
      const historyTemp: number[] = [];
      const historyMoisture: number[] = [];

      for (let i = 0; i < totalSteps; i++) {
        const hoursAgo = (totalSteps - 1 - i) * 6;
        const ts = new Date(now.getTime() - hoursAgo * 3600 * 1000).toISOString();
        const diurnal = Math.sin((i % 4) * (Math.PI / 2)) * 1.1;

        let temp = sc.baseTemp + sc.tempDrift * i + diurnal + gaussianNoise(rng, 0, 0.55);
        let hum = sc.baseHumidity + sc.humidityDrift * i - diurnal * 0.8 + gaussianNoise(rng, 0, 1.4);
        let moist = sc.baseMoisture + sc.moistureDrift * i + gaussianNoise(rng, 0, 0.18);
        let co2Val = sc.baseCo2 + sc.co2Drift * i + gaussianNoise(rng, 0, 32);

        // Inject realistic environmental anomalies (hot-spot / condensation / CO2 surge)
        const isSpike = sc.hasSpikeAt?.includes(i) ?? false;
        if (isSpike) {
          temp += 4.6 + rng() * 1.8;
          hum += 9.5 + rng() * 3.0;
          moist += 1.05 + rng() * 0.45;
          co2Val += 540 + rng() * 260;
        }

        temp = Number(Math.max(12, Math.min(46, temp)).toFixed(2));
        hum = Number(Math.max(32, Math.min(96, hum)).toFixed(2));
        moist = Number(Math.max(9.2, Math.min(20.5, moist)).toFixed(2));
        const co2: number | null =
          !isSpike && rng() < sc.co2MissingRate
            ? null
            : Math.round(Math.max(380, Math.min(3400, co2Val)));

        const storageDays = sc.startDays + Math.floor((i * 6) / 24);
        const prevTemp = i >= 4 ? historyTemp[i - 4] : historyTemp[0] ?? temp;
        const prevMoist = i >= 4 ? historyMoisture[i - 4] : historyMoisture[0] ?? moist;
        const tempDelta24h = temp - prevTemp;
        const moistDelta24h = moist - prevMoist;

        historyTemp.push(temp);
        historyMoisture.push(moist);

        // Mild realistic boundary jitter so the problem is authentically probabilistic
        const labelNoise = gaussianNoise(rng, 0, 0.28);
        const riskLabel = assessConditionRiskLabel({
          grainType: sc.grainType,
          temperature: temp,
          humidity: hum,
          moisture: moist,
          co2,
          storageDays,
          tempDelta24h,
          moistureDelta24h: moistDelta24h,
          noiseJitter: labelNoise,
        });

        const res = insertReading.run(
          sc.unitId,
          ts,
          temp,
          hum,
          moist,
          co2,
          storageDays,
          riskLabel
        );

        // Generate realistic alerts for recent warning/critical events
        if (i >= totalSteps - 6 && (riskLabel === 'Critical' || (riskLabel === 'Warning' && i === totalSteps - 1))) {
          const severity = riskLabel === 'Critical' ? 'Critical' : 'Warning';
          const title =
            severity === 'Critical'
              ? `Critical Storage-Condition Risk in ${unitObj.code}`
              : `Elevated Moisture/Thermal Trend in ${unitObj.code}`;
          const message =
            severity === 'Critical'
              ? `${sc.grainType} reading reached ${temp.toFixed(1)}°C, ${hum.toFixed(1)}% RH, ${moist.toFixed(1)}% moisture${co2 !== null ? `, and ${co2} ppm CO₂` : ''}. Immediate aeration and physical sampling recommended to verify grain integrity.`
              : `${sc.grainType} storage conditions drifting toward threshold (${temp.toFixed(1)}°C, ${moist.toFixed(1)}% moisture). Schedule preventive ventilation check.`;

          if (i === totalSteps - 1 || (isSpike && i >= totalSteps - 5)) {
            insertAlert.run(
              sc.unitId,
              Number(res.lastInsertRowid),
              severity,
              title,
              message,
              ts,
              i < totalSteps - 2 ? 1 : 0
            );
          }
        }
      }
    }
  });

  seedTx();
}

export function resetToSimulatedBaseline(): void {
  const db = getDb();
  const clearTx = db.transaction(() => {
    db.prepare('DELETE FROM alerts').run();
    db.prepare('DELETE FROM sensor_readings').run();
    db.prepare('DELETE FROM storage_units').run();
  });
  clearTx();
  seedSimulatedData(db);
}

export function listStorageUnits(): StorageUnit[] {
  const db = getDb();
  const rows = db
    .prepare(
      `SELECT id, code, name, location, grain_type, capacity_tonnes, current_quantity_tonnes, manager_name, is_simulated
       FROM storage_units ORDER BY code ASC`
    )
    .all() as Array<Omit<StorageUnit, 'is_simulated'> & { is_simulated: number }>;

  return rows.map((r) => ({
    ...r,
    is_simulated: Boolean(r.is_simulated),
  }));
}

export interface ReadingQueryFilters {
  unitId?: string;
  grainType?: GrainType;
  startDate?: string;
  endDate?: string;
  limit?: number;
}

export function queryReadings(filters: ReadingQueryFilters = {}): SensorReading[] {
  const db = getDb();
  const conditions: string[] = [];
  const params: Array<string | number> = [];

  if (filters.unitId && filters.unitId !== 'all') {
    conditions.push('r.unit_id = ?');
    params.push(filters.unitId);
  }
  if (filters.grainType) {
    conditions.push('u.grain_type = ?');
    params.push(filters.grainType);
  }
  if (filters.startDate) {
    conditions.push('r.timestamp >= ?');
    params.push(filters.startDate);
  }
  if (filters.endDate) {
    conditions.push('r.timestamp <= ?');
    params.push(filters.endDate.length === 10 ? `${filters.endDate}T23:59:59.999Z` : filters.endDate);
  }

  const whereClause = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';
  const limitClause = filters.limit ? `LIMIT ?` : '';
  if (filters.limit) params.push(filters.limit);

  const sql = `
    SELECT r.id, r.unit_id, u.code as unit_code, u.name as unit_name, u.grain_type,
           r.timestamp, r.temperature, r.humidity, r.moisture, r.co2, r.storage_days,
           r.risk_label, r.is_simulated, r.source
    FROM sensor_readings r
    JOIN storage_units u ON u.id = r.unit_id
    ${whereClause}
    ORDER BY r.timestamp ASC, r.id ASC
    ${limitClause}
  `;

  const rows = db.prepare(sql).all(...params) as Array<
    Omit<SensorReading, 'is_simulated'> & { is_simulated: number }
  >;

  // Enrich with 24h rolling delta per unit cleanly
  const byUnit = new Map<string, SensorReading[]>();
  const enriched: SensorReading[] = [];

  for (const row of rows) {
    const reading: SensorReading = {
      ...row,
      is_simulated: Boolean(row.is_simulated),
    };
    const list = byUnit.get(reading.unit_id) ?? [];
    const currentMs = new Date(reading.timestamp).getTime();

    // Find closest prior reading ~24h ago (or earliest available within prior window)
    let ref: SensorReading | undefined;
    for (let idx = list.length - 1; idx >= 0; idx--) {
      const diffHours = (currentMs - new Date(list[idx].timestamp).getTime()) / 3600000;
      if (diffHours >= 18) {
        ref = list[idx];
        break;
      }
    }
    if (!ref && list.length > 0) {
      ref = list[Math.max(0, list.length - 4)];
    }

    reading.temp_delta_24h = ref ? Number((reading.temperature - ref.temperature).toFixed(2)) : 0;
    reading.humidity_delta_24h = ref ? Number((reading.humidity - ref.humidity).toFixed(2)) : 0;
    reading.moisture_delta_24h = ref ? Number((reading.moisture - ref.moisture).toFixed(2)) : 0;

    list.push(reading);
    byUnit.set(reading.unit_id, list);
    enriched.push(reading);
  }

  return enriched;
}

export function insertManualReading(input: {
  unit_id: string;
  timestamp?: string;
  temperature: number;
  humidity: number;
  moisture: number;
  co2: number | null;
  storage_days: number;
  source?: string;
}): { reading: SensorReading; alertCreated: StorageAlert | null } {
  const db = getDb();
  const unit = db
    .prepare('SELECT id, code, name, grain_type FROM storage_units WHERE id = ?')
    .get(input.unit_id) as { id: string; code: string; name: string; grain_type: GrainType } | undefined;

  if (!unit) {
    throw new Error('Selected storage unit does not exist.');
  }

  const ts = input.timestamp && !Number.isNaN(Date.parse(input.timestamp))
    ? new Date(input.timestamp).toISOString()
    : new Date().toISOString();

  // Compute 24h delta against recent history of this unit
  const recentRows = db
    .prepare(
      `SELECT temperature, humidity, moisture, timestamp
       FROM sensor_readings WHERE unit_id = ?
       ORDER BY timestamp DESC LIMIT 5`
    )
    .all(input.unit_id) as Array<{ temperature: number; humidity: number; moisture: number; timestamp: string }>;

  const ref = recentRows[recentRows.length - 1];
  const tempDelta24h = ref ? Number((input.temperature - ref.temperature).toFixed(2)) : 0;
  const humidityDelta24h = ref ? Number((input.humidity - ref.humidity).toFixed(2)) : 0;
  const moistureDelta24h = ref ? Number((input.moisture - ref.moisture).toFixed(2)) : 0;

  const riskLabel = assessConditionRiskLabel({
    grainType: unit.grain_type,
    temperature: input.temperature,
    humidity: input.humidity,
    moisture: input.moisture,
    co2: input.co2,
    storageDays: input.storage_days,
    tempDelta24h,
    moistureDelta24h,
  });

  const source = input.source ?? 'Manual Operator Entry';
  const info = db
    .prepare(
      `INSERT INTO sensor_readings (unit_id, timestamp, temperature, humidity, moisture, co2, storage_days, risk_label, is_simulated, source)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, 0, ?)`
    )
    .run(
      input.unit_id,
      ts,
      input.temperature,
      input.humidity,
      input.moisture,
      input.co2,
      input.storage_days,
      riskLabel,
      source
    );

  const readingId = Number(info.lastInsertRowid);
  let alertCreated: StorageAlert | null = null;

  if (riskLabel === 'Warning' || riskLabel === 'Critical') {
    const title =
      riskLabel === 'Critical'
        ? `Critical Storage-Condition Risk in ${unit.code}`
        : `Warning Storage-Condition Risk in ${unit.code}`;
    const message = `Recorded ${unit.grain_type} conditions: ${input.temperature.toFixed(1)}°C, ${input.humidity.toFixed(1)}% RH, ${input.moisture.toFixed(1)}% moisture${input.co2 !== null ? `, ${Math.round(input.co2)} ppm CO₂` : ''}.`;
    const alertInfo = db
      .prepare(
        `INSERT INTO alerts (unit_id, reading_id, severity, title, message, created_at, acknowledged, is_simulated)
         VALUES (?, ?, ?, ?, ?, ?, 0, 0)`
      )
      .run(input.unit_id, readingId, riskLabel, title, message, ts);

    alertCreated = {
      id: Number(alertInfo.lastInsertRowid),
      unit_id: unit.id,
      unit_code: unit.code,
      unit_name: unit.name,
      grain_type: unit.grain_type,
      reading_id: readingId,
      severity: riskLabel,
      title,
      message,
      created_at: ts,
      acknowledged: false,
      is_simulated: false,
    };
  }

  return {
    reading: {
      id: readingId,
      unit_id: unit.id,
      unit_code: unit.code,
      unit_name: unit.name,
      grain_type: unit.grain_type,
      timestamp: ts,
      temperature: input.temperature,
      humidity: input.humidity,
      moisture: input.moisture,
      co2: input.co2,
      storage_days: input.storage_days,
      temp_delta_24h: tempDelta24h,
      humidity_delta_24h: humidityDelta24h,
      moisture_delta_24h: moistureDelta24h,
      risk_label: riskLabel,
      is_simulated: false,
      source,
    },
    alertCreated,
  };
}

export function listRecentAlerts(limit = 12): StorageAlert[] {
  const db = getDb();
  const rows = db
    .prepare(
      `SELECT a.id, a.unit_id, u.code as unit_code, u.name as unit_name, u.grain_type,
              a.reading_id, a.severity, a.title, a.message, a.created_at, a.acknowledged, a.is_simulated
       FROM alerts a
       JOIN storage_units u ON u.id = a.unit_id
       ORDER BY a.created_at DESC, a.id DESC
       LIMIT ?`
    )
    .all(limit) as Array<
    Omit<StorageAlert, 'acknowledged' | 'is_simulated'> & { acknowledged: number; is_simulated: number }
  >;

  return rows.map((r) => ({
    ...r,
    acknowledged: Boolean(r.acknowledged),
    is_simulated: Boolean(r.is_simulated),
  }));
}

export function acknowledgeAlert(alertId: number): boolean {
  const db = getDb();
  const res = db.prepare('UPDATE alerts SET acknowledged = 1 WHERE id = ?').run(alertId);
  return res.changes > 0;
}
