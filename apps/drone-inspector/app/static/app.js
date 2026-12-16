// Drone Inspector console (plain JavaScript, no build step, no internet).
'use strict';
const $ = (s, el = document) => el.querySelector(s);
const $$ = (s, el = document) => [...el.querySelectorAll(s)];
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const css = (name) => getComputedStyle(document.documentElement).getPropertyValue(name).trim();

const S = {
  status: {}, mission: {}, waypoints: [], captures: new Map(), world: [], reports: [],
  sel: -1, filter: 'all', step: 50, turn: 45, people: [], tab: 'fly', missionName: '',
};

// ---------------------------------------------------------------- helpers
async function api(path, opts = {}) {
  const r = await fetch(path, { headers: { 'Content-Type': 'application/json' }, ...opts });
  const data = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(data.detail || r.statusText);
  return data;
}
const post = (path, body) => api(path, { method: 'POST', body: JSON.stringify(body || {}) });
let toastTimer;
function toast(msg, err) {
  const t = $('#toast');
  t.textContent = msg; t.className = 'toast' + (err ? ' err' : ''); t.hidden = false;
  clearTimeout(toastTimer); toastTimer = setTimeout(() => (t.hidden = true), err ? 5000 : 2600);
}
const fmtDur = (s) => { s = Math.max(0, Math.round(s)); return s >= 60 ? `${Math.floor(s / 60)} min ${String(s % 60).padStart(2, '0')} s` : `${s} s`; };
const yawDeg = (y) => Math.round(((+y % 360) + 360) % 360);

async function command(action, value) {
  try {
    await post('/api/command', { action, value, speed: +$('#m-speed').value || undefined });
    return true;
  } catch (e) { toast(e.message, true); return false; }
}

// ---------------------------------------------------------------- theme / tabs
$('#themeBtn').onclick = () => {
  const t = document.documentElement.getAttribute('data-theme') === 'dark' ? 'light' : 'dark';
  document.documentElement.setAttribute('data-theme', t);
  localStorage.setItem('edgeai.drone.theme', t);
  drawAll();
};
function setTab(name) {
  if (!$('#v-' + name)) name = 'fly';
  S.tab = name;
  $$('#tabs button').forEach((b) => b.classList.toggle('on', b.dataset.tab === name));
  $$('.view').forEach((v) => v.classList.toggle('on', v.id === 'v-' + name));
  if (location.hash !== '#' + name) history.replaceState(null, '', location.pathname + location.search + '#' + name);
  if (name === 'reports') loadReports();
  if (name === 'findings') renderFindings();
  requestAnimationFrame(drawAll);
}
$$('#tabs button').forEach((b) => (b.onclick = () => setTab(b.dataset.tab)));
$('#homeLogo').onclick = (e) => { e.preventDefault(); setTab('fly'); window.scrollTo(0, 0); };
window.addEventListener('hashchange', () => setTab(location.hash.slice(1)));

// ---------------------------------------------------------------- live link
let ws;
function connectWS() {
  ws = new WebSocket(`${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/ws`);
  ws.onopen = () => { $('#video').src = '/video_feed?' + Date.now(); };
  ws.onmessage = (ev) => {
    const m = JSON.parse(ev.data);
    if (m.type === 'hello') { $('#log').innerHTML = ''; (m.logs || []).forEach(addLog); applyStatus(m); }
    else if (m.type === 'telemetry') applyStatus(m);
    else if (m.type === 'log') addLog(m);
    else if (m.type === 'mission') applyMission(m);
    else if (m.type === 'capture') { flash(); upsert(m.record); }
    else if (m.type === 'classification') upsert(m.record);
    else if (m.type === 'people') setPeople(m.people);
  };
  ws.onclose = () => {
    S.status.connected = false; S.status.server = false;
    $('#c-link').className = 'chip'; $('#c-link span').textContent = 'app offline';
    $('#h-live').textContent = 'NO LINK'; $('#h-live').className = 'live';
    setTimeout(connectWS, 1500);
  };
}

function applyStatus(s) {
  S.status = { ...s, server: true };
  const t = s.telemetry || {}, p = s.pose || {}, sim = s.mode === 'simulator';
  // header chips
  $('#c-mode').textContent = sim ? 'Simulator' : 'DJI Tello';
  $('#c-mode').className = 'chip ' + (sim ? 'sim' : 'tello');
  $('#c-link').className = 'chip' + (s.connected ? (s.flying ? ' on flying' : ' on') : '');
  $('#c-link span').textContent = !s.connected ? 'not connected' : s.flying ? 'flying' : 'connected';
  const b = t.battery;
  $('#c-batt span').textContent = b != null ? b + '%' : '--%';
  $('#c-batt-fill').setAttribute('width', b != null ? (16 * b) / 100 : 0);
  $('#c-batt').className = 'chip' + (b != null && b < (s.limits || {}).min_battery ? ' low' : b != null ? ' on' : '');
  // HUD
  $('#h-live').textContent = s.connected ? (s.flying ? 'IN FLIGHT' : 'LIVE') : 'NO LINK';
  $('#h-live').className = 'live' + (s.connected ? ' on' : '');
  $('#fpv').classList.toggle('nolink', !s.connected);   // no picture yet: only the message, no flight HUD
  $('#h-fps').textContent = s.connected && s.video ? `${s.video.fps} fps` : '';
  $('#h-mode').textContent = sim ? 'SIMULATOR' : 'DJI TELLO';
  $('#h-alt').textContent = s.connected ? (t.height ?? Math.round(p.z || 0)) : '--';
  $('#h-spd').textContent = s.connected ? (t.speed ?? 0) : '--';
  drawTape(p.yaw || 0);
  // instruments
  const arc = $('#i-batt-arc'), C = 2 * Math.PI * 27;
  arc.style.strokeDasharray = C; arc.style.strokeDashoffset = C * (1 - (b || 0) / 100);
  arc.style.stroke = b == null ? css('--faint') : b < 25 ? css('--crit') : b < 50 ? css('--warn') : css('--ok');
  $('#i-batt-v').textContent = b ?? '--';
  $('#i-hdg').textContent = yawDeg(p.yaw || 0) + '°';
  $('#i-needle').style.transform = `rotate(${p.yaw || 0}deg)`;
  $('#i-h').textContent = t.height != null ? t.height + ' cm' : '--';
  $('#i-temp').textContent = t.temperature != null ? t.temperature + ' °C' : '--';
  $('#i-ft').textContent = t.flight_time != null ? fmtDur(t.flight_time) : '--';
  $('#i-pos').textContent = s.connected ? `${Math.round(p.x || 0)} · ${Math.round(p.y || 0)} cm` : '--';
  $('#i-att').textContent = t.pitch != null ? `${t.pitch}° · ${t.roll}°` : '--';
  $('#i-tof').textContent = t.tof != null ? t.tof + ' cm' : '--';
  // buttons
  const running = ['running', 'paused', 'aborting'].includes((s.mission || {}).state);
  $('#b-connect').textContent = s.connected ? 'Connected' : 'Connect';
  $('#b-connect').disabled = !!s.connected;
  $('#b-takeoff').disabled = !s.connected || s.flying || running;
  $('#b-capture').disabled = !s.connected;
  $('#m-start').disabled = running;
  // setup tab
  $('#mode-tello').classList.toggle('on', !sim); $('#mode-sim').classList.toggle('on', sim);
  $('#b-recharge').hidden = !sim;
  $('#b-disconnect').disabled = !s.connected || s.flying;
  renderLimits(s);
  if (s.people) setPeople(s.people.people || [], true);
  if (s.mission) applyMission(s.mission, true);
  drawMini();
  if (S.tab === 'plan') drawPlan();
}

function applyMission(m, quiet) {
  S.mission = m;
  const st = m.state || 'idle';
  const running = ['running', 'paused', 'aborting'].includes(st);
  $('#ms-state').textContent = st; $('#ms-state').className = 'state ' + st;
  const pr = m.progress || {};
  $('#ms-name').textContent = m.name ? m.name : 'No mission running';
  const total = pr.total || 1;
  const frac = st === 'completed' ? 1 : running ? Math.max(0.03, (pr.index + 1) / (total + 1)) : 0;
  $('#ms-bar').style.width = frac * 100 + '%';
  $('#ms-step').textContent = running ? `${pr.step || ''}${pr.index >= 0 && pr.index < total ? ` · waypoint ${pr.index + 1} of ${total}` : ''}`
    : st === 'completed' ? 'Mission complete. See Findings and Reports.' : st === 'failed' ? 'Mission failed: see the flight log.'
      : st === 'aborted' ? 'Mission aborted, drone landed.' : 'Plan one in the Plan tab, or fly with the pad.';
  $('#h-step').textContent = running ? (st === 'paused' ? 'PAUSED · hovering' : pr.step || '') : '';
  $('#ms-pause').disabled = st !== 'running';
  $('#ms-resume').disabled = st !== 'paused';
  $('#ms-abort').disabled = !running;
  $('#m-start').disabled = running;
  $$('#wp-table tbody tr').forEach((tr, i) => {
    tr.classList.toggle('active', running && i === pr.index && m.name === $('#m-name').value);
    tr.classList.toggle('done', running && i < pr.index && m.name === $('#m-name').value);
  });
  if (!quiet) { drawMini(); if (S.tab === 'plan') drawPlan(); if (st === 'completed') loadReports(); }
}

// ---------------------------------------------------------------- HUD
function drawTape(yaw) {
  const el = $('#h-tape'), w = el.parentElement.clientWidth, ppd = 3;
  let html = '';
  const y0 = Math.floor((yaw - w / ppd / 2) / 5) * 5;
  for (let d = y0; d <= yaw + w / ppd / 2; d += 5) {
    const x = w / 2 + (d - yaw) * ppd, dd = yawDeg(d);
    if (dd % 30 === 0) html += `<span style="left:${x}px">${dd === 0 ? 'F' : dd}</span>`;
    else if (dd % 15 === 0) html += `<span style="left:${x}px;opacity:.6">·</span>`;
  }
  el.innerHTML = html;
  $('#h-hdg').textContent = String(yawDeg(yaw)).padStart(3, '0') + '°';
}
function setPeople(list, quiet) {
  S.people = list || [];
  $('#overlay').innerHTML = S.people.map((p) => `<rect x="${p.x}" y="${p.y}" width="${p.w}" height="${p.h}"/>`
    + `<text x="${p.x + 0.005}" y="${Math.max(0.03, p.y - 0.008)}">PERSON ${Math.round(p.score * 100)}%</text>`).join('');
  $('#h-person').hidden = !S.people.length;
  if (!quiet && S.people.length && S.status.flying) addLog({ level: 'warning', msg: 'Person in camera view - keep clear of the drone' });
}
function flash() { const f = $('#flash'); f.classList.add('go'); setTimeout(() => f.classList.remove('go'), 40); }

// ---------------------------------------------------------------- maps
// world: x forward = screen up, y left = screen left
function mapView(cv, pts, fit) {
  const W = cv.width, H = cv.height;
  let midX = 0, midY = 0, sc;
  if (fit === 'fence') {
    const f = (S.status.limits || {}).geofence_cm || 600;
    sc = Math.min(H / (2 * f + 120), W / (2 * f + 120));
    // centre on the fence, slightly ahead of home (most machines are in front)
  } else {
    const xs = pts.map((p) => +p.x || 0), ys = pts.map((p) => +p.y || 0);
    midX = (Math.min(...xs) + Math.max(...xs)) / 2; midY = (Math.min(...ys) + Math.max(...ys)) / 2;
    const hx = Math.max(150, (Math.max(...xs) - Math.min(...xs)) / 2) + 80;
    const hy = Math.max(150, (Math.max(...ys) - Math.min(...ys)) / 2) + 80;
    sc = Math.min(H / 2 / hx, W / 2 / hy);
  }
  const toS = (x, y) => [W / 2 - (y - midY) * sc, H / 2 - (x - midX) * sc];
  const toW = (sx, sy) => [midX + (H / 2 - sy) / sc, midY + (W / 2 - sx) / sc];
  return { W, H, sc, toS, toW };
}
function drawMap(cv, v, opts) {
  const g = cv.getContext('2d'), { W, H, sc, toS } = v;
  const line = css('--line'), muted = css('--muted'), accent = css('--accent'), ok = css('--ok'), text = css('--text');
  g.clearRect(0, 0, W, H);
  // 1 m grid
  g.strokeStyle = line; g.lineWidth = 1;
  const span = Math.ceil(Math.max(W, H) / sc / 100 + 4) * 100;
  for (let m = -span; m <= span; m += 100) {
    const [a] = toS(0, m); g.beginPath(); g.moveTo(a, 0); g.lineTo(a, H); g.stroke();
    const [, b] = toS(m, 0); g.beginPath(); g.moveTo(0, b); g.lineTo(W, b); g.stroke();
  }
  // geofence
  const f = (S.status.limits || {}).geofence_cm || 600;
  const [fx0, fy0] = toS(f, f), [fx1, fy1] = toS(-f, -f);
  g.strokeStyle = css('--crit'); g.globalAlpha = 0.55; g.setLineDash([6, 6]);
  g.strokeRect(fx0, fy0, fx1 - fx0, fy1 - fy0); g.setLineDash([]); g.globalAlpha = 1;
  // simulator machines
  if (opts.assets) S.world.forEach((a) => {
    const [x, y] = toS(a.x, a.y), r = Math.max(8, 60 * sc);
    g.fillStyle = muted; g.globalAlpha = 0.28; g.fillRect(x - r, y - r, 2 * r, 2 * r); g.globalAlpha = 1;
    g.fillStyle = muted; g.font = '11px system-ui'; g.textAlign = 'center'; g.fillText(a.name, x, y + r + 13); g.textAlign = 'left';
  });
  // flown track
  const track = opts.track || [];
  if (track.length > 1) {
    g.strokeStyle = css('--warn'); g.globalAlpha = 0.6; g.lineWidth = 2; g.beginPath();
    track.forEach((p, i) => { const [x, y] = toS(p.x, p.y); i ? g.lineTo(x, y) : g.moveTo(x, y); }); g.stroke(); g.globalAlpha = 1;
  }
  // planned route
  const wps = opts.waypoints || [];
  if (wps.length) {
    g.strokeStyle = ok; g.globalAlpha = 0.65; g.lineWidth = 2; g.setLineDash([8, 5]); g.beginPath();
    g.moveTo(...toS(0, 0)); wps.forEach((w) => g.lineTo(...toS(+w.x, +w.y)));
    if (opts.returnHome) g.lineTo(...toS(0, 0));
    g.stroke(); g.setLineDash([]); g.globalAlpha = 1;
  }
  // home
  const [hx, hy] = toS(0, 0);
  g.fillStyle = accent; g.beginPath(); g.roundRect ? g.roundRect(hx - 8, hy - 8, 16, 16, 4) : g.rect(hx - 8, hy - 8, 16, 16); g.fill();
  g.fillStyle = css('--accent-ink'); g.font = 'bold 10px system-ui'; g.textAlign = 'center'; g.fillText('H', hx, hy + 3.5);
  g.strokeStyle = accent; g.beginPath(); g.moveTo(hx, hy - 10); g.lineTo(hx, hy - 22); g.stroke();
  g.fillStyle = accent; g.fillText('F', hx, hy - 26);
  // waypoints
  const pr = S.mission.progress || {}, running = ['running', 'paused'].includes(S.mission.state);
  wps.forEach((w, i) => {
    const [x, y] = toS(+w.x, +w.y), yaw = (+w.yaw || 0) * Math.PI / 180, L = 26;
    g.strokeStyle = css('--warn'); g.lineWidth = 2; g.beginPath(); g.moveTo(x, y);
    const ex = x + Math.sin(yaw) * L, ey = y - Math.cos(yaw) * L;    // clockwise yaw from "up"
    g.lineTo(ex, ey); g.stroke();
    g.beginPath(); g.arc(ex, ey, 3, 0, 7); g.fillStyle = css('--warn'); g.fill();
    const active = running && pr.index === i && opts.live;
    g.fillStyle = active || i === S.sel && opts.editable ? ok : css('--surface');
    g.strokeStyle = ok; g.lineWidth = 2; g.beginPath(); g.arc(x, y, opts.small ? 8 : 11, 0, 7); g.fill(); g.stroke();
    g.fillStyle = active || i === S.sel && opts.editable ? css('--accent-ink') : text;
    g.font = `bold ${opts.small ? 10 : 11}px system-ui`; g.textAlign = 'center'; g.fillText(i + 1, x, y + 4);
    if (!opts.small) { g.textAlign = 'left'; g.fillStyle = muted; g.font = '11.5px system-ui'; g.fillText(w.name || '', x + 15, y - 9); }
  });
  g.textAlign = 'left';
  // drone
  const p = S.status.pose;
  if (p && S.status.connected) {
    const [x, y] = toS(p.x, p.y);
    g.save(); g.translate(x, y); g.rotate((p.yaw || 0) * Math.PI / 180);
    g.fillStyle = S.status.flying ? css('--warn') : muted;
    g.beginPath(); g.moveTo(0, -12); g.lineTo(9, 9); g.lineTo(0, 4); g.lineTo(-9, 9); g.closePath(); g.fill();
    g.restore();
  }
}
function drawMini() {
  const cv = $('#miniMap');
  const p = S.status.pose || { x: 0, y: 0 };
  const wps = S.mission.waypoints && S.mission.waypoints.length && ['running', 'paused'].includes(S.mission.state) ? S.mission.waypoints : S.waypoints;
  const pts = [{ x: 0, y: 0 }, p, ...wps, ...S.world];
  drawMap(cv, mapView(cv, pts), { waypoints: wps, assets: true, small: true, live: true, returnHome: $('#m-home').checked });
}
function drawPlan() {
  const cv = $('#planMap');
  drawMap(cv, planView(), { waypoints: S.waypoints, assets: true, editable: true, live: true, returnHome: $('#m-home').checked });
}
const planView = () => mapView($('#planMap'), [], 'fence');
function drawAll() { drawMini(); drawPlan(); drawTape((S.status.pose || {}).yaw || 0); }

// ---------------------------------------------------------------- plan editor
(function planEditor() {
  const cv = $('#planMap');
  let drag = -1, moved = false;
  const pos = (e) => {
    const r = cv.getBoundingClientRect();
    return [(e.clientX - r.left) * (cv.width / r.width), (e.clientY - r.top) * (cv.height / r.height)];
  };
  const hit = (sx, sy) => {
    const v = planView();
    return S.waypoints.findIndex((w) => { const [x, y] = v.toS(+w.x, +w.y); return Math.hypot(x - sx, y - sy) < 14; });
  };
  cv.addEventListener('pointerdown', (e) => {
    const [sx, sy] = pos(e); const i = hit(sx, sy);
    moved = false;
    if (i >= 0) { drag = i; S.sel = i; cv.setPointerCapture(e.pointerId); renderTable(); }
  });
  cv.addEventListener('pointermove', (e) => {
    const [sx, sy] = pos(e);
    if (drag < 0) { cv.style.cursor = hit(sx, sy) >= 0 ? 'grab' : 'crosshair'; return; }
    moved = true;
    const [wx, wy] = planView().toW(sx, sy);
    S.waypoints[drag].x = Math.round(wx / 10) * 10; S.waypoints[drag].y = Math.round(wy / 10) * 10;
    cv.style.cursor = 'grabbing'; drawPlan(); syncRow(drag);
  });
  cv.addEventListener('pointerup', (e) => {
    const [sx, sy] = pos(e);
    if (drag >= 0) { drag = -1; if (moved) planChanged(); return; }
    // click on empty map → new waypoint, camera pointed at the nearest simulator machine
    const [wx, wy] = planView().toW(sx, sy);
    const w = { name: `Point ${S.waypoints.length + 1}`, x: Math.round(wx / 10) * 10, y: Math.round(wy / 10) * 10, z: 100, yaw: 0, photos: 1, settle: 2 };
    const near = S.world.map((a) => ({ a, d: Math.hypot(a.x - w.x, a.y - w.y) })).sort((a, b) => a.d - b.d)[0];
    if (near && near.d < 350) {
      w.name = near.a.name;
      w.yaw = yawDeg(Math.atan2(-(near.a.y - w.y), near.a.x - w.x) * 180 / Math.PI);
    }
    S.waypoints.push(w); S.sel = S.waypoints.length - 1; renderTable(); planChanged();
  });
  cv.addEventListener('wheel', (e) => {
    const [sx, sy] = pos(e); const i = hit(sx, sy);
    if (i < 0) return;
    e.preventDefault();
    S.waypoints[i].yaw = yawDeg((+S.waypoints[i].yaw || 0) + (e.deltaY > 0 ? 15 : -15));
    S.sel = i; syncRow(i); drawPlan(); planChanged();
  }, { passive: false });
})();

function renderTable() {
  const tb = $('#wp-table tbody'); tb.innerHTML = '';
  S.waypoints.forEach((w, i) => {
    const tr = document.createElement('tr');
    tr.className = i === S.sel ? 'sel' : '';
    tr.innerHTML = `<td>${i + 1}</td><td><input data-k="name" value="${esc(w.name || '')}"></td>`
      + ['x', 'y', 'z', 'yaw', 'photos'].map((k) => `<td class="n"><input data-k="${k}" type="number" step="${k === 'photos' ? 1 : 10}" value="${w[k] ?? ''}"></td>`).join('')
      + '<td><button class="del" title="Remove">✕</button></td>';
    tr.querySelectorAll('input').forEach((inp) => {
      inp.addEventListener('focus', () => { S.sel = i; $$('#wp-table tbody tr').forEach((r, j) => r.classList.toggle('sel', j === i)); drawPlan(); });
      inp.addEventListener('input', () => { const k = inp.dataset.k; w[k] = k === 'name' ? inp.value : +inp.value; planChanged(); });
    });
    tr.querySelector('.del').onclick = () => { S.waypoints.splice(i, 1); S.sel = -1; renderTable(); planChanged(); };
    tb.appendChild(tr);
  });
  planChanged();
}
function syncRow(i) {
  const tr = $$('#wp-table tbody tr')[i]; if (!tr) return;
  ['x', 'y', 'yaw'].forEach((k) => { const inp = tr.querySelector(`[data-k="${k}"]`); if (inp) inp.value = S.waypoints[i][k]; });
  $$('#wp-table tbody tr').forEach((r, j) => r.classList.toggle('sel', j === i));
}
function getMission() {
  return { name: $('#m-name').value.trim() || 'Inspection', speed: +$('#m-speed').value || 40, return_home: $('#m-home').checked,
    waypoints: S.waypoints.map((w) => ({ ...w })) };
}
function setMission(m) {
  $('#m-name').value = m.name || 'Inspection';
  $('#m-speed').value = m.speed || 40;
  $('#m-home').checked = m.return_home !== false;
  S.waypoints = (m.waypoints || []).map((w) => ({ photos: 1, settle: 2, z: 100, yaw: 0, ...w }));
  S.sel = -1; renderTable();
}
/** Flight time and battery estimate (Tello: about 13 min hover on a full battery). */
function estimate(m) {
  let dist = 0, t = 5 + 4, last = { x: 0, y: 0, z: 80 }, yaw = 0;
  const legs = [...m.waypoints]; if (m.return_home && legs.length) legs.push({ x: 0, y: 0, z: last.z, yaw: 0, photos: 0, settle: 0, home: true });
  for (const w of legs) {
    const d = Math.hypot(w.x - last.x, w.y - last.y, (w.z ?? 100) - last.z);
    dist += d; t += d / m.speed + Math.ceil(d / 300) * 1.2;
    const turn = Math.abs((((w.yaw || 0) - yaw + 540) % 360) - 180);
    t += turn > 2 ? 1 + turn / 60 : 0; yaw = w.yaw || 0;
    t += (w.settle ?? 2) + (w.photos ?? 1) * 0.8;
    last = { x: w.x, y: w.y, z: w.z ?? 100 };
  }
  return { dist, time: t, battery: Math.ceil((t / 60) * 7.7 + 3) };
}
let validTimer;
function planChanged() {
  drawPlan(); drawMini();
  const m = getMission();
  const e = estimate(m), b = (S.status.telemetry || {}).battery;
  const short = b != null && b - e.battery < ((S.status.limits || {}).land_battery || 12);
  $('#m-est').innerHTML = `<div><span>Waypoints</span><b>${m.waypoints.length}</b></div><div><span>Distance</span><b>${(e.dist / 100).toFixed(1)} m</b></div>`
    + `<div><span>Flight time</span><b>${Math.floor(e.time / 60)}:${String(Math.round(e.time % 60)).padStart(2, '0')} min</b></div><div><span>Battery use</span><b class="${short ? 'bad' : ''}">~${e.battery}%</b></div>`;
  clearTimeout(validTimer);
  validTimer = setTimeout(async () => {
    const el = $('#m-valid');
    if (!m.waypoints.length) { el.className = 'valid'; el.textContent = 'Add waypoints: click the map next to each machine.'; return; }
    try {
      const r = await post('/api/mission/validate', m);
      el.className = 'valid ' + (r.ok && !short ? 'ok' : 'bad');
      el.textContent = !r.ok ? '✕ ' + r.error : short ? `✕ Not enough battery: about ${e.battery}% needed, ${b}% left.` : '✓ Plan is inside the geofence and height limits.';
    } catch (err) { el.className = 'valid bad'; el.textContent = err.message; }
  }, 250);
}
['#m-name', '#m-speed'].forEach((s) => $(s).addEventListener('input', planChanged));
$('#m-home').addEventListener('change', planChanged);
$('#wp-add').onclick = () => {
  const l = S.waypoints[S.waypoints.length - 1] || { x: 0, y: 0, z: 100 };
  S.waypoints.push({ name: `Point ${S.waypoints.length + 1}`, x: +l.x + 100, y: +l.y, z: +l.z || 100, yaw: 0, photos: 1, settle: 2 });
  S.sel = S.waypoints.length - 1; renderTable();
};
$('#wp-here').onclick = () => {
  const p = S.status.pose || {};
  if (!S.status.connected) return toast('Connect the drone first', true);
  S.waypoints.push({ name: `Point ${S.waypoints.length + 1}`, x: Math.round(p.x || 0), y: Math.round(p.y || 0),
    z: Math.round(p.z > 30 ? p.z : 100), yaw: yawDeg(p.yaw || 0), photos: 1, settle: 2 });
  S.sel = S.waypoints.length - 1; renderTable();
};
async function loadMissionList(select) {
  const names = await api('/api/missions');
  $('#m-select').innerHTML = names.map((n) => `<option ${n === select ? 'selected' : ''}>${esc(n)}</option>`).join('');
  return names;
}
async function loadMission(name) {
  const m = await api(`/api/missions/${encodeURIComponent(name)}`);
  setMission(m); S.missionName = name; return m;
}
$('#m-load').onclick = () => $('#m-select').value && loadMission($('#m-select').value).then(() => toast('Mission loaded')).catch((e) => toast(e.message, true));
$('#m-new').onclick = () => { setMission({ name: 'New inspection', speed: 40, return_home: true, waypoints: [] }); S.missionName = ''; };
$('#m-save').onclick = async () => {
  const m = getMission();
  const name = (prompt('Save mission as', S.missionName || m.name.replace(/[^\w-]+/g, '_')) || '').trim();
  if (!name) return;
  try { const r = await post(`/api/missions/${encodeURIComponent(name)}`, m); S.missionName = r.name; await loadMissionList(r.name); toast('Saved'); }
  catch (e) { toast(e.message, true); }
};
$('#m-del').onclick = async () => {
  const n = $('#m-select').value;
  if (!n || !confirm(`Delete the saved mission "${n}"?`)) return;
  await api(`/api/missions/${encodeURIComponent(n)}`, { method: 'DELETE' }); await loadMissionList(); toast('Deleted');
};
$('#m-start').onclick = () => startMission();
async function startMission() {
  const m = getMission();
  if (!m.waypoints.length) { setTab('plan'); return toast('The mission has no waypoints yet', true); }
  const go = await preflight('Start mission: ' + m.name, 'Start mission');
  if (!go) return;
  try { await post('/api/mission/start', m); setTab('fly'); toast('Mission started'); }
  catch (e) { toast(e.message, true); }
}

// ---------------------------------------------------------------- pre-flight
function preflight(title, goLabel) {
  return new Promise(async (resolve) => {
    let r;
    try { r = await api('/api/preflight'); } catch (e) { toast(e.message, true); return resolve(false); }
    $('#pf-title').textContent = title || 'Pre-flight checklist';
    $('#pf-list').innerHTML = r.checks.map((c) => `<li class="${c.state}"><i class="ic">${c.state === 'ok' ? '✓' : c.state === 'warn' ? '!' : '✕'}</i><b>${esc(c.title)}</b><span>${esc(c.detail)}</span></li>`).join('');
    $('#pf-note').textContent = r.overall === 'fail' ? 'Fix the red items first.' : r.overall === 'warn' ? 'Amber items: check them, then continue if it is safe.' : 'All checks passed.';
    const go = $('#pf-go'); go.textContent = goLabel || 'Take off'; go.disabled = !r.ok;
    const m = $('#preflight'); m.hidden = false; go.focus();
    const done = (v) => { m.hidden = true; go.onclick = $('#pf-cancel').onclick = null; resolve(v); };
    go.onclick = () => done(true); $('#pf-cancel').onclick = () => done(false);
  });
}

// ---------------------------------------------------------------- findings
function upsert(rec) {
  if (!rec) return;
  S.captures.set(rec.id, rec);
  renderFindings();
}
const sevOf = (r) => (r.result ? r.result.severity : r.status === 'error' ? 'error' : 'pending');
function renderFindings() {
  const recs = [...S.captures.values()].sort((a, b) => (a.id < b.id ? 1 : -1));
  const n = { critical: 0, warning: 0, ok: 0, review: 0 };
  recs.forEach((r) => { if (r.result) { n[r.result.severity] = (n[r.result.severity] || 0) + 1; if (r.result.review) n.review++; } });
  $('#s-all').textContent = recs.length; $('#s-crit').textContent = n.critical; $('#s-warn').textContent = n.warning;
  $('#s-ok').textContent = n.ok; $('#s-rev').textContent = n.review;
  $('#tab-badge').hidden = !n.critical; $('#tab-badge').textContent = n.critical;
  if (S.tab !== 'findings') return;
  const f = S.filter;
  const shown = recs.filter((r) => f === 'all' || (f === 'review' ? r.result && r.result.review : sevOf(r) === f));
  $('#gallery').innerHTML = shown.length ? shown.map(shot).join('') : `<p class="empty">${recs.length ? 'Nothing matches this filter.' : 'No captures yet. Fly a mission or press Capture.'}</p>`;
  $$('#gallery .shot').forEach((el) => (el.onclick = () => openDetail(el.dataset.id)));
  api('/api/assets').then((list) => {
    $('#assets').innerHTML = list.length ? list.map((a) => `<div class="asset" data-id="${esc(a.last_id)}"><img src="${esc(a.image_url)}" alt="" loading="lazy">
      <div><b>${esc(a.name)}</b><span class="sev ${a.severity}">${a.severity}</span> <span class="small">${esc(a.title)}</span>
      <p>${a.inspections} inspection${a.inspections > 1 ? 's' : ''} · last ${esc(a.last_time.slice(5, 16))}</p></div></div>`).join('')
      : '<p class="empty">No machine inspected yet.</p>';
    $$('#assets .asset').forEach((el) => (el.onclick = () => openDetail(el.dataset.id)));
  }).catch(() => {});
}
function shot(r) {
  const res = r.result, sev = sevOf(r);
  const label = r.status === 'classifying' ? '<span class="pending">analysing…</span>'
    : r.status === 'error' ? `<span style="color:var(--crit)">error: ${esc(r.error || '')}</span>`
      : `${esc(res.title)} · ${(res.confidence * 100).toFixed(0)}%`;
  return `<div class="shot ${sev}" data-id="${esc(r.id)}"><div class="im"><img src="${esc(r.image_url)}" loading="lazy" alt="">
    ${res ? `<span class="sev ${res.review ? 'review' : sev}">${res.review ? 'review' : sev}</span>` : ''}</div>
    <div class="bd"><b>${esc(r.waypoint || '')}</b><p>${label}</p><p>${esc(r.time)}${res ? ` · ${esc(res.backend)} ${res.latency_ms ?? ''} ms` : ''}</p></div></div>`;
}
function openDetail(id) {
  const r = S.captures.get(id); if (!r) return;
  const res = r.result, p = r.pose;
  $('#d-img').src = r.image_url;
  $('#d-boxes').innerHTML = res && res.regions ? res.regions.map((b) => `<rect x="${b.x}" y="${b.y}" width="${b.w}" height="${b.h}"/>`).join('') : '';
  $('#d-info').innerHTML = `<h2>${esc(r.waypoint || '')}</h2>
    <p class="muted small">${esc(r.time)}${p ? ` · x ${p.x} · y ${p.y} · z ${p.z} cm · heading ${p.yaw}°` : ''}${r.battery != null ? ` · battery ${r.battery}%` : ''}</p>
    ${res ? `<p><span class="sev ${res.severity}">${res.severity}</span> ${res.review ? '<span class="sev review">needs review</span>' : ''} <b style="font-size:16px">${esc(res.title)}</b></p>
      <p>${esc(res.description || '')}</p>
      ${res.regions && res.regions.length ? '<p class="muted small">Yellow boxes: the image areas behind this result.</p>' : ''}
      <div class="action"><b>Recommended action:</b> ${esc(res.action || '—')}</div>
      ${Object.entries(res.scores || {}).map(([k, v]) => `<div class="score"><span>${esc(k)}</span><div><i style="width:${v * 100}%"></i></div><b>${(v * 100).toFixed(0)}%</b></div>`).join('')}
      <p class="muted small">Model: ${esc(res.backend)} · ${res.latency_ms ?? '?'} ms${res.fallback_from ? ' · fell back from ' + esc(res.fallback_from.join(', ')) : ''}</p>`
    : `<p>${esc(r.status)}</p>`}
    <div class="row"><button class="btn sm ghost danger" id="d-del">Delete photo</button></div>`;
  $('#d-del').onclick = async () => {
    if (!confirm('Delete this capture?')) return;
    await api(`/api/captures/${encodeURIComponent(id)}`, { method: 'DELETE' });
    S.captures.delete(id); $('#detail').hidden = true; renderFindings();
  };
  $('#detail').hidden = false;
}
$('#d-close').onclick = () => ($('#detail').hidden = true);
$('#detail').onclick = (e) => { if (e.target.id === 'detail') $('#detail').hidden = true; };
$$('#f-filter button').forEach((b) => (b.onclick = () => {
  S.filter = b.dataset.f; $$('#f-filter button').forEach((x) => x.classList.toggle('on', x === b)); renderFindings();
}));
$('#upload').onchange = async (e) => {
  const f = e.target.files[0]; if (!f) return;
  const fd = new FormData(); fd.append('file', f);
  toast('Inspecting photo…');
  try {
    const r = await fetch('/api/classify', { method: 'POST', body: fd });
    const rec = await r.json(); if (!r.ok) throw new Error(rec.detail || r.statusText);
    upsert(rec); openDetail(rec.id);
  } catch (err) { toast(err.message, true); }
  e.target.value = '';
};
$('#f-clear').onclick = async () => {
  if (!confirm('Remove every capture from the list? (Photos stay on disk in data/captures.)')) return;
  await api('/api/captures', { method: 'DELETE' }); S.captures.clear(); renderFindings();
};

// ---------------------------------------------------------------- reports
async function loadReports() {
  try { S.reports = await api('/api/reports'); } catch (e) { return; }
  const tb = $('#rep-table tbody');
  $('#rep-empty').hidden = !!S.reports.length;
  tb.innerHTML = S.reports.map((r) => {
    const d = r.started_at ? new Date(r.started_at * 1000) : null;
    const res = r.critical ? `<span class="sev critical">${r.critical} critical</span>` : r.warning ? `<span class="sev warning">${r.warning} warning</span>` : '<span class="sev ok">clear</span>';
    return `<tr><td><b>${esc(r.name)}</b><div class="muted small mono">${esc(r.id)}</div></td>
      <td>${d ? d.toLocaleDateString() + ' ' + d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) : '—'}</td>
      <td>${r.ended_at && r.started_at ? fmtDur(r.ended_at - r.started_at) : '—'}</td><td>${r.mode === 'tello' ? 'DJI Tello' : 'Simulator'}</td>
      <td class="mono">${r.battery_start ?? '?'} → ${r.battery_end ?? '?'}%</td><td>${r.captures}</td><td>${res}</td>
      <td><span class="state ${esc(r.state)}">${esc(r.state)}</span></td>
      <td><a class="btn sm" href="/report/${encodeURIComponent(r.id)}">Open</a></td></tr>`;
  }).join('');
}

// ---------------------------------------------------------------- setup
function renderLimits(s) {
  const l = s.limits || {};
  $('#limits').innerHTML = [
    ['Geofence (max distance from take-off, x and y)', `±${(l.geofence_cm / 100).toFixed(1)} m`],
    ['Flight height', `${l.min_alt}–${l.max_alt} cm`], ['Longest single move', `${l.max_step} cm`],
    ['Battery needed to start a mission', `${l.min_battery}%`], ['Automatic landing below', `${l.land_battery}%`],
    ['Temperature warning', `${l.max_temp} °C`], ['Default speed', `${l.default_speed} cm/s`],
  ].map(([a, b]) => `<tr><td>${a}</td><td>${b}</td></tr>`).join('');
  const pp = s.people || {};
  $('#ai-table').innerHTML = [
    ['Inspection classifier', esc((s.classifiers || []).join(' → ') || '—')],
    ['Person detector', pp.available ? 'MediaPipe EfficientDet-Lite0' : 'off (' + esc(pp.reason || 'not available') + ')'],
    ['Video', s.connected && s.video ? `${s.video.fps} fps` : '—'],
  ].map(([a, b]) => `<tr><td>${a}</td><td>${b}</td></tr>`).join('');
  $('#peopleToggle').checked = pp.enabled !== false; $('#peopleToggle').disabled = !pp.available;
}
$$('.mode').forEach((b) => (b.onclick = async () => {
  try { const r = await post('/api/mode', { mode: b.dataset.mode }); toast('Mode: ' + (r.mode === 'tello' ? 'DJI Tello' : 'Simulator')); loadWorld(); }
  catch (e) { toast(e.message, true); }
}));
$('#b-disconnect').onclick = () => post('/api/disconnect').catch((e) => toast(e.message, true));
$('#b-recharge').onclick = () => command('recharge');
$('#peopleToggle').onchange = (e) => post('/api/people', { enabled: e.target.checked });
async function loadWorld() { try { S.world = await api('/api/world'); } catch (e) { S.world = []; } drawAll(); }

// ---------------------------------------------------------------- flight controls
$('#b-connect').onclick = async () => {
  $('#b-connect').disabled = true; $('#b-connect').textContent = 'Connecting…';
  try { await post('/api/connect'); toast('Connected'); } catch (e) { toast(e.message, true); $('#b-connect').disabled = false; $('#b-connect').textContent = 'Connect'; }
};
$('#b-takeoff').onclick = async () => { if (await preflight('Pre-flight checklist', 'Take off')) command('takeoff'); };
$('#b-capture').onclick = capture;
async function capture() {
  try { await post('/api/capture'); toast('Captured. The AI is analysing the photo.'); } catch (e) { toast(e.message, true); }
}
$$('[data-cmd]').forEach((b) => (b.onclick = () => {
  const a = b.dataset.cmd;
  command(a, ['cw', 'ccw'].includes(a) ? S.turn : S.step);
}));
$$('#stepSeg button').forEach((b) => (b.onclick = () => { S.step = +b.dataset.v; $$('#stepSeg button').forEach((x) => x.classList.toggle('on', x === b)); }));
$$('#turnSeg button').forEach((b) => (b.onclick = () => { S.turn = +b.dataset.v; $$('#turnSeg button').forEach((x) => x.classList.toggle('on', x === b)); }));
let armTimer;
$('#b-estop').onclick = () => {
  const b = $('#b-estop');
  if (!b.classList.contains('armed')) {
    b.classList.add('armed'); b.textContent = 'Tap again: cut motors';
    armTimer = setTimeout(() => { b.classList.remove('armed'); b.textContent = 'Emergency stop'; }, 2000);
    return;
  }
  clearTimeout(armTimer); b.classList.remove('armed'); b.textContent = 'Emergency stop';
  command('emergency');
};
$('#ms-pause').onclick = () => post('/api/mission/pause');
$('#ms-resume').onclick = () => post('/api/mission/resume');
$('#ms-abort').onclick = () => post('/api/mission/abort');
const KEYS = { w: 'forward', s: 'back', a: 'left', d: 'right', r: 'up', f: 'down', q: 'ccw', e: 'cw', h: 'hover', l: 'land' };
document.addEventListener('keydown', (e) => {
  if (e.target.closest('input, select, textarea, .eai-root') || e.ctrlKey || e.metaKey || e.altKey || e.repeat) return;
  if (e.key === 'Escape') { $('#detail').hidden = true; return; }
  if (S.tab !== 'fly') return;
  if (e.key === ' ') { e.preventDefault(); if (S.status.connected) capture(); return; }
  const a = KEYS[e.key.toLowerCase()];
  if (a) { e.preventDefault(); command(a, ['cw', 'ccw'].includes(a) ? S.turn : S.step); }
});

// ---------------------------------------------------------------- log
function addLog(m) {
  const el = document.createElement('div');
  el.className = m.level || 'info';
  const t = new Date((m.ts || Date.now() / 1000) * 1000).toLocaleTimeString([], { hour12: false });
  el.innerHTML = `<time>${t}</time>${esc(m.msg)}`;
  const log = $('#log'); log.appendChild(el);
  while (log.children.length > 300) log.firstChild.remove();
  log.scrollTop = log.scrollHeight;
}
$('#logClear').onclick = () => ($('#log').innerHTML = '');

// ---------------------------------------------------------------- start
window.addEventListener('resize', () => drawTape((S.status.pose || {}).yaw || 0));
(async function init() {
  setTab(location.hash.slice(1) || 'fly');
  connectWS();
  loadWorld();
  try {
    const names = await loadMissionList();
    if (names.includes('demo_factory_floor')) await loadMission('demo_factory_floor');
    else if (names.length) await loadMission(names[0]);
    $('#m-select').value = S.missionName;
  } catch (e) { /* server still starting */ }
  try { (await api('/api/captures')).forEach((r) => S.captures.set(r.id, r)); renderFindings(); } catch (e) {}
  loadReports();
})();

// small API for the Flight Assistant (assistant.js)
window.DI = { S, command, setTab, startMission, capture, loadMission, preflight, openDetail, estimate, getMission, toast, api, post };
