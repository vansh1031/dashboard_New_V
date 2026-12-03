/*!
 * EdgeAI shared UI: the assistant chat panel and the "tech labels" used for pitching.
 * One plain script, no dependencies, works in every app (plain HTML, React, Flask pages).
 *
 * Source of truth: shared/edgeai-assistant.js at the repository root.
 * Copies inside the apps are made by tools/sync-shared.sh, do not edit them.
 *
 *   EdgeAIAssistant.mount({ name, subtitle, engine, greeting, suggestions, answer, onAction })
 *     answer(text, ctx) -> Promise<reply> | reply
 *     reply = { text, table?: {head, rows}, chart?: {label, unit, points:[{t, v}], warn?, crit?},
 *               actions?: [{label, action}], chips?: [string], tag?: string }
 *   EdgeAIAssistant.nlu   — small helpers for rule-based understanding (normalise, fuzzy match, …)
 *   EdgeAITech.register([{ selector, text, place, light?, dark? }])  — technology labels under UI parts
 *     (light / dark force the label's colours, e.g. on a picture that keeps one look in both themes)
 */
(function () {
  'use strict';
  if (window.EdgeAIAssistant) return;

  // ---------------------------------------------------------------- styles
  const CSS = `
  .eai-root{--eai-bg:#fff;--eai-surface:#f4f6f9;--eai-text:#0e2a47;--eai-muted:#5b6b7c;--eai-line:#d9e0e7;
    --eai-accent:#0078c8;--eai-accent-text:#fff;--eai-user:#0078c8;--eai-ok:#1f9d55;--eai-warn:#d98b00;--eai-crit:#c0392b;
    --eai-shadow:0 18px 48px rgba(14,42,71,.22);font:14px/1.45 "Inter","IBM Plex Sans","Segoe UI",Roboto,Arial,sans-serif;
    color:var(--eai-text);position:fixed;z-index:2147483000;right:18px;bottom:18px}
  .eai-root.eai-dark{--eai-bg:#141d27;--eai-surface:#1c2733;--eai-text:#e3e9ef;--eai-muted:#98a6b5;--eai-line:#2c3a49;
    --eai-accent:#4da8f0;--eai-accent-text:#06121e;--eai-user:#2f7fc4;--eai-shadow:0 18px 48px rgba(0,0,0,.55)}
  .eai-root *{box-sizing:border-box}
  .eai-fab{display:flex;align-items:center;gap:8px;border:0;border-radius:28px;padding:12px 18px 12px 14px;cursor:pointer;
    background:var(--eai-accent);color:var(--eai-accent-text);font:600 14px/1 inherit;font-family:inherit;box-shadow:var(--eai-shadow)}
  .eai-fab svg{width:20px;height:20px}
  .eai-fab:focus-visible,.eai-panel button:focus-visible,.eai-panel input:focus-visible{outline:3px solid var(--eai-accent);outline-offset:2px}
  .eai-panel{position:absolute;right:0;bottom:0;width:min(400px,calc(100vw - 24px));height:min(600px,calc(100vh - 36px));
    display:none;flex-direction:column;background:var(--eai-bg);border:1px solid var(--eai-line);border-radius:16px;
    box-shadow:var(--eai-shadow);overflow:hidden}
  .eai-root.eai-open .eai-panel{display:flex;animation:eai-rise .18s ease-out}
  .eai-root.eai-open .eai-fab{display:none}
  @keyframes eai-rise{from{opacity:0;transform:translateY(10px)}}
  .eai-head{display:flex;align-items:center;gap:10px;padding:12px 14px;border-bottom:1px solid var(--eai-line);background:var(--eai-surface)}
  .eai-avatar{width:34px;height:34px;border-radius:50%;display:grid;place-items:center;background:var(--eai-accent);color:var(--eai-accent-text);flex:none}
  .eai-avatar svg{width:18px;height:18px}
  .eai-title{flex:1;min-width:0}
  .eai-title b{display:block;font-size:15px}
  .eai-title span{display:block;font-size:12px;color:var(--eai-muted);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
  .eai-icon{border:0;background:transparent;color:var(--eai-muted);width:32px;height:32px;border-radius:8px;cursor:pointer;display:grid;place-items:center}
  .eai-icon:hover{background:var(--eai-line);color:var(--eai-text)}
  .eai-icon svg{width:18px;height:18px}
  .eai-engine{font-size:11px;color:var(--eai-muted);padding:6px 14px;border-bottom:1px solid var(--eai-line);display:flex;gap:6px;align-items:center}
  .eai-engine i{font-style:normal;padding:1px 6px;border-radius:9px;border:1px solid var(--eai-line)}
  .eai-log{flex:1;overflow-y:auto;padding:14px;display:flex;flex-direction:column;gap:10px;overscroll-behavior:contain}
  .eai-msg{max-width:92%;padding:9px 12px;border-radius:12px;white-space:pre-wrap;word-wrap:break-word}
  .eai-msg.eai-bot{align-self:flex-start;background:var(--eai-surface);border:1px solid var(--eai-line);border-top-left-radius:4px}
  .eai-msg.eai-user{align-self:flex-end;background:var(--eai-user);color:#fff;border-top-right-radius:4px}
  .eai-msg b{font-weight:650}
  .eai-tag{display:inline-block;margin-top:6px;font-size:10.5px;letter-spacing:.04em;text-transform:uppercase;color:var(--eai-muted);
    border:1px dashed var(--eai-line);border-radius:6px;padding:1px 6px}
  .eai-table{width:100%;border-collapse:collapse;margin-top:8px;font-size:12.5px;white-space:normal}
  .eai-table th,.eai-table td{text-align:left;padding:4px 6px;border-bottom:1px solid var(--eai-line)}
  .eai-table th{color:var(--eai-muted);font-weight:600}
  .eai-table td.n{text-align:right;font-variant-numeric:tabular-nums}
  .eai-chart{margin-top:8px;width:100%;height:92px;display:block}
  .eai-chart-cap{font-size:11.5px;color:var(--eai-muted);display:flex;justify-content:space-between;gap:8px}
  .eai-actions{display:flex;flex-wrap:wrap;gap:6px;margin-top:8px}
  .eai-act{border:1px solid var(--eai-accent);background:transparent;color:var(--eai-accent);border-radius:16px;padding:5px 11px;
    font:600 12.5px/1.2 inherit;font-family:inherit;cursor:pointer}
  .eai-act:hover{background:var(--eai-accent);color:var(--eai-accent-text)}
  .eai-chips{display:flex;flex-wrap:wrap;gap:6px;padding:8px 12px 0;max-height:108px;overflow:hidden}
  .eai-chip{flex:0 1 auto;max-width:100%;border:1px solid var(--eai-line);background:var(--eai-surface);color:var(--eai-text);border-radius:16px;
    padding:6px 11px;font:13px/1.2 inherit;font-family:inherit;cursor:pointer;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
  .eai-chip:hover{border-color:var(--eai-accent);color:var(--eai-accent)}
  .eai-form{display:flex;gap:8px;padding:10px 12px 12px}
  .eai-input{flex:1;min-width:0;border:1px solid var(--eai-line);background:var(--eai-bg);color:var(--eai-text);border-radius:22px;
    padding:10px 14px;font:14px/1.2 inherit;font-family:inherit}
  .eai-send{border:0;border-radius:50%;width:40px;height:40px;background:var(--eai-accent);color:var(--eai-accent-text);cursor:pointer;display:grid;place-items:center;flex:none}
  .eai-send svg{width:18px;height:18px}
  .eai-typing{display:inline-flex;gap:4px}
  .eai-typing i{width:6px;height:6px;border-radius:50%;background:var(--eai-muted);animation:eai-dot 1s infinite}
  .eai-typing i:nth-child(2){animation-delay:.15s}.eai-typing i:nth-child(3){animation-delay:.3s}
  @keyframes eai-dot{50%{opacity:.25}}
  .eai-ok{color:var(--eai-ok)}.eai-warn{color:var(--eai-warn)}.eai-crit{color:var(--eai-crit)}

  /* ---- tech labels: a small (i) on each part; click it to see the technology ---- */
  .eai-tip{--tip-c:#0b6bcb;--tip-bg:rgba(255,255,255,.92);position:absolute;top:6px;right:6px;z-index:30;width:18px;height:18px;padding:0;
    border-radius:50%;border:1.5px solid var(--tip-c);background:var(--tip-bg);color:var(--tip-c);cursor:pointer;display:grid;place-items:center;
    font:italic 700 11px/1 Georgia,"Times New Roman",serif;box-shadow:0 1px 4px rgba(0,0,0,.18);transition:transform .15s,background .15s}
  .eai-tip:hover,.eai-tip[aria-expanded="true"]{transform:scale(1.15);background:var(--tip-c);color:#fff}
  .eai-tip:focus-visible{outline:2px solid var(--tip-c);outline-offset:2px}
  .eai-tip.eai-tip-inline{position:relative;top:auto;right:auto;display:inline-grid;vertical-align:middle;margin:0 4px}
  html[data-theme="dark"] .eai-tip,html.dark .eai-tip,body.dark .eai-tip,.eai-tip.eai-tip-dark{--tip-c:#7cc4ff;--tip-bg:rgba(10,18,28,.85)}
  .eai-tip.eai-tip-light{--tip-c:#0b6bcb!important;--tip-bg:rgba(255,255,255,.92)!important}
  html.eai-tech-off .eai-tip{display:none!important}
  .eai-pop{position:fixed;z-index:2147483100;max-width:300px;padding:10px 12px 11px;border-radius:12px;
    background:#fff;color:#102536;border:1px solid #d9e0e7;box-shadow:0 12px 32px rgba(14,42,71,.22);
    font:12.5px/1.45 "Inter","IBM Plex Sans","Segoe UI",Roboto,Arial,sans-serif;animation:eai-rise .14s ease-out}
  .eai-pop.eai-dark{background:#16202b;color:#e3e9ef;border-color:#2c3a49;box-shadow:0 12px 32px rgba(0,0,0,.55)}
  .eai-pop h6{margin:0 0 6px;font:600 10.5px/1.2 inherit;letter-spacing:.08em;text-transform:uppercase;opacity:.6}
  .eai-pop ul{margin:0;padding:0;list-style:none;display:flex;flex-direction:column;gap:4px}
  .eai-pop li{padding-left:12px;position:relative}
  .eai-pop li::before{content:"";position:absolute;left:0;top:.6em;width:5px;height:5px;border-radius:50%;background:#0b6bcb}
  .eai-pop.eai-dark li::before{background:#7cc4ff}
  /* header on/off switch for the (i) markers */
  .eai-techtoggle{display:inline-flex;align-items:center;gap:6px;height:34px;padding:0 11px 0 8px;border-radius:9px;cursor:pointer;white-space:nowrap;
    border:1px solid color-mix(in srgb,currentColor 22%,transparent);background:transparent;color:inherit;font:600 12.5px/1 inherit;font-family:inherit;opacity:.8}
  .eai-techtoggle:hover{opacity:1;background:color-mix(in srgb,currentColor 8%,transparent)}
  .eai-techtoggle svg{width:17px;height:17px;flex:none}
  .eai-techtoggle[aria-pressed="true"]{opacity:1;color:var(--eai-tt-on,#0b6bcb);border-color:color-mix(in srgb,var(--eai-tt-on,#0b6bcb) 55%,transparent);
    background:color-mix(in srgb,var(--eai-tt-on,#0b6bcb) 9%,transparent)}
  html[data-theme="dark"] .eai-techtoggle,html.dark .eai-techtoggle{--eai-tt-on:#7cc4ff}
  .eai-techtoggle:focus-visible{outline:2px solid var(--eai-tt-on,#0b6bcb);outline-offset:2px}
  .eai-techtoggle.eai-tt-compact span{display:none}
  .eai-techtoggle.eai-tt-compact{padding:0;width:34px;justify-content:center}
  @media (prefers-reduced-motion:reduce){.eai-root *{animation:none!important}}
  @media (max-width:520px){.eai-panel{height:calc(100vh - 24px)}}
  `;

  function injectCss() {
    if (document.getElementById('eai-css')) return;
    const s = document.createElement('style');
    s.id = 'eai-css';
    s.textContent = CSS;
    document.head.appendChild(s);
  }

  // ---------------------------------------------------------------- helpers
  const esc = (t) => String(t == null ? '' : t).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  // **bold** and status words, nothing else: answers are built by the app, never raw HTML
  const fmt = (t) => esc(t)
    .replace(/\*\*(.+?)\*\*/g, '<b>$1</b>')
    .replace(/\[\[(ok|warn|crit):(.+?)\]\]/g, '<span class="eai-$1">$2</span>');

  const ICON = {
    // assistant: a speech bubble with a spark (answers questions about this app's data)
    chat: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M20.5 11.6a8 8 0 0 1-11.7 7.1L3.5 20l1.4-4.6a8 8 0 1 1 15.6-3.8z"/><path d="M12.3 7.4l.95 2.35 2.35.95-2.35.95-.95 2.35-.95-2.35-2.35-.95 2.35-.95z" fill="currentColor" stroke-width="1"/></svg>',
    bot: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M20.5 11.6a8 8 0 0 1-11.7 7.1L3.5 20l1.4-4.6a8 8 0 1 1 15.6-3.8z"/><path d="M12.3 7.4l.95 2.35 2.35.95-2.35.95-.95 2.35-.95-2.35-2.35-.95 2.35-.95z" fill="currentColor" stroke-width="1"/></svg>',
    info: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><circle cx="12" cy="12" r="9.5"/><path d="M12 11v6"/><circle cx="12" cy="7.6" r="1.2" fill="currentColor" stroke="none"/></svg>',
    close: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18"/></svg>',
    reset: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 12a9 9 0 1 0 2.6-6.4"/><path d="M3 4v5h5"/></svg>',
    send: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M22 2L11 13M22 2l-7 20-4-9-9-4z"/></svg>',
  };

  function isDark() {
    const h = document.documentElement;
    return h.getAttribute('data-theme') === 'dark' || h.classList.contains('dark')
      || (document.body && (document.body.classList.contains('dark') || document.body.getAttribute('data-theme') === 'dark'));
  }

  // ---------------------------------------------------------------- NLU
  const STOP = new Set('a an the is are was were be of in on at to for me my our we us you your i it its this that these those please can could would will do does did show tell give what whats which who how about with and or any some there here now currently right'.split(' '));

  function normalize(text) {
    return String(text || '').toLowerCase()
      .replace(/[’']/g, '')
      .replace(/[^a-z0-9.\-\s%]/g, ' ')
      .replace(/\s+/g, ' ').trim();
  }
  function tokens(text) { return normalize(text).split(' ').filter(Boolean); }
  function words(text) { return tokens(text).filter((w) => !STOP.has(w)); }

  function lev(a, b) {
    if (a === b) return 0;
    const m = a.length, n = b.length;
    if (!m || !n) return m || n;
    let prev = Array.from({ length: n + 1 }, (_, j) => j);
    for (let i = 1; i <= m; i += 1) {
      const cur = [i];
      for (let j = 1; j <= n; j += 1) {
        cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
      }
      prev = cur;
    }
    return prev[n];
  }
  /** Close enough to count as the same word ("temprature" ~ "temperature"). */
  function similar(a, b) {
    if (a === b) return true;
    if (a.length < 4 || b.length < 4) return false;
    if (a.length >= 5 && (b.startsWith(a) || a.startsWith(b))) return true;
    return lev(a, b) <= (Math.max(a.length, b.length) >= 8 ? 2 : 1);
  }
  /** Does `text` contain `phrase` (all its words in order, fuzzy per word)? */
  function hasPhrase(text, phrase) {
    const t = tokens(text), p = tokens(phrase);
    if (!p.length) return false;
    for (let i = 0; i + p.length <= t.length; i += 1) {
      let ok = true;
      for (let k = 0; k < p.length; k += 1) if (!similar(t[i + k], p[k])) { ok = false; break; }
      if (ok) return true;
    }
    return false;
  }
  /** Score intents: each intent = { id, phrases: [...], weight? }. Returns best { id, score } or null. */
  function matchIntent(text, intents) {
    let best = null;
    for (const it of intents) {
      let score = 0;
      for (const ph of it.phrases) if (hasPhrase(text, ph)) score += tokens(ph).length;
      score *= it.weight || 1;
      if (score > 0 && (!best || score > best.score)) best = { id: it.id, score };
    }
    return best;
  }
  /** Find entities by name/aliases: entities = [{ id, names: [...] }] → matches sorted by position. */
  function findEntities(text, entities) {
    const t = tokens(text);
    const found = [];
    for (const e of entities) {
      let pos = -1, len = 0;
      for (const name of e.names) {
        const p = tokens(name);
        if (!p.length) continue;
        for (let i = 0; i + p.length <= t.length; i += 1) {
          let ok = true;
          for (let k = 0; k < p.length; k += 1) {
            const exact = /\d/.test(p[k]) || p[k].length < 4;
            if (exact ? t[i + k] !== p[k] : !similar(t[i + k], p[k])) { ok = false; break; }
          }
          if (ok && (pos < 0 || p.length > len)) { pos = i; len = p.length; }
        }
      }
      if (pos >= 0) found.push({ entity: e, pos, len });
    }
    // longest match wins where two overlap ("dxb cnc-01" over "cnc-01")
    found.sort((a, b) => b.len - a.len);
    const used = new Set();
    const out = [];
    for (const f of found) {
      const span = Array.from({ length: f.len }, (_, k) => f.pos + k);
      if (span.some((i) => used.has(i))) continue;
      span.forEach((i) => used.add(i));
      out.push(f);
    }
    return out.sort((a, b) => a.pos - b.pos).map((f) => f.entity);
  }
  /** "last 2 days", "past 12 hours", "yesterday", "today", "last night", "this week" → hours (or null). */
  function timeWindow(text) {
    const t = normalize(text);
    let m = t.match(/(\d+(?:\.\d+)?)\s*(hour|hr|h|day|d|week|wk|minute|min)s?\b/);
    if (m) {
      const n = parseFloat(m[1]);
      const u = m[2];
      if (u.startsWith('h')) return n;
      if (u.startsWith('d')) return n * 24;
      if (u.startsWith('w')) return n * 168;
      if (u.startsWith('m')) return n / 60;
    }
    if (/\blast night|overnight\b/.test(t)) return 12;
    if (/\byesterday\b/.test(t)) return 48;
    if (/\btoday|this morning|so far\b/.test(t)) return 24;
    if (/\bthis week|past week|last week|7 days\b/.test(t)) return 168;
    if (/\bthis month|last month|30 days|month\b/.test(t)) return 720;
    if (/\b(an|last|past) hour\b/.test(t)) return 1;
    if (/\b(a|last|past) day\b/.test(t)) return 24;
    return null;
  }

  const nlu = { normalize, tokens, words, similar, hasPhrase, matchIntent, findEntities, timeWindow, lev };

  // ---------------------------------------------------------------- chart (inline SVG)
  function chartSvg(c) {
    const pts = (c.points || []).filter((p) => typeof p.v === 'number');
    if (pts.length < 2) return '';
    const W = 360, H = 92, P = 4;
    const vs = pts.map((p) => p.v);
    let lo = Math.min(...vs), hi = Math.max(...vs);
    if (typeof c.warn === 'number') hi = Math.max(hi, c.warn);
    if (typeof c.crit === 'number') hi = Math.max(hi, c.crit);
    if (hi === lo) hi = lo + 1;
    const x = (i) => P + (i / (pts.length - 1)) * (W - 2 * P);
    const y = (v) => H - P - ((v - lo) / (hi - lo)) * (H - 2 * P);
    const line = pts.map((p, i) => `${i ? 'L' : 'M'}${x(i).toFixed(1)},${y(p.v).toFixed(1)}`).join('');
    const area = `${line}L${x(pts.length - 1).toFixed(1)},${H - P}L${P},${H - P}Z`;
    const ref = (v, cls) => (typeof v === 'number'
      ? `<line x1="${P}" x2="${W - P}" y1="${y(v).toFixed(1)}" y2="${y(v).toFixed(1)}" stroke="currentColor" class="${cls}" stroke-dasharray="4 4" stroke-width="1"/>` : '');
    return `<svg class="eai-chart" viewBox="0 0 ${W} ${H}" preserveAspectRatio="none" role="img" aria-label="${esc(c.label || 'chart')}">
      <path d="${area}" fill="var(--eai-accent)" opacity=".12"/>
      <path d="${line}" fill="none" stroke="var(--eai-accent)" stroke-width="2" vector-effect="non-scaling-stroke"/>
      ${ref(c.warn, 'eai-warn')}${ref(c.crit, 'eai-crit')}</svg>
      <div class="eai-chart-cap"><span>${esc(c.from || '')}</span><span>${esc(c.label || '')}</span><span>${esc(c.to || '')}</span></div>`;
  }

  // ---------------------------------------------------------------- widget
  function mount(opts) {
    injectCss();
    const o = Object.assign({
      name: 'Assistant',
      subtitle: 'Answers from this application’s live data',
      engine: 'Rule-based language matching · works offline',
      greeting: 'Hi! How can I help?',
      suggestions: () => [],
      answer: () => ({ text: 'Not configured.' }),
      onAction: () => {},
    }, opts || {});

    const root = document.createElement('div');
    root.className = 'eai-root';
    root.innerHTML = `
      <button type="button" class="eai-fab" aria-haspopup="dialog" aria-label="Open ${esc(o.name)}">${ICON.chat}<span>Ask ${esc(o.short || 'AI')}</span></button>
      <section class="eai-panel" role="dialog" aria-label="${esc(o.name)}">
        <header class="eai-head">
          <span class="eai-avatar">${ICON.bot}</span>
          <div class="eai-title"><b>${esc(o.name)}</b><span>${esc(o.subtitle)}</span></div>
          <button type="button" class="eai-icon" data-eai="reset" title="New conversation" aria-label="New conversation">${ICON.reset}</button>
          <button type="button" class="eai-icon" data-eai="close" title="Close" aria-label="Close">${ICON.close}</button>
        </header>
        <div class="eai-engine"><i>Engine</i>${esc(o.engine)}</div>
        <div class="eai-log" aria-live="polite"></div>
        <div class="eai-chips"></div>
        <form class="eai-form" autocomplete="off">
          <input class="eai-input" type="text" maxlength="300" placeholder="Ask a question…" aria-label="Your question">
          <button class="eai-send" type="submit" aria-label="Send">${ICON.send}</button>
        </form>
      </section>`;
    document.body.appendChild(root);
    // inside the platform dashboard the bottom-right corner holds its back button
    try { if (window.self !== window.top) root.classList.add('eai-framed'); } catch (e) { root.classList.add('eai-framed'); }

    const $ = (s) => root.querySelector(s);
    const log = $('.eai-log'), input = $('.eai-input'), chips = $('.eai-chips');
    let busy = false;

    const syncTheme = () => root.classList.toggle('eai-dark', isDark());
    syncTheme();
    const mo = new MutationObserver(syncTheme);
    mo.observe(document.documentElement, { attributes: true, attributeFilter: ['class', 'data-theme'] });
    if (document.body) mo.observe(document.body, { attributes: true, attributeFilter: ['class', 'data-theme'] });

    function scroll() { log.scrollTop = log.scrollHeight; }
    function addUser(text) {
      const d = document.createElement('div');
      d.className = 'eai-msg eai-user';
      d.textContent = text;
      log.appendChild(d);
      scroll();
    }
    function addBot(r) {
      const d = document.createElement('div');
      d.className = 'eai-msg eai-bot';
      let html = fmt(r.text || '');
      if (r.table && r.table.rows && r.table.rows.length) {
        html += `<table class="eai-table"><thead><tr>${r.table.head.map((h) => `<th>${esc(h)}</th>`).join('')}</tr></thead><tbody>`
          + r.table.rows.map((row) => `<tr>${row.map((c) => (typeof c === 'number' ? `<td class="n">${esc(c)}</td>` : `<td>${fmt(c)}</td>`)).join('')}</tr>`).join('')
          + '</tbody></table>';
      }
      if (r.chart) html += chartSvg(r.chart);
      if (r.tag) html += `<div><span class="eai-tag">${esc(r.tag)}</span></div>`;
      d.innerHTML = html;
      if (r.actions && r.actions.length) {
        const row = document.createElement('div');
        row.className = 'eai-actions';
        r.actions.forEach((a) => {
          const b = document.createElement('button');
          b.type = 'button';
          b.className = 'eai-act';
          b.textContent = a.label;
          b.addEventListener('click', () => { try { o.onAction(a.action, a); } catch (e) { console.error(e); } });
          row.appendChild(b);
        });
        d.appendChild(row);
      }
      log.appendChild(d);
      setChips(r.chips && r.chips.length ? r.chips : o.suggestions());
      scroll();
    }
    function setChips(list) {
      chips.innerHTML = '';
      (list || []).slice(0, 8).forEach((q) => {
        const b = document.createElement('button');
        b.type = 'button';
        b.className = 'eai-chip';
        b.textContent = q;
        b.addEventListener('click', () => ask(q));
        chips.appendChild(b);
      });
    }
    async function ask(text) {
      text = String(text || '').trim();
      if (!text || busy) return;
      busy = true;
      input.value = '';
      addUser(text);
      const t = document.createElement('div');
      t.className = 'eai-msg eai-bot';
      t.innerHTML = '<span class="eai-typing"><i></i><i></i><i></i></span>';
      log.appendChild(t);
      scroll();
      let reply;
      try {
        const started = Date.now();
        reply = await o.answer(text);
        const wait = 250 - (Date.now() - started); // let the dots show for a moment
        if (wait > 0) await new Promise((r) => setTimeout(r, wait));
      } catch (e) {
        console.error('[assistant]', e);
        reply = { text: 'Sorry, I could not read the data just now. Please try again in a moment.' };
      }
      t.remove();
      addBot(reply || { text: 'No answer.' });
      busy = false;
      input.focus();
    }
    function reset() {
      log.innerHTML = '';
      addBot({ text: o.greeting, chips: o.suggestions() });
    }
    function open() { root.classList.add('eai-open'); if (!log.childElementCount) reset(); setTimeout(() => input.focus(), 50); }
    function close() { root.classList.remove('eai-open'); $('.eai-fab').focus(); }

    $('.eai-fab').addEventListener('click', open);
    $('[data-eai="close"]').addEventListener('click', close);
    $('[data-eai="reset"]').addEventListener('click', reset);
    $('.eai-form').addEventListener('submit', (e) => { e.preventDefault(); ask(input.value); });
    root.addEventListener('keydown', (e) => { if (e.key === 'Escape' && root.classList.contains('eai-open')) { e.stopPropagation(); close(); } });
    // keep app keyboard shortcuts (Delete, arrows, …) from firing while typing
    input.addEventListener('keydown', (e) => e.stopPropagation());

    const api = { open, close, ask, reset, root, refreshChips: () => setChips(o.suggestions()) };
    return api;
  }

  window.EdgeAIAssistant = { mount, nlu, esc };

  // ---------------------------------------------------------------- tech labels
  const TECH_KEY = 'edgeai.techLabels';
  let techRules = [];
  let techTimer = null;

  function techEnabled() {
    try {
      const q = new URLSearchParams(location.search).get('labels');
      if (q === 'off' || q === '0') return false;
      return localStorage.getItem(TECH_KEY) !== 'off';
    } catch (e) { return true; }
  }
  function applyTechState() { document.documentElement.classList.toggle('eai-tech-off', !techEnabled()); }

  // Elements that cannot hold a child: their (i) goes into the parent instead
  const NO_CHILDREN = /^(INPUT|SELECT|TEXTAREA|CANVAS|IMG|VIDEO|SVG|IFRAME|BR|HR)$/i;

  function applyRules() {
    techTimer = null;
    for (const r of techRules) {
      let targets;
      try { targets = document.querySelectorAll(r.selector); } catch (e) { continue; }
      targets.forEach((el) => {
        let host = el;
        if (NO_CHILDREN.test(el.tagName) || el instanceof SVGElement) host = el.parentElement;
        if (!host || host.querySelector(`:scope > .eai-tip[data-rule="${r.id}"]`)) return;
        const b = document.createElement('button');
        b.type = 'button';
        b.className = 'eai-tip' + (r.place === 'inline' ? ' eai-tip-inline' : '') + (r.dark ? ' eai-tip-dark' : '') + (r.light ? ' eai-tip-light' : '');
        b.dataset.rule = r.id;
        b.textContent = 'i';
        b.setAttribute('aria-label', 'Technology used here: ' + r.text);
        b.setAttribute('aria-expanded', 'false');
        // 'float' rules keep their own position, 'inline' ones follow the text (e.g. a heading);
        // the rest sit in the top-right corner
        if (r.place === 'float' && r.style) Object.assign(b.style, { top: 'auto', right: 'auto', bottom: 'auto', left: 'auto' }, r.style);
        if (r.tipStyle) Object.assign(b.style, r.tipStyle);
        if (r.place !== 'inline' && getComputedStyle(host).position === 'static') host.style.position = 'relative';
        b.addEventListener('click', (e) => { e.preventDefault(); e.stopPropagation(); showPop(b, r.text); });
        host.appendChild(b);
      });
    }
  }

  // ---- popover with the technology list
  let pop = null, popFor = null;
  function hidePop() {
    if (popFor) popFor.setAttribute('aria-expanded', 'false');
    if (pop) pop.remove();
    pop = popFor = null;
  }
  function showPop(btn, text) {
    if (popFor === btn) return hidePop();
    hidePop();
    pop = document.createElement('div');
    pop.className = 'eai-pop' + (isDark() || btn.classList.contains('eai-tip-dark') ? ' eai-dark' : '');
    if (btn.classList.contains('eai-tip-light')) pop.classList.remove('eai-dark');
    pop.setAttribute('role', 'tooltip');
    const items = String(text).split(/\s+·\s+|\s*;\s*/).filter(Boolean);
    pop.innerHTML = '<h6>Technology</h6><ul>' + items.map((t) => `<li>${esc(t)}</li>`).join('') + '</ul>';
    document.body.appendChild(pop);
    popFor = btn;
    btn.setAttribute('aria-expanded', 'true');
    const r = btn.getBoundingClientRect(), w = pop.offsetWidth, h = pop.offsetHeight;
    let x = Math.min(Math.max(8, r.left + r.width / 2 - w / 2), innerWidth - w - 8);
    let y = r.bottom + 8;
    if (y + h > innerHeight - 8) y = Math.max(8, r.top - h - 8);
    pop.style.left = x + 'px';
    pop.style.top = y + 'px';
  }
  document.addEventListener('click', (e) => { if (pop && !pop.contains(e.target)) hidePop(); }, true);
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape') hidePop(); });
  addEventListener('scroll', hidePop, true);
  addEventListener('resize', hidePop);

  window.EdgeAITech = {
    /** rules: [{ selector, text, place: 'after'|'inside'|'before'|'float', style?, dark? }] */
    register(rules) {
      injectCss();
      rules.forEach((r, i) => techRules.push(Object.assign({ id: `t${techRules.length}-${i}` }, r)));
      applyTechState();
      applyRules();
      if (!window.EdgeAITech._observer && document.body) {
        window.EdgeAITech._observer = new MutationObserver(() => { if (!techTimer) techTimer = setTimeout(applyRules, 300); });
        window.EdgeAITech._observer.observe(document.body, { childList: true, subtree: true });
      }
    },
    enabled: techEnabled,
    toggle() {
      try { localStorage.setItem(TECH_KEY, techEnabled() ? 'off' : 'on'); } catch (e) {}
      applyTechState();
      hidePop();
      document.querySelectorAll('.eai-techtoggle').forEach((b) => b.setAttribute('aria-pressed', String(techEnabled())));
    },
    /**
     * Puts the "Tech labels" on/off button into the app's header.
     *   target: element or selector · where: 'beforeend' | 'afterbegin' | 'beforebegin' | 'afterend'
     *   opts: { compact: true → icon only, className: extra classes to match the app's buttons }
     */
    mountToggle(target, where, opts) {
      injectCss();
      const el = typeof target === 'string' ? document.querySelector(target) : target;
      if (!el) return null;
      const o = opts || {};
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'eai-techtoggle' + (o.compact ? ' eai-tt-compact' : '') + (o.className ? ' ' + o.className : '');
      b.title = 'Technology labels: show or hide the (i) markers that name the technology behind each part';
      b.setAttribute('aria-label', 'Technology labels');
      b.innerHTML = ICON.info + '<span>' + esc(o.label || 'Tech labels') + '</span>';
      b.setAttribute('aria-pressed', String(techEnabled()));
      b.addEventListener('click', () => window.EdgeAITech.toggle());
      el.insertAdjacentElement(where || 'beforeend', b);
      return b;
    },
  };
  applyTechState();
})();
