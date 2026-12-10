// Pre-configured sensors for every machine type. Each machine gets a set of
// sensors that fit what it is (a CNC machine has spindle, axis and coolant
// sensors, a robotic arm has joint torques, motor temperatures and gripper
// force, ...), already matched to its parts, so the built-in simulator gives
// live data from the first minute — nothing has to be configured first.
//
// partKey is the part the sensor sits on. For the CNC machine and the robotic
// arm these are the real parts of the 3D model (clicking that part shows its
// sensor and tints it). The two milling machine models are one piece, so their
// sensors sit on named points of the machine (spindle, motor, coolant, ...)
// and the whole machine takes the colour of its worst sensor.
//
// Thresholds: a value below greenMax is normal, below yellowMax a warning,
// higher is critical. simMin..simMax is the range the simulator works in.
// The set is applied once per PROFILE_VERSION; later edits made in the
// Configure window are kept.

const PROFILE_VERSION = '3';

const s = (partKey, partName, sensorName, unit, greenMax, yellowMax, simMin, simMax) =>
  ({ partKey, partName, sensorName, unit, greenMax, yellowMax, simMin, simMax });

const PROFILES = {
  cnc: [
    s('Object_14', 'Spindle Head',    'Spindle Temperature',         '°C',   55,   70,   20,   90),
    s('Object_8',  'Column',          'Spindle Vibration',           'mm/s', 2.8,  4.5,  0.3,  7),
    s('Object_16', 'Spindle Motor',   'Spindle Speed',               'rpm',  8000, 10000, 1500, 12000),
    s('Object_43', 'Control Cabinet', 'Spindle Motor Current',       'A',    18,   24,   4,    30),
    s('Object_30', 'X-Axis Rail',     'X-Axis Servo Load',           '%',    60,   80,   5,    100),
    s('Object_32', 'Y-Axis Rail',     'Y-Axis Servo Load',           '%',    60,   80,   5,    100),
    s('Object_39', 'Z-Axis Column',   'Z-Axis Servo Load',           '%',    60,   80,   5,    100),
    s('Object_47', 'Chip Conveyor',   'Coolant Temperature',         '°C',   30,   38,   15,   45),
    s('Object_41', 'Coolant Nozzle',  'Coolant Pressure',            'bar',  6,    8,    1,    10),
    s('Object_45', 'Chuck',           'Hydraulic Clamping Pressure', 'bar',  45,   55,   10,   65),
  ],
  arm: [
    s('0', 'Base',           'Base Vibration',          'mm/s', 1.5,  3,    0,  5),
    s('1', 'Shoulder Joint', 'Shoulder Joint Torque',   'Nm',   40,   65,   0,  90),
    s('2', 'Upper Arm',      'Joint Motor Temperature', '°C',   60,   75,   25, 95),
    s('3', 'Elbow Joint',    'Elbow Joint Torque',      'Nm',   30,   50,   0,  70),
    s('4', 'Forearm',        'Position Error',          'mm',   0.1,  0.25, 0,  0.4),
    s('5', 'Wrist Joint',    'Wrist Joint Temperature', '°C',   50,   65,   20, 85),
    s('6', 'Gripper Mount',  'Gripper Motor Current',   'A',    3,    5,    0,  8),
    s('7', 'Gripper Jaw A',  'Jaw A Gripping Force',       'N',    80,   120,  0,  160),
    s('8', 'Gripper Jaw B',  'Jaw B Gripping Force',       'N',    80,   120,  0,  160),
  ],
  mill: [
    s('spindle',         'Spindle',         'Spindle Speed',               'rpm',    4000, 5000, 500, 6000),
    s('spindle_housing', 'Spindle Housing', 'Spindle Vibration',           'mm/s',   2.8,  4.5,  0.3, 7),
    s('spindle_bearing', 'Spindle Bearing', 'Spindle Bearing Temperature', '°C',     55,   70,   20,  90),
    s('motor',           'Spindle Motor',   'Spindle Motor Current',       'A',      10,   14,   1,   18),
    s('cutter',          'Cutter',          'Cutting Force',               'N',      1200, 1800, 0,   2500),
    s('table',           'Work Table',      'Table Feed Rate',             'mm/min', 800,  1100, 0,   1400),
    s('coolant',         'Coolant System',  'Coolant Temperature',         '°C',     30,   38,   15,  45),
  ],
  indmill: [
    s('spindle',         'Spindle',            'Spindle Speed',               'rpm', 3000, 3800, 300, 4500),
    s('spindle_housing', 'Spindle Housing',    'Spindle Vibration',           'mm/s', 2.8, 4.5,  0.3, 7),
    s('spindle_bearing', 'Spindle Bearing',    'Spindle Bearing Temperature', '°C',  60,   75,   20,  95),
    s('motor',           'Main Motor',         'Main Motor Current',          'A',   40,   55,   5,   70),
    s('cutter',          'Cutter',             'Cutting Force',               'kN',  8,    12,   0,   16),
    s('hydraulic',       'Hydraulic Unit',     'Hydraulic Pressure',          'bar', 140,  170,  40,  200),
    s('lube',            'Lubrication System', 'Lubrication Oil Temperature', '°C',  50,   62,   20,  75),
  ],
};

// Matches every part of one placed machine to its sensor (missing matches only,
// or all of them with force).
function mapNode(db, nodeId, type, force) {
  const profile = PROFILES[type];
  const parts = db.prepare('SELECT part_key FROM parts WHERE asset_type = ? ORDER BY rowid').all(type);
  const catalog = db.prepare('SELECT id, sensor_name FROM sensor_catalog WHERE asset_type = ? ORDER BY id').all(type);
  if (!parts.length || !catalog.length) return;
  const sql = force
    ? "INSERT OR REPLACE INTO part_sensor_map (node_id, part_key, sensor_id, updated_at) VALUES (?, ?, ?, datetime('now'))"
    : "INSERT OR IGNORE INTO part_sensor_map (node_id, part_key, sensor_id, updated_at) VALUES (?, ?, ?, datetime('now'))";
  const put = db.prepare(sql);
  parts.forEach((p, i) => {
    const def = profile && profile.find((d) => d.partKey === p.part_key);
    const sensor = (def && catalog.find((c) => c.sensor_name === def.sensorName)) || catalog[i % catalog.length];
    put.run(nodeId, p.part_key, sensor.id);
  });
}

function apply(db) {
  const get = db.prepare("SELECT value FROM settings WHERE key = 'sensor_profiles'").get();
  const types = Object.keys(PROFILES);
  if (!get || get.value !== PROFILE_VERSION) {
    db.exec('BEGIN');
    try {
      for (const type of types) {
        const nodeIds = db.prepare('SELECT id FROM nodes WHERE type = ?').all(type).map((n) => n.id);
        // old sensors and their data go; history is simulated again by the server
        for (const id of nodeIds) {
          db.prepare('DELETE FROM part_sensor_map WHERE node_id = ?').run(id);
          db.prepare('DELETE FROM part_sensor_readings WHERE node_id = ?').run(id);
          db.prepare('DELETE FROM sensor_readings WHERE node_id = ?').run(id);
          db.prepare('DELETE FROM sensor_history WHERE node_id = ?').run(id);
          db.prepare('DELETE FROM alerts WHERE node_id = ?').run(id);
        }
        db.prepare('DELETE FROM sensor_catalog WHERE asset_type = ?').run(type);
        db.prepare('DELETE FROM parts WHERE asset_type = ?').run(type);
        const addPart = db.prepare('INSERT OR IGNORE INTO parts (asset_type, part_key, part_name) VALUES (?, ?, ?)');
        const addSensor = db.prepare(`INSERT INTO sensor_catalog (asset_type, sensor_name, unit, green_max, yellow_max, sim_min, sim_max)
          VALUES (?, ?, ?, ?, ?, ?, ?)`);
        const added = new Set();
        for (const d of PROFILES[type]) {
          addPart.run(type, d.partKey, d.partName);
          if (added.has(d.sensorName)) continue; // one sensor definition can serve several parts
          added.add(d.sensorName);
          addSensor.run(type, d.sensorName, d.unit, d.greenMax, d.yellowMax, d.simMin, d.simMax);
        }
        for (const id of nodeIds) mapNode(db, id, type, true);
      }
      db.prepare("INSERT OR REPLACE INTO settings (key, value) VALUES ('sensor_profiles', ?)").run(PROFILE_VERSION);
      db.exec('COMMIT');
      console.log('Sensors pre-configured for every machine (profile ' + PROFILE_VERSION + ').');
    } catch (e) {
      db.exec('ROLLBACK');
      console.warn('Sensor profile setup failed:', e.message);
    }
  }
  // every start: machines placed since get their sensors too
  for (const n of db.prepare(`SELECT id, type FROM nodes WHERE type IN (${types.map(() => '?').join(',')})`).all(...types)) {
    mapNode(db, n.id, n.type, false);
  }
}

module.exports = { PROFILES, PROFILE_VERSION, apply, mapNode };
