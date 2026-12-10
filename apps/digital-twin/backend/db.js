// SQLite persistence for the factory showroom.
// A single file database at data/showroom.db — nothing else to configure.
const path = require('path');
const fs = require('fs');
const { DatabaseSync } = require('node:sqlite');

// DB_PATH overrides the location (used by the automated tests).
const DB_PATH = process.env.DB_PATH || path.join(__dirname, 'data', 'showroom.db');
const DATA_DIR = path.dirname(DB_PATH);
if (!fs.existsSync(DATA_DIR)) fs.mkdirSync(DATA_DIR, { recursive: true });

const UPLOADS_DIR = path.join(__dirname, 'uploads', 'custom');
if (!fs.existsSync(UPLOADS_DIR)) fs.mkdirSync(UPLOADS_DIR, { recursive: true });

const db = new DatabaseSync(DB_PATH);
db.exec('PRAGMA journal_mode = WAL');
db.exec('PRAGMA foreign_keys = ON');
db.exec('PRAGMA journal_size_limit = 8388608'); // keep the -wal file small (8 MB) after big writes

db.exec(`
  CREATE TABLE IF NOT EXISTS nodes (
    id         INTEGER PRIMARY KEY AUTOINCREMENT,
    type       TEXT    NOT NULL,
    name       TEXT    NOT NULL,
    x          REAL    NOT NULL,
    z          REAL    NOT NULL,
    scale      REAL    NOT NULL DEFAULT 1,
    rY         REAL    NOT NULL DEFAULT 0,
    created_at TEXT    NOT NULL DEFAULT (datetime('now'))
  );

  CREATE TABLE IF NOT EXISTS relationships (
    id            INTEGER PRIMARY KEY AUTOINCREMENT,
    from_id       INTEGER NOT NULL REFERENCES nodes(id) ON DELETE CASCADE,
    to_id         INTEGER NOT NULL REFERENCES nodes(id) ON DELETE CASCADE,
    label         TEXT    NOT NULL DEFAULT '',
    from_part_key TEXT,
    to_part_key   TEXT,
    created_at    TEXT    NOT NULL DEFAULT (datetime('now'))
  );

  -- Accounts. Two roles: 'admin' (manage users, upload/edit asset library,
  -- edit component detail sheets, clear the scene) and 'user' (place, move,
  -- connect, delete scene contents). Anonymous visitors can still view the
  -- scene read-only.
  CREATE TABLE IF NOT EXISTS users (
    id            INTEGER PRIMARY KEY AUTOINCREMENT,
    username      TEXT    NOT NULL UNIQUE,
    password_hash TEXT    NOT NULL,
    role          TEXT    NOT NULL DEFAULT 'user' CHECK(role IN ('admin','user')),
    created_at    TEXT    NOT NULL DEFAULT (datetime('now'))
  );

  CREATE TABLE IF NOT EXISTS sessions (
    token      TEXT PRIMARY KEY,
    user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    created_at TEXT    NOT NULL DEFAULT (datetime('now')),
    expires_at TEXT    NOT NULL
  );

  -- User-uploaded 3D components. Each becomes draggable in the palette
  -- exactly like the bundled factory assets, referenced by asset_key
  -- (e.g. "custom-7") from nodes.type.
  CREATE TABLE IF NOT EXISTS custom_assets (
    id           INTEGER PRIMARY KEY AUTOINCREMENT,
    asset_key    TEXT    NOT NULL UNIQUE,
    name         TEXT    NOT NULL,
    file_path    TEXT    NOT NULL,
    color        TEXT    NOT NULL DEFAULT '#2563EB',
    uploaded_by  INTEGER REFERENCES users(id) ON DELETE SET NULL,
    created_at   TEXT    NOT NULL DEFAULT (datetime('now'))
  );

  -- Spec-sheet / "digital twin" detail data shown in the component detail
  -- panel. Keyed by asset_type, which matches either a built-in
  -- FACTORY_ASSETS id (e.g. "cnc") or a custom_assets.asset_key.
  CREATE TABLE IF NOT EXISTS asset_details (
    asset_type    TEXT PRIMARY KEY,
    manufacturer  TEXT NOT NULL DEFAULT '',
    model_number  TEXT NOT NULL DEFAULT '',
    category      TEXT NOT NULL DEFAULT '',
    description   TEXT NOT NULL DEFAULT '',
    specs_json    TEXT NOT NULL DEFAULT '[]',
    manual_url    TEXT NOT NULL DEFAULT '',
    image_url     TEXT NOT NULL DEFAULT '',
    updated_at    TEXT NOT NULL DEFAULT (datetime('now'))
  );

  -- Per-asset-type sensor definition: what the sensor is called, its unit,
  -- and the two thresholds that split readings into green / yellow / red.
  -- A reading below green_max is green, below yellow_max is yellow,
  -- anything at or above yellow_max is red. Admin-editable.
  CREATE TABLE IF NOT EXISTS sensor_config (
    asset_type    TEXT PRIMARY KEY,
    sensor_name   TEXT NOT NULL DEFAULT 'Sensor value',
    unit          TEXT NOT NULL DEFAULT '',
    green_max     REAL NOT NULL DEFAULT 70,
    yellow_max    REAL NOT NULL DEFAULT 90,
    sim_min       REAL NOT NULL DEFAULT 0,
    sim_max       REAL NOT NULL DEFAULT 120,
    updated_at    TEXT NOT NULL DEFAULT (datetime('now'))
  );

  -- Latest sensor reading per *placed* node (one row per node — this is a
  -- "current value" table, not a time-series log). Deleted automatically
  -- when the node itself is removed.
  CREATE TABLE IF NOT EXISTS sensor_readings (
    node_id       INTEGER PRIMARY KEY REFERENCES nodes(id) ON DELETE CASCADE,
    value         REAL NOT NULL,
    updated_at    TEXT NOT NULL DEFAULT (datetime('now'))
  );

  -- Maps a placed node to a stable external sensor identifier (e.g. a
  -- SensorSim/FORGE tag name like "CNC1.SpindleTemp"). External pushers
  -- send readings against this key, not the internal node id, since the
  -- key is something an admin assigns once and doesn't change if the
  -- scene is rebuilt. "protocol" is informational only (rest/mqtt/opcua/
  -- modbus/tcp) — whatever bridge is pushing translates into the same
  -- REST ingest call either way.
  CREATE TABLE IF NOT EXISTS sensor_sources (
    node_id       INTEGER PRIMARY KEY REFERENCES nodes(id) ON DELETE CASCADE,
    source_key    TEXT    NOT NULL UNIQUE,
    protocol      TEXT    NOT NULL DEFAULT 'rest',
    created_at    TEXT    NOT NULL DEFAULT (datetime('now'))
  );

  -- Per-component-PART sensor definition, one level more granular than
  -- sensor_config above. Keyed by (asset_type, part_key) where part_key is
  -- the stable glTF mesh/node name inside that asset's .glb (e.g. the CNC
  -- Machine model's "Object_16" mesh = its spindle motor). Every placed
  -- instance of that asset type shares the same part definition, same as
  -- sensor_config does for whole-model sensors.
  CREATE TABLE IF NOT EXISTS part_sensor_config (
    asset_type    TEXT NOT NULL,
    part_key      TEXT NOT NULL,
    part_name     TEXT NOT NULL,
    sensor_name   TEXT NOT NULL DEFAULT 'Sensor value',
    unit          TEXT NOT NULL DEFAULT '',
    green_max     REAL NOT NULL DEFAULT 70,
    yellow_max    REAL NOT NULL DEFAULT 90,
    sim_min       REAL NOT NULL DEFAULT 0,
    sim_max       REAL NOT NULL DEFAULT 120,
    updated_at    TEXT NOT NULL DEFAULT (datetime('now')),
    PRIMARY KEY (asset_type, part_key)
  );

  -- Latest simulated reading per placed node PER PART. The built-in
  -- simulator (see server.js) writes here on a timer for every part of
  -- every placed node whose asset type has part_sensor_config rows, so
  -- readings change live with no external pusher required.
  CREATE TABLE IF NOT EXISTS part_sensor_readings (
    node_id       INTEGER NOT NULL REFERENCES nodes(id) ON DELETE CASCADE,
    part_key      TEXT    NOT NULL,
    value         REAL    NOT NULL,
    updated_at    TEXT    NOT NULL DEFAULT (datetime('now')),
    PRIMARY KEY (node_id, part_key)
  );

  -- Fixed physical part list per asset type (the stable glTF mesh names,
  -- e.g. "Object_16" = the CNC's spindle motor). This no longer carries
  -- any sensor definition itself — it's just "this part exists on this
  -- model" — so it never needs editing, only the catalog/map below do.
  CREATE TABLE IF NOT EXISTS parts (
    asset_type    TEXT NOT NULL,
    part_key      TEXT NOT NULL,
    part_name     TEXT NOT NULL,
    PRIMARY KEY (asset_type, part_key)
  );

  -- Reusable sensor definitions an admin builds up per asset type (e.g.
  -- "Spindle Temperature", °C, green<55/yellow<75). Independent of any
  -- particular part — the same catalog entry can be matched to more than
  -- one part, or to none yet.
  CREATE TABLE IF NOT EXISTS sensor_catalog (
    id            INTEGER PRIMARY KEY AUTOINCREMENT,
    asset_type    TEXT    NOT NULL,
    sensor_name   TEXT    NOT NULL DEFAULT 'Sensor value',
    unit          TEXT    NOT NULL DEFAULT '',
    green_max     REAL    NOT NULL DEFAULT 70,
    yellow_max    REAL    NOT NULL DEFAULT 90,
    sim_min       REAL    NOT NULL DEFAULT 0,
    sim_max       REAL    NOT NULL DEFAULT 120,
    created_at    TEXT    NOT NULL DEFAULT (datetime('now')),
    updated_at    TEXT    NOT NULL DEFAULT (datetime('now'))
  );

  -- Which catalog sensor (if any) actually reports on which part. Admin-
  -- editable match; a part with no row here (or sensor_id NULL) is simply
  -- unassigned and stays untinted.
  CREATE TABLE IF NOT EXISTS part_sensor_map (
    node_id       INTEGER NOT NULL REFERENCES nodes(id) ON DELETE CASCADE,
    part_key      TEXT    NOT NULL,
    sensor_id     INTEGER REFERENCES sensor_catalog(id) ON DELETE SET NULL,
    updated_at    TEXT    NOT NULL DEFAULT (datetime('now')),
    PRIMARY KEY (node_id, part_key)
  );

  -- Plant hierarchy: Plant -> Bay/Line -> Machine. A node (placed model)
  -- can optionally sit under a bay/line via nodes.plant_id. This table
  -- only holds the organizational tree itself (Plants and Bays/Lines);
  -- the actual machines are still rows in the nodes table.
  CREATE TABLE IF NOT EXISTS plants (
    id         INTEGER PRIMARY KEY AUTOINCREMENT,
    parent_id  INTEGER REFERENCES plants(id) ON DELETE CASCADE,
    name       TEXT    NOT NULL,
    kind       TEXT    NOT NULL DEFAULT 'plant' CHECK(kind IN ('plant','bay')),
    created_at TEXT    NOT NULL DEFAULT (datetime('now'))
  );

  -- Time-series log of whole-node sensor readings, appended on every
  -- simulator/ingest write. Powers the history endpoint behind the
  -- Temperature/Vibration/Energy line charts. Trimmed periodically so it
  -- doesn't grow unbounded (see trimSensorHistory below).
  CREATE TABLE IF NOT EXISTS sensor_history (
    id         INTEGER PRIMARY KEY AUTOINCREMENT,
    node_id    INTEGER NOT NULL REFERENCES nodes(id) ON DELETE CASCADE,
    part_key   TEXT,
    value      REAL    NOT NULL,
    recorded_at TEXT   NOT NULL DEFAULT (datetime('now'))
  );
  CREATE INDEX IF NOT EXISTS idx_sensor_history_node_time ON sensor_history(node_id, recorded_at);

  -- Alerts raised when a reading crosses its configured green/yellow
  -- threshold. One "active" alert per (node, part) at a time; it's
  -- auto-resolved when the value drops back into the green zone, and a
  -- fresh row is opened if it crosses out again later.
  CREATE TABLE IF NOT EXISTS alerts (
    id           INTEGER PRIMARY KEY AUTOINCREMENT,
    node_id      INTEGER NOT NULL REFERENCES nodes(id) ON DELETE CASCADE,
    part_key     TEXT,
    severity     TEXT    NOT NULL CHECK(severity IN ('critical','warning','info')),
    message      TEXT    NOT NULL,
    value        REAL    NOT NULL,
    threshold    REAL    NOT NULL,
    status       TEXT    NOT NULL DEFAULT 'active' CHECK(status IN ('active','resolved')),
    acknowledged INTEGER NOT NULL DEFAULT 0,
    created_at   TEXT    NOT NULL DEFAULT (datetime('now')),
    resolved_at  TEXT
  );
  CREATE INDEX IF NOT EXISTS idx_alerts_status ON alerts(status);
  CREATE INDEX IF NOT EXISTS idx_alerts_node ON alerts(node_id, part_key);

  -- One row per calendar day (+ optional node_id for a per-asset
  -- breakdown; NULL node_id = whole-plant rollup) holding the OEE
  -- components. availability/performance/quality are 0-1 fractions;
  -- oee = their product * 100, stored for convenience.
  CREATE TABLE IF NOT EXISTS oee_daily (
    date         TEXT    NOT NULL,
    node_id      INTEGER REFERENCES nodes(id) ON DELETE CASCADE,
    availability REAL    NOT NULL,
    performance  REAL    NOT NULL,
    quality      REAL    NOT NULL,
    oee          REAL    NOT NULL,
    updated_at   TEXT    NOT NULL DEFAULT (datetime('now')),
    PRIMARY KEY (date, node_id)
  );

  CREATE TABLE IF NOT EXISTS settings (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL
  );
`);

// Migration: nodes.plant_id (organizational placement under a Bay/Line),
// added after nodes already existed in older databases.
const nodeColsForPlant = db.prepare("PRAGMA table_info(nodes)").all();
if (!nodeColsForPlant.some(c => c.name === 'plant_id')) {
  db.exec('ALTER TABLE nodes ADD COLUMN plant_id INTEGER REFERENCES plants(id) ON DELETE SET NULL');
}

// Migration: part_sensor_map changed from asset_type to node_id.
// Drop the table and recreate it if it has the old asset_type column.
const partSensorMapCols = db.prepare("PRAGMA table_info(part_sensor_map)").all();
if (partSensorMapCols.some(c => c.name === 'asset_type')) {
  db.exec('DROP TABLE part_sensor_map');
  db.exec(`
    CREATE TABLE part_sensor_map (
      node_id       INTEGER NOT NULL REFERENCES nodes(id) ON DELETE CASCADE,
      part_key      TEXT    NOT NULL,
      sensor_id     INTEGER REFERENCES sensor_catalog(id) ON DELETE SET NULL,
      updated_at    TEXT    NOT NULL DEFAULT (datetime('now')),
      PRIMARY KEY (node_id, part_key)
    )
  `);
}

// Migration: plants table geographic attributes
const plantCols = db.prepare("PRAGMA table_info(plants)").all().map(c => c.name);
if (!plantCols.includes('city')) db.exec("ALTER TABLE plants ADD COLUMN city TEXT DEFAULT 'Indore'");
if (!plantCols.includes('country')) db.exec("ALTER TABLE plants ADD COLUMN country TEXT DEFAULT 'India'");
if (!plantCols.includes('lat')) db.exec("ALTER TABLE plants ADD COLUMN lat REAL DEFAULT 22.7196");
if (!plantCols.includes('lng')) db.exec("ALTER TABLE plants ADD COLUMN lng REAL DEFAULT 75.8577");
if (!plantCols.includes('status')) db.exec("ALTER TABLE plants ADD COLUMN status TEXT DEFAULT 'operational'");

// Update older "Main Plant" references to "Indore Smart Plant"
db.exec("UPDATE plants SET name = 'Indore Smart Plant', city = 'Indore', country = 'India', lat = 22.7196, lng = 75.8577 WHERE parent_id IS NULL AND (name = 'Main Plant' OR name = 'Factory Showroom')");

// Seed a small default Plant -> Bay hierarchy once, so the dashboard's
// Plant/Bay/Machine dropdown isn't empty on a fresh install. Admins can
// rename/add via the plants endpoints afterwards.
const plantCount = db.prepare('SELECT COUNT(*) AS n FROM plants').get().n;
if (plantCount === 0) {
  const insertPlant = db.prepare("INSERT INTO plants (parent_id, name, kind, city, country, lat, lng, status) VALUES (?, ?, ?, ?, ?, ?, ?, ?)");
  const indorePlantId = insertPlant.run(null, 'Indore Smart Plant', 'plant', 'Indore', 'India', 22.7196, 75.8577, 'operational').lastInsertRowid;
  insertPlant.run(indorePlantId, 'Machining Bay A', 'bay', 'Indore', 'India', 22.7196, 75.8577, 'operational');
  insertPlant.run(indorePlantId, 'Assembly Line 1', 'bay', 'Indore', 'India', 22.7196, 75.8577, 'operational');
}

// Ensure at least 3 global plants exist in the database (Indore, Stuttgart, Detroit)
const stuttgartExists = db.prepare("SELECT id FROM plants WHERE city = 'Stuttgart'").get();
if (!stuttgartExists) {
  const insertPlant = db.prepare("INSERT INTO plants (parent_id, name, kind, city, country, lat, lng, status) VALUES (?, ?, ?, ?, ?, ?, ?, ?)");
  const stuttgartId = insertPlant.run(null, 'Stuttgart Advanced Plant', 'plant', 'Stuttgart', 'Germany', 48.7758, 9.1829, 'operational').lastInsertRowid;
  insertPlant.run(stuttgartId, 'Robotics Cell 4', 'bay', 'Stuttgart', 'Germany', 48.7758, 9.1829, 'operational');
  insertPlant.run(stuttgartId, 'Precision Milling Line', 'bay', 'Stuttgart', 'Germany', 48.7758, 9.1829, 'operational');
}

const detroitExists = db.prepare("SELECT id FROM plants WHERE city = 'Detroit'").get();
if (!detroitExists) {
  const insertPlant = db.prepare("INSERT INTO plants (parent_id, name, kind, city, country, lat, lng, status) VALUES (?, ?, ?, ?, ?, ?, ?, ?)");
  const detroitId = insertPlant.run(null, 'Detroit Assembly Plant', 'plant', 'Detroit', 'USA', 42.3314, -83.0458, 'operational').lastInsertRowid;
  insertPlant.run(detroitId, 'Powertrain Bay 2', 'bay', 'Detroit', 'USA', 42.3314, -83.0458, 'operational');
  insertPlant.run(detroitId, 'Stamping Line Alpha', 'bay', 'Detroit', 'USA', 42.3314, -83.0458, 'operational');
}

// Seed 6 days of plausible OEE history (today's row is computed live by
// the server's OEE tick) so the 7-day trend chart has data immediately
// on a fresh install rather than a single point.
const oeeCount = db.prepare('SELECT COUNT(*) AS n FROM oee_daily').get().n;
if (oeeCount === 0) {
  const insertOee = db.prepare(`
    INSERT INTO oee_daily (date, node_id, availability, performance, quality, oee)
    VALUES (@date, NULL, @availability, @performance, @quality, @oee)
  `);
  for (let i = 6; i >= 1; i--) {
    const d = new Date(Date.now() - i * 86400000).toISOString().slice(0, 10);
    const availability = 0.86 + Math.random() * 0.1;
    const performance = 0.82 + Math.random() * 0.12;
    const quality = 0.93 + Math.random() * 0.06;
    const oee = Math.round(availability * performance * quality * 10000) / 100;
    insertOee.run({ date: d, availability, performance, quality, oee });
  }
}

// ---------------------------------------------------------------------------
// Sites: link the six sites shown on the globe / regional view (frontend
// keys alpha…sigma) to rows in `plants`, so live machines, alerts and OEE
// can be reported per site. Idempotent: safe on new and existing DBs.
// ---------------------------------------------------------------------------
if (!db.prepare('PRAGMA table_info(plants)').all().some((c) => c.name === 'site_key')) {
  db.exec('ALTER TABLE plants ADD COLUMN site_key TEXT');
}
db.exec('CREATE UNIQUE INDEX IF NOT EXISTS idx_plants_site_key ON plants(site_key) WHERE site_key IS NOT NULL');

const SITES = [
  // key, existing-plant city (null = always create), name, city, country, lat, lng, status
  ['alpha', 'Indore', 'Alpha IoT Hub', 'Indore', 'India', 22.7196, 75.8577, 'operational'],
  ['beta', null, 'Beta Edge Facility', 'Pune', 'India', 18.5204, 73.8567, 'operational'],
  ['gamma', null, 'Gamma Sensor Network', 'Hyderabad', 'India', 17.385, 78.4867, 'maintenance'],
  ['delta', null, 'Delta Compute Center', 'Bengaluru', 'India', 12.9716, 77.5946, 'operational'],
  ['omega', 'Stuttgart', 'Omega Automated Facility', 'Stuttgart', 'Germany', 48.7758, 9.1829, 'operational'],
  ['sigma', 'Detroit', 'Sigma Robotics Hub', 'Detroit', 'USA', 42.3314, -83.0458, 'operational'],
  // United Arab Emirates: three factories
  ['zeta', null, 'Zeta Smart Factory', 'Dubai (Jebel Ali)', 'UAE', 25.0118, 55.1336, 'operational'],
  ['eta', null, 'Eta Precision Works', 'Abu Dhabi (KIZAD)', 'UAE', 24.7660, 54.8070, 'operational'],
  ['theta', null, 'Theta Assembly Hub', 'Sharjah', 'UAE', 25.3463, 55.4209, 'operational'],
];
for (const [key, existingCity, name, city, country, lat, lng, status] of SITES) {
  if (db.prepare('SELECT 1 FROM plants WHERE site_key = ?').get(key)) continue;
  const existing = existingCity
    ? db.prepare("SELECT id FROM plants WHERE parent_id IS NULL AND kind = 'plant' AND city = ? AND site_key IS NULL ORDER BY id LIMIT 1").get(existingCity)
    : null;
  if (existing) {
    db.prepare('UPDATE plants SET site_key = ? WHERE id = ?').run(key, existing.id);
  } else {
    db.prepare("INSERT INTO plants (parent_id, name, kind, city, country, lat, lng, status, site_key) VALUES (NULL, ?, 'plant', ?, ?, ?, ?, ?, ?)")
      .run(name, city, country, lat, lng, status, key);
  }
}

// Daily OEE per site (oee_daily.node_id references nodes, so sites get
// their own table). Written by the OEE tick in server.js.
db.exec(`
  CREATE TABLE IF NOT EXISTS plant_oee_daily (
    date         TEXT    NOT NULL,
    plant_id     INTEGER NOT NULL REFERENCES plants(id) ON DELETE CASCADE,
    availability REAL    NOT NULL,
    performance  REAL    NOT NULL,
    quality      REAL    NOT NULL,
    oee          REAL    NOT NULL,
    updated_at   TEXT    NOT NULL DEFAULT (datetime('now')),
    PRIMARY KEY (date, plant_id)
  );
`);
// The HQ site hosts the factory showroom, so it inherits the existing
// plant-wide history the first time (gives its 7-day chart real points).
{
  const hq = db.prepare("SELECT id FROM plants WHERE site_key = 'alpha'").get();
  const hasRows = hq && db.prepare('SELECT 1 FROM plant_oee_daily WHERE plant_id = ? LIMIT 1').get(hq.id);
  if (hq && !hasRows) {
    db.prepare(`
      INSERT OR IGNORE INTO plant_oee_daily (date, plant_id, availability, performance, quality, oee)
      SELECT date, ?, availability, performance, quality, oee FROM oee_daily WHERE node_id IS NULL
    `).run(hq.id);
  }
}

// Migration: existing databases created before per-node scale existed
// won't have picked up the column from CREATE TABLE IF NOT EXISTS (that
// clause is a no-op once the table already exists). Add it if missing.
const nodeCols = db.prepare("PRAGMA table_info(nodes)").all();
if (!nodeCols.some(c => c.name === 'scale')) {
  db.exec('ALTER TABLE nodes ADD COLUMN scale REAL NOT NULL DEFAULT 1');
}

// ------------------------------------------------------------------
// Seed the CNC Machine's 14 clickable parts, once, if the table is
// empty. The bundled cnc-machine.glb ships with generic mesh names
// (Object_4, Object_8, ...) — these are the stable keys — mapped here
// to human-readable part names and a plausible sensor per part so the
// showroom has a live digital twin out of the box. Admins can still
// retune name/unit/thresholds per part via PUT /api/parts/config/:type/:partKey.
// ------------------------------------------------------------------
const partConfigCount = db.prepare('SELECT COUNT(*) AS n FROM part_sensor_config').get().n;
if (partConfigCount === 0) {
  const CNC_PARTS = [
    { partKey: 'Object_4',  partName: 'Base Frame',       sensorName: 'Base Vibration',        unit: 'mm/s', greenMax: 2,   yellowMax: 4,   simMin: 0,  simMax: 6   },
    { partKey: 'Object_8',  partName: 'Column',           sensorName: 'Structural Strain',      unit: 'µɛ',   greenMax: 150, yellowMax: 300, simMin: 0,  simMax: 450 },
    { partKey: 'Object_14', partName: 'Spindle Head',     sensorName: 'Spindle Temperature',    unit: '°C',   greenMax: 55,  yellowMax: 75,  simMin: 20, simMax: 100 },
    { partKey: 'Object_16', partName: 'Spindle Motor',    sensorName: 'Motor Current',          unit: 'A',    greenMax: 8,   yellowMax: 12,  simMin: 0,  simMax: 16  },
    { partKey: 'Object_24', partName: 'Tool Turret',      sensorName: 'Turret RPM',             unit: 'k RPM',greenMax: 6,   yellowMax: 9,   simMin: 0,  simMax: 12  },
    { partKey: 'Object_30', partName: 'X-Axis Rail',      sensorName: 'Rail Vibration',         unit: 'mm/s', greenMax: 1.5, yellowMax: 3,   simMin: 0,  simMax: 5   },
    { partKey: 'Object_32', partName: 'Y-Axis Rail',      sensorName: 'Rail Vibration',         unit: 'mm/s', greenMax: 1.5, yellowMax: 3,   simMin: 0,  simMax: 5   },
    { partKey: 'Object_39', partName: 'Z-Axis Column',    sensorName: 'Position Error',         unit: 'µm',   greenMax: 10,  yellowMax: 25,  simMin: 0,  simMax: 40  },
    { partKey: 'Object_41', partName: 'Coolant Nozzle',   sensorName: 'Coolant Pressure',       unit: 'bar',  greenMax: 4,   yellowMax: 6,   simMin: 0,  simMax: 8   },
    { partKey: 'Object_43', partName: 'Control Cabinet',  sensorName: 'Cabinet Temperature',    unit: '°C',   greenMax: 40,  yellowMax: 55,  simMin: 15, simMax: 70  },
    { partKey: 'Object_45', partName: 'Chuck',            sensorName: 'Clamping Force Variance',unit: '%',    greenMax: 5,   yellowMax: 10,  simMin: 0,  simMax: 15  },
    { partKey: 'Object_47', partName: 'Chip Conveyor',    sensorName: 'Conveyor Motor Load',    unit: '%',    greenMax: 60,  yellowMax: 80,  simMin: 0,  simMax: 100 },
    { partKey: 'Object_48', partName: 'Enclosure Door',   sensorName: 'Seal Vibration',         unit: 'mm/s', greenMax: 1,   yellowMax: 2,   simMin: 0,  simMax: 3   },
    { partKey: 'Object_50', partName: 'Work Table',       sensorName: 'Table Load',             unit: 'kg',   greenMax: 150, yellowMax: 220, simMin: 0,  simMax: 300 },
  ];
  const insertPart = db.prepare(`
    INSERT INTO part_sensor_config (asset_type, part_key, part_name, sensor_name, unit, green_max, yellow_max, sim_min, sim_max)
    VALUES ('cnc', @partKey, @partName, @sensorName, @unit, @greenMax, @yellowMax, @simMin, @simMax)
  `);
  for (const p of CNC_PARTS) insertPart.run(p);
}

// Same idea for the Industrial Milling Machine (same parts as CNC) and Robotic Arm (9 parts) — plausible sensor per mesh, keyed to
// each model's real glTF mesh names, seeded once if empty.

// Fix incorrect part keys from previous versions
db.exec("DELETE FROM part_sensor_config WHERE asset_type = 'indmill'");
const INDMILL_PARTS = [
  { partKey: '0', partName: 'Main Body', sensorName: 'Overall Vibration', unit: 'mm/s', greenMax: 2, yellowMax: 4, simMin: 0, simMax: 6 }
];
const insertIndMillPart = db.prepare(`
  INSERT INTO part_sensor_config (asset_type, part_key, part_name, sensor_name, unit, green_max, yellow_max, sim_min, sim_max)
  VALUES ('indmill', @partKey, @partName, @sensorName, @unit, @greenMax, @yellowMax, @simMin, @simMax)
`);
for (const p of INDMILL_PARTS) insertIndMillPart.run(p);

// One-time migration: remap arm part keys to numeric indices.
// Guarded so it only runs once, avoiding UNIQUE constraint errors on restart.
const armMigDone = db.prepare("SELECT value FROM settings WHERE key = 'arm_index_migration'").get();
if (!armMigDone) {
  // Wipe old arm data completely to avoid key collisions, then let the
  // seed block below re-create it with clean numeric keys.
  db.exec("DELETE FROM part_sensor_config WHERE asset_type = 'arm'");
  db.exec(`DELETE FROM part_sensor_map WHERE node_id IN (
    SELECT id FROM nodes WHERE type = 'arm'
  )`);
  db.prepare("INSERT INTO settings (key, value) VALUES ('arm_index_migration', '1')").run();
}

const armPartCount = db.prepare("SELECT COUNT(*) AS n FROM part_sensor_config WHERE asset_type = 'arm'").get().n;
if (armPartCount === 0) {
  const ARM_PARTS = [
    { partKey: '0',   partName: 'Base',            sensorName: 'Base Vibration',      unit: 'mm/s', greenMax: 1.5, yellowMax: 3,  simMin: 0, simMax: 5  },
    { partKey: '1',   partName: 'Shoulder Joint',  sensorName: 'Joint Torque',          unit: 'Nm',   greenMax: 40,  yellowMax: 65, simMin: 0, simMax: 90 },
    { partKey: '2', partName: 'Upper Arm',       sensorName: 'Strain',                unit: 'µɛ',   greenMax: 120, yellowMax: 250,simMin: 0, simMax: 380},
    { partKey: '3', partName: 'Elbow Joint',     sensorName: 'Joint Torque',          unit: 'Nm',   greenMax: 30,  yellowMax: 50, simMin: 0, simMax: 70 },
    { partKey: '4', partName: 'Forearm',         sensorName: 'Strain',                unit: 'µɛ',   greenMax: 100, yellowMax: 200,simMin: 0, simMax: 320},
    { partKey: '5', partName: 'Wrist Joint',     sensorName: 'Joint Temperature',     unit: '°C',   greenMax: 45,  yellowMax: 65, simMin: 20,simMax: 90 },
    { partKey: '6', partName: 'Gripper Mount',   sensorName: 'Motor Current',         unit: 'A',    greenMax: 5,   yellowMax: 8,  simMin: 0, simMax: 12 },
    { partKey: '7', partName: 'Gripper Jaw A',   sensorName: 'Clamping Force',        unit: 'N',    greenMax: 80,  yellowMax: 120,simMin: 0, simMax: 160},
    { partKey: '8', partName: 'Gripper Jaw B',   sensorName: 'Clamping Force',        unit: 'N',    greenMax: 80,  yellowMax: 120,simMin: 0, simMax: 160},
  ];
  const insertArmPart = db.prepare(`
    INSERT INTO part_sensor_config (asset_type, part_key, part_name, sensor_name, unit, green_max, yellow_max, sim_min, sim_max)
    VALUES ('arm', @partKey, @partName, @sensorName, @unit, @greenMax, @yellowMax, @simMin, @simMax)
  `);
  for (const p of ARM_PARTS) insertArmPart.run(p);
}



// ------------------------------------------------------------------
// One-time migration: the old part_sensor_config table baked a single
// sensor definition directly onto each part (no reuse, no "unassigned"
// state). The new design splits that into three pieces — parts (fixed),
// sensor_catalog (reusable definitions), part_sensor_map (which sensor,
// if any, is matched to which part). Run once, only if `parts` is still
// empty, so it never clobbers anything an admin has since changed via
// the new catalog UI.
// ------------------------------------------------------------------
const partsCount = db.prepare('SELECT COUNT(*) AS n FROM parts').get().n;
if (partsCount === 0) {
  const oldRows = db.prepare('SELECT * FROM part_sensor_config ORDER BY rowid').all();
  const insertPart = db.prepare('INSERT INTO parts (asset_type, part_key, part_name) VALUES (?, ?, ?)');
  const insertSensor = db.prepare(`
    INSERT INTO sensor_catalog (asset_type, sensor_name, unit, green_max, yellow_max, sim_min, sim_max)
    VALUES (@asset_type, @sensor_name, @unit, @green_max, @yellow_max, @sim_min, @sim_max)
  `);
  const lastId = db.prepare('SELECT last_insert_rowid() AS id');
  if (oldRows.length) {
    db.exec('BEGIN');
    try {
      for (const row of oldRows) {
        insertPart.run(row.asset_type, row.part_key, row.part_name);
        // Seed the catalog with a plausible starting sensor per part so
        // there's something to pick from — but deliberately do NOT match
        // it to the part. Admins assign every match by hand via the
        // Configure modal's dropdown; nothing is pre-wired.
        insertSensor.run({
          asset_type: row.asset_type,
          sensor_name: row.sensor_name,
          unit: row.unit,
          green_max: row.green_max,
          yellow_max: row.yellow_max,
          sim_min: row.sim_min,
          sim_max: row.sim_max,
        });
      }
      db.exec('COMMIT');
    } catch (e) {
      db.exec('ROLLBACK');
      throw e;
    }
  }
}

// Ensure the `parts` and `sensor_catalog` tables include rows for indmill
// and arm. The original migration above only runs once (when parts is
// empty), so if indmill/arm config was added later, those rows are missing
// from the `parts` table that the API actually queries.
// (skipped once the pre-configured sensor sets in sensor-profiles.js own the parts and sensors;
// it used to add the arm / indmill sensors again at every start)
const sensorProfilesApplied = !!db.prepare("SELECT value FROM settings WHERE key = 'sensor_profiles'").get();
if (!sensorProfilesApplied) {
  const syncTypes = ['indmill', 'arm'];
  const insertPartIfMissing = db.prepare(`
    INSERT OR IGNORE INTO parts (asset_type, part_key, part_name)
    VALUES (?, ?, ?)
  `);
  const insertSensorIfMissing = db.prepare(`
    INSERT OR IGNORE INTO sensor_catalog (asset_type, sensor_name, unit, green_max, yellow_max, sim_min, sim_max)
    VALUES (@asset_type, @sensor_name, @unit, @green_max, @yellow_max, @sim_min, @sim_max)
  `);
  // Also clean up stale parts rows for these types (keys that no longer
  // exist in part_sensor_config, e.g. old mesh0_mesh / Object_4 leftovers).
  for (const t of syncTypes) {
    const configs = db.prepare('SELECT * FROM part_sensor_config WHERE asset_type = ?').all(t);
    const validKeys = new Set(configs.map(c => c.part_key));
    const existingParts = db.prepare('SELECT part_key FROM parts WHERE asset_type = ?').all(t);
    for (const ep of existingParts) {
      if (!validKeys.has(ep.part_key)) {
        db.prepare('DELETE FROM parts WHERE asset_type = ? AND part_key = ?').run(t, ep.part_key);
      }
    }
    for (const row of configs) {
      insertPartIfMissing.run(row.asset_type, row.part_key, row.part_name);
      insertSensorIfMissing.run({
        asset_type: row.asset_type,
        sensor_name: row.sensor_name,
        unit: row.unit,
        green_max: row.green_max,
        yellow_max: row.yellow_max,
        sim_min: row.sim_min,
        sim_max: row.sim_max,
      });
    }
  }
}

// Migration for pre-existing databases: add the part-level relationship
// columns if this DB was created before they existed. IF NOT EXISTS in
// the CREATE TABLE above only helps brand-new databases.
const relCols = db.prepare("PRAGMA table_info(relationships)").all().map(c => c.name);
if (!relCols.includes('from_part_key')) db.exec('ALTER TABLE relationships ADD COLUMN from_part_key TEXT');
if (!relCols.includes('to_part_key')) db.exec('ALTER TABLE relationships ADD COLUMN to_part_key TEXT');

// One-time cleanup for databases that already ran the old auto-matching
// migration above (back when it paired every part with a sensor by
// default). Runs exactly once — tracked via a settings flag — so it
// never wipes out matches an admin makes going forward.
db.exec(`
  CREATE TABLE IF NOT EXISTS settings (
    key   TEXT PRIMARY KEY,
    value TEXT NOT NULL
  );
`);
const alreadyCleared = db.prepare("SELECT value FROM settings WHERE key = 'cleared_default_part_matches'").get();
if (!alreadyCleared) {
  db.exec("UPDATE part_sensor_map SET sensor_id = NULL");
  db.prepare("INSERT INTO settings (key, value) VALUES ('cleared_default_part_matches', '1')").run();
}

const nodesCols = db.prepare("PRAGMA table_info(nodes)").all().map(c => c.name);
if (!nodesCols.includes('rY')) db.exec('ALTER TABLE nodes ADD COLUMN rY REAL NOT NULL DEFAULT 0');

// Migration for part_sensor_map (asset_type -> node_id)
const psmCols = db.prepare("PRAGMA table_info(part_sensor_map)").all().map(c => c.name);
if (psmCols.includes('asset_type')) {
  db.exec('DROP TABLE part_sensor_map');
  db.exec(`
    CREATE TABLE part_sensor_map (
      node_id       INTEGER NOT NULL REFERENCES nodes(id) ON DELETE CASCADE,
      part_key      TEXT    NOT NULL,
      sensor_id     INTEGER REFERENCES sensor_catalog(id) ON DELETE SET NULL,
      updated_at    TEXT    NOT NULL DEFAULT (datetime('now')),
      PRIMARY KEY (node_id, part_key)
    )
  `);
}

// Ensure all placed parts-capable nodes have sensors mapped from sensor_catalog
// (sensor-profiles.js does this once the pre-configured sets are in place)
if (!sensorProfilesApplied) try {
  const placedNodes = db.prepare("SELECT id, type FROM nodes WHERE type IN ('cnc', 'arm', 'indmill')").all();
  const insertMap = db.prepare(`
    INSERT OR IGNORE INTO part_sensor_map (node_id, part_key, sensor_id, updated_at)
    VALUES (?, ?, ?, datetime('now'))
  `);
  for (const n of placedNodes) {
    const parts = db.prepare('SELECT part_key FROM parts WHERE asset_type = ? ORDER BY rowid').all(n.type);
    const catalog = db.prepare('SELECT id FROM sensor_catalog WHERE asset_type = ? ORDER BY id').all(n.type);
    if (parts.length && catalog.length) {
      for (let i = 0; i < parts.length; i++) {
        const sensor = catalog[i % catalog.length];
        insertMap.run(n.id, parts[i].part_key, sensor.id);
      }
    }
  }
} catch (e) {
  console.warn('Auto-map parts init error:', e);
}

// Seed a default showroom layout if the nodes table is empty.
// This gives new users an immediate, good-looking layout instead of an empty floor.
const nodesCount = db.prepare('SELECT COUNT(*) AS n FROM nodes').get().n;
if (nodesCount === 0) {
  try {
    db.exec('BEGIN');
    const insertNode = db.prepare(`
      INSERT INTO nodes (type, name, x, z, scale, rY)
      VALUES (?, ?, ?, ?, ?, ?)
    `);
    
    // Create a balanced layout of machines
    const cncId = insertNode.run('cnc', 'CNC Machine-01', 0, -2, 1.2, 0).lastInsertRowid;
    const armId = insertNode.run('arm', 'Robotic Arm-01', 2.5, -0.5, 1, -0.5).lastInsertRowid;
    const millId = insertNode.run('indmill', 'Ind Mill-01', -3, -1, 1, 0.3).lastInsertRowid;
    const cnc2Id = insertNode.run('cnc', 'CNC Machine-02', 0, 2, 1.2, 3.14).lastInsertRowid;

    // Create relationships to show material flow
    const insertRel = db.prepare(`
      INSERT INTO relationships (from_id, to_id, label)
      VALUES (?, ?, ?)
    `);
    insertRel.run(cncId, armId, 'Material Output');
    insertRel.run(millId, cncId, 'Rough to Finish');
    insertRel.run(armId, cnc2Id, 'Load Part');

    db.exec('COMMIT');
  } catch (e) {
    db.exec('ROLLBACK');
    console.warn('Default layout seed error:', e);
  }
}

// Give every site its own machines (once per site; see seed-sites.js).
require('./seed-sites').seedSiteMachines(db);

// Every machine type gets its pre-configured sensors, matched to its parts.
require('./sensor-profiles').apply(db);

module.exports = db;
module.exports.UPLOADS_DIR = UPLOADS_DIR;