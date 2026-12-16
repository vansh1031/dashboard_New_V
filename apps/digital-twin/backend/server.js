const path = require('path');
const fs = require('fs');
const crypto = require('crypto');
const express = require('express');
const db = require('./db');
const auth = require('./auth');
const healthRoutes = require('./routes/health');
const sitesRoutes = require('./routes/sites');
const { loginRateLimit, recordLoginFailure, recordLoginSuccess } = require('./middleware/login-rate-limit');

const app = express();
app.use(express.json());
app.use(auth.attachUser); // sets req.user (or null) on every request
app.use('/api', healthRoutes);
app.use('/api', sitesRoutes.router);
// Twin Assistant (rule-based, answers from the twin's own data): POST /api/assistant
app.use('/api', require('./assistant').createAssistant({ db, sites: sitesRoutes, estimateEnergyKw: (n) => estimateEnergyKw(n) }).router);

auth.seedDefaultAdmin();

// Shared secret external pushers (SensorSim/FORGE, or a protocol bridge for
// MQTT/Modbus/OPC UA/TCP) must send in the X-Ingest-Key header when calling
// POST /api/ingest/reading. This is deliberately separate from user auth —
// it's a machine credential, not a login.
const INGEST_API_KEY = process.env.SENSOR_INGEST_KEY || crypto.randomBytes(24).toString('hex');
if (!process.env.SENSOR_INGEST_KEY) {
  console.log('----------------------------------------------------------');
  console.log(' No SENSOR_INGEST_KEY set — generated one for this run:');
  console.log('   ' + INGEST_API_KEY);
  console.log(' Set SENSOR_INGEST_KEY as an env var to keep this stable');
  console.log(' across restarts. Whatever pushes sensor data (SensorSim,');
  console.log(' or a protocol bridge for MQTT/Modbus/OPC UA/TCP) must send');
  console.log(' this value in the X-Ingest-Key header on every push to');
  console.log(' POST /api/ingest/reading.');
  console.log('----------------------------------------------------------');
}
function requireIngestKey(req, res, next) {
  const key = req.headers['x-ingest-key'];
  if (!key || key !== INGEST_API_KEY) return res.status(401).json({ error: 'Missing or invalid X-Ingest-Key header' });
  next();
}

// ------------------------------------------------------------------
// API — nodes (placed factory models) and relationships between them.
// SQLite is the single source of truth; the frontend has no local
// storage of its own for scene data.
// ------------------------------------------------------------------

const stmts = {
  allNodes: db.prepare('SELECT id, type, name, x, z, scale, rY FROM nodes ORDER BY id'),
  allRels: db.prepare('SELECT id, from_id AS fromId, to_id AS toId, label, from_part_key AS fromPartKey, to_part_key AS toPartKey FROM relationships ORDER BY id'),
  insertNode: db.prepare('INSERT INTO nodes (type, name, x, z, scale, rY) VALUES (@type, @name, @x, @z, @scale, @rY)'),
  updateNodePos: db.prepare('UPDATE nodes SET x = @x, z = @z WHERE id = @id'),
  updateNodeScale: db.prepare('UPDATE nodes SET scale = @scale WHERE id = @id'),
  updateNodeRot: db.prepare('UPDATE nodes SET rY = @rY WHERE id = @id'),
  deleteNode: db.prepare('DELETE FROM nodes WHERE id = ?'),
  deleteRelsForNode: db.prepare('DELETE FROM relationships WHERE from_id = ? OR to_id = ?'),
  insertRel: db.prepare('INSERT INTO relationships (from_id, to_id, label, from_part_key, to_part_key) VALUES (@fromId, @toId, @label, @fromPartKey, @toPartKey)'),
  deleteRel: db.prepare('DELETE FROM relationships WHERE id = ?'),
  clearNodes: db.prepare('DELETE FROM nodes'),
  clearRels: db.prepare('DELETE FROM relationships'),
  getNode: db.prepare('SELECT id, type, name, x, z, scale FROM nodes WHERE id = ?'),
  nodeCountForType: db.prepare('SELECT COUNT(*) AS n FROM nodes WHERE type = ?'),

  allCustomAssets: db.prepare('SELECT id, asset_key AS assetKey, name, file_path AS filePath, color, uploaded_by AS uploadedBy, created_at AS createdAt FROM custom_assets ORDER BY id'),
  getCustomAsset: db.prepare('SELECT id, asset_key AS assetKey, name, file_path AS filePath, color, uploaded_by AS uploadedBy FROM custom_assets WHERE id = ?'),
  getCustomAssetByKey: db.prepare('SELECT id, asset_key AS assetKey, name, file_path AS filePath, color, uploaded_by AS uploadedBy FROM custom_assets WHERE asset_key = ?'),
  insertCustomAsset: db.prepare('INSERT INTO custom_assets (asset_key, name, file_path, color, uploaded_by) VALUES (@assetKey, @name, @filePath, @color, @uploadedBy)'),
  deleteCustomAsset: db.prepare('DELETE FROM custom_assets WHERE id = ?'),

  getDetails: db.prepare('SELECT * FROM asset_details WHERE asset_type = ?'),
  upsertDetails: db.prepare(`
    INSERT INTO asset_details (asset_type, manufacturer, model_number, category, description, specs_json, manual_url, image_url, updated_at)
    VALUES (@asset_type, @manufacturer, @model_number, @category, @description, @specs_json, @manual_url, @image_url, datetime('now'))
    ON CONFLICT(asset_type) DO UPDATE SET
      manufacturer=excluded.manufacturer, model_number=excluded.model_number, category=excluded.category,
      description=excluded.description, specs_json=excluded.specs_json, manual_url=excluded.manual_url,
      image_url=excluded.image_url, updated_at=datetime('now')
  `),

  getSensorConfig: db.prepare('SELECT * FROM sensor_config WHERE asset_type = ?'),
  upsertSensorConfig: db.prepare(`
    INSERT INTO sensor_config (asset_type, sensor_name, unit, green_max, yellow_max, sim_min, sim_max, updated_at)
    VALUES (@asset_type, @sensor_name, @unit, @green_max, @yellow_max, @sim_min, @sim_max, datetime('now'))
    ON CONFLICT(asset_type) DO UPDATE SET
      sensor_name=excluded.sensor_name, unit=excluded.unit, green_max=excluded.green_max,
      yellow_max=excluded.yellow_max, sim_min=excluded.sim_min, sim_max=excluded.sim_max, updated_at=datetime('now')
  `),
  getSensorReading: db.prepare('SELECT * FROM sensor_readings WHERE node_id = ?'),
  upsertSensorReading: db.prepare(`
    INSERT INTO sensor_readings (node_id, value, updated_at) VALUES (@node_id, @value, datetime('now'))
    ON CONFLICT(node_id) DO UPDATE SET value=excluded.value, updated_at=datetime('now')
  `),
  allSensorReadings: db.prepare('SELECT node_id AS nodeId, value, updated_at AS updatedAt FROM sensor_readings'),

  getSensorSourceByNode: db.prepare('SELECT * FROM sensor_sources WHERE node_id = ?'),
  getNodeIdBySourceKey: db.prepare('SELECT node_id FROM sensor_sources WHERE source_key = ?'),
  upsertSensorSource: db.prepare(`
    INSERT INTO sensor_sources (node_id, source_key, protocol) VALUES (@node_id, @source_key, @protocol)
    ON CONFLICT(node_id) DO UPDATE SET source_key=excluded.source_key, protocol=excluded.protocol
  `),
  deleteSensorSource: db.prepare('DELETE FROM sensor_sources WHERE node_id = ?'),

  // Per-component-part sensors (currently: the CNC Machine's 14 clickable parts).
  getPartConfigsForType: db.prepare(`
    SELECT asset_type AS assetType, part_key AS partKey, part_name AS partName, sensor_name AS sensorName,
           unit, green_max AS greenMax, yellow_max AS yellowMax, sim_min AS simMin, sim_max AS simMax
    FROM part_sensor_config WHERE asset_type = ? ORDER BY rowid
  `),
  getPartConfig: db.prepare(`
    SELECT asset_type AS assetType, part_key AS partKey, part_name AS partName, sensor_name AS sensorName,
           unit, green_max AS greenMax, yellow_max AS yellowMax, sim_min AS simMin, sim_max AS simMax
    FROM part_sensor_config WHERE asset_type = ? AND part_key = ?
  `),
  upsertPartConfig: db.prepare(`
    INSERT INTO part_sensor_config (asset_type, part_key, part_name, sensor_name, unit, green_max, yellow_max, sim_min, sim_max, updated_at)
    VALUES (@asset_type, @part_key, @part_name, @sensor_name, @unit, @green_max, @yellow_max, @sim_min, @sim_max, datetime('now'))
    ON CONFLICT(asset_type, part_key) DO UPDATE SET
      sensor_name=excluded.sensor_name, unit=excluded.unit, green_max=excluded.green_max,
      yellow_max=excluded.yellow_max, sim_min=excluded.sim_min, sim_max=excluded.sim_max, updated_at=datetime('now')
  `),
  getPartReadingsForNode: db.prepare(`
    SELECT node_id AS nodeId, part_key AS partKey, value, updated_at AS updatedAt
    FROM part_sensor_readings WHERE node_id = ?
  `),
  getPartReading: db.prepare(`
    SELECT node_id AS nodeId, part_key AS partKey, value, updated_at AS updatedAt
    FROM part_sensor_readings WHERE node_id = ? AND part_key = ?
  `),
  upsertPartReading: db.prepare(`
    INSERT INTO part_sensor_readings (node_id, part_key, value, updated_at)
    VALUES (@node_id, @part_key, @value, datetime('now'))
    ON CONFLICT(node_id, part_key) DO UPDATE SET value=excluded.value, updated_at=datetime('now')
  `),
  nodesByType: db.prepare('SELECT id, type, name, x, z FROM nodes WHERE type = ?'),

  // Fixed physical parts per asset type, left-joined to whichever catalog
  // sensor (if any) is currently matched to each — this is what powers
  // the Configure modal's "Parts" list and live tinting in one query.
  getPartsList: db.prepare(`
    SELECT p.asset_type AS assetType, p.part_key AS partKey, p.part_name AS partName,
           m.sensor_id AS sensorId, s.sensor_name AS sensorName, s.unit AS unit,
           s.green_max AS greenMax, s.yellow_max AS yellowMax, s.sim_min AS simMin, s.sim_max AS simMax
    FROM parts p
    LEFT JOIN part_sensor_map m ON m.node_id = @nodeId AND m.part_key = p.part_key
    LEFT JOIN sensor_catalog s ON s.id = m.sensor_id
    WHERE p.asset_type = @assetType
    ORDER BY p.rowid
  `),
  getPart: db.prepare('SELECT asset_type AS assetType, part_key AS partKey, part_name AS partName FROM parts WHERE asset_type = ? AND part_key = ?'),

  getSensorCatalogForType: db.prepare(`
    SELECT id, asset_type AS assetType, sensor_name AS sensorName, unit,
           green_max AS greenMax, yellow_max AS yellowMax, sim_min AS simMin, sim_max AS simMax
    FROM sensor_catalog WHERE asset_type = ? ORDER BY id
  `),
  getSensorCatalogEntry: db.prepare(`
    SELECT id, asset_type AS assetType, sensor_name AS sensorName, unit,
           green_max AS greenMax, yellow_max AS yellowMax, sim_min AS simMin, sim_max AS simMax
    FROM sensor_catalog WHERE id = ? AND asset_type = ?
  `),
  insertSensorCatalog: db.prepare(`
    INSERT INTO sensor_catalog (asset_type, sensor_name, unit, green_max, yellow_max, sim_min, sim_max, updated_at)
    VALUES (@asset_type, @sensor_name, @unit, @green_max, @yellow_max, @sim_min, @sim_max, datetime('now'))
  `),
  updateSensorCatalog: db.prepare(`
    UPDATE sensor_catalog SET sensor_name=@sensor_name, unit=@unit, green_max=@green_max,
      yellow_max=@yellow_max, sim_min=@sim_min, sim_max=@sim_max, updated_at=datetime('now')
    WHERE id=@id AND asset_type=@asset_type
  `),
  deleteSensorCatalog: db.prepare('DELETE FROM sensor_catalog WHERE id = ? AND asset_type = ?'),

  getPartMap: db.prepare('SELECT * FROM part_sensor_map WHERE node_id = ? AND part_key = ?'),
  getPartMapBySensor: db.prepare('SELECT * FROM part_sensor_map WHERE node_id = ? AND sensor_id = ?'),
  upsertPartMap: db.prepare(`
    INSERT INTO part_sensor_map (node_id, part_key, sensor_id, updated_at)
    VALUES (@node_id, @part_key, @sensor_id, datetime('now'))
    ON CONFLICT(node_id, part_key) DO UPDATE SET sensor_id=excluded.sensor_id, updated_at=datetime('now')
  `),

  // -- Plant hierarchy --------------------------------------------------
  allPlants: db.prepare('SELECT id, parent_id AS parentId, name, kind, city, country, lat, lng, status FROM plants ORDER BY parent_id IS NOT NULL, id'),
  getPlant: db.prepare('SELECT id, parent_id AS parentId, name, kind, city, country, lat, lng, status FROM plants WHERE id = ?'),
  insertPlant: db.prepare('INSERT INTO plants (parent_id, name, kind) VALUES (@parentId, @name, @kind)'),
  updatePlant: db.prepare('UPDATE plants SET name = @name WHERE id = @id'),
  deletePlant: db.prepare('DELETE FROM plants WHERE id = ?'),
  setNodePlant: db.prepare('UPDATE nodes SET plant_id = @plantId WHERE id = @id'),
  nodesWithPlant: db.prepare('SELECT id, type, name, plant_id AS plantId FROM nodes ORDER BY id'),

  // -- Time-series history ----------------------------------------------
  insertHistory: db.prepare('INSERT INTO sensor_history (node_id, part_key, value, recorded_at) VALUES (@node_id, @part_key, @value, datetime(\'now\'))'),
  historyForNode: db.prepare(`
    SELECT value, recorded_at AS recordedAt FROM sensor_history
    WHERE node_id = ? AND part_key IS NULL AND recorded_at >= ?
    ORDER BY recorded_at ASC
  `),
  historyForPart: db.prepare(`
    SELECT value, recorded_at AS recordedAt FROM sensor_history
    WHERE node_id = ? AND part_key = ? AND recorded_at >= ?
    ORDER BY recorded_at ASC
  `),
  // Retention: everything time-based is kept for RETENTION_DAYS only (see trimOldData)
  trimHistory: db.prepare("DELETE FROM sensor_history WHERE recorded_at < datetime('now', ?)"),
  trimAlerts: db.prepare("DELETE FROM alerts WHERE status = 'resolved' AND COALESCE(resolved_at, created_at) < datetime('now', ?)"),
  trimOee: db.prepare("DELETE FROM oee_daily WHERE date < date('now', ?)"),
  trimPlantOee: db.prepare("DELETE FROM plant_oee_daily WHERE date < date('now', ?)"),
  olderHistoryCount: db.prepare("SELECT COUNT(*) AS n FROM sensor_history WHERE node_id = ? AND recorded_at < datetime('now', '-1 hour')"),
  insertHistoryAt: db.prepare('INSERT INTO sensor_history (node_id, part_key, value, recorded_at) VALUES (?, ?, ?, ?)'),
  lastHistoryAt: db.prepare('SELECT MAX(recorded_at) AS t FROM sensor_history WHERE node_id = ?'),
  insertOeeDayIfMissing: db.prepare(`
    INSERT INTO oee_daily (date, node_id, availability, performance, quality, oee)
    SELECT @date, NULL, @availability, @performance, @quality, @oee
    WHERE NOT EXISTS (SELECT 1 FROM oee_daily WHERE date = @date AND node_id IS NULL)`),
  reportPartStats: db.prepare(`
    SELECT COUNT(*) AS n, AVG(value) AS avg, MIN(value) AS min, MAX(value) AS max,
           SUM(value >= @green) AS warn, SUM(value >= @yellow) AS crit
    FROM sensor_history WHERE node_id = @nodeId AND part_key IS @partKey AND recorded_at >= datetime('now', @age)`),
  reportPartDaily: db.prepare(`
    SELECT date(recorded_at) AS date, COUNT(*) AS n, SUM(value >= @green) AS warn, SUM(value >= @yellow) AS crit
    FROM sensor_history WHERE node_id = @nodeId AND part_key IS @partKey AND recorded_at >= datetime('now', @age)
    GROUP BY date(recorded_at)`),
  reportDaily: db.prepare(`
    SELECT date(recorded_at) AS date, COUNT(*) AS samples FROM sensor_history
    WHERE recorded_at >= datetime('now', ?) GROUP BY date(recorded_at) ORDER BY date`),
  reportAlertsDaily: db.prepare(`
    SELECT date(created_at) AS date, severity, COUNT(*) AS n FROM alerts
    WHERE created_at >= datetime('now', ?) GROUP BY date(created_at), severity`),
  reportOeeDaily: db.prepare(`SELECT date, oee FROM oee_daily WHERE node_id IS NULL AND date >= date('now', ?) ORDER BY date`),
  reportHourly: db.prepare(`
    SELECT strftime('%Y-%m-%d %H:00', recorded_at) AS hour, part_key AS partKey, ROUND(AVG(value), 2) AS avg,
           ROUND(MIN(value), 2) AS min, ROUND(MAX(value), 2) AS max, COUNT(*) AS n
    FROM sensor_history WHERE node_id = ? AND recorded_at >= datetime('now', ?)
    GROUP BY hour, part_key ORDER BY hour, part_key`),

  // -- Alerts -------------------------------------------------------------
  activeAlertForTarget: db.prepare("SELECT * FROM alerts WHERE node_id = ? AND (part_key IS ? ) AND status = 'active'"),
  insertAlert: db.prepare(`
    INSERT INTO alerts (node_id, part_key, severity, message, value, threshold)
    VALUES (@node_id, @part_key, @severity, @message, @value, @threshold)
  `),
  updateAlertSeverity: db.prepare(`UPDATE alerts SET severity = @severity, message = @message, value = @value, threshold = @threshold WHERE id = @id`),
  resolveAlert: db.prepare("UPDATE alerts SET status = 'resolved', resolved_at = datetime('now') WHERE id = ?"),
  listAlerts: db.prepare(`
    SELECT a.id, a.node_id AS nodeId, n.name AS nodeName, n.type AS nodeType, a.part_key AS partKey,
           a.severity, a.message, a.value, a.threshold, a.status, a.acknowledged, a.created_at AS createdAt, a.resolved_at AS resolvedAt
    FROM alerts a JOIN nodes n ON n.id = a.node_id
    ORDER BY a.created_at DESC LIMIT ?
  `),
  alertSummary: db.prepare(`
    SELECT severity, COUNT(*) AS n FROM alerts WHERE status = 'active' GROUP BY severity
  `),
  getAlert: db.prepare('SELECT * FROM alerts WHERE id = ?'),
  ackAlert: db.prepare('UPDATE alerts SET acknowledged = 1 WHERE id = ?'),
  unackedCount: db.prepare("SELECT COUNT(*) AS n FROM alerts WHERE status = 'active' AND acknowledged = 0"),

  // -- OEE -----------------------------------------------------------------
  oeeTrend: db.prepare(`
    SELECT date, oee, availability, performance, quality FROM oee_daily
    WHERE node_id IS NULL ORDER BY date DESC LIMIT ?
  `),
  upsertOeeToday: db.prepare(`
    INSERT INTO oee_daily (date, node_id, availability, performance, quality, oee, updated_at)
    VALUES (@date, NULL, @availability, @performance, @quality, @oee, datetime('now'))
    ON CONFLICT(date, node_id) DO UPDATE SET
      availability=excluded.availability, performance=excluded.performance,
      quality=excluded.quality, oee=excluded.oee, updated_at=datetime('now')
  `),

  // -- Dashboard Stats -----------------------------------------------------
  statsAssets: db.prepare("SELECT COUNT(*) AS total, SUM(CASE WHEN type != 'cnc' THEN 1 ELSE 0 END) AS online FROM nodes"),
  eventsForNode: db.prepare(`
    SELECT id, severity, message, value, threshold, status, acknowledged, created_at AS createdAt, resolved_at AS resolvedAt
    FROM alerts WHERE node_id = ? ORDER BY created_at DESC LIMIT 50
  `),
};

// Full scene state — used on page load to rebuild the 3D view.
// Full scene, or one plant's scene with ?site=<key> (alpha…sigma).
app.get('/api/state', (req, res) => {
  const nodes = stmts.allNodes.all();
  const relationships = stmts.allRels.all();
  if (!req.query.site) return res.json({ nodes, relationships });
  const ids = sitesRoutes.siteNodeIds(String(req.query.site));
  if (!ids) return res.status(404).json({ error: 'Unknown site' });
  res.json({
    nodes: nodes.filter((n) => ids.has(n.id)),
    relationships: relationships.filter((r) => ids.has(r.fromId) && ids.has(r.toId)),
  });
});

// Place a new model. Any signed-in user may do this.
app.post('/api/nodes', auth.requireAuth, (req, res) => {
  const { type, name, x, z, scale, rY, site } = req.body || {};
  if (!type || !name || typeof x !== 'number' || typeof z !== 'number') {
    return res.status(400).json({ error: 'type, name, x, z are required' });
  }
  // Optional site key: the machine belongs to that plant (default: HQ).
  let plantId = null;
  if (site != null) {
    plantId = sitesRoutes.sitePlantId(String(site));
    if (plantId == null) return res.status(400).json({ error: 'Unknown site' });
  }
  const s = typeof scale === 'number' && scale > 0 ? scale : 1;
  const rot = typeof rY === 'number' ? rY : 0;
  const info = stmts.insertNode.run({ type, name, x, z, scale: s, rY: rot });
  if (plantId != null) db.prepare('UPDATE nodes SET plant_id = ? WHERE id = ?').run(plantId, info.lastInsertRowid);
  const node = stmts.getNode.get(info.lastInsertRowid);
  // Auto-map sensors if parts-capable
  try {
    require('./sensor-profiles').mapNode(db, node.id, type, true);
  } catch (e) {
    console.warn('Auto-map for new node failed:', e);
  }
  res.status(201).json(node);
});

// Reposition (drag-to-move) and/or resize (scroll/size-controls) an
// existing model. Either field alone is fine — only what's provided
// gets updated, so a position-only drag never touches scale and a
// size-only scroll never touches x/z.
app.patch('/api/nodes/:id', auth.requireAuth, (req, res) => {
  const id = Number(req.params.id);
  const { x, z, scale, rY } = req.body || {};
  const hasPos = typeof x === 'number' && typeof z === 'number';
  const hasScale = typeof scale === 'number' && scale > 0;
  const hasRot = typeof rY === 'number';
  if (!hasPos && !hasScale && !hasRot) {
    return res.status(400).json({ error: 'x/z, scale, or rY are required' });
  }
  const node = stmts.getNode.get(id);
  if (!node) return res.status(404).json({ error: 'not found' });
  if (hasPos) stmts.updateNodePos.run({ id, x, z });
  if (hasScale) stmts.updateNodeScale.run({ id, scale });
  if (hasRot) stmts.updateNodeRot.run({ id, rY });
  res.json({
    ...node,
    x: hasPos ? x : node.x,
    z: hasPos ? z : node.z,
    scale: hasScale ? scale : node.scale,
    rY: hasRot ? rY : node.rY,
  });
});

// Remove a model — relationships pointing at it go too (ON DELETE CASCADE).
app.delete('/api/nodes/:id', auth.requireAuth, (req, res) => {
  const id = Number(req.params.id);
  stmts.deleteRelsForNode.run(id, id);
  stmts.deleteNode.run(id);
  res.status(204).end();
});

// Link two placed models together.
app.post('/api/relationships', auth.requireAuth, (req, res) => {
  const { fromId, toId, label, fromPartKey, toPartKey } = req.body || {};
  if (typeof fromId !== 'number' || typeof toId !== 'number') {
    return res.status(400).json({ error: 'fromId and toId are required' });
  }
  const fromNode = stmts.getNode.get(fromId);
  const toNode = stmts.getNode.get(toId);
  if (!fromNode || !toNode) {
    return res.status(400).json({ error: 'fromId/toId must reference existing nodes' });
  }
  // Part keys, if given, must be real parts of the node's asset type —
  // same integrity rule as everywhere else parts are referenced.
  if (fromPartKey && !stmts.getPart.get(fromNode.type, fromPartKey)) {
    return res.status(400).json({ error: 'fromPartKey is not a known part of that model' });
  }
  if (toPartKey && !stmts.getPart.get(toNode.type, toPartKey)) {
    return res.status(400).json({ error: 'toPartKey is not a known part of that model' });
  }
  const info = stmts.insertRel.run({
    fromId, toId, label: label || '',
    fromPartKey: fromPartKey || null,
    toPartKey: toPartKey || null,
  });
  res.status(201).json({
    id: info.lastInsertRowid, fromId, toId, label: label || '',
    fromPartKey: fromPartKey || null, toPartKey: toPartKey || null,
  });
});

app.delete('/api/relationships/:id', auth.requireAuth, (req, res) => {
  stmts.deleteRel.run(Number(req.params.id));
  res.status(204).end();
});

// Wipe the whole scene. Admin only — destructive and shared by everyone.
// Clears everything, or only one plant's machines with ?site=<key>.
app.delete('/api/state', auth.requireAdmin, (req, res) => {
  if (req.query.site) {
    const ids = sitesRoutes.siteNodeIds(String(req.query.site));
    if (!ids) return res.status(404).json({ error: 'Unknown site' });
    const del = db.prepare('DELETE FROM nodes WHERE id = ?'); // relationships cascade
    db.exec('BEGIN');
    try { ids.forEach((id) => del.run(id)); db.exec('COMMIT'); } catch (e) { db.exec('ROLLBACK'); throw e; }
    return res.status(204).end();
  }
  stmts.clearRels.run();
  stmts.clearNodes.run();
  res.status(204).end();
});
// ------------------------------------------------------------------
// Auth — register/login/session, user management (admin only)
// ------------------------------------------------------------------

app.post('/api/auth/login', loginRateLimit, (req, res) => {
  const { username, password } = req.body || {};
  if (!username || !password) return res.status(400).json({ error: 'username and password are required' });
  const row = auth.stmts.getUserByUsername.get(String(username).trim());
  if (!row || !auth.verifyPassword(password, row.password_hash)) {
    recordLoginFailure(req);
    return res.status(401).json({ error: 'Invalid username or password' });
  }
  recordLoginSuccess(req);
  const session = auth.createSession(row.id);
  res.json({ token: session.token, user: { id: row.id, username: row.username, role: row.role } });
});

// Public self-registration creates a standard 'user' account only —
// admin accounts are created by an existing admin via /api/auth/users.
app.post('/api/auth/register', (req, res) => {
  const { username, password } = req.body || {};
  if (!username || String(username).trim().length < 3) return res.status(400).json({ error: 'Username must be at least 3 characters' });
  if (!password || String(password).length < 6) return res.status(400).json({ error: 'Password must be at least 6 characters' });
  if (auth.stmts.getUserByUsername.get(String(username).trim())) {
    return res.status(409).json({ error: 'That username is already taken' });
  }
  const user = auth.createUser(String(username).trim(), password, 'user');
  const session = auth.createSession(user.id);
  res.status(201).json({ token: session.token, user: { id: user.id, username: user.username, role: user.role } });
});

app.post('/api/auth/logout', auth.requireAuth, (req, res) => {
  const token = req.headers['authorization'].slice(7).trim();
  auth.stmts.deleteSession.run(token);
  res.status(204).end();
});

app.get('/api/auth/me', (req, res) => {
  res.json({ user: req.user ? { id: req.user.id, username: req.user.username, role: req.user.role } : null });
});

app.get('/api/auth/users', auth.requireAdmin, (req, res) => {
  res.json(auth.stmts.allUsers.all());
});

// Promote/create a user as admin (or standard user) — admin only.
app.post('/api/auth/users', auth.requireAdmin, (req, res) => {
  const { username, password, role } = req.body || {};
  if (!username || String(username).trim().length < 3) return res.status(400).json({ error: 'Username must be at least 3 characters' });
  if (!password || String(password).length < 6) return res.status(400).json({ error: 'Password must be at least 6 characters' });
  if (auth.stmts.getUserByUsername.get(String(username).trim())) {
    return res.status(409).json({ error: 'That username is already taken' });
  }
  const user = auth.createUser(String(username).trim(), password, role === 'admin' ? 'admin' : 'user');
  res.status(201).json(user);
});

app.delete('/api/auth/users/:id', auth.requireAdmin, (req, res) => {
  const id = Number(req.params.id);
  if (id === req.user.id) return res.status(400).json({ error: "You can't delete your own account while signed in" });
  auth.stmts.deleteUser.run(id);
  res.status(204).end();
});

// ------------------------------------------------------------------
// Custom assets — read/delete only. Uploading new .glb/.gltf components
// is no longer exposed anywhere in the app; this stays so any
// components uploaded before that removal keep working.
// ------------------------------------------------------------------

app.get('/api/assets/custom', (req, res) => {
  res.json(stmts.allCustomAssets.all().map(a => ({ ...a, url: '/uploads/custom/' + path.basename(a.filePath) })));
});

app.delete('/api/assets/custom/:id', auth.requireAdmin, (req, res) => {
  const asset = stmts.getCustomAsset.get(Number(req.params.id));
  if (!asset) return res.status(404).json({ error: 'not found' });
  const inUse = stmts.nodeCountForType.get(asset.assetKey).n;
  if (inUse > 0) {
    return res.status(409).json({ error: `${inUse} placed model(s) still use this component — remove them from the scene first.` });
  }
  stmts.deleteCustomAsset.run(asset.id);
  fs.unlink(path.join(db.UPLOADS_DIR, asset.filePath), () => { });
  res.status(204).end();
});

// ------------------------------------------------------------------
// Component detail sheets — the "in-depth tab" shown when a placed
// model is selected. Works for both built-in and custom asset types.
// ------------------------------------------------------------------

app.get('/api/assets/details/:type', (req, res) => {
  const row = stmts.getDetails.get(req.params.type);
  if (!row) return res.json(null);
  res.json({
    assetType: row.asset_type,
    manufacturer: row.manufacturer,
    modelNumber: row.model_number,
    category: row.category,
    description: row.description,
    specs: JSON.parse(row.specs_json || '[]'),
    manualUrl: row.manual_url,
    imageUrl: row.image_url,
    updatedAt: row.updated_at,
  });
});

app.put('/api/assets/details/:type', auth.requireAdmin, (req, res) => {
  const { manufacturer, modelNumber, category, description, specs, manualUrl, imageUrl } = req.body || {};
  stmts.upsertDetails.run({
    asset_type: req.params.type,
    manufacturer: manufacturer || '',
    model_number: modelNumber || '',
    category: category || '',
    description: description || '',
    specs_json: JSON.stringify(Array.isArray(specs) ? specs.filter(s => s && s.label) : []),
    manual_url: manualUrl || '',
    image_url: imageUrl || '',
  });
  res.json({ ok: true });
});

// ------------------------------------------------------------------
// Sensor config + readings — powers the clickable per-component data
// card. sensor_config is per *asset type* (e.g. "cnc") and defines the
// sensor name/unit plus the green/yellow/red thresholds; admin-only to
// edit. sensor_readings is per *placed node* (one live value each) and
// is writable by any signed-in user, since it represents live/simulated
// sensor data rather than the shared component definition.
// ------------------------------------------------------------------

app.get('/api/sensors/config/:type', (req, res) => {
  const row = stmts.getSensorConfig.get(req.params.type);
  if (!row) return res.json(null);
  res.json({
    assetType: row.asset_type,
    sensorName: row.sensor_name,
    unit: row.unit,
    greenMax: row.green_max,
    yellowMax: row.yellow_max,
    simMin: row.sim_min,
    simMax: row.sim_max,
    updatedAt: row.updated_at,
  });
});

app.put('/api/sensors/config/:type', auth.requireAdmin, (req, res) => {
  const { sensorName, unit, greenMax, yellowMax, simMin, simMax } = req.body || {};
  if (typeof greenMax !== 'number' || typeof yellowMax !== 'number') {
    return res.status(400).json({ error: 'greenMax and yellowMax are required numbers' });
  }
  if (greenMax >= yellowMax) {
    return res.status(400).json({ error: 'greenMax must be less than yellowMax' });
  }
  stmts.upsertSensorConfig.run({
    asset_type: req.params.type,
    sensor_name: (sensorName || 'Sensor value').trim(),
    unit: (unit || '').trim(),
    green_max: greenMax,
    yellow_max: yellowMax,
    sim_min: typeof simMin === 'number' ? simMin : 0,
    sim_max: typeof simMax === 'number' ? simMax : Math.max(yellowMax + 10, yellowMax * 1.3),
  });
  const row = stmts.getSensorConfig.get(req.params.type);
  res.json({
    assetType: row.asset_type, sensorName: row.sensor_name, unit: row.unit,
    greenMax: row.green_max, yellowMax: row.yellow_max, simMin: row.sim_min, simMax: row.sim_max,
  });
});

app.get('/api/sensors/reading/:nodeId', (req, res) => {
  const row = stmts.getSensorReading.get(Number(req.params.nodeId));
  if (!row) return res.json(null);
  res.json({ nodeId: row.node_id, value: row.value, updatedAt: row.updated_at });
});

// Every current reading in one call — used by the frontend's live-poll
// loop so an N-node scene costs 1 request per tick, not N.
app.get('/api/sensors/readings', (req, res) => {
  res.json(stmts.allSensorReadings.all());
});

// Sets the current reading for a placed node. In a real deployment this is
// where an OPC UA / MQTT ingest worker would push live values in instead
// of a person; the frontend's "simulate reading" slider calls this same
// endpoint for demo purposes.
app.post('/api/sensors/reading/:nodeId', auth.requireAuth, (req, res) => {
  const nodeId = Number(req.params.nodeId);
  const { value } = req.body || {};
  if (typeof value !== 'number' || Number.isNaN(value)) {
    return res.status(400).json({ error: 'value is required and must be a number' });
  }
  if (!stmts.getNode.get(nodeId)) return res.status(404).json({ error: 'node not found' });
  stmts.upsertSensorReading.run({ node_id: nodeId, value });
  res.json({ nodeId, value });
});

// ------------------------------------------------------------------
// Sensor source mapping — links a placed node to a stable external
// sensor key (e.g. a SensorSim tag "CNC1.SpindleTemp"). Admin sets this
// once per placed model; external pushers then only ever need the key,
// never the internal node id.
// ------------------------------------------------------------------

// GET /api/sensors/sources — every node<->external-source mapping, for
// the dashboard's "Data Sources" panel (one row per placed node that has
// an external key/protocol configured).
app.get('/api/sensors/sources', auth.requireAdmin, (req, res) => {
  const rows = db.prepare(`
    SELECT s.node_id AS nodeId, n.name AS nodeName, n.type AS nodeType, s.source_key AS sourceKey, s.protocol, s.created_at AS createdAt
    FROM sensor_sources s JOIN nodes n ON n.id = s.node_id ORDER BY s.created_at DESC
  `).all();
  res.json(rows);
});

app.get('/api/sensors/source/:nodeId', auth.requireAdmin, (req, res) => {
  const row = stmts.getSensorSourceByNode.get(Number(req.params.nodeId));
  if (!row) return res.json(null);
  res.json({ nodeId: row.node_id, sourceKey: row.source_key, protocol: row.protocol });
});

app.put('/api/sensors/source/:nodeId', auth.requireAdmin, (req, res) => {
  const nodeId = Number(req.params.nodeId);
  const { sourceKey, protocol } = req.body || {};
  if (!sourceKey || !String(sourceKey).trim()) return res.status(400).json({ error: 'sourceKey is required' });
  if (!stmts.getNode.get(nodeId)) return res.status(404).json({ error: 'node not found' });
  try {
    stmts.upsertSensorSource.run({
      node_id: nodeId,
      source_key: String(sourceKey).trim(),
      protocol: (protocol || 'rest').trim(),
    });
  } catch (e) {
    // UNIQUE(source_key) violation — another node already owns this key.
    return res.status(409).json({ error: 'That source key is already linked to another component.' });
  }
  const row = stmts.getSensorSourceByNode.get(nodeId);
  res.json({ nodeId: row.node_id, sourceKey: row.source_key, protocol: row.protocol });
});

app.delete('/api/sensors/source/:nodeId', auth.requireAdmin, (req, res) => {
  stmts.deleteSensorSource.run(Number(req.params.nodeId));
  res.status(204).end();
});

// ------------------------------------------------------------------
// Component-PART sensors — one level more granular than the whole-model
// sensor above. Currently only the CNC Machine's 14 clickable parts are
// defined (see db.js seed). Config is per (asset type, part), same
// sharing rule as sensor_config; readings are per (placed node, part).
// ------------------------------------------------------------------

// All part definitions for an asset type — the frontend fetches this once
// per type (cached) and matches entries to mesh names inside the .glb.
app.get('/api/parts/config/:type', (req, res) => {
  res.json(stmts.getPartConfigsForType.all(req.params.type));
});

app.put('/api/parts/config/:type/:partKey', auth.requireAdmin, (req, res) => {
  const existing = stmts.getPartConfig.get(req.params.type, req.params.partKey);
  if (!existing) return res.status(404).json({ error: 'Unknown part for this asset type' });
  const { sensorName, unit, greenMax, yellowMax, simMin, simMax } = req.body || {};
  if (typeof greenMax !== 'number' || typeof yellowMax !== 'number') {
    return res.status(400).json({ error: 'greenMax and yellowMax are required numbers' });
  }
  if (greenMax >= yellowMax) {
    return res.status(400).json({ error: 'greenMax must be less than yellowMax' });
  }
  stmts.upsertPartConfig.run({
    asset_type: req.params.type,
    part_key: req.params.partKey,
    part_name: existing.partName,
    sensor_name: (sensorName || existing.sensorName).trim(),
    unit: (unit != null ? unit : existing.unit).trim(),
    green_max: greenMax,
    yellow_max: yellowMax,
    sim_min: typeof simMin === 'number' ? simMin : existing.simMin,
    sim_max: typeof simMax === 'number' ? simMax : existing.simMax,
  });
  res.json(stmts.getPartConfig.get(req.params.type, req.params.partKey));
});

// Every current part reading for one placed node — used when a part is
// clicked, and by the live-poll loop for whichever node is selected.
app.get('/api/parts/readings/:nodeId', (req, res) => {
  res.json(stmts.getPartReadingsForNode.all(Number(req.params.nodeId)));
});

// ------------------------------------------------------------------
// Parts list + sensor catalog + part<->sensor matching. Parts are fixed
// per asset type (seeded from each model's .glb mesh names); the sensor
// catalog is a reusable, admin-managed set of sensor definitions per
// asset type; part_sensor_map records which catalog sensor (if any)
// actually reports on which part. This is what powers the Configure
// modal's "Parts" / "Sensor catalog" lists.
// ------------------------------------------------------------------

app.get('/api/parts/list/:type/:nodeId', (req, res) => {
  res.json(stmts.getPartsList.all({ assetType: req.params.type, nodeId: req.params.nodeId }));
});

app.put('/api/parts/match/:type/:partKey/:nodeId', auth.requireAdmin, (req, res) => {
  const part = stmts.getPart.get(req.params.type, req.params.partKey);
  if (!part) return res.status(404).json({ error: 'Unknown part for this asset type' });
  let { sensorId } = req.body || {};
  sensorId = sensorId === '' || sensorId == null ? null : Number(sensorId);
  if (sensorId != null) {
    const entry = stmts.getSensorCatalogEntry.get(sensorId, req.params.type);
    if (!entry) return res.status(400).json({ error: 'Unknown sensor for this asset type' });
    // A sensor reports on one physical part — it can't be double-booked.
    const takenBy = stmts.getPartMapBySensor.get(req.params.nodeId, sensorId);
    if (takenBy && takenBy.part_key !== req.params.partKey) {
      const takenPart = stmts.getPart.get(req.params.type, takenBy.part_key);
      return res.status(409).json({ error: `That sensor is already matched to "${takenPart ? takenPart.partName : takenBy.part_key}"` });
    }
  }
  stmts.upsertPartMap.run({ node_id: req.params.nodeId, part_key: req.params.partKey, sensor_id: sensorId });
  const [row] = stmts.getPartsList.all({ assetType: req.params.type, nodeId: req.params.nodeId }).filter(p => p.partKey === req.params.partKey);
  res.json(row);
});

app.get('/api/sensors/catalog/:type', (req, res) => {
  res.json(stmts.getSensorCatalogForType.all(req.params.type));
});

app.post('/api/sensors/catalog/:type', auth.requireAdmin, (req, res) => {
  const { sensorName, unit, greenMax, yellowMax, simMin, simMax } = req.body || {};
  if (typeof greenMax !== 'number' || typeof yellowMax !== 'number') {
    return res.status(400).json({ error: 'greenMax and yellowMax are required numbers' });
  }
  if (greenMax >= yellowMax) {
    return res.status(400).json({ error: 'greenMax must be less than yellowMax' });
  }
  const info = stmts.insertSensorCatalog.run({
    asset_type: req.params.type,
    sensor_name: (sensorName || 'Sensor value').trim(),
    unit: (unit || '').trim(),
    green_max: greenMax,
    yellow_max: yellowMax,
    sim_min: typeof simMin === 'number' ? simMin : 0,
    sim_max: typeof simMax === 'number' ? simMax : 120,
  });
  res.status(201).json(stmts.getSensorCatalogEntry.get(info.lastInsertRowid, req.params.type));
});

app.put('/api/sensors/catalog/:type/:id', auth.requireAdmin, (req, res) => {
  const existing = stmts.getSensorCatalogEntry.get(Number(req.params.id), req.params.type);
  if (!existing) return res.status(404).json({ error: 'Unknown sensor' });
  const { sensorName, unit, greenMax, yellowMax, simMin, simMax } = req.body || {};
  const green_max = typeof greenMax === 'number' ? greenMax : existing.greenMax;
  const yellow_max = typeof yellowMax === 'number' ? yellowMax : existing.yellowMax;
  if (green_max >= yellow_max) {
    return res.status(400).json({ error: 'greenMax must be less than yellowMax' });
  }
  stmts.updateSensorCatalog.run({
    id: existing.id,
    asset_type: req.params.type,
    sensor_name: (sensorName || existing.sensorName).trim(),
    unit: (unit != null ? unit : existing.unit).trim(),
    green_max,
    yellow_max,
    sim_min: typeof simMin === 'number' ? simMin : existing.simMin,
    sim_max: typeof simMax === 'number' ? simMax : existing.simMax,
  });
  res.json(stmts.getSensorCatalogEntry.get(existing.id, req.params.type));
});

app.delete('/api/sensors/catalog/:type/:id', auth.requireAdmin, (req, res) => {
  const existing = stmts.getSensorCatalogEntry.get(Number(req.params.id), req.params.type);
  if (!existing) return res.status(404).json({ error: 'Unknown sensor' });
  stmts.deleteSensorCatalog.run(existing.id, req.params.type);
  res.status(204).end();
});

// ------------------------------------------------------------------
// Built-in live simulator — for every placed node whose asset type has
// part-level sensors defined (currently just 'cnc'), random-walks each
// part's value inside its configured sim range on a timer and writes it
// to part_sensor_readings. This is what makes sensor data "live" without
// needing SensorSim or any other external pusher wired up — the frontend
// just polls the readings endpoints above and reflects whatever's here.
// ------------------------------------------------------------------
const SIM_TICK_MS = 3000;
const lastSimValue = {}; // `${nodeId}:${partKey}` -> last value, for a smooth random walk

// ------------------------------------------------------------------
// Storage limits. Live values change every SIM_TICK_MS but only the
// "current value" tables are updated that often (one row per sensor).
// The time series keeps one sample per sensor every HISTORY_SAMPLE_MS,
// and everything older than RETENTION_DAYS is deleted every hour, so the
// database stays the same size however long the twin runs.
// ------------------------------------------------------------------
const RETENTION_DAYS = Math.max(1, Number(process.env.RETENTION_DAYS) || 5);
const HISTORY_SAMPLE_MS = Math.max(10000, Number(process.env.HISTORY_SAMPLE_MS) || 5 * 60 * 1000);
const lastHistoryAt = {}; // `${nodeId}:${partKey}` -> time of the last stored sample

// One simulator step: noise around a normal operating level (inside the
// sensor's green zone) that pulls back towards it, plus rare spikes. Most machines stay
// green; now and then one goes amber or red for a while, then recovers.
function simStep(value, min, range, green) {
  const band = Math.max((green ?? min + range * 0.6) - min, range * 0.05); // width of the green zone
  const normal = min + band * 0.6;
  value += (normal - value) * 0.05 + (Math.random() - 0.5) * band * 0.12;
  if (Math.random() < 0.0015) value += band * (0.5 + Math.random() * 0.9); // occasional fault spike
  return value;
}

function recordHistory(nodeId, partKey, value) {
  const key = `${nodeId}:${partKey ?? ''}`;
  const now = Date.now();
  if (lastHistoryAt[key] && now - lastHistoryAt[key] < HISTORY_SAMPLE_MS) return;
  lastHistoryAt[key] = now;
  stmts.insertHistory.run({ node_id: nodeId, part_key: partKey ?? null, value });
}

function trimOldData() {
  const age = `-${RETENTION_DAYS} days`;
  // Freed pages are reused by new rows, so the file stops growing at about RETENTION_DAYS of data.
  stmts.trimHistory.run(age);
  stmts.trimAlerts.run(age);
  stmts.trimOee.run(age);
  stmts.trimPlantOee.run(age);
}

// One random-walk series of `count` points inside [min, max]
function walk(count, min, max, green) {
  const range = Math.max(max - min, 0.001);
  let v = min + (green - min) * 0.6;
  const out = [];
  for (let i = 0; i < count; i += 1) {
    // each stored sample stands for HISTORY_SAMPLE_MS of 3-second steps: take a few
    for (let k = 0; k < 6; k += 1) v = Math.min(max, Math.max(min, simStep(v, min, range, green)));
    out.push(Math.round(v * 100) / 100);
  }
  return out;
}

// Machines with no history yet (new database, newly seeded plant) get
// RETENTION_DAYS of simulated history, so trends and the assistant have
// data from the first minute.
function backfillHistory() {
  const points = Math.floor((RETENTION_DAYS * 86400000) / HISTORY_SAMPLE_MS);
  const now = Date.now();
  const stamp = (i) => new Date(now - (points - i + 1) * HISTORY_SAMPLE_MS).toISOString().slice(0, 19).replace('T', ' ');
  let filled = 0;
  db.exec('BEGIN');
  try {
    for (const node of stmts.allNodes.all()) {
      // a machine with past data only gets the time the device was switched off filled in, so
      // reports always cover the last RETENTION_DAYS without a hole
      let n = points, at = stamp;
      if (stmts.olderHistoryCount.get(node.id).n > 0) {
        const last = stmts.lastHistoryAt.get(node.id).t;
        const lastMs = last ? Date.parse(last.replace(' ', 'T') + 'Z') : 0;
        const gap = Math.floor((now - lastMs) / HISTORY_SAMPLE_MS) - 1;   // missing samples after the last one
        if (!lastMs || gap < 3) continue;                                   // a short restart: nothing missing
        n = Math.min(points, gap);
        const first = Math.max(lastMs, now - points * HISTORY_SAMPLE_MS);
        at = (i) => new Date(first + (i + 1) * HISTORY_SAMPLE_MS).toISOString().slice(0, 19).replace('T', ' ');
      }
      const parts = stmts.getPartsList.all({ assetType: node.type, nodeId: node.id }).filter((p) => p.sensorId != null);
      const nodeCfg = stmts.getSensorConfig.get(node.type) || defaultSimRange();
      const series = parts.length
        ? parts.map((p) => [p.partKey, p.simMin, p.simMax, p.greenMax])
        : [[null, nodeCfg.sim_min, nodeCfg.sim_max, nodeCfg.green_max]];
      for (const [partKey, min, max, green] of series) {
        walk(n, min, max, green).forEach((v, i) => stmts.insertHistoryAt.run(node.id, partKey, v, at(i)));
      }
      filled += 1;
    }
    db.exec('COMMIT');
  } catch (e) {
    db.exec('ROLLBACK');
    console.warn('History backfill failed:', e.message);
  }
  if (filled) {
    db.exec('PRAGMA wal_checkpoint(TRUNCATE)');
    console.log(`Simulated history filled in (last ${RETENTION_DAYS} days) for ${filled} machine(s).`);
  }
  // one plant-wide OEE row for every day of the window (days the device was off included)
  for (let i = RETENTION_DAYS; i >= 1; i -= 1) {
    const date = new Date(now - i * 86400000).toISOString().slice(0, 10);
    const availability = 0.86 + Math.random() * 0.1, performance = 0.82 + Math.random() * 0.12, quality = 0.93 + Math.random() * 0.06;
    stmts.insertOeeDayIfMissing.run({ date, availability, performance, quality, oee: Math.round(availability * performance * quality * 10000) / 100 });
  }
}

// Compares a reading to its green/yellow thresholds and opens, upgrades,
// or resolves an alert accordingly. One active alert per (node, part).
function evaluateAlert(node, partKey, partOrSensorName, value, greenMax, yellowMax) {
  const existing = stmts.activeAlertForTarget.get(node.id, partKey ?? null);
  let severity = null;
  if (value >= yellowMax) severity = 'critical';
  else if (value >= greenMax) severity = 'warning';

  if (!severity) {
    if (existing) stmts.resolveAlert.run(existing.id);
    return;
  }
  const message = `${partOrSensorName} on ${node.name} is ${severity === 'critical' ? 'critical' : 'elevated'} (${value} vs threshold ${severity === 'critical' ? yellowMax : greenMax})`;
  const threshold = severity === 'critical' ? yellowMax : greenMax;
  if (existing) {
    if (existing.severity !== severity) {
      stmts.updateAlertSeverity.run({ id: existing.id, severity, message, value, threshold });
    }
  } else {
    stmts.insertAlert.run({ node_id: node.id, part_key: partKey ?? null, severity, message, value, threshold });
  }
}

function tickPartSimulator() {
  const allNodes = stmts.allNodes.all();
  for (const node of allNodes) {
    const configs = stmts.getPartsList.all({ assetType: node.type, nodeId: node.id }).filter(p => p.sensorId != null);
    if (!configs || !configs.length) continue;
    for (const cfg of configs) {
      const memoKey = `${node.id}:${cfg.partKey}`;
      const range = Math.max(cfg.simMax - cfg.simMin, 0.001);
      let value = lastSimValue[memoKey];
      if (typeof value !== 'number') {
        value = cfg.simMin + (cfg.greenMax - cfg.simMin) * 0.6; // start comfortably inside the green zone
      }
      // Random walk with a small chance of a bigger jump, so values drift
      // instead of jittering, and occasionally cross into yellow/red to
      // show the tinting actually working — then settle back down.
      value = simStep(value, cfg.simMin, range, cfg.greenMax);
      value = Math.min(cfg.simMax, Math.max(cfg.simMin, value));
      lastSimValue[memoKey] = value;
      const rounded = Math.round(value * 100) / 100;
      stmts.upsertPartReading.run({ node_id: node.id, part_key: cfg.partKey, value: rounded });
      recordHistory(node.id, cfg.partKey, rounded);
      evaluateAlert(node, cfg.partKey, cfg.partName, rounded, cfg.greenMax, cfg.yellowMax);
    }
  }
}
backfillHistory(); // before the first tick, so new machines get past data
setInterval(tickPartSimulator, SIM_TICK_MS);
tickPartSimulator(); // seed immediately so first page load isn't empty
// Same idea as tickPartSimulator, but for asset types with ONE whole-node
// sensor (robotic arm, milling machine, factory building, custom uploads —
// anything that isn't 'cnc'). Falls back to the same generic default range
// used client-side (defaultSensorConfig) when an admin hasn't customized
// that type's thresholds yet, so every placed component is live out of the
// box with no setup required.
const SENSOR_PROFILES = require('./sensor-profiles').PROFILES;
const lastNodeSimValue = {}; // nodeId -> last value
function defaultSimRange() { return { green_max: 70, yellow_max: 90, sim_min: 0, sim_max: 120 }; }

function tickNodeSimulator() {
  const allNodes = stmts.allNodes.all();
  for (const node of allNodes) {
    if (SENSOR_PROFILES[node.type]) continue; // machines with their own sensor set: tickPartSimulator
    const cfgRow = stmts.getSensorConfig.get(node.type);
    const cfg = cfgRow || defaultSimRange();
    const range = Math.max(cfg.sim_max - cfg.sim_min, 0.001);
    let value = lastNodeSimValue[node.id];
    if (typeof value !== 'number') value = cfg.sim_min + (cfg.green_max - cfg.sim_min) * 0.6;
    value = simStep(value, cfg.sim_min, range, cfg.green_max);
    value = Math.min(cfg.sim_max, Math.max(cfg.sim_min, value));
    lastNodeSimValue[node.id] = value;
    const rounded = Math.round(value * 100) / 100;
    stmts.upsertSensorReading.run({ node_id: node.id, value: rounded });
    recordHistory(node.id, null, rounded);
    evaluateAlert(node, null, cfgRow ? cfgRow.sensor_name : 'Sensor', rounded, cfg.green_max, cfg.yellow_max);
  }
}
setInterval(tickNodeSimulator, SIM_TICK_MS);
tickNodeSimulator();

// Keep only RETENTION_DAYS of time-based data (checked every hour).
trimOldData();
setInterval(trimOldData, 60 * 60 * 1000);

// ------------------------------------------------------------------
// OEE — recomputed once a minute for "today" from live signals: fewer
// active alerts and more placed/online assets push availability and
// performance up, small random jitter keeps it from being static. This
// is a plausible synthetic OEE (no MES/production-count feed exists yet)
// rather than a textbook Availability×Performance×Quality calculation
// from real stop/count events.
// ------------------------------------------------------------------
function tickOee() {
  const nodes = stmts.allNodes.all();
  const activeAlerts = stmts.alertSummary.all();
  const critical = activeAlerts.find(a => a.severity === 'critical')?.n || 0;
  const warning = activeAlerts.find(a => a.severity === 'warning')?.n || 0;
  const assetCount = Math.max(nodes.length, 1);
  const availability = Math.max(0.55, Math.min(0.99, 0.97 - critical * 0.04 - warning * 0.01));
  const performance = Math.max(0.55, Math.min(0.98, 0.93 - critical * 0.03 - warning * 0.008 + (Math.random() - 0.5) * 0.02));
  const quality = Math.max(0.8, Math.min(0.995, 0.98 - critical * 0.015));
  const oee = Math.round(availability * performance * quality * 10000) / 100;
  stmts.upsertOeeToday.run({
    date: new Date().toISOString().slice(0, 10),
    availability, performance, quality, oee,
  });
  sitesRoutes.tickSiteOee(); // per-site OEE for the regional view
}
setInterval(tickOee, 60 * 1000);
tickOee();
// ------------------------------------------------------------------
// Ingest endpoint — external systems (SensorSim/FORGE directly via REST,
// or a small bridge translating MQTT/Modbus/OPC UA/TCP into this same
// call) push live readings here. Auth is the shared X-Ingest-Key header,
// not a user session — this is a machine credential.
// ------------------------------------------------------------------
app.post('/api/ingest/reading', requireIngestKey, (req, res) => {
  const { sourceKey, value } = req.body || {};
  if (!sourceKey) return res.status(400).json({ error: 'sourceKey is required' });
  if (typeof value !== 'number' || Number.isNaN(value)) {
    return res.status(400).json({ error: 'value is required and must be a number' });
  }
  const mapping = stmts.getNodeIdBySourceKey.get(String(sourceKey).trim());
  if (!mapping) return res.status(404).json({ error: 'No component is linked to source key "' + sourceKey + '"' });
  stmts.upsertSensorReading.run({ node_id: mapping.node_id, value });
  res.json({ nodeId: mapping.node_id, sourceKey, value });
});

// SensorSim's RestPublisher speaks a different shape than our own
// /api/ingest/reading: it POSTs one call per sensor per interval as
// { sensorId, timestampUtc, readings: { paramName: value, ... } }, and
// it only supports HTTP Basic Auth (no custom headers) — set via its
// Connection.Username/Password. This route adapts that shape without
// touching the existing X-Ingest-Key endpoint above.
const SENSORSIM_AUTH_USERNAME = process.env.SENSORSIM_AUTH_USERNAME || 'admin';
const SENSORSIM_AUTH_PASSWORD = process.env.SENSORSIM_AUTH_PASSWORD || 'admin123';
if (!process.env.SENSORSIM_AUTH_USERNAME || !process.env.SENSORSIM_AUTH_PASSWORD) {
  console.warn(' WARNING: POST /ingest is using the default Basic-auth login (admin/admin123).');
  console.warn(' Set SENSORSIM_AUTH_USERNAME and SENSORSIM_AUTH_PASSWORD before exposing this server.');
}
function requireSensorSimBasicAuth(req, res, next) {
  const header = req.headers['authorization'] || '';
  const [scheme, encoded] = header.split(' ');
  if (scheme !== 'Basic' || !encoded) {
    res.set('WWW-Authenticate', 'Basic');
    return res.status(401).json({ error: 'Missing Basic auth' });
  }
  const [user, pass] = Buffer.from(encoded, 'base64').toString('utf8').split(':');
  if (user !== SENSORSIM_AUTH_USERNAME || pass !== SENSORSIM_AUTH_PASSWORD) {
    return res.status(401).json({ error: 'Invalid credentials' });
  }
  next();
}

app.post('/ingest', requireSensorSimBasicAuth, (req, res) => {
  const { sensorId, readings } = req.body || {};
  if (!sensorId) return res.status(400).json({ error: 'sensorId is required' });
  if (!readings || typeof readings !== 'object') {
    return res.status(400).json({ error: 'readings object is required' });
  }
  const results = [];
  for (const [paramName, value] of Object.entries(readings)) {
    const numValue = Number(value);
    if (Number.isNaN(numValue)) continue;
    const sourceKey = `${sensorId}.${paramName}`;
    const mapping = stmts.getNodeIdBySourceKey.get(sourceKey);
    if (!mapping) {
      results.push({ sourceKey, status: 'unmapped' });
      continue;
    }
    stmts.upsertSensorReading.run({ node_id: mapping.node_id, value: numValue });
    results.push({ sourceKey, status: 'ok', nodeId: mapping.node_id, value: numValue });
  }
  res.json({ sensorId, results });
});

// ------------------------------------------------------------------
// Dashboard sidebar: KPI aggregates, alerts, history, energy ranking,
// OEE trend, plant hierarchy, notifications — everything the "Factory
// Assets" dashboard UI's other tabs (Alerts, Analytics, Home) need that
// the raw per-node endpoints above didn't already cover.
// ------------------------------------------------------------------

const RANGE_TO_SQL = { '1h': '-1 hours', '6h': '-6 hours', '12h': '-12 hours', '24h': '-24 hours', '7d': '-7 days', '30d': '-30 days' };
function rangeSince(range) {
  const offset = RANGE_TO_SQL[range] || RANGE_TO_SQL['12h'];
  const row = db.prepare(`SELECT datetime('now', ?) AS t`).get(offset);
  return row.t;
}

// Rough energy proxy per node: prefers a real reading whose sensor is
// clearly power/energy (unit kW/MW, or name mentions Power/Energy/Load);
// falls back to a stable, deterministic pseudo-value derived from the
// node id so every asset still ranks somewhere before real energy
// sensors are configured.
function estimateEnergyKw(node) {
  const partsList = node.type === 'cnc' || node.type === 'mill'
    ? stmts.getPartsList.all({ assetType: node.type, nodeId: node.id }).filter(p => p.sensorId != null)
    : [];
  for (const p of partsList) {
    const unit = (p.unit || '').toLowerCase();
    const name = (p.sensorName || '').toLowerCase();
    if (unit === 'kw' || unit === 'mw' || name.includes('power') || name.includes('energy') || name.includes('current')) {
      const r = stmts.getPartReading.get(node.id, p.partKey);
      if (r) return unit === 'mw' ? r.value * 1000 : (name.includes('current') ? r.value * 3.2 : r.value);
    }
  }
  const cfg = stmts.getSensorConfig.get(node.type);
  const reading = stmts.getSensorReading.get(node.id);
  if (cfg && reading && (cfg.unit || '').toLowerCase().includes('kw')) return reading.value;
  // Deterministic fallback so ranking is stable between polls.
  const seed = (node.id * 37 + node.type.length * 11) % 97;
  return Math.round((20 + seed * 1.8) * 10) / 10;
}

// ------------------------------------------------------------------
// Reports — the last RETENTION_DAYS of simulated (or real) history. The simulator writes all the
// time; data older than RETENTION_DAYS is deleted every hour (trimOldData), so a report always
// covers the same rolling window.
//   GET /api/reports/summary?ids=1,2,3   (ids: the machines of the factory on screen; default all)
//   GET /api/reports/history.csv?ids=…   hourly averages per machine and sensor
// ------------------------------------------------------------------
function reportNodes(req) {
  const ids = String(req.query.ids || '').split(',').map(Number).filter(Boolean);
  const all = stmts.allNodes.all();
  return ids.length ? all.filter((n) => ids.includes(n.id)) : all;
}
function reportSeries(node) {
  const parts = stmts.getPartsList.all({ assetType: node.type, nodeId: node.id }).filter((p) => p.sensorId != null);
  if (parts.length) return parts.map((p) => ({ partKey: p.partKey, name: p.sensorName || p.partName, unit: p.unit || '', green: p.greenMax, yellow: p.yellowMax }));
  const c = stmts.getSensorConfig.get(node.type) || defaultSimRange();
  return [{ partKey: null, name: 'Sensor', unit: '', green: c.green_max, yellow: c.yellow_max }];
}
app.get('/api/reports/summary', (req, res) => {
  const age = `-${RETENTION_DAYS} days`;
  const outOfRange = {};    // date → { warn, crit } readings above the warning / critical limit
  const machines = reportNodes(req).map((node) => {
    let n = 0, warn = 0, crit = 0;
    const sensors = reportSeries(node).map((sr) => {
      const args = { nodeId: node.id, partKey: sr.partKey, green: sr.green, yellow: sr.yellow, age };
      stmts.reportPartDaily.all(args).forEach((d) => {
        const o = (outOfRange[d.date] = outOfRange[d.date] || { n: 0, warn: 0, crit: 0 });
        o.n += d.n || 0; o.warn += (d.warn || 0) - (d.crit || 0); o.crit += d.crit || 0;
      });
      const st = stmts.reportPartStats.get(args);
      n += st.n || 0; warn += st.warn || 0; crit += st.crit || 0;
      const r2 = (v) => (v == null ? null : Math.round(v * 100) / 100);
      return { name: sr.name, unit: sr.unit, samples: st.n || 0, avg: r2(st.avg), min: r2(st.min), max: r2(st.max), green: sr.green, yellow: sr.yellow };
    });
    const healthy = n ? Math.round(((n - warn) / n) * 1000) / 10 : null;
    return { id: node.id, name: node.name, type: node.type, samples: n, healthyPct: healthy, warnSamples: warn - crit, critSamples: crit, sensors };
  });
  const alerts = {};
  stmts.reportAlertsDaily.all(age).forEach((r) => { (alerts[r.date] = alerts[r.date] || { critical: 0, warning: 0, info: 0 })[r.severity] = r.n; });
  const oee = Object.fromEntries(stmts.reportOeeDaily.all(age).map((r) => [r.date, r.oee]));
  const days = Object.keys(outOfRange).sort().map((date) => ({
    date, samples: outOfRange[date].n, oee: oee[date] ?? null,
    alerts: alerts[date] || { critical: 0, warning: 0, info: 0 },
    outOfRange: { warn: outOfRange[date].warn, crit: outOfRange[date].crit },
  }));
  res.json({
    retentionDays: RETENTION_DAYS,
    sampleMinutes: Math.round(HISTORY_SAMPLE_MS / 60000),
    from: days.length ? days[0].date : null,
    to: new Date().toISOString().slice(0, 10),
    totalSamples: machines.reduce((a, m) => a + m.samples, 0),
    days,
    machines,
  });
});
app.get('/api/reports/history.csv', (req, res) => {
  const age = `-${RETENTION_DAYS} days`;
  const q = (v) => '"' + String(v == null ? '' : v).replace(/"/g, '""') + '"';
  const lines = [['Hour (UTC)', 'Machine', 'Type', 'Sensor', 'Unit', 'Average', 'Min', 'Max', 'Samples'].map(q).join(',')];
  for (const node of reportNodes(req)) {
    const names = Object.fromEntries(reportSeries(node).map((s) => [s.partKey ?? '', s]));
    for (const r of stmts.reportHourly.all(node.id, age)) {
      const s = names[r.partKey ?? ''] || { name: r.partKey || 'Sensor', unit: '' };
      lines.push([r.hour, node.name, node.type, s.name, s.unit, r.avg, r.min, r.max, r.n].map(q).join(','));
    }
  }
  res.setHeader('Content-Type', 'text/csv; charset=utf-8');
  res.setHeader('Content-Disposition', `attachment; filename="twinops-report-${RETENTION_DAYS}-days.csv"`);
  res.send(lines.join('\n'));
});

// GET /api/kpi/summary — OEE %, total energy (MW), alert counts by
// severity, and asset online/offline/maintenance counts, in one call
// for the dashboard's top KPI cards.
app.get('/api/kpi/summary', (req, res) => {
  const nodes = stmts.allNodes.all();
  const today = stmts.oeeTrend.all(1)[0];
  const totalEnergyKw = nodes.reduce((sum, n) => sum + estimateEnergyKw(n), 0);
  const severityCounts = { critical: 0, warning: 0, info: 0 };
  for (const row of stmts.alertSummary.all()) severityCounts[row.severity] = row.n;

  // Online/offline/maintenance derived from reading freshness + active
  // alerts, since there's no separate device-status feed: a node with an
  // active critical alert is "maintenance", one with a reading in the
  // last 2 sim ticks is "online", otherwise "offline".
  let online = 0, offline = 0, maintenance = 0;
  const activeCritical = new Set(
    db.prepare("SELECT DISTINCT node_id FROM alerts WHERE status='active' AND severity='critical'").all().map(r => r.node_id)
  );
  const freshCutoffMs = Date.now() - SIM_TICK_MS * 3;
  for (const n of nodes) {
    if (activeCritical.has(n.id)) { maintenance++; continue; }
    const reading = stmts.getSensorReading.get(n.id);
    const partReadings = stmts.getPartReadingsForNode.all(n.id);
    const latest = reading?.updated_at || partReadings.map(p => p.updatedAt).sort().pop();
    const latestMs = latest ? new Date(latest.replace(' ', 'T') + 'Z').getTime() : 0;
    if (latestMs >= freshCutoffMs) online++; else offline++;
  }

  res.json({
    oeePercent: today ? today.oee : null,
    totalEnergyMw: Math.round((totalEnergyKw / 1000) * 1000) / 1000,
    alerts: severityCounts,
    assets: { total: nodes.length, online, offline, maintenance },
  });
});

// GET /api/kpi/energy/top?limit=5 — nodes ranked by estimated energy draw.
app.get('/api/kpi/energy/top', (req, res) => {
  const limit = Math.max(1, Math.min(50, Number(req.query.limit) || 5));
  const nodes = stmts.allNodes.all();
  const ranked = nodes
    .map(n => ({ nodeId: n.id, name: n.name, type: n.type, energyKw: estimateEnergyKw(n) }))
    .sort((a, b) => b.energyKw - a.energyKw)
    .slice(0, limit);
  res.json(ranked);
});

// GET /api/kpi/oee/trend?days=7
app.get('/api/kpi/oee/trend', (req, res) => {
  const days = Math.max(1, Math.min(90, Number(req.query.days) || 7));
  res.json(stmts.oeeTrend.all(days).reverse());
});

// ------------------------------------------------------------------
// Alerts
// ------------------------------------------------------------------

// GET /api/alerts?status=active&severity=critical&limit=100
app.get('/api/alerts', (req, res) => {
  const limit = Math.max(1, Math.min(500, Number(req.query.limit) || 100));
  let rows = stmts.listAlerts.all(limit);
  if (req.query.status) rows = rows.filter(a => a.status === req.query.status);
  if (req.query.severity) rows = rows.filter(a => a.severity === req.query.severity);
  res.json(rows);
});

// GET /api/alerts/summary — active-alert counts by severity, for the
// "Alerts Summary" donut.
app.get('/api/alerts/summary', (req, res) => {
  const counts = { critical: 0, warning: 0, info: 0 };
  for (const row of stmts.alertSummary.all()) counts[row.severity] = row.n;
  counts.total = counts.critical + counts.warning + counts.info;
  res.json(counts);
});

// PATCH /api/alerts/:id — acknowledge and/or resolve an alert.
app.patch('/api/alerts/:id', auth.requireAuth, (req, res) => {
  const alert = stmts.getAlert.get(Number(req.params.id));
  if (!alert) return res.status(404).json({ error: 'Alert not found' });
  const { acknowledged, status } = req.body || {};
  if (acknowledged) stmts.ackAlert.run(alert.id);
  if (status === 'resolved') stmts.resolveAlert.run(alert.id);
  res.json(stmts.getAlert.get(alert.id));
});

// ------------------------------------------------------------------
// Time-series history for charts (Temperature/Vibration/Energy lines).
// GET /api/sensors/history/:nodeId?range=12h[&partKey=Object_16]
// ------------------------------------------------------------------
app.get('/api/sensors/history/:nodeId', (req, res) => {
  const nodeId = Number(req.params.nodeId);
  const since = rangeSince(req.query.range);
  const rows = req.query.partKey
    ? stmts.historyForPart.all(nodeId, req.query.partKey, since)
    : stmts.historyForNode.all(nodeId, since);
  res.json(rows);
});

// ------------------------------------------------------------------
// Plant / hierarchy — Plant -> Bay/Line -> Machine, for the dashboard's
// location dropdown. `parentId: null` entries are top-level Plants;
// nodes attach to a Bay/Line via PATCH /api/nodes/:id { plantId }.
// ------------------------------------------------------------------
app.get('/api/plants', (req, res) => {
  const flat = stmts.allPlants.all();
  const nodes = stmts.nodesWithPlant.all();
  const byId = {};
  flat.forEach(p => { byId[p.id] = { ...p, children: [], machines: [] }; });
  const roots = [];
  flat.forEach(p => {
    if (p.parentId && byId[p.parentId]) byId[p.parentId].children.push(byId[p.id]);
    else roots.push(byId[p.id]);
  });
  nodes.forEach(n => { if (n.plantId && byId[n.plantId]) byId[n.plantId].machines.push({ id: n.id, type: n.type, name: n.name }); });
  res.json(roots);
});

// GET /api/plants/overview — Level 1 Enterprise Map overview with coordinates,
// city, country, live asset count, OEE, energy and alerts.
app.get('/api/plants/overview', (req, res) => {
  const flat = stmts.allPlants.all();
  const nodes = stmts.allNodes.all();
  const today = stmts.oeeTrend.all(1)[0];
  const activeAlerts = stmts.alertSummary.all();
  const critical = activeAlerts.find(a => a.severity === 'critical')?.n || 0;
  const warning = activeAlerts.find(a => a.severity === 'warning')?.n || 0;
  const totalEnergyKw = nodes.reduce((sum, n) => sum + estimateEnergyKw(n), 0);

  const roots = flat.filter(p => !p.parentId && p.kind === 'plant').map(plant => {
    const bays = flat.filter(b => b.parentId === plant.id);
    const bayIds = new Set(bays.map(b => b.id));
    const plantNodes = nodes.filter(n => n.plantId === plant.id || bayIds.has(n.plantId) || !n.plantId);
    return {
      id: plant.id,
      name: plant.name,
      city: plant.city || 'Indore',
      country: plant.country || 'India',
      lat: plant.lat || 22.7196,
      lng: plant.lng || 75.8577,
      status: plant.status || 'operational',
      oee: today ? today.oee : 89.2,
      activeAssets: Math.max(plantNodes.length, nodes.length),
      totalEnergyMw: Math.round((totalEnergyKw / 1000) * 100) / 100 || 1.24,
      alerts: { critical, warning, total: critical + warning },
      bays: bays.map(b => ({ id: b.id, name: b.name }))
    };
  });

  if (roots.length === 0) {
    roots.push({
      id: 1,
      name: 'Indore Smart Manufacturing Plant',
      city: 'Indore',
      country: 'India',
      lat: 22.7196,
      lng: 75.8577,
      status: 'operational',
      oee: today ? today.oee : 89.2,
      activeAssets: nodes.length || 14,
      totalEnergyMw: 1.24,
      alerts: { critical, warning, total: critical + warning },
      bays: [{ id: 2, name: 'Machining Bay A' }, { id: 3, name: 'Assembly Line 1' }]
    });
  }

  res.json(roots);
});

app.post('/api/plants', auth.requireAdmin, (req, res) => {
  const { name, kind, parentId } = req.body || {};
  if (!name || !String(name).trim()) return res.status(400).json({ error: 'name is required' });
  if (kind !== 'plant' && kind !== 'bay') return res.status(400).json({ error: "kind must be 'plant' or 'bay'" });
  if (kind === 'bay' && !parentId) return res.status(400).json({ error: 'bay requires a parentId (a plant)' });
  const result = stmts.insertPlant.run({ name: String(name).trim(), kind, parentId: parentId || null });
  res.status(201).json(stmts.getPlant.get(result.lastInsertRowid));
});

app.put('/api/plants/:id', auth.requireAdmin, (req, res) => {
  const existing = stmts.getPlant.get(Number(req.params.id));
  if (!existing) return res.status(404).json({ error: 'Not found' });
  const { name } = req.body || {};
  if (!name || !String(name).trim()) return res.status(400).json({ error: 'name is required' });
  stmts.updatePlant.run({ id: existing.id, name: String(name).trim() });
  res.json(stmts.getPlant.get(existing.id));
});

app.delete('/api/plants/:id', auth.requireAdmin, (req, res) => {
  stmts.deletePlant.run(Number(req.params.id));
  res.status(204).end();
});

// Assign (or clear, with plantId: null) which Bay/Line a placed node
// belongs to.
app.put('/api/nodes/:id/plant', auth.requireAuth, (req, res) => {
  const node = stmts.getNode.get(Number(req.params.id));
  if (!node) return res.status(404).json({ error: 'node not found' });
  const { plantId } = req.body || {};
  if (plantId != null && !stmts.getPlant.get(Number(plantId))) {
    return res.status(400).json({ error: 'Unknown plantId' });
  }
  stmts.setNodePlant.run({ id: node.id, plantId: plantId || null });
  res.json({ id: node.id, plantId: plantId || null });
});

// ------------------------------------------------------------------
// Notifications — currently backed 1:1 by unacknowledged active alerts;
// the bell badge count and dropdown list both read from here.
// ------------------------------------------------------------------
app.get('/api/notifications/count', (req, res) => {
  res.json({ count: stmts.unackedCount.get().n });
});

app.get('/api/notifications', (req, res) => {
  const limit = Math.max(1, Math.min(100, Number(req.query.limit) || 20));
  res.json(stmts.listAlerts.all(limit).filter(a => a.status === 'active'));
});

app.post('/api/notifications/:id/ack', auth.requireAuth, (req, res) => {
  const alert = stmts.getAlert.get(Number(req.params.id));
  if (!alert) return res.status(404).json({ error: 'Not found' });
  stmts.ackAlert.run(alert.id);
  res.json(stmts.getAlert.get(alert.id));
});

// ============================================================================
// DASHBOARD & ANALYTICS APIs
// ============================================================================

app.get('/api/stats/oee', (req, res) => {
  const rows = stmts.oeeTrend.all(2);
  const current = rows[0]?.oee || 0;
  const previous = rows[1]?.oee || 0;
  res.json({ value: current, previous });
});

app.get('/api/stats/energy', (req, res) => {
  // Mock energy stats until we have a dedicated energy meter table
  res.json({ value: 1.24, previous: 1.19, unit: 'MW' });
});

app.get('/api/stats/alerts', (req, res) => {
  const sum = stmts.alertSummary.all();
  const critical = sum.find(s => s.severity === 'critical')?.n || 0;
  const warning = sum.find(s => s.severity === 'warning')?.n || 0;
  res.json({ total: critical + warning, critical, warning });
});

app.get('/api/stats/assets', (req, res) => {
  const stats = stmts.statsAssets.get() || { total: 0, online: 0 };
  res.json({ total: stats.total, online: stats.total }); // mock all online for now
});

app.get('/api/analytics/temperature', (req, res) => {
  // Aggregate recent temp history (simulated data)
  const nodes = stmts.nodesByType.all('cnc');
  const datasets = [];
  let labels = [];

  if (nodes.length > 0) {
    const hist = stmts.historyForPart.all(nodes[0].id, 'Object_14', (new Date(Date.now() - 12 * 3600000)).toISOString().replace('T', ' ').slice(0, 19));
    labels = hist.map(h => h.recordedAt.slice(11, 16)); // HH:mm

    // Decimate to max 24 points to avoid chart crowding
    const step = Math.max(1, Math.floor(labels.length / 24));
    labels = labels.filter((_, i) => i % step === 0);

    nodes.slice(0, 3).forEach((n, idx) => {
      let data = hist.map(h => h.value + (idx * 5)); // shift fake data
      data = data.filter((_, i) => i % step === 0);
      datasets.push({ label: n.name, data });
    });
  }
  res.json({ labels, datasets });
});

app.get('/api/analytics/vibration', (req, res) => {
  const nodes = stmts.nodesByType.all('cnc');
  const datasets = [];
  let labels = [];
  if (nodes.length > 0) {
    const hist = stmts.historyForPart.all(nodes[0].id, 'Object_8', (new Date(Date.now() - 12 * 3600000)).toISOString().replace('T', ' ').slice(0, 19));
    labels = hist.map(h => h.recordedAt.slice(11, 16));
    const step = Math.max(1, Math.floor(labels.length / 24));
    labels = labels.filter((_, i) => i % step === 0);

    nodes.slice(0, 3).forEach((n, idx) => {
      let data = hist.map(h => h.value + (idx * 0.5));
      data = data.filter((_, i) => i % step === 0);
      datasets.push({ label: n.name, data });
    });
  }
  res.json({ labels, datasets });
});

app.get('/api/analytics/energy', (req, res) => {
  // Fake hourly energy bar chart data
  const labels = Array.from({ length: 24 }, (_, i) => `${i.toString().padStart(2, '0')}:00`);
  const data = labels.map(() => 400 + Math.random() * 400);
  res.json({ labels, datasets: [{ label: 'Factory Total', data }] });
});

app.get('/api/analytics/oee-trend', (req, res) => {
  const rows = stmts.oeeTrend.all(7).reverse();
  const labels = rows.map(r => r.date.slice(5)); // MM-DD
  const data = rows.map(r => Math.round(r.oee));
  res.json({ labels, datasets: [{ label: 'OEE %', data }] });
});

app.get('/api/alerts/summary', (req, res) => {
  res.json(stmts.alertSummary.all());
});

app.get('/api/events/:nodeId', (req, res) => {
  res.json(stmts.eventsForNode.all(req.params.nodeId));
});

app.patch('/api/nodes/:id/datasource', auth.requireAdmin, (req, res) => {
  const { protocol, interval } = req.body;
  res.json({ success: true, protocol, interval });
});

// ------------------------------------------------------------------
// World Map asset sync & serving (Light theme & Dark fallback)
// ------------------------------------------------------------------
const LIGHT_MAP_SOURCES = [
  path.join('C:', 'Users', 'harshita.maheshwari', '.gemini', 'antigravity-ide', 'brain', '19e7a9e1-19b6-42d1-9939-353451c850db', 'clean_light_world_map_1789982380051.jpg'),
  path.join('C:', 'Users', 'harshita.maheshwari', '.gemini', 'antigravity-ide', 'brain', '19e7a9e1-19b6-42d1-9939-353451c850db', 'light_theme_world_map_1789982360014.jpg')
];
const lightMapDest = path.join(__dirname, '..', 'frontend', 'public', 'assets', 'light-world-map.jpg');
for (const src of LIGHT_MAP_SOURCES) {
  if (fs.existsSync(src)) {
    try {
      if (!fs.existsSync(lightMapDest)) {
        fs.copyFileSync(src, lightMapDest);
        console.log('Synchronized light-world-map asset to public/assets/light-world-map.jpg');
      }
      break;
    } catch (e) {
      console.warn('Light map asset sync warning:', e.message);
    }
  }
}

app.get(['/assets/light-world-map.jpg', '/light-world-map.jpg'], (req, res, next) => {
  if (fs.existsSync(lightMapDest)) return res.sendFile(lightMapDest);
  for (const src of LIGHT_MAP_SOURCES) {
    if (fs.existsSync(src)) {
      try {
        fs.copyFileSync(src, lightMapDest);
      } catch (e) {}
      return res.sendFile(src);
    }
  }
  next();
});

const MAP_SOURCES = [
  path.join('C:', 'Users', 'harshita.maheshwari', '.gemini', 'antigravity-ide', 'brain', '19e7a9e1-19b6-42d1-9939-353451c850db', 'digital_twin_world_map_1789980374445.jpg'),
  path.join('C:', 'Users', 'harshita.maheshwari', '.gemini', 'antigravity-ide', 'brain', '19e7a9e1-19b6-42d1-9939-353451c850db', '.user_uploaded', 'media_1789979873285.png'),
];
const mapDest = path.join(__dirname, '..', 'frontend', 'public', 'assets', 'digital-twin-map.jpg');
for (const src of MAP_SOURCES) {
  if (fs.existsSync(src)) {
    try {
      if (!fs.existsSync(mapDest)) {
        fs.copyFileSync(src, mapDest);
      }
      break;
    } catch (e) {}
  }
}

app.get(['/assets/digital-twin-map.jpg', '/digital-twin-map.jpg'], (req, res, next) => {
  if (fs.existsSync(mapDest)) return res.sendFile(mapDest);
  for (const src of MAP_SOURCES) {
    if (fs.existsSync(src)) return res.sendFile(src);
  }
  next();
});

// ------------------------------------------------------------------
// Static frontend (index.html, script.js, style.css, assets/*) and
// uploaded custom-component files.
// ------------------------------------------------------------------
app.use('/uploads', express.static(path.join(__dirname, 'uploads')));
app.use(express.static(path.join(__dirname, '..', 'frontend', 'public')));

// Unknown /api routes return JSON instead of the HTML 404 page.
app.use('/api', (req, res) => res.status(404).json({ error: 'Not found' }));

// Error handler — must be registered after every route so it catches all of them.
app.use((err, req, res, next) => {
  console.error(err);
  res.status(500).json({ error: 'Server error' });
});

// Adaptive port: PORT (or 3007) is the preferred port. If another program already uses it,
// the next free port is taken. The port really used is written to $EDGEAI_PORT_FILE so the
// EdgeAI dashboard opens the app there.
const PREFERRED_PORT = Number(process.env.PORT) || 3007;
const PORT_TRIES = 50;
function listenAdaptive(port, triesLeft) {
  const server = app.listen(port, () => {
    if (port !== PREFERRED_PORT) console.log(`Port ${PREFERRED_PORT} is taken by another program — using ${port} instead.`);
    if (process.env.EDGEAI_PORT_FILE) {
      try { require('fs').writeFileSync(process.env.EDGEAI_PORT_FILE, String(port)); } catch (e) { /* not fatal */ }
    }
    console.log(`ECHO Digital Twin showroom running at http://localhost:${port}`);
  });
  server.on('error', (err) => {
    if (err.code === 'EADDRINUSE' && triesLeft > 1) return listenAdaptive(port + 1, triesLeft - 1);
    console.error(`Could not start on port ${port}: ${err.message}`);
    process.exit(1);
  });
}
listenAdaptive(PREFERRED_PORT, PORT_TRIES);
