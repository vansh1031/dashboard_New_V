// API smoke tests. Run with: npm test
//
// Starts the real server on a free port with a throw-away database, then
// checks auth, permissions, health, error handling and the offline rule.
// Uses only Node built-ins (node:test, fetch) — no extra dependencies.
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');

const ADMIN_PASSWORD = 'test-admin-pass';
const INGEST_KEY = 'test-ingest-key';
const MAX_FAILURES = 3;

let server;
let baseUrl;
let tmpDir;

function freePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.listen(0, () => {
      const { port } = srv.address();
      srv.close(() => resolve(port));
    });
    srv.on('error', reject);
  });
}

async function waitForServer(url, timeoutMs = 15000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(url);
      if (res.ok) return;
    } catch (e) { /* not up yet */ }
    await new Promise((r) => setTimeout(r, 200));
  }
  throw new Error('Server did not start in time');
}

async function api(method, urlPath, { body, token, headers } = {}) {
  const res = await fetch(baseUrl + urlPath, {
    method,
    headers: {
      'Content-Type': 'application/json',
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...headers,
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  let json = null;
  try { json = JSON.parse(text); } catch (e) { /* not JSON */ }
  return { status: res.status, json, text };
}

before(async () => {
  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'twinops-test-'));
  const port = await freePort();
  baseUrl = `http://127.0.0.1:${port}`;
  server = spawn(process.execPath, ['server.js'], {
    cwd: path.join(__dirname, '..'),
    env: {
      ...process.env,
      PORT: String(port),
      DB_PATH: path.join(tmpDir, 'test.db'),
      ADMIN_USERNAME: 'admin',
      ADMIN_PASSWORD,
      SENSOR_INGEST_KEY: INGEST_KEY,
      SENSORSIM_AUTH_USERNAME: 'sim',
      SENSORSIM_AUTH_PASSWORD: 'sim-pass',
      LOGIN_MAX_FAILURES: String(MAX_FAILURES),
      DT_REQUIRE_LOGIN: '1', // these tests cover the sign-in rules; the app itself runs without login
    },
    stdio: 'ignore',
  });
  await waitForServer(baseUrl + '/api/health');
});

after(() => {
  if (server) server.kill();
  if (tmpDir) fs.rmSync(tmpDir, { recursive: true, force: true });
});

test('health endpoint reports ok', async () => {
  const { status, json } = await api('GET', '/api/health');
  assert.equal(status, 200);
  assert.equal(json.status, 'ok');
  assert.equal(json.database, 'ok');
});

test('anonymous users can read the scene but not change it', async () => {
  assert.equal((await api('GET', '/api/state')).status, 200);
  const res = await api('POST', '/api/nodes', { body: { type: 'cnc', name: 'X', x: 0, z: 0 } });
  assert.equal(res.status, 401);
});

test('admin can sign in and is recognised', async () => {
  const login = await api('POST', '/api/auth/login', { body: { username: 'admin', password: ADMIN_PASSWORD } });
  assert.equal(login.status, 200);
  assert.ok(login.json.token);
  const me = await api('GET', '/api/auth/me', { token: login.json.token });
  assert.equal(me.json.user.role, 'admin');
});

test('self-registration always creates a normal user', async () => {
  const res = await api('POST', '/api/auth/register', { body: { username: 'newbie', password: 'secret123', role: 'admin' } });
  assert.equal(res.status, 201);
  assert.equal(res.json.user.role, 'user');
  const clear = await api('DELETE', '/api/state', { token: res.json.token });
  assert.equal(clear.status, 403, 'normal users must not clear the scene');
});

test('repeated failed logins are rate limited', async () => {
  const attempt = () => api('POST', '/api/auth/login', { body: { username: 'victim', password: 'wrong' } });
  for (let i = 0; i < MAX_FAILURES; i += 1) assert.equal((await attempt()).status, 401);
  assert.equal((await attempt()).status, 429);
});

test('ingest endpoints require their credentials', async () => {
  const noKey = await api('POST', '/api/ingest/reading', { body: {} });
  assert.equal(noKey.status, 401);
  const noBasic = await api('POST', '/ingest', { body: { sensorId: 's', readings: { t: 1 } } });
  assert.equal(noBasic.status, 401);
  const basic = 'Basic ' + Buffer.from('sim:sim-pass').toString('base64');
  const ok = await api('POST', '/ingest', { body: { sensorId: 's', readings: { t: 1 } }, headers: { Authorization: basic } });
  assert.equal(ok.status, 200);
});

test('unknown API routes return JSON 404 and the debug route is gone', async () => {
  for (const p of ['/api/does-not-exist', '/api/debug-meshes']) {
    const res = await api('GET', p);
    assert.equal(res.status, 404);
    assert.equal(res.json.error, 'Not found');
  }
});

test('the page loads nothing from the internet (offline rule)', async () => {
  const { status, text } = await api('GET', '/');
  assert.equal(status, 200);
  const external = text.match(/<(script|link|img)[^>]+(src|href)="https?:\/\/[^"]+"/g) || [];
  assert.deepEqual(external, [], 'index.html must only reference local files');
  const css = await api('GET', '/style.css');
  assert.doesNotMatch(css.text, /@import\s+url\(['"]?https?:/);
});

test('sites: all nine sites are reported, and every plant has its own live machines', async () => {
  const { status, json } = await api('GET', '/api/sites/live');
  assert.equal(status, 200);
  assert.deepEqual(json.map((s) => s.siteKey).sort(),
    ['alpha', 'beta', 'delta', 'eta', 'gamma', 'omega', 'sigma', 'theta', 'zeta']);
  for (const site of json) {
    assert.equal(site.assets.total, site.assets.running + site.assets.warning + site.assets.critical);
    assert.ok(site.live && site.assets.total >= 4, `${site.siteKey} has its own machines`);
    assert.ok(site.oeeTrend.length > 0, `${site.siteKey} has OEE history`);
  }
  assert.deepEqual(json.filter((s) => s.country === 'UAE').map((s) => s.siteKey).sort(), ['eta', 'theta', 'zeta']);
});

test('retention: history never reaches back further than 5 days', async () => {
  const { json: site } = await api('GET', '/api/sites/eta');
  const machine = site.machines.find((m) => m.type === 'mill');
  const { json: rows } = await api('GET', `/api/sensors/history/${machine.id}?range=7d&partKey=spindle`);
  assert.ok(rows.length > 0, 'new machines get backfilled history');
  const oldest = new Date(rows[0].recordedAt.replace(' ', 'T') + 'Z').getTime();
  assert.ok(Date.now() - oldest <= 5 * 86400000 + 60000, 'nothing older than 5 days');
});

test('sites: detail endpoint returns alerts and machines; unknown site is 404', async () => {
  const ok = await api('GET', '/api/sites/alpha');
  assert.equal(ok.status, 200);
  assert.ok(Array.isArray(ok.json.activeAlerts));
  assert.ok(Array.isArray(ok.json.machines));
  assert.equal((await api('GET', '/api/sites/nope')).status, 404);
});

test('per-plant scenes: a machine placed in Pune belongs only to Pune', async () => {
  const login = await api('POST', '/api/auth/login', { body: { username: 'admin', password: ADMIN_PASSWORD } });
  const token = login.json.token;
  const created = await api('POST', '/api/nodes', { token, body: { type: 'cnc', name: 'Pune CNC-01', x: 1, z: 2, site: 'beta' } });
  assert.equal(created.status, 201);
  const beta = await api('GET', '/api/state?site=beta');
  assert.ok(beta.json.nodes.some((n) => n.id === created.json.id), 'visible in Pune');
  const alpha = await api('GET', '/api/state?site=alpha');
  assert.ok(!alpha.json.nodes.some((n) => n.id === created.json.id), 'not visible at HQ');
  const live = await api('GET', '/api/sites/live');
  assert.equal(live.json.find((s) => s.siteKey === 'beta').live, true, 'Pune now has a live feed');
  assert.equal((await api('POST', '/api/nodes', { token, body: { type: 'cnc', name: 'X', x: 0, z: 0, site: 'nope' } })).status, 400);
  assert.equal((await api('GET', '/api/state?site=nope')).status, 404);

  const alphaBefore = alpha.json.nodes.length;
  assert.equal((await api('DELETE', '/api/state?site=beta', { token })).status, 204);
  assert.equal((await api('GET', '/api/state?site=beta')).json.nodes.length, 0, 'Pune cleared');
  assert.equal((await api('GET', '/api/state?site=alpha')).json.nodes.length, alphaBefore, 'HQ untouched');
});

// ---------------------------------------------------------------------------
// Twin Assistant: each question must land on the right kind of answer.
// [question, ctx, check(reply)] — checks look at the text, table and actions.
// ---------------------------------------------------------------------------
const ASK = async (q, ctx = {}) => (await api('POST', '/api/assistant', { body: { q, ctx } })).json;
const textOf = (r) => `${r.text}\n${r.table ? JSON.stringify(r.table) : ''}`;

const ASSISTANT_CASES = [
  // plants and countries
  ['How is the UAE doing?', {}, (r) => /UAE\*\* has 3 plants/.test(r.text)],
  ['how is zeta doing', {}, (r) => /Zeta Smart Factory/.test(r.text) && r.actions.length === 2],
  ['status of the dubai plant', {}, (r) => /Zeta Smart Factory/.test(r.text)],
  ['is the omega plant ok', {}, (r) => /Omega Automated Facility/.test(r.text)],
  ['how is jebel ali', {}, (r) => /Zeta/.test(r.text)],
  ['how is the HQ', {}, (r) => /Alpha IoT Hub/.test(r.text)],
  ['give me an overview', {}, (r) => /9 plants/.test(r.text)],
  ['how is india', {}, (r) => /India\*\* has 4 plants/.test(r.text)],
  ['status', { level: 'region', country: 'germany' }, (r) => /Germany/.test(r.text)],
  ['how is this plant doing', { level: 'plant', site: 'eta', country: 'uae' }, (r) => /Eta Precision Works/.test(r.text)],
  // machines and risk
  ['Which machine is most at risk?', {}, (r) => /Most at risk across all plants/.test(r.text) && r.actions[0].action.type === 'machine'],
  ['which machines need attention in india', {}, (r) => /Most at risk in India/.test(r.text)],
  ["what's wrong here?", { level: 'plant', site: 'zeta', country: 'uae' }, (r) => /at Zeta Smart Factory/.test(r.text)],
  ['DXB CNC-01 status', {}, (r) => /DXB CNC-01\*\* at Zeta/.test(r.text) && r.table.rows.length === 10],
  ['CNC-01 status', {}, (r) => /Which one did you mean/.test(r.text) && r.chips.length > 1],
  ['CNC-01 status', { level: 'plant', site: 'eta' }, (r) => /AUH CNC-01/.test(r.text)],
  ['CNC-02 status', { level: 'plant', site: 'eta' }, (r) => /There is no CNC-02 at Eta/.test(r.text)],
  ['how is the robotic arm in sharjah', {}, (r) => /SHJ Robotic Arm-01/.test(r.text)],
  // sensor history
  ['Show DXB CNC-01 temperatur for the last 2 days', {}, (r) => /Temperature/.test(r.text) && /2 days/.test(r.text) && r.chart.points.length > 10],
  ['STR Mill-01 vibration last week', {}, (r) => /keep 5 days/.test(r.text) && r.chart],
  ['temprature of AUH CNC-01 in the past 6 hours', {}, (r) => /6 hours/.test(r.text)],
  ['temperature trend', {}, (r) => /Which machine/.test(r.text)],
  // alerts
  ['Any critical alerts?', {}, (r) => /critical/i.test(r.text)],
  ['what happened last night?', {}, (r) => /12 hours/.test(r.text)],
  ['alerts at pune', {}, (r) => /Beta Edge Facility/.test(r.text)],
  ['show warnings in germany', {}, (r) => /warning/i.test(r.text)],
  // compare
  ['Compare Dubai and Indore', {}, (r) => r.table.head.includes('Zeta') && r.table.head.includes('Alpha')],
  ['compair pune and detriot', {}, (r) => r.table.head.includes('Beta') && r.table.head.includes('Sigma')],
  ['compare india and uae', {}, (r) => r.table.head.includes('India') && r.table.head.includes('UAE')],
  ['compare', {}, (r) => /Which two/.test(r.text)],
  // OEE, energy, rankings
  ['Why is OEE low at Stuttgart?', {}, (r) => /Omega Automated Facility/.test(r.text) && /Biggest loss/.test(r.text)],
  ['Which plant uses the most energy?', {}, (r) => /uses the most energy/.test(r.text) && r.table.rows.length === 9],
  ['energy at abu dhabi', {}, (r) => /Eta Precision Works\*\* draws/.test(r.text)],
  ['which plant is best', {}, (r) => /Best plant/.test(r.text)],
  ['lowest oee plant in india', {}, (r) => /Lowest plant in India/.test(r.text)],
  ['how many machines in germany', {}, (r) => /5 machines\*\* in Germany/.test(r.text)],
  ['list plants in the US', {}, (r) => /1 plant\*\* in USA/.test(r.text)],
  // navigation
  ['Take me to the robotic arm in Jebel Ali', {}, (r) => r.navigate && r.navigate.type === 'machine'],
  ['open sharjah in 3d', {}, (r) => r.navigate && r.navigate.type === 'enter' && r.navigate.key === 'theta'],
  ['go to germany', {}, (r) => r.navigate && r.navigate.type === 'country' && r.navigate.key === 'germany'],
  ['go back to the globe', {}, (r) => r.navigate && r.navigate.type === 'globe'],
  // knowledge and small talk
  ['What is OEE?', {}, (r) => /Availability × Performance × Quality/.test(r.text)],
  ['what is tsr', {}, (r) => /Thermal Substitution Rate/.test(r.text)],
  ['how does this work', { level: 'plant' }, (r) => /Three\.js/.test(r.text)],
  ['where does the data come from', {}, (r) => /simulator/.test(r.text) && /5 days/.test(r.text)],
  ['are you an AI?', {}, (r) => /rule-based/.test(r.text)],
  ['What can you do?', {}, (r) => /You can ask about/.test(r.text)],
  ['hello', {}, (r) => /Hello/.test(r.text)],
  ['thanks', {}, (r) => /welcome/.test(r.text)],
  // out of scope
  ['whats the weather in dubai', {}, (r) => /only answer questions about this digital twin/.test(r.text)],
  ['who won the cricket match', {}, (r) => /only answer questions/.test(r.text)],
  ['tell me a joke', {}, (r) => /only answer questions/.test(r.text)],
  ['', {}, (r) => /You can ask about/.test(r.text)],
];

test(`assistant: ${ASSISTANT_CASES.length} questions get the right kind of answer`, async () => {
  const failures = [];
  for (const [q, ctx, check] of ASSISTANT_CASES) {
    const r = await ASK(q, ctx);
    let ok = false;
    try { ok = !!check(r); } catch (e) { ok = false; }
    if (!ok) failures.push(`"${q}" ${JSON.stringify(ctx)} → ${textOf(r).slice(0, 200)}`);
  }
  assert.deepEqual(failures, []);
});

test('sensors: every machine type comes with 5+ sensible sensors, matched and live', async () => {
  const { json: site } = await api('GET', '/api/sites/eta');
  for (const type of ['cnc', 'arm', 'mill', 'indmill']) {
    const { json: catalog } = await api('GET', `/api/sensors/catalog/${type}`);
    assert.ok(catalog.length >= 5, `${type} has ${catalog.length} sensors`);
    assert.equal(new Set(catalog.map((c) => c.sensorName)).size, catalog.length, `${type}: no duplicate sensors`);
  }
  const mill = site.machines.find((m) => m.type === 'mill');
  const { json: parts } = await api('GET', `/api/parts/list/mill/${mill.id}`);
  assert.ok(parts.length >= 5 && parts.every((p) => p.sensorId != null), 'every part of a milling machine has its sensor');
  const { json: readings } = await api('GET', `/api/parts/readings/${mill.id}`);
  assert.ok(readings.length >= 5, 'simulated readings without any setup');
});
