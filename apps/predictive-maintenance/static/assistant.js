// Maintenance Assistant for Predictive Maintenance.
// Rule-based (no AI model, works offline): the question is matched to an intent with the shared
// typo-tolerant matcher (EdgeAIAssistant.nlu); answers are built from the live API
// (/api/live, /api/config, /api/models). Buttons only switch tabs, learn the baseline or
// record maintenance after a confirmation.
(function () {
  'use strict';
  const A = window.EdgeAIAssistant;
  if (!A) return;
  const nlu = A.nlu;

  const INTENTS = [
    { id: 'greet', phrases: ['hi', 'hello', 'hey', 'good morning', 'thanks', 'thank you', 'namaste'] },
    { id: 'help', phrases: ['help', 'what can you do', 'what can i ask', 'options'] },
    { id: 'status', phrases: ['status', 'how is the machine', 'machine health', 'health', 'health index', 'is it ok', 'condition', 'overall', 'summary', 'how are things'] },
    { id: 'rul', weight: 2, phrases: ['rul', 'remaining useful life', 'how long', 'when will it fail', 'time to failure', 'failure', 'fail', 'life left'] },
    { id: 'anomaly', weight: 2, phrases: ['anomaly', 'anomalies', 'abnormal', 'unusual', 'isolation forest', 'baseline'] },
    { id: 'sensor', weight: 1, phrases: ['temperature', 'temp', 'vibration', 'current', 'voltage', 'rpm', 'speed', 'reading', 'readings', 'sensors', 'all sensors', 'values'] },
    { id: 'trend', weight: 3, phrases: ['trend', 'graph', 'chart', 'plot', 'history', 'last minutes', 'over time'] },
    { id: 'alerts', weight: 2, phrases: ['alerts', 'alarms', 'warnings', 'alert log', 'what went wrong'] },
    { id: 'advice', weight: 2, phrases: ['what should i do', 'advice', 'recommendation', 'recommendations', 'action', 'next step', 'maintenance advice'] },
    { id: 'model', weight: 2, phrases: ['model', 'active model', 'prediction', 'predict', 'accuracy', 'r2', 'mae', 'how good is the model', 'trained models'] },
    { id: 'train', weight: 2, phrases: ['how to train', 'train a model', 'training', 'ml studio', 'lags', 'horizon', 'dependent parameter', 'independent parameters', 'which algorithm should i use', 'best algorithm'] },
    { id: 'source', weight: 2, phrases: ['arduino', 'data source', 'source', 'serial', 'usb', 'simulator', 'connected', 'port', 'wiring', 'pins', 'sensor node'] },
    { id: 'limits', weight: 2, phrases: ['limits', 'thresholds', 'threshold', 'normal range', 'critical limit'] },
    { id: 'tech', weight: 2, phrases: ['how does it work', 'which algorithms', 'algorithms used', 'technology', 'tech stack', 'are you an ai', 'how do you work'] },
    { id: 'do_maint', weight: 3, phrases: ['maintenance done', 'mark maintenance', 'reset trend', 'serviced', 'repaired'] },
    { id: 'do_baseline', weight: 3, phrases: ['learn baseline', 'learn healthy baseline', 'set baseline'] },
  ];
  const TERMS = [
    { names: ['rul', 'remaining useful life'], text: '**Remaining Useful Life (RUL)**: how long until the health index reaches the failure threshold. A linear and an exponential degradation model are fitted to the recent health trend and the better fit is projected forward.' },
    { names: ['health index', 'health'], text: '**Health Index** (0–100): each sensor gets a score (1 inside its normal band, falling to 0 at its critical limit). HI = 100 × (0.7 × weighted mean + 0.3 × worst score), reduced when the anomaly detector fires, then smoothed.' },
    { names: ['isolation forest', 'anomaly'], text: '**Isolation Forest**: an unsupervised anomaly-detection model. Trained on a healthy baseline, it flags unusual *combinations* of readings, even when each sensor is inside its own limits.' },
    { names: ['r2', 'r squared'], text: '**R²**: how much of the target’s variation the model explains on unseen test data. 1.0 is perfect, 0 is no better than the average.' },
    { names: ['mae', 'mean absolute error'], text: '**MAE**: the average size of the prediction error, in the target’s own unit.' },
    { names: ['lag', 'lags'], text: '**Lags**: how many past samples of each input the model sees, which gives it time context.' },
    { names: ['horizon', 'forecast horizon'], text: '**Horizon**: how many samples ahead to predict. 0 estimates the value now (a “virtual sensor”); at 2 Hz, 20 predicts 10 s ahead.' },
    { names: ['random forest'], text: '**Random Forest**: many decision trees on random subsets, averaged. Robust and accurate, but it cannot predict outside the range it was trained on.' },
    { names: ['ridge', 'linear regression', 'linear'], text: '**Linear / Ridge regression**: a weighted sum of the inputs (Ridge adds a penalty against large weights). Fast, explainable, extrapolates.' },
    { names: ['mlp', 'neural network'], text: '**MLP**: a small neural network. It learns non-linear behaviour and extrapolates better than trees.' },
    { names: ['lstm'], text: '**LSTM**: a recurrent neural network for sequences; runs on the Orin GPU when PyTorch is installed.' },
  ];
  const OFF_TOPIC = /\b(weather|joke|movie|song|news|cricket|football|recipe|stock|bitcoin|capital of|president|poem)\b/;
  const CHIPS = ['How is the machine?', 'When will it fail?', 'What should I do?', 'Temperature trend', 'Is the Arduino connected?', 'Which algorithms are used?'];

  let CFG = null;
  async function get(url) { const r = await fetch(url, { cache: 'no-store' }); if (!r.ok) throw new Error(r.statusText); return r.json(); }
  async function post(url, body) { const r = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body || {}) }); const d = await r.json().catch(() => ({})); if (!r.ok) throw new Error(d.error || r.statusText); return d; }
  const cfg = async () => (CFG = CFG || await get('/api/config'));
  const live = (secs) => get('/api/live?limit=2000&since=' + (Date.now() / 1000 - (secs || 30)));
  const lvl = (s) => (s === 'critical' || s === 'failed' ? 'crit' : s === 'warning' || s === 'degraded' || s === 'elevated' ? 'warn' : 'ok');
  const dur = (s) => (s == null ? '--' : s < 90 ? `${Math.round(s)} s` : s < 5400 ? `${Math.round(s / 60)} min` : s < 172800 ? `${(s / 3600).toFixed(1)} h` : `${(s / 86400).toFixed(1)} days`);
  function sensorsIn(q, sensors) {
    const alias = { temperature: ['temperature', 'temp', 'heat'], vibration: ['vibration', 'vibe', 'shaking'], current: ['current', 'amps', 'amp'], voltage: ['voltage', 'volts', 'supply'], rpm: ['rpm', 'speed', 'shaft'] };
    return nlu.findEntities(q, sensors.map((s) => ({ id: s.key, names: [s.label, s.key, ...(alias[s.key] || [])] }))).map((e) => sensors.find((s) => s.key === e.id));
  }
  function rulText(r) {
    if (!r) return 'not computed yet';
    if (r.status === 'failed') return '[[crit:below the failure threshold now]]';
    if (r.status === 'degrading') return `**${dur(r.rul_seconds)}** (${r.method} fit, R² ${r.r2})`;
    if (r.status === 'stable') return '[[ok:stable, no downward trend]]';
    return 'still collecting the trend (needs a few minutes of data)';
  }

  const ANSWERS = {
    greet: () => ({ text: 'Hello! I am the Maintenance Assistant. Ask about the machine’s health, remaining life, sensors, alerts or the ML models.' }),
    help: () => ({ text: 'Try:\n• **How is the machine?** · **When will it fail?**\n• **Temperature now** · **Vibration trend**\n• **Any alerts?** · **What should I do?**\n• **Which model is active?** · **How do I train a model?**\n• **What is RUL?** · **Is the Arduino connected?**' }),
    async status() {
      const d = await live(), h = d.health;
      if (!h || h.health_index == null) return { text: 'No sensor data yet. Check the data source (Arduino or simulator).', actions: [{ label: 'Open Data Source', action: 'tab:settings' }] };
      const worst = Object.entries(h.sensors).filter(([, v]) => v.status !== 'normal');
      return { text: `Health index **${h.health_index}/100** [[${lvl(h.state)}:${h.state.toUpperCase()}]]\nRemaining useful life: ${rulText(d.rul)}\nAnomaly detector: ${h.anomaly ? (h.anomaly.is_anomaly ? '[[crit:anomalous pattern]]' : '[[ok:normal pattern]]') : 'off (no baseline learned)'}`
        + (worst.length ? `\nOut of normal: ${worst.map(([k, v]) => `**${k}** [[${lvl(v.status)}:${v.status}]]`).join(', ')}` : '\nAll sensors inside their normal band.') };
    },
    async rul() {
      const d = await live(), r = d.rul;
      const out = { text: `Remaining useful life: ${rulText(r)}.` };
      if (r && r.status === 'degrading') {
        out.text += `\nPredicted to reach the failure threshold (${r.failure_threshold}) at **${new Date(r.predicted_failure_at * 1000).toLocaleString([], { hour12: false })}**.`;
        out.chart = { label: 'Health index projection', points: (r.projection || []).map((p) => ({ t: p.t * 1000, v: p.hi })), crit: r.failure_threshold };
      }
      if (d.active_model && d.active_model.target === 'rul') out.text += `\nThe active ML model also predicts **rul** directly (data-driven).`;
      return out;
    },
    async anomaly() {
      const d = await live();
      const a = d.health && d.health.anomaly, b = d.baseline;
      if (!b) return { text: 'The anomaly detector is **off**: no healthy baseline learned yet. Run the machine in a known-good state for a few minutes, then learn a baseline.', actions: [{ label: 'Learn baseline now', action: 'baseline' }, { label: 'Open Health & RUL', action: 'tab:health' }] };
      return { text: `Isolation Forest baseline from ${b.samples} samples (${b.learned_at}). Now: ${a && a.is_anomaly ? '[[crit:ANOMALY]]' : '[[ok:normal]]'}, severity ${a ? Math.round(a.severity * 100) : 0}%.` };
    },
    async sensor(q) {
      const c = await cfg(), d = await live(), h = d.health;
      if (!h) return { text: 'No sensor data yet.' };
      let list = sensorsIn(q, c.sensors);
      if (!list.length) list = c.sensors;
      const last = d.samples[d.samples.length - 1] || {};
      const rows = list.map((s) => { const st = h.sensors[s.key] || {}; return [s.label, `${last[s.key] != null ? (+last[s.key]).toFixed(s.key === 'rpm' ? 0 : 2) : '--'} ${s.unit}`, `[[${lvl(st.status)}:${st.status || '?'}]]`]; });
      return list.length === 1 ? { text: `**${list[0].label}** is ${rows[0][1]} ${rows[0][2]}. Limits: warning ${list[0].warning ?? '-'}, critical ${list[0].critical ?? '-'} ${list[0].unit}.` }
        : { text: 'Current readings:', table: { head: ['Sensor', 'Value', 'Status'], rows } };
    },
    async trend(q) {
      const c = await cfg();
      const s = sensorsIn(q, c.sensors)[0] || (nlu.hasPhrase(q, 'health') ? null : c.sensors[0]);
      const mins = Math.min(60, (nlu.timeWindow(q) || 0.1667) * 60);
      const d = await live(mins * 60);
      if (!s) return { text: `Health index over the last ${Math.round(mins)} min:`, chart: { label: 'Health index', points: d.health_history.map((p) => ({ t: p.t * 1000, v: p.hi })), warn: c.health.warning_threshold, crit: c.health.failure_threshold } };
      const pts = d.samples.filter((r) => r[s.key] != null).map((r) => ({ t: r.timestamp * 1000, v: +r[s.key] }));
      if (pts.length < 3) return { text: 'Not enough data for a trend yet.' };
      const k = Math.max(1, Math.floor(pts.length / 150)), thin = pts.filter((_, i) => i % k === 0);
      const a = pts.slice(0, 10).reduce((x, p) => x + p.v, 0) / Math.min(10, pts.length), b = pts.slice(-10).reduce((x, p) => x + p.v, 0) / Math.min(10, pts.length);
      const dir = Math.abs(b - a) < 0.02 * Math.max(Math.abs(a), 1e-6) ? 'steady' : b > a ? 'rising' : 'falling';
      return { text: `**${s.label}** over the last ${Math.round(mins)} min: trend is **${dir}** (${a.toFixed(2)} → ${b.toFixed(2)} ${s.unit}).`, chart: { label: `${s.label} (${s.unit})`, points: thin, warn: s.warning, crit: s.critical } };
    },
    async alerts() {
      const d = await live(), al = (d.alerts || []).filter((a) => a.level !== 'recovered');
      if (!al.length) return { text: '[[ok:No alerts.]] Every sensor has stayed inside its limits.' };
      return { text: `**${al.length}** recent alert${al.length > 1 ? 's' : ''}:`, table: { head: ['Time', 'Sensor', 'Level', 'Advice'], rows: al.slice(0, 8).map((a) => [new Date(a.t * 1000).toLocaleTimeString([], { hour12: false }), a.label, `[[${lvl(a.level)}:${a.level}]]`, a.advice]) } };
    },
    async advice() {
      const d = await live(), recs = d.recommendations || [];
      return { text: recs.length ? 'Maintenance advice, most urgent first:' : 'No advice right now.', table: { head: ['', 'Action'], rows: recs.map((r) => [`[[${lvl(r.level === 'info' ? 'ok' : r.level)}:${r.level}]]`, r.text]) } };
    },
    async model() {
      const [d, m] = await Promise.all([live(), get('/api/models')]);
      const a = d.active_model;
      const lib = (m.models || []).slice(0, 6).map((x) => [x.name, x.algorithm_label, x.target, x.metrics ? x.metrics.r2 : '-']);
      return { text: a ? `Active model **${a.name}**: ${a.algorithm_label} predicting **${a.target}** from ${a.features.join(', ')}${a.horizon ? `, ${a.horizon} samples ahead` : ''}. Test R² **${a.metrics.r2}**, MAE ${a.metrics.mae}.` : 'No model is running live. Train one in **ML Studio**.',
        table: lib.length ? { head: ['Model', 'Algorithm', 'Target', 'R²'], rows: lib } : undefined, actions: [{ label: 'Open ML Studio', action: 'tab:ml' }] };
    },
    train: () => ({ text: 'To train a model in **ML Studio**:\n1. Pick the data (live sensor log, or upload a CSV).\n2. Pick an algorithm: **Ridge** or **Random Forest** are good first choices.\n3. **Dependent parameter** = what to predict (e.g. temperature); **independent parameters** = inputs (current, vibration, speed, voltage).\n4. **Lags** 3 gives time context; **horizon** 0 estimates now, >0 forecasts ahead.\n5. **Train & activate**: tested on the last 20% of the data (chronological split).', actions: [{ label: 'Open ML Studio', action: 'tab:ml' }] }),
    async source() {
      const d = await live(), s = d.source || {};
      const sim = s.type === 'simulator';
      return { text: sim ? `Data source: **simulator** (a motor that wears out over ~10 min, wear ${Math.round((s.wear || 0) * 100)}%). Plug in the Arduino and choose it in Data Source to use real sensors.`
        : `Data source: **Arduino** on ${s.port || '?'} at ${s.baudrate} baud: ${s.connected ? '[[ok:connected]]' : `[[crit:not connected]] ${s.error || ''}`}. ${s.samples || 0} samples received.`,
        table: { head: ['Arduino pin', 'Sensor'], rows: [['A0', 'LM35 temperature'], ['A1', 'ADXL335 vibration (Z)'], ['A2', 'ACS712 current'], ['A3', 'Voltage divider'], ['D2', 'IR / Hall RPM']] },
        actions: [{ label: 'Open Data Source', action: 'tab:settings' }] };
    },
    async limits() {
      const c = await cfg();
      return { text: 'Alert limits (from config.json):', table: { head: ['Sensor', 'Normal', 'Warning', 'Critical'], rows: c.sensors.map((s) => [s.label, `${s.normal_min != null ? s.normal_min + '–' : '≤ '}${s.normal_max} ${s.unit}`, s.warning ?? '-', s.critical ?? '-']) } };
    },
    define(q) {
      const hit = nlu.findEntities(q, TERMS.map((t, i) => ({ id: i, names: t.names })))[0];
      return hit ? { text: TERMS[hit.id].text } : null;
    },
    tech: () => ({ text: 'How it works (all on the Jetson, offline):', table: { head: ['Part', 'Technology'], rows: [
      ['Sensors', 'Arduino Uno → USB serial JSON at 2 Hz (pyserial)'], ['Health index', 'Weighted per-sensor scores from limits, EMA smoothing'],
      ['Anomalies', 'Isolation Forest (scikit-learn) on a healthy baseline'], ['RUL', 'Linear and exponential degradation fits, extrapolated to the failure threshold'],
      ['ML Studio', 'scikit-learn: Linear, Ridge, Random Forest, Extra Trees, Gradient Boosting, SVR, KNN, MLP (+ XGBoost, LSTM if installed)'],
      ['Server / charts', 'Flask + Waitress · Chart.js (bundled)'], ['This assistant', 'Rule-based language matching · works offline']] } }),
    do_maint: () => ({ text: 'Recording maintenance resets the health trend and RUL (and the simulator’s wear). Only do this after the machine was actually serviced.', actions: [{ label: 'Yes, maintenance was done', action: 'maint' }] }),
    do_baseline: () => ({ text: 'Learning a baseline teaches the Isolation Forest what *healthy* looks like from the last 300 samples. Do it while the machine runs normally.', actions: [{ label: 'Learn baseline now', action: 'baseline' }] }),
  };

  async function answer(q) {
    if (OFF_TOPIC.test(nlu.normalize(q))) return { text: 'I can only help with this machine, its sensors and the maintenance models.' };
    const hit = nlu.matchIntent(q, INTENTS);
    // "what is RUL" / "explain isolation forest" → definition; "what is the temperature" → reading
    const nq = nlu.normalize(q);
    if (/\b(what is|whats|what does|explain|define|meaning)\b/.test(nq) && !/\b(now|current|currently|today|our|this machine)\b/.test(nq)) {
      const d = ANSWERS.define(q);
      if (d) return d;
    }
    if (!hit) return { text: 'Sorry, I didn\'t get that. Try one of these:', chips: CHIPS };
    return ANSWERS[hit.id](q);
  }

  async function act(a) {
    if (a.startsWith('tab:')) { const b = document.querySelector(`#tabs button[data-tab="${a.slice(4)}"]`); if (b) b.click(); return; }
    try {
      if (a === 'baseline') { const r = await post('/api/health/baseline', { samples: 300 }); alert(`Baseline learned from ${r.samples} samples.`); }
      if (a === 'maint') { await post('/api/maintenance'); alert('Maintenance recorded: health trend reset.'); }
    } catch (e) { alert(e.message); }
  }

  A.mount({
    name: 'Maintenance Assistant', short: 'Maintenance AI',
    subtitle: 'Machine health, RUL, sensors and ML models',
    greeting: 'Hi, I am the Maintenance Assistant. Ask me how the machine is doing, when it may fail, what to do next, or how the ML models work.',
    suggestions: () => CHIPS, answer, onAction: act,
  });

  window.EdgeAITech.register([
    { selector: '.kpi-health', place: 'inside', text: 'Health index: weighted sensor scores + EMA' },
    { selector: '#rulSub', place: 'after', text: 'RUL: linear / exponential degradation fit' },
    { selector: '#anomSub', place: 'after', text: 'Isolation Forest (scikit-learn)' },
    { selector: '#sensorCards', place: 'after', text: 'Arduino Uno · LM35 · ADXL335 · ACS712 · IR RPM → USB serial JSON (pyserial)' },
    { selector: '#trendChart', place: 'after', text: 'Chart.js (bundled, offline)' },
    { selector: '#mlAlgo', place: 'after', text: 'scikit-learn pipelines · chronological 80/20 split' },
    { selector: '#hiChart', place: 'after', text: 'RUL projection to the failure threshold' },
    { selector: '#predChart', place: 'after', text: 'Live inference with the selected model' },
  ]);
  // Header, right side: just before the theme button.
  window.EdgeAITech.mountToggle(document.getElementById('themeBtn'), 'beforebegin', { className: 'hdr-techtoggle' });
})();
