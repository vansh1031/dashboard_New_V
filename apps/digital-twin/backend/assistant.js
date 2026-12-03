// Twin Assistant: answers questions about the digital twin from its own data.
//
//   POST /api/assistant  { q: "how is the UAE plant doing?", ctx: { level, country, site } }
//   → { text, table?, chart?, actions?, chips?, tag? }
//
// Engine: rule-based language understanding, no AI model. A question is
// matched to an intent by key phrases (spelling-tolerant), names of
// countries / plants / machines / sensors are looked up from the database,
// and the answer is filled in from live readings, alerts, OEE and the 5-day
// history. Every number comes from the database, so nothing is invented;
// when data is missing the answer says so.
//
// `ctx` says what the user is looking at, so "what's wrong here?" works on
// every screen: inside a plant it means that plant.
const express = require('express');

// ------------------------------------------------------------------ text helpers
const STOP = new Set('a an the is are was were be of in on at to for me my our we you your i it its this that these those please can could would will do does did show tell give what whats which who how about with and or any some there here now currently right today'.split(' '));

function normalize(t) {
  return String(t || '').toLowerCase().replace(/[’']/g, '').replace(/[^a-z0-9.\-\s%]/g, ' ').replace(/\s+/g, ' ').trim();
}
const tokens = (t) => normalize(t).split(' ').filter(Boolean);

function lev(a, b) {
  if (a === b) return 0;
  const m = a.length, n = b.length;
  if (!m || !n) return m || n;
  let prev2 = null;
  let prev = Array.from({ length: n + 1 }, (_, j) => j);
  for (let i = 1; i <= m; i += 1) {
    const cur = [i];
    for (let j = 1; j <= n; j += 1) {
      cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
      // swapped neighbours ("detriot") count as one edit
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) cur[j] = Math.min(cur[j], prev2[j - 2] + 1);
    }
    prev2 = prev;
    prev = cur;
  }
  return prev[n];
}
function similar(a, b) {
  if (a === b) return true;
  if (/\d/.test(a) || /\d/.test(b)) return false; // numbers must match exactly
  // short words must match exactly ("last" is not "list", "best" is not "rest")
  if (a.length < 5 || b.length < 5) return false;
  if (b.startsWith(a) || a.startsWith(b)) return true;
  return lev(a, b) <= (Math.min(a.length, b.length) >= 7 ? 2 : 1);
}
function phraseAt(t, p) {
  for (let i = 0; i + p.length <= t.length; i += 1) {
    let ok = true;
    for (let k = 0; k < p.length; k += 1) if (!similar(t[i + k], p[k])) { ok = false; break; }
    if (ok) return i;
  }
  return -1;
}
const has = (text, phrase) => phraseAt(tokens(text), tokens(phrase)) >= 0;
const hasAny = (text, list) => list.some((p) => has(text, p));

function findAll(text, entities) {
  const t = tokens(text);
  const hits = [];
  for (const e of entities) {
    let best = null;
    for (const name of e.names) {
      const p = tokens(name);
      if (!p.length) continue;
      const pos = phraseAt(t, p);
      if (pos >= 0 && (!best || p.length > best.len)) best = { pos, len: p.length };
    }
    if (best) hits.push({ e, ...best });
  }
  hits.sort((a, b) => b.len - a.len);
  const used = new Set();
  const out = [];
  for (const h of hits) {
    const span = Array.from({ length: h.len }, (_, k) => h.pos + k);
    if (span.some((i) => used.has(i))) continue;
    span.forEach((i) => used.add(i));
    out.push(h);
  }
  return out.sort((a, b) => a.pos - b.pos).map((h) => h.e);
}

function timeWindowHours(text) {
  const t = normalize(text).replace(/\b[23]d\b/g, ' '); // "in 3d" is a view, not 3 days
  const m = t.match(/(\d+(?:\.\d+)?)\s*(hours?|hrs?|h|days?|d|weeks?|wks?|minutes?|mins?)\b/);
  if (m) {
    const n = parseFloat(m[1]);
    const u = m[2][0];
    if (u === 'h') return n;
    if (u === 'd') return n * 24;
    if (u === 'w') return n * 168;
    if (u === 'm') return n / 60;
  }
  if (/\blast night\b|\bovernight\b/.test(t)) return 12;
  if (/\byesterday\b/.test(t)) return 48;
  if (/\btoday\b|\bthis morning\b|\bso far\b/.test(t)) return 24;
  if (/\bweek\b/.test(t)) return 168;
  if (/\bmonth\b/.test(t)) return 720;
  if (/\b(an|last|past|the) hour\b/.test(t)) return 1;
  if (/\b(a|last|past) day\b/.test(t)) return 24;
  return null;
}

const pct = (v, d = 1) => (v == null ? '–' : `${Number(v).toFixed(d)}%`);
const round = (v, d = 2) => Math.round(v * 10 ** d) / 10 ** d;

function ago(sqlTime) {
  if (!sqlTime) return '';
  const t = new Date(String(sqlTime).replace(' ', 'T') + 'Z').getTime();
  const s = Math.max(0, (Date.now() - t) / 1000);
  if (s < 60) return 'just now';
  if (s < 3600) return `${Math.round(s / 60)} min ago`;
  if (s < 86400) return `${Math.round(s / 3600)} h ago`;
  return `${Math.round(s / 86400)} d ago`;
}
const sqlAgo = (hours) => new Date(Date.now() - hours * 3600000).toISOString().slice(0, 19).replace('T', ' ');

const SIM_TAG = 'Simulated data';

// ------------------------------------------------------------------ static knowledge
const COUNTRY_ALIASES = {
  india: ['india', 'indian', 'bharat'],
  germany: ['germany', 'german', 'deutschland'],
  usa: ['usa', 'united states', 'america', 'american', 'u.s.', 'u.s.a.', 'the us', 'in us', 'us plant', 'us plants'],
  uae: ['uae', 'u.a.e.', 'emirates', 'united arab emirates', 'emirati'],
};
const COUNTRY_KEY = { India: 'india', Germany: 'germany', USA: 'usa', UAE: 'uae' };
const COUNTRY_LABEL = { india: 'India', germany: 'Germany', usa: 'USA', uae: 'UAE' };

const SENSOR_KINDS = [
  { id: 'temperature', names: ['temperature', 'temp', 'heat', 'hot', 'thermal'], match: /temp/i },
  { id: 'vibration', names: ['vibration', 'vibrations', 'vib', 'shaking'], match: /vibration/i },
  { id: 'current', names: ['current', 'amps', 'ampere', 'motor current'], match: /current/i },
  { id: 'torque', names: ['torque'], match: /torque/i },
  { id: 'strain', names: ['strain', 'stress'], match: /strain/i },
  { id: 'pressure', names: ['pressure', 'coolant'], match: /pressure/i },
  { id: 'rpm', names: ['rpm', 'speed', 'rotation'], match: /rpm/i },
  { id: 'load', names: ['load'], match: /load/i },
  { id: 'force', names: ['force', 'clamping'], match: /force/i },
  { id: 'position', names: ['position', 'position error', 'accuracy'], match: /position/i },
];

const KPI_TEXT = {
  oee: '**OEE (Overall Equipment Effectiveness)** = Availability × Performance × Quality. It is the share of planned production time that is truly productive. 85% is considered world class; the twin flags plants under 75%.',
  availability: '**Availability** = run time ÷ planned production time. Stops and breakdowns lower it. In this twin, critical alerts pull it down the most.',
  performance: '**Performance** = actual speed ÷ ideal speed. Slow cycles and small stops lower it.',
  quality: '**Quality** = good parts ÷ total parts. Scrap and rework lower it.',
  sec: '**SEC (Specific Energy Consumption)** is the energy used per tonne produced, in kWh/t. Lower is better.',
  tsr: '**TSR (Thermal Substitution Rate)** is the share of conventional fuel replaced by alternative fuels. Higher is better.',
  rul: '**RUL (Remaining Useful Life)** is the estimated time before a part needs maintenance. The EDGE AI app forecasts it.',
};

const TECH_TEXT = {
  map: 'This is the **global view**: a 3D globe drawn with **globe.gl** (built on **Three.js / WebGL**) using the NASA Blue Marble texture. Pins are countries, dots are plants coloured by status; arcs are data links from the HQ in India.',
  region: 'This is the **country view**: an SVG map projected with **Mercator** from **Natural Earth** outlines (India drawn with its official boundary). Plant KPIs and the 5-day OEE chart (**Chart.js**) refresh every 10 seconds from the **Node.js** API.',
  plant: 'This is the **3D factory**: machines are **glTF models** (Draco-compressed) rendered with **Three.js**. Each part is tinted by its live sensor value: green normal, amber warning, red critical. Arrows show material flow.',
  data: 'Data comes from a built-in **simulator** in the **Node.js / Express** backend: every 3 seconds each sensor takes a step around its normal level, with occasional fault spikes. Values that cross a threshold raise alerts; OEE is recalculated every minute. Everything is stored in **SQLite** and kept for **5 days**, then deleted, so storage stays the same size.',
  assistant: 'I am a **rule-based assistant**: I match your question to a topic by key phrases (spelling mistakes are fine), look up plants, machines and sensors by name, and answer from the twin’s live data. There is no AI model, nothing leaves this device, and every number comes from the database.',
};

// Topics that are clearly not about the twin, even if a city name appears
const OFF_TOPIC = ['weather', 'temperature outside', 'rain', 'news', 'cricket', 'football', 'soccer', 'match score', 'stock price', 'stocks', 'share price',
  'joke', 'recipe', 'movie', 'song', 'music', 'flight', 'flights', 'hotel', 'restaurant', 'traffic', 'politics', 'election', 'translate', 'poem', 'holiday'];

const GENERAL_CHIPS = [
  'How is the UAE doing?',
  'Which machine is most at risk?',
  'Compare Dubai and Indore',
  'Any critical alerts?',
  'Which plant uses the most energy?',
  'What can you do?',
];

// ------------------------------------------------------------------ the engine
function createAssistant({ db, sites, estimateEnergyKw }) {
  const q = {
    plants: db.prepare('SELECT site_key AS key, name, city, country, status FROM plants WHERE site_key IS NOT NULL ORDER BY id'),
    nodes: db.prepare('SELECT id, type, name FROM nodes ORDER BY id'),
    partSensors: db.prepare(`
      SELECT p.part_key AS partKey, p.part_name AS partName, s.sensor_name AS sensor, s.unit,
             s.green_max AS green, s.yellow_max AS crit, s.sim_min AS min, s.sim_max AS max, r.value, r.updated_at AS at
      FROM parts p
      JOIN part_sensor_map m ON m.node_id = @id AND m.part_key = p.part_key
      JOIN sensor_catalog s ON s.id = m.sensor_id
      LEFT JOIN part_sensor_readings r ON r.node_id = @id AND r.part_key = p.part_key
      WHERE p.asset_type = @type ORDER BY p.rowid`),
    nodeSensor: db.prepare(`
      SELECT c.sensor_name AS sensor, c.unit, c.green_max AS green, c.yellow_max AS crit, c.sim_min AS min, c.sim_max AS max,
             r.value, r.updated_at AS at
      FROM sensor_readings r LEFT JOIN sensor_config c ON c.asset_type = @type WHERE r.node_id = @id`),
    history: db.prepare(`SELECT value, recorded_at AS t FROM sensor_history
      WHERE node_id = ? AND part_key IS ? AND recorded_at >= ? ORDER BY recorded_at`),
    alertsSince: db.prepare(`
      SELECT a.node_id AS nodeId, n.name AS machine, a.part_key AS partKey, a.severity, a.message, a.status,
             a.created_at AS createdAt, a.resolved_at AS resolvedAt
      FROM alerts a JOIN nodes n ON n.id = a.node_id
      WHERE a.status = 'active' OR a.created_at >= ?
      ORDER BY CASE a.severity WHEN 'critical' THEN 0 WHEN 'warning' THEN 1 ELSE 2 END, a.created_at DESC`),
    oeeToday: db.prepare(`SELECT o.availability, o.performance, o.quality, o.oee FROM plant_oee_daily o
      JOIN plants p ON p.id = o.plant_id WHERE p.site_key = ? ORDER BY o.date DESC LIMIT 1`),
    oeeDays: db.prepare(`SELECT o.date, o.oee FROM plant_oee_daily o JOIN plants p ON p.id = o.plant_id
      WHERE p.site_key = ? ORDER BY o.date DESC LIMIT 5`),
  };

  // Snapshot of everything the answers need (cheap: a few hundred rows)
  function snapshot() {
    const { sites: siteRows, nodesBySite, alertsBySite } = sites.collect();
    const plantInfo = new Map(q.plants.all().map((p) => [p.key, p]));
    const plants = siteRows.map((s) => {
      const sum = sites.summarise(s, nodesBySite.get(s.siteKey), alertsBySite.get(s.siteKey));
      const info = plantInfo.get(s.siteKey) || {};
      return {
        key: s.siteKey, name: s.name, city: info.city || s.city, country: s.country,
        countryKey: COUNTRY_KEY[s.country] || String(s.country || '').toLowerCase(),
        status: s.status, summary: sum, alerts: alertsBySite.get(s.siteKey),
      };
    });
    const machines = [];
    for (const p of plants) {
      for (const m of p.summary.machines) machines.push({ ...m, site: p.key, siteName: p.name, country: p.countryKey });
    }
    return { plants, machines };
  }

  function sensorsOf(machine) {
    const parts = q.partSensors.all({ id: machine.id, type: machine.type }).map((s) => ({ ...s, part: s.partName }));
    if (parts.length) return parts;
    const n = q.nodeSensor.get({ id: machine.id, type: machine.type });
    return n ? [{ ...n, sensor: n.sensor || 'Sensor value', unit: n.unit || '', green: n.green ?? 70, crit: n.crit ?? 90, min: n.min ?? 0, max: n.max ?? 120, part: null, partKey: null }] : [];
  }
  const sensorState = (s) => (s.value == null ? 'no data' : s.value >= s.crit ? 'critical' : s.value >= s.green ? 'warning' : 'normal');
  const stateMark = (st) => (st === 'critical' ? '[[crit:critical]]' : st === 'warning' ? '[[warn:warning]]' : st === 'normal' ? '[[ok:normal]]' : st);
  // 0 = at the bottom of its range, 1 = at the critical threshold
  const risk = (s) => (s.value == null ? 0 : (s.value - s.min) / Math.max(s.crit - s.min, 1e-6));

  // ------------------------------------------------------------ entity tables
  function entityTables(snap) {
    const countries = Object.entries(COUNTRY_ALIASES)
      .filter(([k]) => snap.plants.some((p) => p.countryKey === k))
      .map(([id, names]) => ({ id, names }));
    const codes = {};
    for (const m of snap.machines) {
      const code = m.name.split(' ')[0];
      if (/^[A-Z]{3}$/.test(code)) codes[m.site] = code;
    }
    const plants = snap.plants.map((p) => {
      const names = [p.key, p.name, p.name.split(' ')[0]];
      String(p.city || '').split(/[()]/).map((x) => x.trim()).filter(Boolean).forEach((c) => names.push(c));
      if (codes[p.key]) names.push(codes[p.key]);
      if (p.key === 'alpha') names.push('hq', 'headquarters', 'head office', 'showroom');
      return { id: p.key, names };
    });
    const machines = snap.machines.map((m) => {
      const n = m.name.toLowerCase();
      return { id: m.id, names: [n, n.replace(/-/g, ' '), n.replace(/-0?(\d+)$/, ' $1')] };
    });
    // short names without the site code ("cnc-01") → several machines
    const shortMap = new Map();
    for (const m of snap.machines) {
      const parts = m.name.split(' ');
      const short = (/^[A-Z]{3}$/.test(parts[0]) ? parts.slice(1) : parts).join(' ').toLowerCase();
      if (!shortMap.has(short)) shortMap.set(short, []);
      shortMap.get(short).push(m.id);
    }
    const shorts = [...shortMap.entries()].map(([short, ids]) => ({
      id: short, ids, names: [short, short.replace(/-/g, ' '), short.replace(/-0?(\d+)$/, ' $1')],
    }));
    return { countries, plants, machines, shorts };
  }

  // ------------------------------------------------------------ intents
  const INTENTS = [
    { id: 'help', phrases: ['help', 'what can you do', 'what can i ask', 'what do you know', 'options', 'commands', 'examples'] },
    { id: 'greet', phrases: ['hi', 'hello', 'hey', 'good morning', 'good afternoon', 'good evening', 'thanks', 'thank you', 'great', 'cool'] },
    { id: 'tech', phrases: ['technology', 'tech stack', 'built with', 'how does this work', 'how does it work', 'how it works', 'three.js', 'threejs', 'globe.gl', 'algorithm', 'where does the data come from', 'data source', 'simulated', 'simulation', 'simulator', 'what is this', 'what am i looking at', 'who are you', 'are you ai', 'are you an ai', 'are you a bot', 'are you a robot', 'chatgpt', 'llm', 'language model', 'how do you work', 'real data', 'is this real'] },
    { id: 'define', phrases: ['what is oee', 'what does oee mean', 'define', 'meaning of', 'definition', 'what is availability', 'what is performance', 'what is quality', 'what is sec', 'what is tsr', 'what is rul', 'explain oee'] },
    { id: 'risk', phrases: ['at risk', 'most at risk', 'closest to failing', 'closest to failure', 'about to fail', 'worst machine', 'failing', 'failure', 'problem machine', 'needs attention', 'need attention', 'riskiest', 'unhealthy machine', 'whats wrong', 'what is wrong', 'any problems', 'problems', 'issue', 'maintenance next'] },
    { id: 'alerts', phrases: ['alert', 'alerts', 'alarm', 'alarms', 'warnings', 'critical', 'incident', 'incidents', 'what happened', 'events', 'faults'] },
    { id: 'compare', phrases: ['compare', 'comparison', 'versus', 'vs', 'difference between', 'better than', 'side by side', 'against'] },
    { id: 'trend', phrases: ['trend', 'history', 'over time', 'chart', 'graph', 'plot', 'last', 'past', 'readings', 'reading', 'value of', 'temperature', 'vibration', 'current', 'torque', 'pressure', 'strain', 'rpm', 'sensor'] },
    { id: 'why', phrases: ['why', 'reason', 'cause', 'root cause', 'dropped', 'drop', 'low oee', 'losses', 'loss', 'losing', 'below target'] },
    { id: 'energy', phrases: ['energy', 'power', 'consumption', 'consumes', 'kwh', 'kw', 'electricity', 'uses the most'] },
    { id: 'best', weight: 3, phrases: ['best', 'top', 'highest', 'leading', 'most efficient', 'best performing', 'strongest'] },
    { id: 'worst', weight: 3, phrases: ['worst', 'lowest', 'weakest', 'worst performing', 'poorest', 'bottom'] },
    { id: 'status', phrases: ['how is', 'how are', 'status', 'doing', 'overview', 'summary', 'performance', 'state of', 'report', 'kpi', 'kpis', 'oee', 'running', 'health'] },
    { id: 'navigate', phrases: ['take me', 'go to', 'open', 'navigate', 'fly to', 'enter', 'bring up', 'jump to', 'switch to', 'go back', 'back to globe', 'back to the globe'] },
    { id: 'count', phrases: ['how many', 'number of', 'count', 'total'] },
    { id: 'list', phrases: ['list', 'which plants', 'which machines', 'all plants', 'all machines', 'what plants', 'what machines', 'where are', 'names of', 'plants do we have', 'machines are there'] },
  ];

  function scoreIntents(text) {
    const t = tokens(text);
    const scores = {};
    for (const it of INTENTS) {
      let s = 0;
      for (const ph of it.phrases) if (phraseAt(t, tokens(ph)) >= 0) s += tokens(ph).length;
      if (s) scores[it.id] = s * (it.weight || 1);
    }
    return scores;
  }

  // ------------------------------------------------------------ answer builders
  const siteAction = (p) => ({ label: `Open ${p.name}`, action: { type: 'site', key: p.key } });
  const enterAction = (p) => ({ label: `Enter ${p.name.split(' ')[0]} in 3D`, action: { type: 'enter', key: p.key } });
  const machineAction = (m) => ({ label: `Show ${m.name} in 3D`, action: { type: 'machine', site: m.site, nodeId: m.id } });
  const countryAction = (k) => ({ label: `Open ${COUNTRY_LABEL[k] || k}`, action: { type: 'country', key: k } });

  function plantStatus(p) {
    const s = p.summary;
    const today = q.oeeToday.get(p.key);
    const days = q.oeeDays.all(p.key);
    const avg = days.length ? days.reduce((a, d) => a + d.oee, 0) / days.length : null;
    const top = p.alerts.slice(0, 2).map((a) => `• ${a.severity === 'critical' ? '[[crit:Critical]]' : '[[warn:Warning]]'}: ${a.message}`);
    const oeeMark = s.oee == null ? '–' : s.oee >= 85 ? `[[ok:${pct(s.oee)}]]` : s.oee >= 75 ? `[[warn:${pct(s.oee)}]]` : `[[crit:${pct(s.oee)}]]`;
    const lines = [
      `**${p.name}** (${p.city}, ${p.country}) is ${p.status === 'maintenance' ? '[[warn:in maintenance]]' : 'operational'}.`,
      `OEE today: **${oeeMark}**${avg != null ? `, 5-day average ${pct(avg)}` : ''}.`,
      today ? `Availability ${pct(today.availability * 100)} · Performance ${pct(today.performance * 100)} · Quality ${pct(today.quality * 100)}.` : '',
      `Machines: ${s.assets.total} (${s.assets.running} normal, ${s.assets.warning} warning, ${s.assets.critical} critical).`,
      s.alerts.total ? `Active alerts: **${s.alerts.total}**${top.length ? '\n' + top.join('\n') : ''}` : 'No active alerts.',
    ].filter(Boolean);
    return {
      text: lines.join('\n'),
      chart: days.length > 1 ? { label: 'OEE, last 5 days (%)', points: days.slice().reverse().map((d) => ({ v: d.oee })), from: days[days.length - 1].date, to: 'today', warn: 85 } : null,
      actions: [siteAction(p), enterAction(p)],
      chips: [`Why is OEE low at ${p.name.split(' ')[0]}?`, `Alerts at ${p.name.split(' ')[0]}`, `Which machine at ${p.name.split(' ')[0]} is most at risk?`],
      tag: SIM_TAG,
    };
  }

  function countryStatus(snap, key) {
    const list = snap.plants.filter((p) => p.countryKey === key);
    const withOee = list.filter((p) => p.summary.oee != null);
    const avg = withOee.length ? withOee.reduce((a, p) => a + p.summary.oee, 0) / withOee.length : null;
    const alerts = list.reduce((a, p) => a + p.summary.alerts.total, 0);
    const crit = list.reduce((a, p) => a + p.summary.alerts.critical, 0);
    const sorted = withOee.slice().sort((a, b) => b.summary.oee - a.summary.oee);
    return {
      text: [
        `**${COUNTRY_LABEL[key]}** has ${list.length} plant${list.length === 1 ? '' : 's'} with ${list.reduce((a, p) => a + p.summary.assets.total, 0)} machines.`,
        `Average OEE today: **${pct(avg)}**. Active alerts: ${alerts}${crit ? ` ([[crit:${crit} critical]])` : ''}.`,
        sorted.length > 1 ? `Best: ${sorted[0].name} (${pct(sorted[0].summary.oee)}). Lowest: ${sorted[sorted.length - 1].name} (${pct(sorted[sorted.length - 1].summary.oee)}).` : '',
      ].filter(Boolean).join('\n'),
      table: { head: ['Plant', 'City', 'OEE', 'Alerts'], rows: list.map((p) => [p.name, p.city, pct(p.summary.oee), p.summary.alerts.total]) },
      actions: [countryAction(key), ...sorted.slice(0, 1).map(siteAction)],
      chips: list.slice(0, 3).map((p) => `How is ${p.name.split(' ')[0]} doing?`),
      tag: SIM_TAG,
    };
  }

  function networkStatus(snap) {
    const withOee = snap.plants.filter((p) => p.summary.oee != null);
    const avg = withOee.reduce((a, p) => a + p.summary.oee, 0) / Math.max(withOee.length, 1);
    const crit = snap.plants.reduce((a, p) => a + p.summary.alerts.critical, 0);
    const warn = snap.plants.reduce((a, p) => a + p.summary.alerts.warning, 0);
    const rows = Object.keys(COUNTRY_LABEL).filter((k) => snap.plants.some((p) => p.countryKey === k)).map((k) => {
      const l = snap.plants.filter((p) => p.countryKey === k && p.summary.oee != null);
      return [COUNTRY_LABEL[k], l.length, pct(l.reduce((a, p) => a + p.summary.oee, 0) / Math.max(l.length, 1)), snap.plants.filter((p) => p.countryKey === k).reduce((a, p) => a + p.summary.alerts.total, 0)];
    });
    return {
      text: `The network has **${snap.plants.length} plants** in ${rows.length} countries and **${snap.machines.length} machines**.\nAverage OEE today: **${pct(avg)}**. Active alerts: ${crit ? `[[crit:${crit} critical]], ` : ''}${warn} warning.`,
      table: { head: ['Country', 'Plants', 'Avg OEE', 'Alerts'], rows },
      chips: ['Which plant is best?', 'Which machine is most at risk?', 'Any critical alerts?'],
      tag: SIM_TAG,
    };
  }

  function machineStatus(m) {
    const sensors = sensorsOf(m);
    const rows = sensors.map((s) => [s.part ? `${s.part}` : 'Machine', s.sensor, s.value == null ? '–' : `${round(s.value)} ${s.unit}`.trim(), stateMark(sensorState(s))]);
    const bad = sensors.filter((s) => sensorState(s) !== 'normal' && s.value != null);
    return {
      text: `**${m.name}** at ${m.siteName} is ${m.status === 'critical' ? '[[crit:critical]]' : m.status === 'warning' ? '[[warn:in warning]]' : '[[ok:running normally]]'}.`
        + (bad.length ? `\n${bad.length} of ${sensors.length} sensors are outside the normal range.` : sensors.length ? `\nAll ${sensors.length} sensors are in the normal range.` : '\nIt has no sensors matched yet.'),
      table: rows.length ? { head: ['Part', 'Sensor', 'Now', 'State'], rows: rows.slice(0, 14) } : null,
      actions: [machineAction(m)],
      chips: [`${m.name} temperature last 2 days`, `Alerts on ${m.name}`],
      tag: SIM_TAG,
    };
  }

  function riskRanking(snap, scope, label) {
    const list = snap.machines.filter(scope);
    const scored = list.map((m) => {
      const sensors = sensorsOf(m);
      let worst = null;
      for (const s of sensors) if (!worst || risk(s) > risk(worst)) worst = s;
      const alertBoost = m.status === 'critical' ? 0.3 : m.status === 'warning' ? 0.1 : 0;
      return { m, worst, score: (worst ? risk(worst) : 0) + alertBoost };
    }).sort((a, b) => b.score - a.score);
    if (!scored.length) return { text: `There are no machines ${label}.` };
    const top = scored[0];
    const pctOf = (x) => `${Math.round(Math.min(x, 1.5) * 100)}%`;
    return {
      text: `Most at risk ${label}: **${top.m.name}** (${top.m.siteName})`
        + (top.worst ? `: ${top.worst.sensor}${top.worst.part ? ` (${top.worst.part})` : ''} is at **${round(top.worst.value)} ${top.worst.unit}**, ${pctOf(risk(top.worst))} of the way to its critical limit (${top.worst.crit} ${top.worst.unit}).` : '.')
        + '\nRanking uses each machine’s sensor closest to its critical limit, plus active alerts.',
      table: { head: ['Machine', 'Plant', 'Worst sensor', 'To limit'], rows: scored.slice(0, 5).map((x) => [x.m.name, x.m.siteName.split(' ')[0], x.worst ? x.worst.sensor : '–', pctOf(x.score)]) },
      actions: [machineAction(top.m)],
      chips: [`${top.m.name} status`, `${top.m.name} ${top.worst && /temp/i.test(top.worst.sensor) ? 'temperature' : 'trend'} last 24 hours`],
      tag: SIM_TAG,
    };
  }

  function alertList(snap, { siteKeys, machineIds, severity, hours }) {
    const since = sqlAgo(hours || 24);
    const siteOf = new Map(snap.machines.map((m) => [m.id, m]));
    let rows = q.alertsSince.all(since).filter((a) => siteOf.has(a.nodeId));
    if (!hours) rows = rows.filter((a) => a.status === 'active');
    if (siteKeys) rows = rows.filter((a) => siteKeys.includes(siteOf.get(a.nodeId).site));
    if (machineIds) rows = rows.filter((a) => machineIds.includes(a.nodeId));
    if (severity) rows = rows.filter((a) => a.severity === severity);
    const scope = machineIds ? `on ${siteOf.get(machineIds[0]).name}` : siteKeys && siteKeys.length === 1 ? `at ${snap.plants.find((p) => p.key === siteKeys[0]).name}` : siteKeys ? 'in that country' : 'across all plants';
    const when = hours ? ` in the last ${hours >= 48 ? `${Math.round(hours / 24)} days` : `${Math.round(hours)} hours`}` : '';
    if (!rows.length) {
      return { text: `No ${severity || ''}${severity ? ' ' : ''}alerts ${scope}${when}. [[ok:All clear.]]`.replace(/\s+/g, ' '), tag: SIM_TAG, chips: ['Which machine is most at risk?'] };
    }
    const crit = rows.filter((a) => a.severity === 'critical').length;
    const first = siteOf.get(rows[0].nodeId);
    return {
      text: `${rows.length} ${hours ? '' : 'active '}${severity || ''} alert${rows.length === 1 ? '' : 's'} ${scope}${when}${crit && !severity ? `, [[crit:${crit} critical]]` : ''}.`.replace(/\s+/g, ' '),
      table: {
        head: ['Machine', 'Issue', 'Level', 'When'],
        rows: rows.slice(0, 7).map((a) => [a.machine, a.message.split(' on ')[0].replace(/ is (elevated|critical).*/, ''),
          a.severity === 'critical' ? '[[crit:critical]]' : '[[warn:warning]]', `${ago(a.createdAt)}${a.status === 'resolved' ? ' (cleared)' : ''}`]),
      },
      actions: [machineAction(first)],
      chips: ['Which machine is most at risk?', `${first.name} status`],
      tag: SIM_TAG,
    };
  }

  function trendAnswer(m, kind, hoursAsked) {
    const sensors = sensorsOf(m);
    if (!sensors.length) return { text: `${m.name} has no sensors matched yet, so there is no history.` };
    let pick = kind ? sensors.filter((s) => kind.match.test(s.sensor)) : sensors;
    let note = '';
    if (kind && !pick.length) {
      note = `${m.name} has no ${kind.id} sensor; showing its sensor closest to the limit instead.\n`;
      pick = sensors;
    }
    const s = pick.slice().sort((a, b) => risk(b) - risk(a))[0];
    let hours = hoursAsked || 24;
    if (hours > 120) { note += `I keep 5 days of data, so here are the last 5 days.\n`; hours = 120; }
    const rows = q.history.all(m.id, s.partKey ?? null, sqlAgo(hours));
    if (rows.length < 2) return { text: `${note}There is not enough history yet for ${s.sensor} on ${m.name}.` };
    const vals = rows.map((r) => r.value);
    const min = Math.min(...vals), max = Math.max(...vals), avg = vals.reduce((a, v) => a + v, 0) / vals.length;
    const step = Math.ceil(rows.length / 80);
    const points = rows.filter((_, i) => i % step === 0 || i === rows.length - 1).map((r) => ({ v: r.value }));
    const over = vals.filter((v) => v >= s.green).length;
    const span = hours >= 48 ? `${round(hours / 24, 1)} days` : `${round(hours, 1)} hours`;
    return {
      text: `${note}**${s.sensor}**${s.part ? ` (${s.part})` : ''} on **${m.name}**, last ${span}:\n`
        + `Now ${s.value == null ? '–' : `**${round(s.value)} ${s.unit}**`} (${stateMark(sensorState(s))}) · min ${round(min)} · avg ${round(avg)} · max ${round(max)} ${s.unit}.\n`
        + `Warning at ${s.green} ${s.unit}, critical at ${s.crit} ${s.unit}. ${over ? `It was above the warning level in ${Math.round((over / vals.length) * 100)}% of samples.` : '[[ok:It stayed in the normal range.]]'}`,
      chart: { label: `${s.sensor} (${s.unit})`, points, warn: s.green, crit: s.crit, from: `${span} ago`, to: 'now' },
      actions: [machineAction(m)],
      chips: pick.length > 1 ? sensors.filter((x) => x !== s).slice(0, 2).map((x) => `${m.name} ${x.sensor.toLowerCase()} last ${Math.round(hours)} hours`) : [`${m.name} status`],
      tag: SIM_TAG,
    };
  }

  function whyLow(p) {
    const t = q.oeeToday.get(p.key);
    if (!t) return { text: `There is no OEE data for ${p.name} yet.` };
    const gaps = [
      { k: 'Availability', v: t.availability, target: 0.9, hint: 'stops caused by critical alerts' },
      { k: 'Performance', v: t.performance, target: 0.95, hint: 'slow cycles while machines run in warning' },
      { k: 'Quality', v: t.quality, target: 0.99, hint: 'scrap from machines in critical state' },
    ].map((g) => ({ ...g, gap: g.target - g.v })).sort((a, b) => b.gap - a.gap);
    const main = gaps[0];
    const culprits = p.alerts.slice(0, 3);
    return {
      text: `OEE at **${p.name}** is **${pct(t.oee)}** today${t.oee >= 85 ? ' — that is above the 85% target, so nothing is badly wrong' : ''}.\n`
        + `Biggest loss: **${main.k}** at ${pct(main.v * 100)} (target ${pct(main.target * 100, 0)}), mainly from ${main.hint}.`
        + (culprits.length ? `\nMachines behind it:\n${culprits.map((a) => `• ${a.nodeName}: ${a.message.split(' on ')[0]} (${a.severity})`).join('\n')}` : '\nThere are no active alerts, so the loss is normal variation.'),
      table: { head: ['Factor', 'Today', 'Target'], rows: gaps.map((g) => [g.k, pct(g.v * 100), pct(g.target * 100, 0)]) },
      actions: [enterAction(p)],
      chips: [`Alerts at ${p.name.split(' ')[0]}`, 'What is OEE?'],
      tag: SIM_TAG,
    };
  }

  function energyAnswer(snap, siteKeys) {
    const nodeRows = q.nodes.all();
    const byId = new Map(nodeRows.map((n) => [n.id, n]));
    if (siteKeys && siteKeys.length === 1) {
      const p = snap.plants.find((x) => x.key === siteKeys[0]);
      const list = snap.machines.filter((m) => m.site === p.key).map((m) => ({ m, kw: estimateEnergyKw(byId.get(m.id)) })).sort((a, b) => b.kw - a.kw);
      const total = list.reduce((a, x) => a + x.kw, 0);
      return {
        text: `**${p.name}** draws about **${round(total, 1)} kW** right now. The biggest user is **${list[0].m.name}** (${round(list[0].kw, 1)} kW).`,
        table: { head: ['Machine', 'kW'], rows: list.map((x) => [x.m.name, round(x.kw, 1)]) },
        actions: [machineAction(list[0].m)],
        tag: `${SIM_TAG} · estimated from motor current`,
      };
    }
    const list = snap.plants.filter((p) => !siteKeys || siteKeys.includes(p.key)).map((p) => ({
      p, kw: snap.machines.filter((m) => m.site === p.key).reduce((a, m) => a + estimateEnergyKw(byId.get(m.id)), 0),
    })).sort((a, b) => b.kw - a.kw);
    return {
      text: `**${list[0].p.name}** uses the most energy right now: about **${round(list[0].kw, 1)} kW** across ${list[0].p.summary.assets.total} machines.`,
      table: { head: ['Plant', 'Country', 'kW'], rows: list.map((x) => [x.p.name, x.p.country, round(x.kw, 1)]) },
      actions: [siteAction(list[0].p)],
      chips: [`Energy at ${list[0].p.name.split(' ')[0]}`],
      tag: `${SIM_TAG} · estimated from motor current`,
    };
  }

  function compareAnswer(snap, a, b) {
    const row = (p) => {
      const t = q.oeeToday.get(p.key) || {};
      const days = q.oeeDays.all(p.key);
      const avg = days.length ? days.reduce((x, d) => x + d.oee, 0) / days.length : null;
      return { p, oee: p.summary.oee, avg, a: t.availability, pf: t.performance, qu: t.quality, m: p.summary.assets.total, al: p.summary.alerts.total };
    };
    const A = row(a), B = row(b);
    const better = (A.oee ?? 0) >= (B.oee ?? 0) ? A : B;
    const diff = Math.abs((A.oee ?? 0) - (B.oee ?? 0));
    return {
      text: `**${better.p.name}** is ahead today by **${round(diff, 1)} points** of OEE.`,
      table: {
        head: ['', a.name.split(' ')[0], b.name.split(' ')[0]],
        rows: [
          ['OEE today', pct(A.oee), pct(B.oee)],
          ['OEE 5-day avg', pct(A.avg), pct(B.avg)],
          ['Availability', pct(A.a * 100), pct(B.a * 100)],
          ['Performance', pct(A.pf * 100), pct(B.pf * 100)],
          ['Quality', pct(A.qu * 100), pct(B.qu * 100)],
          ['Machines', A.m, B.m],
          ['Active alerts', A.al, B.al],
        ],
      },
      actions: [siteAction(a), siteAction(b)],
      tag: SIM_TAG,
    };
  }

  function compareCountries(snap, ka, kb) {
    const agg = (k) => {
      const l = snap.plants.filter((p) => p.countryKey === k);
      const w = l.filter((p) => p.summary.oee != null);
      return { plants: l.length, machines: l.reduce((a, p) => a + p.summary.assets.total, 0), oee: w.reduce((a, p) => a + p.summary.oee, 0) / Math.max(w.length, 1), alerts: l.reduce((a, p) => a + p.summary.alerts.total, 0) };
    };
    const A = agg(ka), B = agg(kb);
    const lead = A.oee >= B.oee ? ka : kb;
    return {
      text: `**${COUNTRY_LABEL[lead]}** has the higher average OEE today (${pct(Math.max(A.oee, B.oee))} vs ${pct(Math.min(A.oee, B.oee))}).`,
      table: { head: ['', COUNTRY_LABEL[ka], COUNTRY_LABEL[kb]], rows: [['Plants', A.plants, B.plants], ['Machines', A.machines, B.machines], ['Avg OEE', pct(A.oee), pct(B.oee)], ['Active alerts', A.alerts, B.alerts]] },
      actions: [countryAction(ka), countryAction(kb)],
      tag: SIM_TAG,
    };
  }

  function rankPlants(snap, best, countryKey) {
    const list = snap.plants.filter((p) => p.summary.oee != null && (!countryKey || p.countryKey === countryKey))
      .sort((a, b) => (best ? b.summary.oee - a.summary.oee : a.summary.oee - b.summary.oee));
    const top = list[0];
    return {
      text: `${best ? 'Best' : 'Lowest'} plant${countryKey ? ` in ${COUNTRY_LABEL[countryKey]}` : ''} by OEE today: **${top.name}** (${top.city}) at **${pct(top.summary.oee)}**.`,
      table: { head: ['#', 'Plant', 'Country', 'OEE'], rows: list.slice(0, 9).map((p, i) => [i + 1, p.name, p.country, pct(p.summary.oee)]) },
      actions: [siteAction(top)],
      chips: best ? ['Which plant is lowest?'] : [`Why is OEE low at ${top.name.split(' ')[0]}?`],
      tag: SIM_TAG,
    };
  }

  function help(ctx) {
    return {
      text: 'I answer questions about this digital twin from its live data. You can ask about:\n'
        + '• **Plants and countries**: “How is the UAE doing?”, “Compare Dubai and Indore”\n'
        + '• **Machines**: “Which machine is most at risk?”, “DXB CNC-01 status”\n'
        + '• **Sensor history** (up to 5 days): “DXB CNC-01 temperature last 2 days”\n'
        + '• **Alerts**: “Any critical alerts?”, “What happened last night?”\n'
        + '• **OEE and energy**: “Why is OEE low at Stuttgart?”, “Which plant uses the most energy?”\n'
        + '• **Navigation**: “Take me to the robotic arm in Jebel Ali”\n'
        + '• **How it works**: “What technology is this?”, “What is OEE?”'
        + (ctx && ctx.level === 'plant' ? '\nInside a plant you can just say “what’s wrong here?”' : ''),
      chips: GENERAL_CHIPS,
    };
  }

  // ------------------------------------------------------------ main entry
  function answer(text, ctx = {}) {
    const raw = String(text || '').slice(0, 300);
    if (!raw.trim()) return help(ctx);
    if (hasAny(raw, OFF_TOPIC) && !hasAny(raw, ['machine', 'sensor', 'oee', 'alert', 'plant temperature', 'spindle'])) {
      return { text: 'I can only answer questions about this digital twin: its plants, machines, sensors, alerts, OEE and energy, and how it works. Try one of these:', chips: GENERAL_CHIPS };
    }
    const snap = snapshot();
    const E = entityTables(snap);
    const plantByKey = new Map(snap.plants.map((p) => [p.key, p]));
    const machineById = new Map(snap.machines.map((m) => [m.id, m]));

    let countries = findAll(raw, E.countries).map((e) => e.id);
    let plantKeys = findAll(raw, E.plants).map((e) => e.id);
    let machineIds = findAll(raw, E.machines).map((e) => e.id);
    const kind = findAll(raw, SENSOR_KINDS)[0] || null;

    // machine named without its plant code ("cnc-01"): narrow down by plant, screen, or ask
    if (!machineIds.length) {
      const shorts = findAll(raw, E.shorts);
      if (shorts.length) {
        const scopeSite = plantKeys[0] || (ctx.site && plantByKey.has(ctx.site) ? ctx.site : null);
        const cands = shorts[0].ids.map((id) => machineById.get(id)).filter((m) => !scopeSite || m.site === scopeSite);
        if (cands.length === 1) machineIds = [cands[0].id];
        else if (!cands.length && scopeSite) {
          const elsewhere = shorts[0].ids.map((id) => machineById.get(id));
          return {
            text: `There is no ${shorts[0].id.toUpperCase()} at ${plantByKey.get(scopeSite).name}. Machines with that name are at: ${elsewhere.map((m) => m.siteName.split(' ')[0]).join(', ')}.`,
            chips: elsewhere.slice(0, 6).map((m) => `${m.name} status`),
          };
        }
        else if (cands.length > 1 && !hasAny(raw, ['all', 'every', 'each'])) {
          return {
            text: `There are ${cands.length} machines called “${shorts[0].id.toUpperCase()}”. Which one did you mean?`,
            chips: cands.slice(0, 8).map((m) => raw.replace(new RegExp(shorts[0].id.replace(/[-\s]/g, '[-\\s]?'), 'i'), m.name)),
          };
        }
      }
    }
    // machine type with a plant ("the robotic arm in Jebel Ali")
    if (!machineIds.length && plantKeys.length === 1) {
      const types = [['arm', ['robotic arm', 'robot', 'arm']], ['cnc', ['cnc']], ['indmill', ['industrial milling', 'ind mill', 'industrial mill']], ['mill', ['milling machine', 'mill', 'milling']]];
      for (const [type, names] of types) {
        if (hasAny(raw, names)) {
          const ms = snap.machines.filter((m) => m.site === plantKeys[0] && m.type === type);
          if (ms.length) { machineIds = [ms[0].id]; break; }
        }
      }
    }
    const machines = machineIds.map((id) => machineById.get(id));
    const scores = scoreIntents(raw);
    const top = (ids) => ids.filter((i) => scores[i]).sort((a, b) => scores[b] - scores[a])[0];

    // a sensor word alone is not a trend question unless a machine is involved
    if (!machines.length && scores.trend && !hasAny(raw, ['trend', 'history', 'over time', 'chart', 'graph', 'plot', 'last', 'past', 'readings'])) delete scores.trend;

    // context: "here" / nothing named → what is on screen
    const here = hasAny(raw, ['here', 'this plant', 'this factory', 'this site', 'this country', 'current plant']) || (!countries.length && !plantKeys.length && !machines.length);
    const ctxSite = ctx.site && plantByKey.has(ctx.site) ? ctx.site : null;
    const ctxCountry = ctx.country && COUNTRY_LABEL[ctx.country] ? ctx.country : null;

    // ---- small talk and knowledge
    if (scores.greet && Object.keys(scores).length === 1 && tokens(raw).length <= 4) {
      return { text: /thank/.test(normalize(raw)) ? 'You’re welcome! Anything else?' : 'Hello! Ask me about plants, machines, alerts or OEE.', chips: GENERAL_CHIPS };
    }
    if (scores.help && !machines.length && !plantKeys.length) return help(ctx);
    if (scores.define || (hasAny(raw, ['what is', 'what does', 'meaning', 'mean', 'define', 'explain']) && /\b(oee|availability|performance|quality|sec|tsr|rul)\b/.test(normalize(raw)) && !plantKeys.length && !machines.length)) {
      const k = (normalize(raw).match(/\b(oee|availability|performance|quality|sec|tsr|rul)\b/) || [])[1] || 'oee';
      return { text: KPI_TEXT[k], chips: ['What is availability?', 'Why is OEE low at Stuttgart?', 'Which plant is best?'] };
    }
    if (scores.tech && !scores.navigate && !scores.status && !machines.length && !plantKeys.length) {
      const n = normalize(raw);
      const parts = [];
      if (/data|simulat|real|source/.test(n)) parts.push(TECH_TEXT.data);
      if (/you|assistant|ai\b|chat/.test(n)) parts.push(TECH_TEXT.assistant);
      if (!parts.length || /this|looking|technology|stack|built|work|algorithm|three|globe/.test(n)) parts.unshift(TECH_TEXT[ctx.level] || TECH_TEXT.map);
      return { text: [...new Set(parts)].join('\n\n'), chips: ['Where does the data come from?', 'How do you work?', 'What is OEE?'] };
    }

    // ---- navigation
    if (scores.navigate && !scores.compare && !scores.alerts && !kind && !timeWindowHours(raw)) {
      if (machines.length) return { text: `Opening **${machines[0].name}** in the ${machines[0].siteName} 3D factory.`, actions: [machineAction(machines[0])], navigate: { type: 'machine', site: machines[0].site, nodeId: machines[0].id } };
      if (plantKeys.length) {
        const p = plantByKey.get(plantKeys[0]);
        const in3d = hasAny(raw, ['3d', 'inside', 'enter', 'factory floor', 'showroom']);
        return { text: `Opening **${p.name}**${in3d ? ' in 3D' : ''}.`, actions: [in3d ? enterAction(p) : siteAction(p)], navigate: in3d ? { type: 'enter', key: p.key } : { type: 'site', key: p.key } };
      }
      if (countries.length) return { text: `Opening **${COUNTRY_LABEL[countries[0]]}**.`, actions: [countryAction(countries[0])], navigate: { type: 'country', key: countries[0] } };
      if (hasAny(raw, ['globe', 'global', 'world', 'home', 'go back', 'start'])) return { text: 'Back to the globe.', navigate: { type: 'globe' } };
    }

    // ---- compare
    if (scores.compare || (hasAny(raw, ['and', 'vs']) && plantKeys.length === 2 && !machines.length)) {
      if (plantKeys.length >= 2) return compareAnswer(snap, plantByKey.get(plantKeys[0]), plantByKey.get(plantKeys[1]));
      if (countries.length >= 2) return compareCountries(snap, countries[0], countries[1]);
      if (plantKeys.length === 1 && ctxSite && ctxSite !== plantKeys[0]) return compareAnswer(snap, plantByKey.get(ctxSite), plantByKey.get(plantKeys[0]));
      if (scores.compare) return { text: 'Which two plants or countries should I compare?', chips: ['Compare Dubai and Indore', 'Compare Pune and Detroit', 'Compare India and UAE'] };
    }

    // scope for the remaining questions
    const scopeSites = plantKeys.length ? plantKeys
      : countries.length ? snap.plants.filter((p) => countries.includes(p.countryKey)).map((p) => p.key)
        : here && ctxSite ? [ctxSite]
          : here && ctxCountry ? snap.plants.filter((p) => p.countryKey === ctxCountry).map((p) => p.key) : null;
    const scopeLabel = machines.length ? `on ${machines[0].name}` : plantKeys.length === 1 ? `at ${plantByKey.get(plantKeys[0]).name}`
      : countries.length ? `in ${COUNTRY_LABEL[countries[0]]}`
      : scopeSites && scopeSites.length === 1 ? `at ${plantByKey.get(scopeSites[0]).name}`
        : scopeSites ? `in ${COUNTRY_LABEL[countries[0] || ctxCountry] || 'that area'}` : 'across all plants';

    const intent = top(['trend', 'why', 'risk', 'alerts', 'energy', 'best', 'worst', 'count', 'list', 'status']);

    if (intent === 'trend' || (machines.length && kind) || (machines.length && timeWindowHours(raw))) {
      const m = machines[0];
      if (!m) return { text: 'Which machine? For example “DXB CNC-01 temperature last 2 days”.', chips: snap.machines.filter((x) => !scopeSites || scopeSites.includes(x.site)).slice(0, 4).map((x) => `${x.name} ${kind ? kind.id : 'temperature'} last 24 hours`) };
      return trendAnswer(m, kind, timeWindowHours(raw));
    }
    if (intent === 'alerts' && !(scores.risk > scores.alerts)) {
      const severity = has(raw, 'critical') ? 'critical' : hasAny(raw, ['warning', 'warnings']) ? 'warning' : null;
      return alertList(snap, { siteKeys: scopeSites, machineIds: machines.length ? [machines[0].id] : null, severity, hours: timeWindowHours(raw) });
    }
    if (intent === 'why') {
      const key = (scopeSites && scopeSites.length === 1 && scopeSites[0])
        || snap.plants.filter((p) => !scopeSites || scopeSites.includes(p.key)).filter((p) => p.summary.oee != null).sort((a, b) => a.summary.oee - b.summary.oee)[0]?.key;
      return whyLow(plantByKey.get(key));
    }
    if (intent === 'risk') {
      if (machines.length) return machineStatus(machines[0]);
      return riskRanking(snap, (m) => !scopeSites || scopeSites.includes(m.site), scopeLabel);
    }
    if (intent === 'energy') return energyAnswer(snap, scopeSites);
    if (intent === 'best' || intent === 'worst') {
      if (has(raw, 'machine') || has(raw, 'machines')) return riskRanking(snap, (m) => !scopeSites || scopeSites.includes(m.site), scopeLabel);
      return rankPlants(snap, intent === 'best', countries[0] || null);
    }
    if (intent === 'count' || intent === 'list') {
      const ps = snap.plants.filter((p) => !scopeSites || scopeSites.includes(p.key));
      if (hasAny(raw, ['machine', 'machines', 'asset', 'assets', 'equipment'])) {
        const ms = snap.machines.filter((m) => ps.some((p) => p.key === m.site));
        return { text: `There ${ms.length === 1 ? 'is' : 'are'} **${ms.length} machines** ${scopeLabel}.`, table: { head: ['Machine', 'Plant', 'State'], rows: ms.slice(0, 12).map((m) => [m.name, m.siteName.split(' ')[0], stateMark(m.status === 'running' ? 'normal' : m.status)]) }, tag: SIM_TAG };
      }
      if (hasAny(raw, ['alert', 'alerts', 'alarm'])) return alertList(snap, { siteKeys: scopeSites, severity: null });
      return { text: `There ${ps.length === 1 ? 'is' : 'are'} **${ps.length} plant${ps.length === 1 ? '' : 's'}** ${scopeSites ? scopeLabel : `in ${new Set(ps.map((p) => p.country)).size} countries`}.`, table: { head: ['Plant', 'City', 'Country'], rows: ps.map((p) => [p.name, p.city, p.country]) }, chips: ['Which plant is best?'] };
    }

    // ---- status (explicit, or anything that named something)
    if (machines.length) return machineStatus(machines[0]);
    if (plantKeys.length) return plantStatus(plantByKey.get(plantKeys[0]));
    if (countries.length) return countryStatus(snap, countries[0]);
    if (intent === 'status' || here) {
      if (ctxSite && (ctx.level === 'plant' || scores.status || hasAny(raw, ['here', 'this']))) {
        if (hasAny(raw, ['wrong', 'problem', 'issue'])) return riskRanking(snap, (m) => m.site === ctxSite, `at ${plantByKey.get(ctxSite).name}`);
        return plantStatus(plantByKey.get(ctxSite));
      }
      if (ctxCountry && intent === 'status') return countryStatus(snap, ctxCountry);
      if (intent === 'status') return networkStatus(snap);
    }

    return {
      text: 'I can only answer questions about this digital twin: its plants, machines, sensors, alerts, OEE and energy, and how it works. Try one of these:',
      chips: GENERAL_CHIPS,
    };
  }

  const router = express.Router();
  router.post('/assistant', (req, res) => {
    const { q: question, ctx } = req.body || {};
    try {
      res.json(answer(question, ctx && typeof ctx === 'object' ? ctx : {}));
    } catch (e) {
      console.error('[assistant]', e);
      res.status(500).json({ text: 'Sorry, something went wrong while reading the data.' });
    }
  });
  return { router, answer };
}

module.exports = { createAssistant };
