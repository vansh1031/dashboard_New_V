/*
 * Regional (country) view — Level 1.5.
 *
 * Shows one country's plants: a searchable/filterable list (left), an
 * interactive map with real plant positions (centre), a plant snapshot
 * panel (right) and a country KPI strip (bottom).
 *
 * Data
 *   - Reference figures (production, SEC, TSR, capacity…) come from
 *     plantConfig in script.js.
 *   - Live figures (machines, alerts, OEE + 5-day trend) come from
 *     GET /api/sites/live and GET /api/sites/:key, refreshed every
 *     config.region.pollIntervalMs while the page is visible.
 *   Every value shows which of the two it is.
 *
 * script.js wires it up with RegionView.init({...}) and opens it with
 * RegionView.open(countryKey, plantKey?).
 */
(function () {
  'use strict';

  const CFG = Object.assign(
    { pollIntervalMs: 10000, oeeTarget: 85, oeeWarnBelow: 75 },
    (window.APP_CONFIG && window.APP_CONFIG.region) || {}
  );
  const KPI = (window.APP_CONFIG && window.APP_CONFIG.kpiDefinitions) || {};
  const HQ_KEY = 'alpha';

  const state = {
    deps: null, // { countryConfig, plantConfig, apiJson, isSignedIn, enterPlant, goGlobal }
    built: false,
    country: null,
    selected: null,
    filter: 'all',
    search: '',
    sort: 'oee',
    layer: 'status',
    tab: 'overview',
    live: {}, // siteKey -> /api/sites/live row
    detail: null, // /api/sites/:key for the selected plant
    view: { k: 1, x: 0, y: 0 },
    pollTimer: null,
    chart: null,
  };

  // ---------------------------------------------------------------- helpers
  const $ = (sel, root) => (root || document).querySelector(sel);
  const esc = (v) => String(v == null ? '' : v).replace(/[&<>"']/g, (c) => (
    { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]
  ));
  const num = (text) => {
    const m = /-?\d+(\.\d+)?/.exec(String(text == null ? '' : text));
    return m ? parseFloat(m[0]) : NaN;
  };
  const fmt = (n, digits, unit) => (Number.isFinite(n) ? n.toFixed(digits) + (unit || '') : '—');
  const sum = (arr) => arr.reduce((a, b) => a + b, 0);
  const avg = (arr) => (arr.length ? sum(arr) / arr.length : NaN);
  const css = (name, fallback) => (window.AppTheme && window.AppTheme.cssVar(name)) || fallback;
  const root = () => document.getElementById('rgnRoot');
  const isVisible = () => {
    const view = document.getElementById('regionalView');
    return !!view && !view.classList.contains('view-hidden');
  };

  function timeAgo(iso) {
    if (!iso) return '';
    const t = new Date(iso.replace(' ', 'T') + (iso.endsWith('Z') ? '' : 'Z')).getTime();
    const mins = Math.max(0, Math.round((Date.now() - t) / 60000));
    if (mins < 1) return 'just now';
    if (mins < 60) return `${mins} min ago`;
    const h = Math.round(mins / 60);
    return h < 24 ? `${h} h ago` : `${Math.round(h / 24)} d ago`;
  }

  // ------------------------------------------------------------ plant model
  /** Merges reference config and live data into one object per plant. */
  function plantModel(key) {
    const ref = state.deps.plantConfig[key];
    const live = state.live[key];
    const hasLive = !!(live && live.live);
    const oeeLive = hasLive && live.oee != null;
    return {
      key,
      ref,
      name: ref.name,
      city: ref.city,
      flag: ref.flag,
      lat: ref.lat,
      lng: ref.lng,
      isHq: key === HQ_KEY,
      statusClass: ref.statusClass,
      status: ref.status,
      hasLive,
      oee: oeeLive ? live.oee : num(ref.oee),
      oeeIsLive: oeeLive,
      trend: hasLive ? live.oeeTrend || [] : [],
      production: num(ref.production),
      sec: num(ref.sec),
      tsr: num(ref.tsr),
      power: num(ref.power),
      capacity: ref.capacity,
      commissioned: ref.commissioned,
      assets: hasLive ? live.assets : { total: num(ref.assets), running: null, warning: null, critical: null },
      alerts: hasLive ? live.alerts : null,
    };
  }

  function countryPlants() {
    return state.country ? state.country.plants.filter((k) => state.deps.plantConfig[k]).map(plantModel) : [];
  }

  function visiblePlants() {
    const q = state.search.trim().toLowerCase();
    const list = countryPlants().filter((p) => {
      if (state.filter !== 'all' && p.statusClass !== state.filter) return false;
      return !q || p.name.toLowerCase().includes(q) || p.city.toLowerCase().includes(q);
    });
    const by = {
      oee: (a, b) => b.oee - a.oee,
      production: (a, b) => b.production - a.production,
      alerts: (a, b) => ((b.alerts && b.alerts.total) || 0) - ((a.alerts && a.alerts.total) || 0),
      name: (a, b) => a.name.localeCompare(b.name),
    }[state.sort];
    return list.sort(by);
  }

  function oeeClass(v) {
    if (!Number.isFinite(v)) return '';
    if (v >= CFG.oeeTarget) return 'is-good';
    return v >= CFG.oeeWarnBelow ? 'is-warn' : 'is-bad';
  }

  // ---------------------------------------------------------------- layout
  function build() {
    const el = root();
    el.innerHTML = `
      <div class="rgn-main">
        <aside class="rgn-left">
          <div class="rgn-card rgn-country">
            <div class="rgn-flag" data-ref="flag"></div>
            <div class="rgn-country__text">
              <h2 data-ref="cname"></h2>
              <div class="rgn-country__meta" data-ref="cmeta"></div>
            </div>
          </div>
          <label class="rgn-search">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><circle cx="11" cy="11" r="7"/><path d="M21 21l-4.3-4.3"/></svg>
            <input type="search" data-ref="search" placeholder="Search plants or cities…" aria-label="Search plants or cities">
          </label>
          <div class="rgn-chips" data-ref="chips"></div>
          <div class="rgn-sortrow">
            <button type="button" class="rgn-btn rgn-btn--sm" data-act="compare">⇄ Compare plants</button>
            <label class="rgn-sort">Sort
              <select data-ref="sort" aria-label="Sort plants">
                <option value="oee">OEE</option><option value="production">Production</option>
                <option value="alerts">Alerts</option><option value="name">Name</option>
              </select>
            </label>
          </div>
          <div class="rgn-list" data-ref="list" role="listbox" aria-label="Plants"></div>
        </aside>

        <section class="rgn-map" data-ref="map" aria-label="Map">
          <div class="rgn-map__stage" data-ref="stage">
            <div class="rgn-map__box" data-ref="box">
              <div data-ref="pins"></div>
            </div>
          </div>
          <div class="rgn-map__tb rgn-map__tb--left">
            <div class="rgn-seg" data-ref="layers" role="group" aria-label="Colour pins by">
              <button type="button" data-layer="status">Status</button><button type="button" data-layer="oee">OEE</button>
              <button type="button" data-layer="energy">Energy</button><button type="button" data-layer="alerts">Alerts</button>
            </div>
          </div>
          <div class="rgn-map__tb rgn-map__tb--right">
            <div class="rgn-zoom">
              <button type="button" data-act="zoom-in" title="Zoom in">+</button>
              <button type="button" data-act="zoom-out" title="Zoom out">−</button>
              <button type="button" data-act="zoom-reset" title="Reset view">⤢</button>
            </div>
          </div>
          <div class="rgn-legend" data-ref="legend"></div>
          <div class="rgn-hover" data-ref="hover" hidden></div>
        </section>

        <aside class="rgn-card rgn-panel" data-ref="panel" aria-live="polite"></aside>
      </div>
      <div class="rgn-strip" data-ref="strip"></div>
      <div class="rgn-modal" data-ref="modal" hidden></div>`;
    bindEvents(el);
    state.built = true;
  }

  const ref = (name) => root().querySelector(`[data-ref="${name}"]`);

  // ----------------------------------------------------------------- events
  function bindEvents(el) {
    ref('search').addEventListener('input', (e) => { state.search = e.target.value; renderList(); renderPins(); });
    ref('sort').addEventListener('change', (e) => { state.sort = e.target.value; renderList(); });

    el.addEventListener('click', (e) => {
      const t = e.target.closest('[data-act],[data-layer],[data-filter],[data-plant],[data-tab],[data-ack]');
      if (!t || !el.contains(t)) return;
      if (t.dataset.layer) { state.layer = t.dataset.layer; renderLayerButtons(); renderPins(); renderLegend(); return; }
      if (t.dataset.filter) { state.filter = t.dataset.filter; renderChips(); renderList(); renderPins(); return; }
      if (t.dataset.tab) { state.tab = t.dataset.tab; renderPanel(); return; }
      if (t.dataset.ack) { acknowledge(t.dataset.ack, t); return; }
      if (t.dataset.plant && !t.dataset.act) { select(t.dataset.plant); return; }
      switch (t.dataset.act) {
        case 'zoom-in': zoomBy(1.4); break;
        case 'zoom-out': zoomBy(1 / 1.4); break;
        case 'zoom-reset': state.view = { k: 1, x: 0, y: 0 }; applyView(); break;
        case 'enter': state.deps.enterPlant(t.dataset.plant || state.selected); break;
        case 'compare': openCompare(state.selected); break;
        case 'close-modal': closeCompare(); break;
        case 'deselect': state.selected = null; state.detail = null; renderAll(); break;
        default: break;
      }
    });

    // Keyboard: Enter/Space on list cards and pins.
    el.addEventListener('keydown', (e) => {
      if ((e.key === 'Enter' || e.key === ' ') && e.target.dataset && e.target.dataset.plant && !e.target.dataset.act) {
        e.preventDefault();
        select(e.target.dataset.plant);
      }
      if (e.key === 'Escape') closeCompare();
    });

    // Double-click a pin or card → straight into the 3D showroom.
    el.addEventListener('dblclick', (e) => {
      const t = e.target.closest('[data-plant]');
      if (t && !t.dataset.act) state.deps.enterPlant(t.dataset.plant);
    });

    // Hover card for pins.
    const pins = ref('pins');
    pins.addEventListener('mouseover', (e) => { const p = e.target.closest('.rgn-pin'); if (p) showHover(p); });
    pins.addEventListener('mouseout', (e) => { if (!e.relatedTarget || !e.relatedTarget.closest('.rgn-pin')) hideHover(); });

    initPanZoom();
    ref('modal').addEventListener('change', renderCompareTable);
  }

  // ---------------------------------------------------------------- render
  function renderAll() {
    renderCountry();
    renderChips();
    renderList();
    renderPins();
    renderLegend();
    renderPanel();
    renderStrip();
    renderLayerButtons();
  }

  /** Highlights the active "colour pins by" button. */
  function renderLayerButtons() {
    ref('layers').querySelectorAll('[data-layer]').forEach((b) => {
      const on = b.dataset.layer === state.layer;
      b.classList.toggle('is-on', on);
      b.setAttribute('aria-pressed', String(on));
    });
  }

  function renderCountry() {
    const c = state.country;
    const plants = countryPlants();
    const ok = plants.filter((p) => p.statusClass === 'ok').length;
    const maint = plants.length - ok;
    const alerts = sum(plants.map((p) => (p.alerts ? p.alerts.total : 0)));
    ref('flag').innerHTML = window.Flags ? Flags.html(c.flag, 'flag-lg') : c.flag;
    ref('cname').textContent = c.name;
    ref('cmeta').innerHTML =
      `<span><i class="rgn-dot is-good"></i>${ok} operational</span>`
      + (maint ? `<span><i class="rgn-dot is-warn"></i>${maint} maintenance</span>` : '')
      + (alerts ? `<span class="rgn-txt-bad">⚠ ${alerts} active alert${alerts === 1 ? '' : 's'}</span>` : '<span>No active alerts</span>');
    const crumb = document.getElementById('rvCountryName');
    if (crumb) Flags.fill(crumb, c.flag, c.name);
  }

  function renderChips() {
    const plants = countryPlants();
    const chips = [
      ['all', 'All', plants.length],
      ['ok', 'Operational', plants.filter((p) => p.statusClass === 'ok').length],
      ['warn', 'Maintenance', plants.filter((p) => p.statusClass !== 'ok').length],
    ];
    ref('chips').innerHTML = chips.map(([id, label, n]) =>
      `<button type="button" class="rgn-chip${state.filter === id ? ' is-on' : ''}" data-filter="${id}" aria-pressed="${state.filter === id}">${label}<b>${n}</b></button>`
    ).join('');
  }

  function sparkline(trend, cls) {
    if (!trend || trend.length < 2) return '';
    const vals = trend.map((t) => t.oee);
    const lo = Math.min(...vals) - 1;
    const hi = Math.max(...vals) + 1;
    const pts = vals.map((v, i) => `${(i / (vals.length - 1)) * 70},${16 - ((v - lo) / (hi - lo)) * 14}`).join(' ');
    return `<svg class="rgn-spark ${cls}" width="70" height="18" viewBox="0 0 70 18" aria-hidden="true"><polyline points="${pts}"/></svg>`;
  }

  function alertTag(p) {
    if (!p.hasLive) return '<span class="rgn-tag" title="This site has no live machine connection yet">No live feed</span>';
    const a = p.alerts;
    if (!a.total) return '<span class="rgn-tag">0 alerts</span>';
    return `<span class="rgn-tag ${a.critical ? 'is-bad' : 'is-warn'}">${a.total} alert${a.total === 1 ? '' : 's'}</span>`;
  }

  function renderList() {
    const list = visiblePlants();
    ref('list').innerHTML = list.length ? list.map((p) => `
      <div class="rgn-pc${p.key === state.selected ? ' is-sel' : ''}" data-plant="${p.key}" role="option" tabindex="0" aria-selected="${p.key === state.selected}">
        <div class="rgn-pc__head">
          <div><div class="rgn-pc__name">${esc(p.name)}</div>
            <div class="rgn-pc__sub">${esc(p.city)} · ${fmt(p.assets.total, 0)} assets${p.isHq ? ' · HQ' : ''}</div></div>
          <div class="rgn-pc__oee"><b class="${oeeClass(p.oee)}">${fmt(p.oee, 1, '%')}</b><span>OEE${p.oeeIsLive ? ' · live' : ''}</span></div>
        </div>
        <div class="rgn-pc__row">
          ${p.statusClass === 'ok' ? `<span class="rgn-tag">${fmt(p.power, 2, ' MW')}</span>` : '<span class="rgn-tag is-warn">Maintenance</span>'}
          ${alertTag(p)}
          ${sparkline(p.trend, oeeClass(p.oee))}
        </div>
      </div>`).join('') : '<div class="rgn-empty">No plants match.</div>';
  }

  // ------------------------------------------------------------------ map
  function project(lat, lng) {
    const proj = window.MAP_PROJECTIONS && window.MAP_PROJECTIONS[state.country.key];
    if (!proj) return null;
    const lam = (lng * Math.PI) / 180;
    const phi = (lat * Math.PI) / 180;
    const x = proj.tx + proj.scale * lam;
    const y = proj.ty - proj.scale * Math.log(Math.tan(Math.PI / 4 + phi / 2));
    return { x: (x / proj.size) * 100, y: (y / proj.size) * 100 };
  }

  /** Colour + size of a pin for the active layer. */
  function pinStyle(p, plants) {
    const metric = state.layer === 'energy' ? 'power' : 'production';
    const vals = plants.map((x) => x[metric]).filter(Number.isFinite);
    const lo = Math.min(...vals);
    const hi = Math.max(...vals);
    const t = hi > lo ? (p[metric] - lo) / (hi - lo) : 0.5;
    const size = Math.round(14 + t * 12);
    let tone = 'is-good';
    let badge = '';
    if (state.layer === 'status') tone = p.statusClass === 'ok' ? 'is-good' : 'is-warn';
    if (state.layer === 'oee') tone = oeeClass(p.oee) || 'is-muted';
    if (state.layer === 'energy') tone = 'is-info';
    if (state.layer === 'alerts') {
      if (!p.hasLive) tone = 'is-muted';
      else {
        const n = p.alerts.total;
        tone = n === 0 ? 'is-good' : p.alerts.critical ? 'is-bad' : 'is-warn';
        if (n) badge = `<span class="rgn-pin__badge">${n}</span>`;
      }
    }
    return { size, tone, badge };
  }

  function pinLabel(p) {
    if (state.layer === 'oee') return `${esc(p.name)} · ${fmt(p.oee, 1, '%')}`;
    if (state.layer === 'energy') return `${esc(p.name)} · ${fmt(p.power, 2, ' MW')}`;
    return esc(p.name) + (p.isHq ? ' · HQ' : '');
  }

  function renderPins() {
    const plants = countryPlants();
    const shown = new Set(visiblePlants().map((p) => p.key));
    ref('box').style.backgroundImage = `url('${state.country.mapUrl}')`;
    ref('pins').innerHTML = plants.map((p) => {
      const pos = project(p.lat, p.lng);
      if (!pos) return '';
      const s = pinStyle(p, plants);
      return `<div class="rgn-pin ${s.tone}${p.key === state.selected ? ' is-sel' : ''}${shown.has(p.key) ? '' : ' is-dim'}"
          style="left:${pos.x}%;top:${pos.y}%" data-plant="${p.key}" tabindex="0" role="button" aria-label="${esc(p.name)}">
          ${p.key === state.selected ? '<span class="rgn-pin__ring"></span>' : ''}
          <span class="rgn-pin__dot" style="width:${s.size}px;height:${s.size}px"></span>${s.badge}
          <span class="rgn-pin__label">${pinLabel(p)}</span>
        </div>`;
    }).join('');
  }

  function renderLegend() {
    const L = {
      status: '<span><i class="rgn-dot is-good"></i>Operational</span><span><i class="rgn-dot is-warn"></i>Maintenance</span>',
      oee: `<span><i class="rgn-dot is-good"></i>≥ ${CFG.oeeTarget}%</span><span><i class="rgn-dot is-warn"></i>${CFG.oeeWarnBelow}–${CFG.oeeTarget}%</span><span><i class="rgn-dot is-bad"></i>&lt; ${CFG.oeeWarnBelow}%</span>`,
      energy: '<span><i class="rgn-dot is-info"></i>Power draw</span>',
      alerts: '<span><i class="rgn-dot is-good"></i>None</span><span><i class="rgn-dot is-warn"></i>Warning</span><span><i class="rgn-dot is-bad"></i>Critical</span><span><i class="rgn-dot is-muted"></i>No feed</span>',
    }[state.layer];
    const size = state.layer === 'energy' ? 'Pin size = power' : 'Pin size = production';
    ref('legend').innerHTML = `<div>${L}</div><div class="rgn-legend__sub">${size} · Click = select · Double-click = enter 3D</div>`;
  }

  function showHover(pinEl) {
    const p = plantModel(pinEl.dataset.plant);
    const hover = ref('hover');
    hover.innerHTML = `
      <div class="rgn-hover__t">${esc(p.name)}</div>
      <div class="rgn-hover__s">${esc(p.city)} · ${esc(p.status)}</div>
      <div class="rgn-hover__g">
        <span>OEE</span><b>${fmt(p.oee, 1, '%')}</b>
        <span>Production</span><b>${fmt(p.production, 1, ' Mt')}</b>
        <span>Power</span><b>${fmt(p.power, 2, ' MW')}</b>
        <span>Alerts</span><b>${p.hasLive ? p.alerts.total : '—'}</b>
      </div>`;
    hover.hidden = false;
    const map = ref('map').getBoundingClientRect();
    const r = pinEl.getBoundingClientRect();
    let left = r.left - map.left + r.width / 2 + 16;
    let top = r.top - map.top - 10;
    if (left + 230 > map.width) left = r.left - map.left - 240;
    top = Math.max(60, Math.min(top, map.height - hover.offsetHeight - 70));
    hover.style.left = `${left}px`;
    hover.style.top = `${top}px`;
  }
  function hideHover() { ref('hover').hidden = true; }

  // Zoom & pan: the stage is scaled; pins counter-scale to keep their size.
  function applyView() {
    const v = state.view;
    ref('stage').style.transform = `translate(${v.x}px, ${v.y}px) scale(${v.k})`;
    ref('stage').style.setProperty('--k', v.k);
  }
  function zoomBy(factor, cx, cy) {
    const v = state.view;
    const k = Math.max(1, Math.min(6, v.k * factor));
    const rect = ref('map').getBoundingClientRect();
    const px = cx == null ? rect.width / 2 : cx;
    const py = cy == null ? rect.height / 2 : cy;
    // Keep the point under the cursor fixed.
    v.x = px - ((px - v.x) * k) / v.k;
    v.y = py - ((py - v.y) * k) / v.k;
    v.k = k;
    if (k === 1) { v.x = 0; v.y = 0; }
    applyView();
  }
  const fitZoom = () => (window.EdgeAIFit ? window.EdgeAIFit.zoom() : 1);
  function initPanZoom() {
    const map = ref('map');
    map.addEventListener('wheel', (e) => {
      e.preventDefault();
      const r = map.getBoundingClientRect(), z = fitZoom();
      zoomBy(e.deltaY < 0 ? 1.15 : 1 / 1.15, (e.clientX - r.left) / z, (e.clientY - r.top) / z);
    }, { passive: false });
    let drag = null;
    map.addEventListener('pointerdown', (e) => {
      if (e.target.closest('button,.rgn-pin,.rgn-hover') || state.view.k === 1) return;
      drag = { x: e.clientX, y: e.clientY, vx: state.view.x, vy: state.view.y };
      map.setPointerCapture(e.pointerId);
      map.classList.add('is-dragging');
    });
    map.addEventListener('pointermove', (e) => {
      if (!drag) return;
      const z = fitZoom();   // screen px → CSS px when the page is zoomed to the screen
      state.view.x = drag.vx + (e.clientX - drag.x) / z;
      state.view.y = drag.vy + (e.clientY - drag.y) / z;
      applyView();
    });
    const end = () => { drag = null; map.classList.remove('is-dragging'); };
    map.addEventListener('pointerup', end);
    map.addEventListener('pointercancel', end);
  }

  // ---------------------------------------------------------------- panel
  function compareLine(value, countryAvg, kpiKey, digits) {
    if (!Number.isFinite(value) || !Number.isFinite(countryAvg)) return '';
    const diff = value - countryAvg;
    if (Math.abs(diff) < 0.05) return '<span>= country avg</span>';
    const better = (KPI[kpiKey] || {}).better === 'lower' ? diff < 0 : diff > 0;
    return `<span class="${better ? 'rgn-txt-good' : 'rgn-txt-bad'}">${diff > 0 ? '▲' : '▼'} ${Math.abs(diff).toFixed(digits)}</span> vs ${esc(state.country.name)} avg`;
  }

  function kpiTile(kpiKey, valueHtml, subHtml, live) {
    const d = KPI[kpiKey] || { label: kpiKey.toUpperCase(), title: kpiKey, text: '' };
    const tip = `<b>${esc(d.title)}</b><br>${esc(d.text)}${d.better ? `<br><b>${d.better === 'lower' ? 'Lower' : 'Higher'} is better.</b>` : ''}`
      + `<br><span class="rgn-tip__src">${live ? 'Live value from connected machines.' : 'Reference value (no live source yet).'}</span>`;
    return `<div class="rgn-kpi">
      <div class="rgn-kpi__k">${esc(d.label)}${live ? '<span class="rgn-live">LIVE</span>' : '<span class="rgn-ref">REF</span>'}
        <button type="button" class="rgn-info" aria-label="What is ${esc(d.title)}?">i<span class="rgn-tip" role="tooltip">${tip}</span></button></div>
      <div class="rgn-kpi__v">${valueHtml}</div>
      <div class="rgn-kpi__d">${subHtml}</div>
    </div>`;
  }

  function alertRows(alerts, limit) {
    const signedIn = state.deps.isSignedIn();
    return alerts.slice(0, limit).map((a) => `
      <div class="rgn-al">
        <i class="rgn-dot ${a.severity === 'critical' ? 'is-bad' : a.severity === 'warning' ? 'is-warn' : 'is-info'}"></i>
        <div class="rgn-al__m"><div>${esc(a.message)}</div><div>${esc(a.nodeName)} · ${timeAgo(a.createdAt)}${a.acknowledged ? ' · acknowledged' : ''}</div></div>
        ${signedIn && !a.acknowledged ? `<button type="button" class="rgn-btn rgn-btn--sm" data-ack="${Number(a.id)}">Ack</button>` : ''}
      </div>`).join('');
  }

  function renderPanel() {
    const panel = ref('panel');
    if (state.chart) { state.chart.destroy(); state.chart = null; }
    if (!state.selected) {
      panel.innerHTML = `<div class="rgn-empty rgn-empty--panel">
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" aria-hidden="true"><path d="M12 21s-7-6.1-7-11a7 7 0 1114 0c0 4.9-7 11-7 11z"/><circle cx="12" cy="10" r="2.5"/></svg>
        <div>Select a plant on the map or in the list to see its live snapshot.</div></div>`;
      return;
    }
    const p = plantModel(state.selected);
    const all = countryPlants();
    const avgOf = (k) => avg(all.map((x) => x[k]).filter(Number.isFinite));
    const totalProd = sum(all.map((x) => x.production).filter(Number.isFinite));
    const detail = state.detail && state.detail.siteKey === p.key ? state.detail : null;
    const alerts = detail ? detail.activeAlerts : [];
    const machines = detail ? detail.machines : [];
    const nAlerts = p.hasLive ? p.alerts.total : 0;

    let body = '';
    if (state.tab === 'overview') {
      const a = p.assets;
      const healthBar = p.hasLive && a.total
        ? `<div class="rgn-bar"><span class="is-good" style="width:${(a.running / a.total) * 100}%"></span><span class="is-warn" style="width:${(a.warning / a.total) * 100}%"></span><span class="is-bad" style="width:${(a.critical / a.total) * 100}%"></span></div>
           <div class="rgn-bar__legend"><span><i class="rgn-dot is-good"></i>${a.running} running</span><span><i class="rgn-dot is-warn"></i>${a.warning} warning</span><span><i class="rgn-dot is-bad"></i>${a.critical} critical</span></div>`
        : '<div class="rgn-note">No live machine connection for this site yet. Asset health appears once its machines are linked.</div>';
      body = `
        <div class="rgn-kpis">
          ${kpiTile('oee', fmt(p.oee, 1, '%'), compareLine(p.oee, avgOf('oee'), 'oee', 1), p.oeeIsLive)}
          ${kpiTile('production', fmt(p.production, 1, ' <small>Mt</small>'), totalProd ? `${Math.round((p.production / totalProd) * 100)}% of ${esc(state.country.name)} total` : '', false)}
          ${kpiTile('sec', fmt(p.sec, 1, ' <small>kWh/t</small>'), compareLine(p.sec, avgOf('sec'), 'sec', 1), false)}
          ${kpiTile('tsr', fmt(p.tsr, 1, '%'), compareLine(p.tsr, avgOf('tsr'), 'tsr', 1), false)}
        </div>
        <div class="rgn-sec"><span>OEE — last ${p.trend && p.trend.length ? p.trend.length : 5} days</span><span class="rgn-sec__aside">target ${CFG.oeeTarget}% ┄</span></div>
        ${p.trend.length ? '<div class="rgn-chart"><canvas data-ref="chart" aria-label="OEE trend chart"></canvas></div>'
          : '<div class="rgn-note">No live OEE history for this site yet.</div>'}
        <div class="rgn-sec"><span>Active alerts</span>${nAlerts > 2 ? `<button type="button" class="rgn-link" data-tab="alerts">View all ${nAlerts} →</button>` : ''}</div>
        ${!p.hasLive ? '<div class="rgn-note">No live feed.</div>' : alerts.length ? alertRows(alerts, 2) : '<div class="rgn-note rgn-txt-good">✓ No active alerts</div>'}
        <div class="rgn-sec"><span>Assets</span><span class="rgn-sec__aside">${fmt(a.total, 0)} total</span></div>
        ${healthBar}`;
    } else if (state.tab === 'alerts') {
      body = !p.hasLive ? '<div class="rgn-note">No live feed for this site.</div>'
        : alerts.length ? `<div class="rgn-scroll">${alertRows(alerts, 50)}</div>` : '<div class="rgn-note rgn-txt-good">✓ No active alerts</div>';
    } else {
      body = machines.length ? `<div class="rgn-scroll">${machines.map((m) => `
          <div class="rgn-asset"><i class="rgn-dot ${m.status === 'running' ? 'is-good' : m.status === 'warning' ? 'is-warn' : 'is-bad'}"></i>
            <span class="rgn-asset__n">${esc(m.name)}</span><span class="rgn-asset__t">${esc(m.type)}</span><span class="rgn-asset__s">${esc(m.status)}</span></div>`).join('')}</div>`
        : '<div class="rgn-note">No machines are linked to this site yet.</div>';
    }

    panel.innerHTML = `
      <div class="rgn-panel__top">
        <div><h3>${esc(p.name)}</h3>
          <div class="rgn-panel__sub">${esc(p.city)}, ${esc(p.ref.country)} · Since ${esc(p.commissioned)} · Capacity ${esc(p.capacity)}</div></div>
        <div class="rgn-panel__right">
          <span class="rgn-pill ${p.statusClass === 'ok' ? 'is-good' : 'is-warn'}"><i class="rgn-dot"></i>${esc(p.status)}</span>
          <button type="button" class="rgn-x" data-act="deselect" aria-label="Close plant panel">×</button>
        </div>
      </div>
      <div class="rgn-tabs" role="tablist">
        <button type="button" role="tab" data-tab="overview" class="${state.tab === 'overview' ? 'is-on' : ''}">Overview</button>
        <button type="button" role="tab" data-tab="alerts" class="${state.tab === 'alerts' ? 'is-on' : ''}">Alerts${p.hasLive ? ` (${nAlerts})` : ''}</button>
        <button type="button" role="tab" data-tab="assets" class="${state.tab === 'assets' ? 'is-on' : ''}">Assets${p.hasLive ? ` (${p.assets.total})` : ''}</button>
      </div>
      <div class="rgn-panel__body">${body}</div>
      <div class="rgn-actions">
        <button type="button" class="rgn-btn rgn-btn--primary" data-act="enter" data-plant="${p.key}">Enter 3D Showroom →</button>
      </div>`;

    const canvas = panel.querySelector('[data-ref="chart"]');
    if (canvas && window.Chart) drawChart(canvas, p.trend);
  }

  function drawChart(canvas, trend) {
    const accent = css('--cyan', '#3D9BE9');
    const amber = css('--amber', '#F5B544');
    const labels = trend.map((t) => new Date(t.date + 'T00:00:00').toLocaleDateString(undefined, { weekday: 'short' }));
    const ctx = canvas.getContext('2d');
    const grad = ctx.createLinearGradient(0, 0, 0, 120);
    grad.addColorStop(0, window.hexToRgba ? window.hexToRgba(accent, 0.35) : 'rgba(61,155,233,0.35)');
    grad.addColorStop(1, 'rgba(0,0,0,0)');
    state.chart = new window.Chart(canvas, {
      type: 'line',
      data: {
        labels,
        datasets: [
          { label: 'OEE', data: trend.map((t) => t.oee), borderColor: accent, backgroundColor: grad, fill: true, tension: 0.35, pointRadius: 2.5, borderWidth: 2 },
          { label: 'Target', data: trend.map(() => CFG.oeeTarget), borderColor: amber, borderDash: [4, 4], borderWidth: 1, pointRadius: 0, fill: false },
        ],
      },
      options: {
        responsive: true,
        maintainAspectRatio: false,
        animation: false,
        plugins: { legend: { display: false }, tooltip: { callbacks: { label: (c) => `${c.dataset.label}: ${c.parsed.y.toFixed(1)}%` } } },
        scales: { y: { suggestedMin: 50, suggestedMax: 100, ticks: { stepSize: 10 } }, x: { grid: { display: false } } },
      },
    });
  }

  async function acknowledge(id, btn) {
    btn.disabled = true;
    try {
      await state.deps.apiJson(`/alerts/${encodeURIComponent(id)}`, { method: 'PATCH', body: JSON.stringify({ acknowledged: true }) });
      await refresh();
    } catch (e) {
      btn.disabled = false;
      btn.textContent = 'Failed';
    }
  }

  // ---------------------------------------------------------------- strip
  function renderStrip() {
    const plants = countryPlants();
    const ok = plants.filter((p) => p.statusClass === 'ok').length;
    const vals = (k) => plants.map((p) => p[k]).filter(Number.isFinite);
    const byOee = plants.slice().sort((a, b) => b.oee - a.oee);
    const max = Math.max(100, ...byOee.map((p) => p.oee).filter(Number.isFinite));
    ref('strip').innerHTML = `
      <div class="rgn-st"><div class="rgn-st__k">Plants</div><div class="rgn-st__v">${plants.length}<small>${ok} up · ${plants.length - ok} maint.</small></div></div>
      <div class="rgn-st"><div class="rgn-st__k">Production</div><div class="rgn-st__v">${fmt(sum(vals('production')), 1)}<small>Mt</small></div></div>
      <div class="rgn-st"><div class="rgn-st__k">Avg OEE</div><div class="rgn-st__v">${fmt(avg(vals('oee')), 1)}<small>%</small></div></div>
      <div class="rgn-st"><div class="rgn-st__k">Avg SEC</div><div class="rgn-st__v">${fmt(avg(vals('sec')), 1)}<small>kWh/t</small></div></div>
      <div class="rgn-st"><div class="rgn-st__k">Power</div><div class="rgn-st__v">${fmt(sum(vals('power')), 2)}<small>MW</small></div></div>
      <div class="rgn-st rgn-st--bars"><div class="rgn-st__k">OEE by plant</div>
        <div class="rgn-bars">${byOee.map((p) => `
          <button type="button" class="rgn-bars__i" data-plant="${p.key}" title="${esc(p.name)}: ${fmt(p.oee, 1, '%')}">
            <span class="rgn-bars__track"><span class="rgn-bars__b ${oeeClass(p.oee)}${p.key === state.selected ? ' is-sel' : ''}" style="height:${Math.max(8, (p.oee / max) * 100)}%"></span></span>
            <span class="rgn-bars__l">${esc(p.name.split(' ')[0])}</span></button>`).join('')}</div></div>`;
  }

  // -------------------------------------------------------------- compare
  function allPlantKeys() { return Object.keys(state.deps.plantConfig); }

  function openCompare(first) {
    const keys = allPlantKeys();
    const a = first || (state.country && state.country.plants[0]) || keys[0];
    const b = keys.find((k) => k !== a && state.country.plants.includes(k)) || keys.find((k) => k !== a);
    const options = (sel) => keys.map((k) => {
      const p = state.deps.plantConfig[k];
      return `<option value="${k}"${k === sel ? ' selected' : ''}>${esc(p.name)}</option>`;
    }).join('');
    const modal = ref('modal');
    modal.innerHTML = `
      <div class="rgn-modal__box" role="dialog" aria-modal="true" aria-label="Compare plants">
        <div class="rgn-modal__head"><h3>Compare plants</h3><button type="button" class="rgn-x" data-act="close-modal" aria-label="Close">×</button></div>
        <div class="rgn-modal__pick"><select data-ref="cmpA">${options(a)}</select><span>vs</span><select data-ref="cmpB">${options(b)}</select></div>
        <div data-ref="cmpTable"></div>
        <div class="rgn-note">Green = better of the two. LIVE values come from connected machines; the rest are reference figures.</div>
      </div>`;
    modal.hidden = false;
    renderCompareTable();
    modal.querySelector('select').focus();
  }

  function renderCompareTable() {
    const modal = ref('modal');
    if (modal.hidden) return;
    const a = plantModel(modal.querySelector('[data-ref="cmpA"]').value);
    const b = plantModel(modal.querySelector('[data-ref="cmpB"]').value);
    const rows = [
      ['Location', (p) => `${esc(p.city)}, ${esc(p.ref.country)}`],
      ['Status', (p) => esc(p.status)],
      ['OEE', (p) => fmt(p.oee, 1, '%') + (p.oeeIsLive ? ' <span class="rgn-live">LIVE</span>' : ''), 'oee', 'higher'],
      ['Production', (p) => fmt(p.production, 1, ' Mt'), 'production', 'higher'],
      ['SEC', (p) => fmt(p.sec, 1, ' kWh/t'), 'sec', 'lower'],
      ['TSR', (p) => fmt(p.tsr, 1, '%'), 'tsr', 'higher'],
      ['Power', (p) => fmt(p.power, 2, ' MW'), 'power'],
      ['Capacity', (p) => esc(p.capacity)],
      ['Assets', (p) => fmt(p.assets.total, 0)],
      ['Active alerts', (p) => (p.hasLive ? String(p.alerts.total) : 'No feed')],
    ];
    const win = (k, dir, p, o) => {
      if (!k || !dir || !Number.isFinite(p[k]) || !Number.isFinite(o[k]) || p[k] === o[k]) return '';
      return (dir === 'higher' ? p[k] > o[k] : p[k] < o[k]) ? ' class="rgn-txt-good"' : '';
    };
    modal.querySelector('[data-ref="cmpTable"]').innerHTML = `<table class="rgn-cmp">
      <thead><tr><th></th><th>${esc(a.name)}</th><th>${esc(b.name)}</th></tr></thead>
      <tbody>${rows.map(([label, f, k, dir]) => `<tr><th>${label}</th><td${win(k, dir, a, b)}>${f(a)}</td><td${win(k, dir, b, a)}>${f(b)}</td></tr>`).join('')}</tbody></table>`;
  }

  function closeCompare() { const m = ref('modal'); if (m && !m.hidden) m.hidden = true; }

  // ------------------------------------------------------------ data flow
  async function refresh() {
    if (!state.country || !isVisible()) return;
    try {
      const rows = await state.deps.apiJson('/sites/live');
      state.live = {};
      (rows || []).forEach((r) => { state.live[r.siteKey] = r; });
      state.detail = state.selected && state.live[state.selected] && state.live[state.selected].live
        ? await state.deps.apiJson(`/sites/${encodeURIComponent(state.selected)}`)
        : null;
    } catch (e) {
      console.warn('[region] live data unavailable', e);
    }
    // Keep the open tab and scroll; re-render everything that shows data.
    renderCountry(); renderChips(); renderList(); renderPins(); renderPanel(); renderStrip(); renderCompareTable();
  }

  function select(key) {
    if (!state.deps.plantConfig[key]) return;
    if (state.selected !== key) state.tab = 'overview';
    state.selected = key;
    state.detail = null;
    renderList(); renderPins(); renderPanel(); renderStrip();
    refresh();
  }

  function startPolling() {
    stopPolling();
    state.pollTimer = setInterval(() => { if (isVisible()) refresh(); else stopPolling(); }, Math.max(3000, CFG.pollIntervalMs));
  }
  function stopPolling() { if (state.pollTimer) { clearInterval(state.pollTimer); state.pollTimer = null; } }

  // ----------------------------------------------------------------- API
  function init(deps) {
    state.deps = deps;
    if (window.AppTheme) window.AppTheme.onChange((theme, change) => { if (!change && state.built && isVisible()) renderPanel(); });
  }

  /** Opens a country; optionally pre-selects a plant (e.g. from a globe marker). */
  function open(countryKey, plantKey) {
    if (!state.deps) return;
    const c = state.deps.countryConfig[countryKey];
    if (!c) return;
    if (!state.built) build();
    const changed = !state.country || state.country.key !== c.key;
    state.country = c;
    if (changed) {
      state.filter = 'all';
      state.search = '';
      ref('search').value = '';
      state.view = { k: 1, x: 0, y: 0 };
      applyView();
    }
    const defaultKey = c.plants.includes(HQ_KEY) ? HQ_KEY : c.plants[0];
    state.selected = plantKey && c.plants.includes(plantKey) ? plantKey : (changed ? defaultKey : state.selected || defaultKey);
    state.tab = 'overview';
    state.detail = null;
    closeCompare();
    renderAll();
    // Wait a frame so the view is visible before fetching (refresh skips hidden views).
    requestAnimationFrame(() => { refresh(); startPolling(); });
  }

  window.RegionView = {
    init, open, refresh, close: stopPolling,
    /** What the country page shows now (used by the assistant for context). */
    current: () => ({ country: state.country ? state.country.key : null, selected: state.selected }),
  };
})();
