/* Predictive maintenance dashboard — vanilla JS + Chart.js (bundled, works offline). */
const $ = (s) => document.querySelector(s);
const $$ = (s) => document.querySelectorAll(s);
const MAXPTS = 1200;              // ~10 minutes at 2 Hz
// colours come from the CSS theme (dark / light), so charts follow the theme switch
function readPalette() {
  const g = (v) => getComputedStyle(document.documentElement).getPropertyValue(v).trim();
  return { ok: g("--ok"), warn: g("--warn"), crit: g("--crit"), accent: g("--accent"), blue: g("--accent-2"),
           muted: g("--muted"), grid: g("--line"), elev: g("--elev") };
}
let C = readPalette();

let CFG = null, SENSORS = [], KEYS = [];
let lastTs = 0, samplePeriod = null, liveOk = false;
const series = {};               // key -> [{x,y}]
let hiSeries = [], predSeries = [], projection = [];
let activeModel = null, lastModelName = null;
let uploads = {};
const charts = {};

/* ---------------------------------------------------------------- helpers */
const fmtTime = (t) => new Date(t * 1000).toLocaleTimeString([], { hour12: false });
const fmtDateTime = (t) => new Date(t * 1000).toLocaleString([], { hour12: false });
const fmtNum = (v, d = 2) => (v === null || v === undefined || Number.isNaN(v) ? "--" : Number(v).toFixed(d));
const sensorCfg = (k) => SENSORS.find((s) => s.key === k);
const decimals = (k) => ({ vibration: 3, current: 2, voltage: 2, rpm: 0, temperature: 1 }[k] ?? 2);
function fmtDuration(s) {
  if (s === null || s === undefined) return "--";
  if (s < 60) return `${Math.round(s)} s`;
  if (s < 3600) return `${Math.floor(s / 60)} min ${Math.round(s % 60)} s`;
  if (s < 86400) return `${Math.floor(s / 3600)} h ${Math.round((s % 3600) / 60)} min`;
  return `${Math.floor(s / 86400)} d ${Math.round((s % 86400) / 3600)} h`;
}
async function api(path, opts = {}) {
  const res = await fetch(path, { headers: opts.body && !(opts.body instanceof FormData) ? { "Content-Type": "application/json" } : {}, ...opts });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || res.statusText);
  return data;
}
function setMsg(el, text, kind = "") { el.textContent = text; el.className = "msg " + kind; }
function push(arr, pt) { arr.push(pt); if (arr.length > MAXPTS) arr.splice(0, arr.length - MAXPTS); }
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

/* ---------------------------------------------------------------- chart setup */
Chart.defaults.color = C.muted;
Chart.defaults.font.family = "system-ui, sans-serif";
Chart.defaults.animation = false;

// Draw horizontal limit lines: options.plugins.hlines = [{y, color, label}]
Chart.register({
  id: "hlines",
  afterDatasetsDraw(chart, _args, opts) {
    const lines = opts && opts.lines;
    if (!lines || !lines.length) return;
    const { ctx, chartArea: a, scales: { y } } = chart;
    ctx.save();
    lines.forEach((l) => {
      if (l.y === null || l.y === undefined || l.y < y.min || l.y > y.max) return;
      const py = y.getPixelForValue(l.y);
      ctx.strokeStyle = l.color; ctx.setLineDash([5, 4]); ctx.lineWidth = 1;
      ctx.beginPath(); ctx.moveTo(a.left, py); ctx.lineTo(a.right, py); ctx.stroke();
      ctx.fillStyle = l.color; ctx.font = "11px system-ui"; ctx.fillText(l.label, a.left + 6, py - 4);
    });
    ctx.restore();
  },
});

function timeChart(canvas, datasets, extra = {}) {
  return new Chart(canvas, {
    type: "line",
    data: { datasets },
    options: {
      responsive: true, maintainAspectRatio: false, parsing: false, normalized: true,
      interaction: { mode: "nearest", axis: "x", intersect: false },
      elements: { point: { radius: 0 }, line: { borderWidth: 2, tension: 0.2 } },
      scales: {
        x: { type: "linear", grid: { color: C.grid }, ticks: { callback: (v) => fmtTime(v), maxTicksLimit: 7 } },
        y: { grid: { color: C.grid }, ...(extra.y || {}) },
      },
      plugins: {
        legend: { display: datasets.length > 1, labels: { boxWidth: 12 } },
        tooltip: { callbacks: { title: (items) => (items.length ? fmtTime(items[0].parsed.x) : "") } },
        hlines: { lines: [] },
      },
    },
  });
}

function limitLines(s) {
  const out = [];
  if (!s) return out;
  if (s.warning != null) out.push({ y: s.warning, color: C.warn, label: "warning" });
  if (s.critical != null) out.push({ y: s.critical, color: C.crit, label: "critical" });
  if (s.low_warning != null) out.push({ y: s.low_warning, color: C.warn, label: "low warning" });
  if (s.low_critical != null) out.push({ y: s.low_critical, color: C.crit, label: "low critical" });
  return out;
}

/* ---------------------------------------------------------------- theme */
function retheme() {
  const old = C;
  C = readPalette();
  const map = {};
  Object.keys(C).forEach((k) => (map[old[k]] = C[k]));
  const swap = (c) => {
    if (typeof c !== "string") return c;
    if (map[c]) return map[c];
    const base = c.slice(0, 7);
    return map[base] ? map[base] + c.slice(7) : c;
  };
  Chart.defaults.color = C.muted;
  Object.values(charts).forEach((ch) => {
    if (!ch || !ch.options) return;
    Object.values(ch.options.scales || {}).forEach((sc) => { if (sc.grid) sc.grid.color = C.grid; if (sc.ticks) sc.ticks.color = C.muted; });
    ch.data.datasets.forEach((d) => { d.borderColor = swap(d.borderColor); d.backgroundColor = swap(d.backgroundColor); });
    const hl = ch.options.plugins && ch.options.plugins.hlines;
    if (hl && hl.lines) hl.lines.forEach((l) => (l.color = swap(l.color)));
    ch.update("none");
  });
}
$("#themeBtn").addEventListener("click", () => {
  const t = document.documentElement.getAttribute("data-theme") === "dark" ? "light" : "dark";
  document.documentElement.setAttribute("data-theme", t);
  localStorage.setItem("edgeai.pm.theme", t);
  retheme();
});
$("#homeLogo").addEventListener("click", (e) => {
  e.preventDefault();
  $('#tabs button[data-tab="dashboard"]').click();
  window.scrollTo(0, 0);
});

/* ---------------------------------------------------------------- tabs */
$$("#tabs button").forEach((b) => b.addEventListener("click", () => {
  $$("#tabs button").forEach((x) => x.classList.toggle("active", x === b));
  $$(".tab").forEach((t) => t.classList.toggle("active", t.id === "tab-" + b.dataset.tab));
  if (b.dataset.tab === "ml" || b.dataset.tab === "predict") loadModels();
  if (b.dataset.tab === "settings") scanPorts();
  Object.values(charts).forEach((c) => c && c.resize && c.resize());
}));

/* ---------------------------------------------------------------- init */
async function init() {
  // the server may still be starting (after power-on or a self-repair): keep trying
  for (;;) {
    try { CFG = await api("/api/config"); if (CFG && CFG.sensors) break; } catch (e) { /* not up yet */ }
    $("#conn").className = "conn bad"; $("#connText").textContent = "connecting to the server…";
    await new Promise((r) => setTimeout(r, 2000));
  }
  SENSORS = CFG.sensors; KEYS = SENSORS.map((s) => s.key);
  KEYS.forEach((k) => (series[k] = []));
  buildSensorCards();
  buildTrend();
  buildHealthChart();
  buildPredChart();
  buildMlStudio();
  buildLimitsTable();
  await poll(true);
  setInterval(() => { if (!polling) poll(); }, 1000);
  loadModels();
}

function buildSensorCards() {
  $("#sensorCards").innerHTML = SENSORS.map((s) => `
    <div class="sensor" id="card-${s.key}" data-key="${s.key}">
      <div class="name"><span>${esc(s.label)}</span><span class="badge normal" id="badge-${s.key}">normal</span></div>
      <div class="val"><span id="val-${s.key}">--</span><small>${esc(s.unit)}</small></div>
      <canvas id="spark-${s.key}"></canvas>
    </div>`).join("");
  SENSORS.forEach((s) => {
    charts["spark-" + s.key] = new Chart($("#spark-" + s.key), {
      type: "line",
      data: { datasets: [{ data: series[s.key], borderColor: C.accent, borderWidth: 1.5, pointRadius: 0, fill: false, tension: 0.3 }] },
      options: { responsive: true, maintainAspectRatio: false, parsing: false, animation: false,
        plugins: { legend: { display: false }, tooltip: { enabled: false } },
        scales: { x: { type: "linear", display: false }, y: { display: false } } },
    });
    $("#card-" + s.key).addEventListener("click", () => { $("#trendSensor").value = s.key; updateTrendSensor(); });
  });
}

function buildTrend() {
  $("#trendSensor").innerHTML = SENSORS.map((s) => `<option value="${s.key}">${esc(s.label)} (${esc(s.unit)})</option>`).join("");
  charts.trend = timeChart($("#trendChart"), [{ label: "value", data: [], borderColor: C.accent, backgroundColor: C.accent + "22", fill: true }]);
  $("#trendSensor").addEventListener("change", updateTrendSensor);
  updateTrendSensor();
}
function updateTrendSensor() {
  const k = $("#trendSensor").value, s = sensorCfg(k);
  charts.trend.data.datasets[0].data = series[k];
  charts.trend.data.datasets[0].label = s.label;
  charts.trend.options.plugins.hlines.lines = limitLines(s);
  charts.trend.update("none");
}

function buildHealthChart() {
  const h = CFG.health || {};
  charts.hi = timeChart($("#hiChart"), [
    { label: "Health index", data: hiSeries, borderColor: C.accent, backgroundColor: C.accent + "1f", fill: true },
    { label: "RUL projection", data: projection, borderColor: C.crit, borderDash: [6, 4], borderWidth: 2 },
  ], { y: { min: 0, max: 100 } });
  charts.hi.options.plugins.hlines.lines = [
    { y: h.warning_threshold ?? 60, color: C.warn, label: "maintenance threshold" },
    { y: h.failure_threshold ?? 30, color: C.crit, label: "failure threshold" },
  ];
}

function buildPredChart() {
  charts.pred = timeChart($("#predChart"), [
    { label: "Measured", data: [], borderColor: C.accent },
    { label: "ML prediction", data: predSeries, borderColor: C.blue, borderDash: [6, 3] },
  ]);
}

function buildLimitsTable() {
  const v = (x) => (x === undefined || x === null ? "—" : x);
  $("#limitsTable").innerHTML = `<thead><tr><th>Sensor</th><th>Unit</th><th>Low crit / warn</th><th>Normal band</th><th>Warn / crit</th><th>Weight</th></tr></thead><tbody>` +
    SENSORS.map((s) => `<tr><td>${esc(s.label)}</td><td>${esc(s.unit)}</td><td class="mono">${v(s.low_critical)} / ${v(s.low_warning)}</td>
      <td class="mono">${v(s.normal_min)} – ${v(s.normal_max)}</td><td class="mono">${v(s.warning)} / ${v(s.critical)}</td><td class="mono">${v(s.weight ?? 1)}</td></tr>`).join("") + "</tbody>";
}

/* ---------------------------------------------------------------- polling */
let polling = false, failures = 0;
async function poll(first = false) {
  polling = true;
  try { await pollOnce(first); failures = 0; }
  catch (e) {
    // one slow or failed answer is not "unreachable": say so only after a few in a row
    liveOk = false;
    failures++;
    $("#conn").className = "conn bad";
    $("#connText").textContent = failures >= 4 ? "server unreachable · retrying" : "reconnecting…";
  } finally { polling = false; }
}
async function pollOnce(first) {
  const d = await api(`/api/live?since=${lastTs}&limit=${first ? MAXPTS : 400}`);
  if (!d || !Array.isArray(d.samples)) throw new Error("bad answer");
  liveOk = true;
  samplePeriod = d.sample_period;
  d.samples.forEach((r) => { KEYS.forEach((k) => r[k] != null && push(series[k], { x: r.timestamp, y: r[k] })); lastTs = Math.max(lastTs, r.timestamp); });
  d.health_history.forEach((p) => push(hiSeries, { x: p.t, y: p.hi }));
  if (d.active_model?.name !== lastModelName) { predSeries.length = 0; lastModelName = d.active_model?.name || null; }
  d.predictions.forEach((p) => push(predSeries, { x: p.t, y: p.value }));
  predSeries.sort((a, b) => a.x - b.x);
  activeModel = d.active_model;

  renderSource(d.source, d.buffer_len);
  renderHealth(d.health);
  renderRul(d.rul);
  renderRecs(d.recommendations);
  renderAlerts(d.alerts);
  renderBaseline(d.baseline, d.health);
  renderModelKpi();
  renderPrediction();
  updateHorizonHint();
  $("#datasetHint").textContent = $("#mlDataset").value === "live" ? `${d.buffer_len} samples logged` : $("#datasetHint").textContent;

  Object.entries(charts).forEach(([k, c]) => { if (k.startsWith("spark-") || k === "trend" || k === "hi") c.update("none"); });
}

function renderSource(src, n) {
  const el = $("#conn");
  if (!src) return;
  const ok = src.connected;
  el.className = "conn " + (ok ? "ok" : "bad");
  $("#connText").textContent = src.type === "simulator" ? `simulated data · wear ${(src.wear * 100).toFixed(0)}%` :
    ok ? `Arduino ${src.port}` : (src.error || "disconnected");
  $("#srcStatus").innerHTML = `
    <dt>Source</dt><dd>${esc(src.type)}</dd><dt>Connected</dt><dd>${ok ? "yes" : "no"}</dd>
    <dt>Port</dt><dd>${esc(src.port || "—")}</dd><dt>Samples received</dt><dd>${src.samples}</dd>
    <dt>Buffered</dt><dd>${n}</dd><dt>Sample period</dt><dd>${samplePeriod ? samplePeriod.toFixed(2) + " s" : "—"}</dd>
    ${src.note ? `<dt>Note</dt><dd>${esc(src.note)}</dd>` : ""}
    ${src.error ? `<dt>Last error</dt><dd>${esc(src.error)}</dd>` : ""}`;
}

function renderHealth(h) {
  if (!h) return;
  const hi = h.health_index;
  $("#hiValue").textContent = hi == null ? "--" : Math.round(hi);
  const arc = $("#gaugeArc"), len = arc.getTotalLength();
  arc.style.strokeDasharray = len;
  arc.style.strokeDashoffset = len * (1 - (hi ?? 0) / 100);
  arc.style.stroke = h.state === "healthy" ? C.ok : h.state === "degraded" ? C.warn : C.crit;
  const pill = $("#hiState");
  pill.textContent = h.state; pill.className = "state-pill state-" + h.state;

  SENSORS.forEach((s) => {
    const st = h.sensors[s.key]; if (!st) return;
    $("#val-" + s.key).textContent = fmtNum(st.value, decimals(s.key));
    const b = $("#badge-" + s.key); b.textContent = st.status; b.className = "badge " + st.status;
    $("#card-" + s.key).className = "sensor " + st.status;
    const color = { normal: C.accent, elevated: C.elev, warning: C.warn, critical: C.crit }[st.status] || C.accent;
    charts["spark-" + s.key].data.datasets[0].borderColor = color;
  });

  $("#scoreBars").innerHTML = SENSORS.map((s) => {
    const sc = h.sensors[s.key]?.score ?? 0;
    const col = sc > 0.8 ? C.ok : sc > 0.4 ? C.warn : C.crit;
    return `<div class="bar"><span>${esc(s.label)}</span><div class="track"><div class="fill" style="width:${sc * 100}%;background:${col}"></div></div><span class="num">${(sc * 100).toFixed(0)}%</span></div>`;
  }).join("");

  const a = h.anomaly;
  if (!a) { $("#anomValue").textContent = "off"; $("#anomValue").style.color = C.muted; }
  else {
    $("#anomValue").textContent = a.is_anomaly ? "ANOMALY" : "normal";
    $("#anomValue").style.color = a.is_anomaly ? C.crit : C.ok;
    $("#anomSub").textContent = `score ${a.score.toFixed(3)} · severity ${(a.severity * 100).toFixed(0)}%`;
  }
}

function renderRul(r) {
  projection.length = 0;
  if (!r) return;
  let big = "--", sub = "";
  if (r.status === "collecting") { big = "…"; sub = `collecting trend (${r.points} pts)`; }
  else if (r.status === "stable") { big = "Stable"; sub = "no clear degradation trend"; }
  else if (r.status === "failed") { big = "0"; sub = "health below failure threshold"; }
  else if (r.status === "degrading") { big = fmtDuration(r.rul_seconds); sub = `${r.method} fit · R² ${fmtNum(r.r2, 2)}`; }
  $("#rulValue").textContent = big; $("#rulSub").textContent = sub;
  $("#rulValue").style.color = r.status === "degrading" ? (r.rul_seconds < 3600 ? C.crit : C.warn) : r.status === "failed" ? C.crit : "";
  $("#rulBig").textContent = big;
  $("#rulMethod").textContent = r.method ? `${r.method} (R² ${fmtNum(r.r2, 2)})` : "—";
  $("#rulAt").textContent = r.predicted_failure_at ? fmtDateTime(r.predicted_failure_at) : "—";
  (r.projection || []).forEach((p) => projection.push({ x: p.t, y: p.hi }));
}

function renderRecs(recs) {
  const html = (recs || []).map((r) => `<li class="${r.level}">${esc(r.text)}</li>`).join("");
  $("#recsDash").innerHTML = html; $("#recsHealth").innerHTML = html;
}

function renderAlerts(alerts) {
  if (!alerts || !alerts.length) return;
  $("#alertList").innerHTML = alerts.map((a) => `<li class="${a.level}"><span class="when">${fmtTime(a.t)}</span>
    <b>${esc(a.label)}</b> ${a.level} — ${fmtNum(a.value, decimals(a.sensor))} ${esc(a.unit)}<br><span class="muted small">${esc(a.advice)}</span></li>`).join("");
}

function renderBaseline(b, h) {
  $("#baselineText").textContent = b ? `Learned from ${b.samples} samples at ${b.learned_at}. Isolation Forest is scoring every new sample.` :
    "Not learned. Run the machine in a known-good condition, then learn a baseline to detect unusual combinations of readings.";
  if (!b) $("#anomSub").textContent = "Learn a healthy baseline in Health & RUL";
}

function renderModelKpi() {
  if (!activeModel) { $("#modelValue").textContent = "none"; $("#modelSub").textContent = "Train one in ML Studio"; return; }
  $("#modelValue").textContent = activeModel.algorithm_label;
  const last = predSeries[predSeries.length - 1];
  const s = sensorCfg(activeModel.target);
  $("#modelSub").textContent = `${activeModel.target}${activeModel.horizon ? ` +${activeModel.horizon} steps` : ""}: ${last ? fmtNum(last.y, 2) : "--"} ${s ? s.unit : ""}`;
}

/* ---------------------------------------------------------------- live prediction */
function nearest(arr, x) {
  let lo = 0, hi = arr.length - 1;
  if (hi < 0) return null;
  while (lo < hi) { const m = (lo + hi) >> 1; if (arr[m].x < x) lo = m + 1; else hi = m; }
  const c = arr[lo], p = arr[lo - 1];
  return p && Math.abs(p.x - x) < Math.abs(c.x - x) ? p : c;
}

function renderPrediction() {
  const chart = charts.pred;
  if (!activeModel) {
    $("#predTarget").textContent = "no model active"; $("#predLatest").textContent = "—"; $("#predErr").textContent = "—";
    chart.data.datasets[0].data = []; chart.update("none"); return;
  }
  const t = activeModel.target, s = sensorCfg(t), unit = s ? s.unit : "";
  const ahead = activeModel.horizon && samplePeriod ? ` (≈${fmtDuration(activeModel.horizon * samplePeriod)} ahead)` : "";
  $("#predTarget").textContent = `${s ? s.label : t}${ahead}`;
  const last = predSeries[predSeries.length - 1];
  $("#predLatest").textContent = last ? `${fmtNum(last.y, 3)} ${unit}` : "—";
  const actual = series[t] || [];
  chart.data.datasets[0].data = actual;
  chart.data.datasets[0].label = s ? `Measured ${s.label}` : "Measured (not a live sensor)";
  chart.data.datasets[1].label = `${activeModel.algorithm_label} prediction`;
  chart.options.plugins.hlines.lines = limitLines(s);
  if (actual.length) {
    const tmax = actual[actual.length - 1].x;
    const matured = predSeries.filter((p) => p.x <= tmax).slice(-100);
    const errs = matured.map((p) => { const a = nearest(actual, p.x); return a && Math.abs(a.x - p.x) < 2 * (samplePeriod || 1) ? Math.abs(a.y - p.y) : null; }).filter((e) => e !== null);
    $("#predErr").textContent = errs.length ? `${fmtNum(errs.reduce((a, b) => a + b, 0) / errs.length, 3)} ${unit}` : "waiting…";
  } else $("#predErr").textContent = "n/a";
  chart.update("none");
}

/* ---------------------------------------------------------------- ML studio */
function datasetColumns() {
  const id = $("#mlDataset").value;
  return id === "live" ? KEYS : uploads[id]?.columns || [];
}

function buildMlStudio() {
  $("#mlAlgo").innerHTML = CFG.algorithms.map((a) => `<option value="${a.key}">${esc(a.label)}</option>`).join("");
  $("#mlAlgo").value = "random_forest";
  $("#mlAlgo").addEventListener("change", updateAlgoHint);
  updateAlgoHint();
  $("#mlDataset").addEventListener("change", refreshColumns);
  $("#mlTarget").addEventListener("change", refreshFeatureLocks);
  $("#mlHorizon").addEventListener("input", () => { refreshFeatureLocks(); updateHorizonHint(); });
  $("#mlUpload").addEventListener("change", uploadDataset);
  $("#mlTrainBtn").addEventListener("click", train);
  $("#mlRefresh").addEventListener("click", loadModels);
  refreshColumns();

  charts.mlTest = new Chart($("#mlTestChart"), {
    type: "line",
    data: { labels: [], datasets: [
      { label: "Actual", data: [], borderColor: C.accent, pointRadius: 0, borderWidth: 2 },
      { label: "Predicted", data: [], borderColor: C.blue, pointRadius: 0, borderWidth: 2, borderDash: [5, 3] }] },
    options: { responsive: true, maintainAspectRatio: false, animation: false,
      scales: { x: { grid: { color: C.grid }, ticks: { maxTicksLimit: 8 }, title: { display: true, text: "test sample" } }, y: { grid: { color: C.grid } } },
      plugins: { legend: { labels: { boxWidth: 12 } } } },
  });

  $("#predActivate").addEventListener("click", () => activateModel($("#predModel").value));
  $("#predStop").addEventListener("click", () => activateModel(null));
  $("#baselineBtn").addEventListener("click", learnBaseline);
  $("#baselineClear").addEventListener("click", async () => { await api("/api/health/baseline", { method: "DELETE" }); });
  $("#maintBtn").addEventListener("click", maintenanceDone);
  $("#srcScan").addEventListener("click", scanPorts);
  $("#srcApply").addEventListener("click", applySource);
}

function updateAlgoHint() {
  const a = CFG.algorithms.find((x) => x.key === $("#mlAlgo").value);
  const gpu = a.label.includes("GPU") ? " Uses the Orin GPU." : "";
  $("#algoHint").textContent = (a.fast ? "Trains in seconds." : "Slower to train — fine for a few thousand rows.") + gpu;
}

function updateHorizonHint() {
  const h = +$("#mlHorizon").value || 0;
  $("#horizonHint").textContent = h === 0 ? "0 = estimate the value now (virtual sensor)" :
    `predict ${h} samples ahead${samplePeriod && $("#mlDataset").value === "live" ? ` ≈ ${fmtDuration(h * samplePeriod)}` : ""}`;
}

function refreshColumns() {
  const cols = datasetColumns();
  const prevT = $("#mlTarget").value;
  $("#mlTarget").innerHTML = cols.map((c) => `<option value="${c}">${esc(sensorCfg(c)?.label || c)}</option>`).join("");
  $("#mlTarget").value = cols.includes(prevT) ? prevT : cols.includes("temperature") ? "temperature" : cols[cols.length - 1] || "";
  $("#mlFeatures").innerHTML = cols.map((c) => {
    const live = KEYS.includes(c);
    return `<label title="${live ? "" : "Not a live sensor: model can be trained but not used for live prediction"}"><input type="checkbox" value="${c}" checked> ${esc(sensorCfg(c)?.label || c)}${live ? "" : " *"}</label>`;
  }).join("");
  const id = $("#mlDataset").value;
  if (id !== "live") $("#datasetHint").textContent = `${uploads[id].filename}: ${uploads[id].rows} rows · * = column not available live`;
  refreshFeatureLocks();
}

function refreshFeatureLocks() {
  const t = $("#mlTarget").value, h = +$("#mlHorizon").value || 0;
  $$("#mlFeatures label").forEach((l) => {
    const cb = l.querySelector("input");
    const lock = cb.value === t && h === 0;
    if (lock) cb.checked = false;
    cb.disabled = lock; l.classList.toggle("disabled", lock);
  });
}

async function uploadDataset(e) {
  const f = e.target.files[0]; if (!f) return;
  const fd = new FormData(); fd.append("file", f);
  setMsg($("#mlMsg"), "Uploading…");
  try {
    const up = await api("/api/upload", { method: "POST", body: fd });
    uploads[up.id] = up;
    const opt = document.createElement("option"); opt.value = up.id; opt.textContent = `Uploaded: ${up.filename}`;
    $("#mlDataset").appendChild(opt); $("#mlDataset").value = up.id;
    refreshColumns();
    setMsg($("#mlMsg"), `Loaded ${up.rows} rows, ${up.columns.length} numeric columns.`, "ok");
  } catch (err) { setMsg($("#mlMsg"), err.message, "error"); }
  e.target.value = "";
}

async function train() {
  const features = [...$$("#mlFeatures input:checked")].map((c) => c.value);
  const body = {
    dataset: $("#mlDataset").value, algorithm: $("#mlAlgo").value, target: $("#mlTarget").value, features,
    lags: +$("#mlLags").value || 0, horizon: +$("#mlHorizon").value || 0, name: $("#mlName").value.trim() || undefined,
  };
  const btn = $("#mlTrainBtn"); btn.disabled = true; btn.textContent = "Training…";
  setMsg($("#mlMsg"), `Training ${$("#mlAlgo").selectedOptions[0].text}…`);
  try {
    const r = await api("/api/train", { method: "POST", body: JSON.stringify(body) });
    showResult(r.meta, r.test_plot);
    const few = r.meta.metrics.n_train < 500 ? ` Only ${r.meta.metrics.n_train} training rows — collect more data (covering normal and worn operation) for a reliable model.` : "";
    setMsg($("#mlMsg"), (r.meta.live_compatible ? `Trained in ${r.meta.metrics.train_seconds}s and activated for live prediction.` :
      `Trained in ${r.meta.metrics.train_seconds}s. Uses columns that are not live sensors, so it is saved but not activated.`) + few, few ? "" : "ok");
    loadModels();
  } catch (err) { setMsg($("#mlMsg"), err.message, "error"); }
  btn.disabled = false; btn.textContent = "Train & activate";
}

function showResult(meta, plot) {
  const m = meta.metrics;
  $("#mlResultName").textContent = meta.name;
  $("#mlMetrics").innerHTML = [["R²", fmtNum(m.r2, 3)], ["MAE", fmtNum(m.mae, 3)], ["RMSE", fmtNum(m.rmse, 3)], ["MAPE", m.mape == null ? "--" : m.mape + "%"]]
    .map(([k, v]) => `<div class="metric"><span>${k}</span><b>${v}</b></div>`).join("");
  if (plot) {
    charts.mlTest.data.labels = plot.actual.map((_, i) => i);
    charts.mlTest.data.datasets[0].data = plot.actual;
    charts.mlTest.data.datasets[1].data = plot.predicted;
    charts.mlTest.update();
  }
  const imp = meta.importances;
  $("#mlImportance").innerHTML = imp ? Object.entries(imp).map(([k, v]) =>
    `<div class="bar"><span>${esc(sensorCfg(k)?.label || k)}</span><div class="track"><div class="fill" style="width:${v * 100}%"></div></div><span class="num">${(v * 100).toFixed(1)}%</span></div>`).join("")
    : `<div class="muted">Not available for ${esc(meta.algorithm_label)}.</div>`;
}

async function loadModels() {
  let d;
  try { d = await api("/api/models"); } catch { return; }
  $("#modelTable").innerHTML = d.models.length ? d.models.map((m) => `
    <tr class="${m.name === d.active ? "active" : ""}">
      <td class="mono">${esc(m.name)} ${m.name === d.active ? '<span class="tag">live</span>' : ""}</td>
      <td>${esc(m.algorithm_label)}</td><td>${esc(m.target)}</td><td>${m.features.map(esc).join(", ")}</td>
      <td class="mono">${m.lags} / ${m.horizon}</td><td class="mono">${fmtNum(m.metrics.r2, 3)}</td><td class="mono">${fmtNum(m.metrics.mae, 3)}</td>
      <td class="small muted">${esc(m.created)}</td>
      <td style="white-space:nowrap">
        <button class="btn ghost" data-view="${esc(m.name)}">View</button>
        ${m.live_compatible ? `<button class="btn" data-act="${esc(m.name)}">Use</button>` : ""}
        <button class="btn ghost danger" data-del="${esc(m.name)}">Delete</button></td>
    </tr>`).join("") : `<tr><td colspan="9" class="muted">No models yet — train one above.</td></tr>`;
  $$("#modelTable [data-act]").forEach((b) => b.onclick = () => activateModel(b.dataset.act));
  $$("#modelTable [data-del]").forEach((b) => b.onclick = async () => {
    if (!confirm(`Delete model ${b.dataset.del}?`)) return;
    await api("/api/models/" + encodeURIComponent(b.dataset.del), { method: "DELETE" }); loadModels();
  });
  $$("#modelTable [data-view]").forEach((b) => b.onclick = () => showResult(d.models.find((m) => m.name === b.dataset.view), null));

  const live = d.models.filter((m) => m.live_compatible);
  $("#predModel").innerHTML = live.length ? live.map((m) =>
    `<option value="${esc(m.name)}" ${m.name === d.active ? "selected" : ""}>${esc(m.algorithm_label)} → ${esc(m.target)} (h=${m.horizon}, R² ${fmtNum(m.metrics.r2, 2)})</option>`).join("")
    : `<option value="">no trained models</option>`;
}

async function activateModel(name) {
  try { await api("/api/models/activate", { method: "POST", body: JSON.stringify({ name: name || null }) }); }
  catch (e) { alert(e.message); }
  predSeries.length = 0; loadModels();
}

/* ---------------------------------------------------------------- health actions */
async function learnBaseline() {
  try {
    const r = await api("/api/health/baseline", { method: "POST", body: JSON.stringify({ samples: +$("#baselineN").value }) });
    $("#baselineText").textContent = `Learned from ${r.samples} samples.`;
  } catch (e) { $("#baselineText").textContent = e.message; }
}
async function maintenanceDone() {
  if (!confirm("Record maintenance as done? This resets the health trend and RUL estimate.")) return;
  await api("/api/maintenance", { method: "POST" });
  hiSeries.length = 0; projection.length = 0;
}

/* ---------------------------------------------------------------- source settings */
async function scanPorts() {
  try {
    const d = await api("/api/ports");
    $("#srcPort").innerHTML = `<option value="auto">auto-detect${d.suggested ? ` (${d.suggested})` : ""}</option>` +
      d.ports.map((p) => `<option value="${esc(p.device)}">${esc(p.device)} — ${esc(p.description)}</option>`).join("");
  } catch {}
}
async function applySource() {
  try {
    const s = await api("/api/source", { method: "POST", body: JSON.stringify({ mode: $("#srcMode").value, port: $("#srcPort").value }) });
    setMsg($("#srcMsg"), `Switched to ${s.type}.`, "ok");
  } catch (e) { setMsg($("#srcMsg"), e.message, "error"); }
}

init().catch((e) => { document.body.insertAdjacentHTML("afterbegin", `<p style="color:#f87171;padding:20px">Failed to start: ${esc(e.message)}</p>`); });
