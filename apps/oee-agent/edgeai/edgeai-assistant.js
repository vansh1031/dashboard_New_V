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
 *   EdgeAIArch.mountButton(target, where, spec)  — one-page architecture pop-up
 *   EdgeAIFit  — scales the page to the screen (large TV … small laptop)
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
  /* "Ask AI" buddy: a small robot that jogs from the corner to the middle of the screen and back.
     Only transform is animated (cheap on the Jetson); it stops while hovered, while the chat is
     open, when the tab is hidden and for prefers-reduced-motion. */
  .eai-fab.eai-buddy{position:relative;padding:0;background:none;box-shadow:none;border-radius:0;gap:6px;color:var(--eai-text);
    align-items:flex-end;transition:transform var(--eai-run,0s) linear;will-change:transform}
  .eai-fab .eai-bot{width:calc(54px * var(--eai-bs,1));height:calc(64px * var(--eai-bs,1));flex:none;overflow:visible;filter:drop-shadow(0 6px 8px rgba(14,42,71,.28))}
  .eai-bot .bd{transition:transform .25s}
  .eai-buddy.eai-left .eai-bot .bd{transform:scaleX(-1)}
  .eai-bot .leg{transform-box:fill-box;transform-origin:50% 0}
  .eai-buddy.eai-run .eai-bot .leg.l{animation:eai-step .36s ease-in-out infinite alternate}
  .eai-buddy.eai-run .eai-bot .leg.r{animation:eai-step .36s ease-in-out infinite alternate-reverse}
  .eai-buddy.eai-run .eai-bot .arm.l{animation:eai-swing .36s ease-in-out infinite alternate-reverse}
  .eai-buddy.eai-run .eai-bot .arm.r{animation:eai-swing .36s ease-in-out infinite alternate}
  .eai-buddy.eai-run .eai-bot .up{animation:eai-bob .18s ease-in-out infinite alternate}
  .eai-buddy.eai-wave .eai-bot .arm.r{animation:eai-wave .5s ease-in-out 4 alternate}
  .eai-bot .arm{transform-box:fill-box;transform-origin:50% 10%}
  .eai-bot .eye{transform-box:fill-box;transform-origin:center;animation:eai-blink 4.5s infinite}
  @keyframes eai-step{from{transform:rotate(-28deg)}to{transform:rotate(28deg)}}
  @keyframes eai-swing{from{transform:rotate(-30deg)}to{transform:rotate(30deg)}}
  @keyframes eai-bob{to{transform:translateY(-2.5px)}}
  @keyframes eai-wave{from{transform:rotate(-20deg)}to{transform:rotate(-150deg)}}
  @keyframes eai-blink{0%,94%,100%{transform:scaleY(1)}97%{transform:scaleY(.1)}}
  .eai-say{margin-bottom:30px;padding:7px 12px;border-radius:14px 14px 3px 14px;background:var(--eai-accent);color:var(--eai-accent-text);
    font-family:inherit;font-size:13px;font-weight:600;line-height:1;white-space:nowrap;box-shadow:var(--eai-shadow);transition:opacity .2s}
  .eai-buddy.eai-run .eai-say{opacity:0}
  .eai-buddy:hover .eai-say{opacity:1}
  @media (prefers-reduced-motion:reduce){.eai-buddy *{animation:none!important}.eai-fab.eai-buddy{transition:none}}
  .eai-fab:focus-visible,.eai-panel button:focus-visible,.eai-panel input:focus-visible{outline:3px solid var(--eai-accent);outline-offset:2px}
  .eai-panel{position:absolute;right:0;bottom:0;width:min(400px,calc(var(--vw,1vw)*100 - 24px));height:min(600px,calc(var(--vh,1vh)*100 - 36px));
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
  @media (max-width:520px){.eai-panel{height:calc(var(--vh,1vh)*100 - 24px)}}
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

  // the "Ask AI" robot (body in the assistant's accent colour)
  const BUDDY = `<svg class="eai-bot" viewBox="0 0 54 64" aria-hidden="true"><g class="bd"><g class="up">
    <rect class="leg l" x="18" y="46" width="7" height="14" rx="3.5" fill="#27384a"/>
    <rect class="leg r" x="29" y="46" width="7" height="14" rx="3.5" fill="#33475c"/>
    <rect class="arm l" x="7" y="31" width="6" height="14" rx="3" fill="var(--eai-accent)" opacity=".8"/>
    <rect x="13" y="29" width="28" height="20" rx="8" fill="var(--eai-accent)"/>
    <circle cx="27" cy="39" r="3.2" fill="#fff" opacity=".85"/>
    <rect class="arm r" x="41" y="31" width="6" height="14" rx="3" fill="var(--eai-accent)"/>
    <line x1="27" y1="3" x2="27" y2="9" stroke="#27384a" stroke-width="2"/><circle cx="27" cy="3" r="2.6" fill="#ffb020"/>
    <rect x="10" y="8" width="34" height="22" rx="10" fill="#eef3f8" stroke="#27384a" stroke-width="2"/>
    <rect x="15" y="13" width="24" height="12" rx="6" fill="#17222e"/>
    <rect class="eye" x="20" y="16.5" width="4" height="5" rx="2" fill="#5ee0ff"/>
    <rect class="eye" x="30" y="16.5" width="4" height="5" rx="2" fill="#5ee0ff"/>
  </g></g></svg>`;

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
      <button type="button" class="eai-fab eai-buddy" aria-haspopup="dialog" aria-label="Open ${esc(o.name)}"><span class="eai-say">Ask ${esc(o.short || 'AI')}</span>${BUDDY}</button>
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

    // buddy: home → run to the middle → wave → run back → rest, again and again
    const fab = $('.eai-fab');
    const still = () => root.classList.contains('eai-open') || document.hidden ||
      (window.matchMedia && matchMedia('(prefers-reduced-motion: reduce)').matches);
    let leg = 0, buddyTimer = 0;
    function moveTo(x, secs) {
      fab.style.setProperty('--eai-run', secs + 's');
      fab.style.transform = x ? `translateX(${-x}px)` : '';
    }
    function buddyStep() {
      clearTimeout(buddyTimer);
      if (fab.matches(':hover')) { buddyTimer = setTimeout(buddyStep, 1500); return; }   // stay put under the mouse
      if (still()) {                                        // wait at home, try again later
        if (leg !== 0) { fab.classList.remove('eai-run', 'eai-left', 'eai-wave'); moveTo(0, 0); leg = 0; }
        buddyTimer = setTimeout(buddyStep, 3000); return;
      }
      const z = (window.EdgeAIFit && EdgeAIFit.zoom()) || 1;
      const dist = Math.max(0, (innerWidth / 2 - 90) / z);  // corner → about the middle of the screen
      const secs = Math.max(2.5, dist / 110);               // ~110 px a second
      fab.classList.remove('eai-wave');
      if (leg === 0) { leg = 1; fab.classList.add('eai-run', 'eai-left'); moveTo(dist, secs); buddyTimer = setTimeout(buddyStep, secs * 1000); }
      else if (leg === 1) { leg = 2; fab.classList.remove('eai-run'); fab.classList.add('eai-wave'); buddyTimer = setTimeout(buddyStep, 2200); }
      else if (leg === 2) { leg = 3; fab.classList.remove('eai-left'); fab.classList.add('eai-run'); moveTo(0, secs); buddyTimer = setTimeout(buddyStep, secs * 1000); }
      else { leg = 0; fab.classList.remove('eai-run'); buddyTimer = setTimeout(buddyStep, 6000); }
    }
    buddyTimer = setTimeout(buddyStep, 4000);
    // hovered: stop where it is (so it is easy to click); afterwards it walks back home
    fab.addEventListener('mouseenter', () => {
      clearTimeout(buddyTimer);
      const t = getComputedStyle(fab).transform;
      fab.style.setProperty('--eai-run', '0s');
      fab.style.transform = t === 'none' ? '' : t;
      fab.classList.remove('eai-run', 'eai-wave');
      if (leg !== 0) leg = 2;
      buddyTimer = setTimeout(buddyStep, 2500);
    });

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
    const z0 = (window.EdgeAIFit && EdgeAIFit.zoom()) || 1, ww = w * z0, hh = h * z0;
    let x = Math.min(Math.max(8, r.left + r.width / 2 - ww / 2), innerWidth - ww - 8);
    let y = r.bottom + 8;
    if (y + hh > innerHeight - 8) y = Math.max(8, r.top - hh - 8);
    const z = (window.EdgeAIFit && EdgeAIFit.zoom()) || 1;   // on-screen px → CSS px of a zoomed page
    pop.style.left = (x / z) + 'px';
    pop.style.top = (y / z) + 'px';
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

  // ================================================================ screen fit
  // Every app adapts to the screen: bigger on a large TV, a little smaller on a small laptop.
  //   1440×810 … 1920×1080 → 1 (as designed) · 3840×2160 → 2 · 1280×720 → 0.89 · never below 0.72
  // <html data-fit="zoom"> (default) zooms the page; data-fit="rem" scales the root font size instead
  // (React / Tailwind apps sized in rem); data-fit="off" or ?fit=off disables it.
  // Because zoom does not shrink vh / vw, apps size full-screen parts with var(--vh) / var(--vw).
  const FIT = { s: 1, zoom: 1, mode: 'zoom' };
  function fitScale(w, h) {
    if (w > 1920 && h > 1080) return Math.min(2.6, Math.min(w / 1920, h / 1080));
    if (w < 1440 || h < 810) return Math.max(0.72, Math.min(w / 1440, h / 810, 1));
    return 1;
  }

  // ---- zoom chosen by the user: Ctrl + / Ctrl − / Ctrl 0, Ctrl + mouse wheel or touchpad pinch.
  // It multiplies the automatic screen fit (the browser's own zoom would be undone by the fit), is
  // remembered, and is handed from the dashboard to every app it opens (?zoom=) and back.
  const ZKEY = 'edgeai.zoom';
  const ZSTEPS = [0.5, 0.67, 0.75, 0.8, 0.9, 1, 1.1, 1.25, 1.5, 1.75, 2, 2.5, 3];
  const clampZ = (z) => Math.min(3, Math.max(0.5, Number(z) || 1));
  let userZoom = 1;
  try {
    const q = new URLSearchParams(location.search).get('zoom');
    userZoom = clampZ(q || localStorage.getItem(ZKEY) || 1);
    if (q) localStorage.setItem(ZKEY, String(userZoom));
  } catch (e) { /* ignore */ }

  function applyFit() {
    const html = document.documentElement;
    let mode = html.getAttribute('data-fit') || 'zoom';
    try { if (new URLSearchParams(location.search).get('fit') === 'off') mode = 'off'; } catch (e) { /* ignore */ }
    const base = mode === 'off' ? 1 : fitScale(innerWidth, innerHeight);
    const s = Math.round(base * userZoom * 100) / 100;
    // a page that sizes itself (data-fit="off", e.g. EDGE AI) still zooms as a whole with the user's
    // Ctrl + / Ctrl −, unless it applies the zoom itself (data-zoom="own", the dashboard)
    const ownZoom = mode === 'off' && html.getAttribute('data-zoom') !== 'own' ? userZoom : 1;
    FIT.s = s; FIT.mode = mode; FIT.zoom = mode === 'zoom' ? s : ownZoom;
    if (mode === 'zoom' || ownZoom !== 1 || html.style.zoom) html.style.zoom = FIT.zoom === 1 ? '' : String(FIT.zoom);
    if (mode === 'rem') html.style.fontSize = s === 1 ? '' : (16 * s) + 'px';
    // the Ask-AI robot: the size it has today on a normal monitor (up to 1920×1080), a little bigger on
    // larger screens (at most 1.5×), never smaller than today on a small one; it ignores the screen fit
    const bot = Math.min(1.5, Math.max(1, Math.min(innerWidth / 1920, innerHeight / 1080)));
    html.style.setProperty('--eai-bs', String(Math.round(bot / base * 100) / 100));
    if (mode !== 'off') html.style.setProperty('--fit', String(s));   // an 'off' page may set --fit itself
    html.style.setProperty('--vh', (innerHeight / 100 / FIT.zoom) + 'px');
    html.style.setProperty('--vw', (innerWidth / 100 / FIT.zoom) + 'px');
  }

  let zToast = null, zToastT = 0;
  function showZoom() {
    if (!document.body) return;
    if (!zToast) {
      zToast = document.createElement('div');
      zToast.setAttribute('role', 'status');
      zToast.style.cssText = 'position:fixed;left:50%;top:14px;transform:translateX(-50%);z-index:2147483600;' +
        'padding:7px 14px;border-radius:16px;background:rgba(14,26,40,.86);color:#fff;font:600 13px/1 Inter,"Segoe UI",Roboto,Arial,sans-serif;' +
        'pointer-events:none;transition:opacity .25s;box-shadow:0 6px 18px rgba(0,0,0,.3)';
      document.body.appendChild(zToast);
    }
    zToast.textContent = 'Zoom ' + Math.round(userZoom * 100) + '%' + (userZoom === 1 ? '' : '   ·   Ctrl 0 = reset');
    zToast.style.opacity = '1';
    clearTimeout(zToastT);
    zToastT = setTimeout(() => { zToast.style.opacity = '0'; }, 1200);
  }
  function setZoom(z, fromParent) {
    z = clampZ(Math.round(z * 100) / 100);
    if (z === userZoom) { showZoom(); return; }
    userZoom = z;
    try { localStorage.setItem(ZKEY, String(z)); } catch (e) { /* ignore */ }
    applyFit();
    dispatchEvent(new Event('resize'));        // 3D views, charts and the dashboard re-measure
    showZoom();
    if (!fromParent && window.parent !== window) {   // tell the dashboard, so the next app opens at it too
      try { window.parent.postMessage({ edgeaiZoom: z }, '*'); } catch (e) { /* ignore */ }
    }
  }
  function stepZoom(dir) {
    if (dir === 0) return setZoom(1);
    const i = ZSTEPS.findIndex((v) => v >= userZoom - 0.001);
    const at = i < 0 ? ZSTEPS.length - 1 : i;
    const exact = Math.abs(ZSTEPS[at] - userZoom) < 0.001;
    setZoom(dir > 0 ? ZSTEPS[Math.min(ZSTEPS.length - 1, exact ? at + 1 : at)] : ZSTEPS[Math.max(0, at - 1)]);
  }
  addEventListener('keydown', (e) => {
    if (!(e.ctrlKey || e.metaKey) || e.altKey) return;
    const k = e.key, c = e.code;
    let dir = null;
    if (k === '+' || k === '=' || c === 'NumpadAdd' || c === 'Equal') dir = 1;
    else if (k === '-' || k === '_' || c === 'NumpadSubtract' || c === 'Minus') dir = -1;
    else if (k === '0' || c === 'Digit0' || c === 'Numpad0') dir = 0;
    if (dir === null) return;
    e.preventDefault();
    e.stopPropagation();
    stepZoom(dir);
  }, true);
  let wheelAcc = 0;
  addEventListener('wheel', (e) => {
    if (!e.ctrlKey) return;                     // Ctrl + wheel, and touchpad pinch
    e.preventDefault();
    wheelAcc += e.deltaY;
    if (Math.abs(wheelAcc) >= 60) { stepZoom(wheelAcc < 0 ? 1 : -1); wheelAcc = 0; }
  }, { passive: false, capture: true });
  addEventListener('message', (e) => {
    if (e.data && typeof e.data.edgeaiZoom === 'number') setZoom(e.data.edgeaiZoom, true);
  });

  window.EdgeAIFit = {
    /** current scale (1 = as designed) */ scale: () => FIT.s,
    /** CSS zoom in use: divide on-screen pixel distances by it before writing them into styles */ zoom: () => FIT.zoom,
    /** zoom chosen by the user (1 = 100 %) */ userZoom: () => userZoom,
    setZoom,
    apply: applyFit,
  };
  applyFit();
  addEventListener('resize', applyFit);

  // ================================================================ architecture one-pager
  //   EdgeAIArch.mountButton(target, where, spec, { className })   — "Architecture" button in the header
  //   EdgeAIArch.open(spec)
  //   Flow chart (preferred): spec.nodes = [{ id, c, r, span?, kind: hw|logic|ai|decision|action|store|ui, icon?, t, tech?, d? }]
  //                           spec.edges = [{ from, to, label?, tone?: 'ok'|'alert', both?, route?: 'h'|'v' }]
  //                           spec.groups = [{ label, nodes: [ids] }]   dashed box (e.g. "Runs on the Jetson")
  //   Lanes (older):  spec = { title, pitch (one plain sentence), subtitle?,
  //            lanes[i].icon: sensor camera chip ai screen bell stop drone chart gauge search list power apps globe share motor
  //            lanes[i].say: one plain line under the lane name
  //            benefits?: ['…'] — "Why it matters" column
  //            lanes: [{ name, items: [{ t, d, tag? }] }],      left → right, one column per layer
  //            links: ['USB serial', 'REST · SSE', …],           label on the arrow between lanes
  //            base?:  { name, items: [{ t, d }] },              storage / services band under the lanes
  //            flow:   ['…', …],                                 numbered "how it works" steps
  //            facts:  [['Runs on', 'Jetson Orin · offline'], …] }
  const ARCH_CSS = `
  .eai-arch-bg{position:fixed;inset:0;z-index:2147483200;background:rgba(6,12,20,.55);backdrop-filter:blur(3px);display:flex;align-items:center;justify-content:center;padding:16px}
  .eai-arch{--a-bg:#fff;--a-surface:#f4f6f9;--a-text:#10263b;--a-muted:#5a6b7c;--a-line:#dde3ea;
    width:min(1380px,calc((var(--vw,1vw)*100 - 32px) / var(--az,1)));max-height:calc((var(--vh,1vh)*100 - 32px) / var(--az,1));overflow:auto;background:var(--a-bg);color:var(--a-text);
    border-radius:16px;box-shadow:0 30px 80px rgba(0,0,0,.35);font:14px/1.45 "Inter","IBM Plex Sans","Segoe UI",Roboto,Arial,sans-serif;padding:22px 28px 24px}
  .eai-arch.eai-dark{--a-bg:#121b25;--a-surface:#1a2530;--a-text:#e4eaf0;--a-muted:#9aa9b8;--a-line:#2b3947}
  .eai-arch *{box-sizing:border-box}
  .eai-arch-h{display:flex;align-items:flex-start;gap:14px;margin-bottom:14px}
  .eai-arch-h .k{font:700 11px/1 inherit;font-family:inherit;letter-spacing:.16em;text-transform:uppercase;color:var(--a-muted)}
  .eai-arch-h h2{margin:6px 0 4px;font-size:24px;font-weight:750}
  .eai-arch-h .pitch{margin:0;font-size:17px;line-height:1.4;font-weight:550;max-width:980px}
  .eai-arch-h .sub{margin:4px 0 0;color:var(--a-muted);font-size:13.5px;max-width:980px}
  .eai-arch-h .sp{flex:1}
  .eai-arch-btn{border:1px solid var(--a-line);background:var(--a-surface);color:var(--a-text);border-radius:9px;height:34px;padding:0 12px;cursor:pointer;font:600 12.5px inherit;font-family:inherit;display:inline-flex;align-items:center;gap:6px}
  .eai-arch-btn svg{width:16px;height:16px}
  .eai-arch-flow{display:grid;align-items:stretch;gap:0}
  .eai-arch-lane{background:var(--a-surface);border:1px solid var(--a-line);border-top:4px solid var(--c);border-radius:12px;padding:12px;display:flex;flex-direction:column;gap:8px;min-width:0}
  .eai-arch-lane h3{margin:0;font-size:15px;font-weight:750;color:var(--a-text);display:flex;align-items:center;gap:9px;line-height:1.2}
  .eai-arch-lane h3 .ic{flex:none;display:grid;place-items:center;width:38px;height:38px;border-radius:11px;background:color-mix(in srgb,var(--c) 15%,transparent);color:var(--c);position:relative}
  .eai-arch-lane h3 .ic svg{width:22px;height:22px}
  .eai-arch-lane h3 .ic b{position:absolute;top:-6px;left:-6px;width:18px;height:18px;border-radius:50%;background:var(--c);color:#fff;font-size:10.5px;display:grid;place-items:center;border:2px solid var(--a-surface)}
  .eai-arch-lane .say{margin:0 0 2px;color:var(--a-muted);font-size:13px;line-height:1.35}
  .eai-arch-box{background:var(--a-bg);border:1px solid var(--a-line);border-left:3px solid color-mix(in srgb,var(--c) 55%,transparent);border-radius:9px;padding:8px 10px}
  .eai-arch-box .t{font-weight:650;font-size:14px;display:flex;align-items:center;gap:6px;flex-wrap:wrap}
  .eai-arch-box .d{color:var(--a-muted);font-size:12.8px;margin-top:2px;line-height:1.35}
  .eai-arch-box .tag{font:600 10.5px/1.6 ui-monospace,Menlo,Consolas,monospace;padding:0 6px;border-radius:5px;background:color-mix(in srgb,var(--c) 14%,transparent);color:var(--c)}
  .eai-arch-link{display:flex;flex-direction:column;align-items:center;justify-content:center;gap:6px;padding:0 4px;color:var(--a-muted)}
  .eai-arch-link svg{width:40px;height:20px}
  .eai-arch-link span{font:650 11.5px/1.25 inherit;font-family:inherit;text-align:center;max-width:86px}
  .eai-arch-base{margin-top:12px;border:1.5px dashed var(--a-line);border-radius:12px;padding:10px 12px;display:flex;gap:10px;align-items:stretch;flex-wrap:wrap}
  .eai-arch-base h3{margin:0;font-size:13px;font-weight:750;color:var(--a-text);align-self:center;min-width:150px;display:flex;align-items:center;gap:8px}
  .eai-arch-base h3 svg{width:20px;height:20px;color:#16a34a;flex:none}
  .eai-arch-base .eai-arch-box{flex:1 1 180px;--c:#64748b}
  .eai-arch-foot{display:grid;grid-template-columns:minmax(0,1.5fr) minmax(0,1fr);gap:22px;margin-top:16px}
  .eai-arch-foot.b3{grid-template-columns:minmax(0,1.25fr) minmax(0,1fr) minmax(0,.95fr)}
  .eai-arch-foot h4{margin:0 0 8px;font-size:12px;letter-spacing:.12em;text-transform:uppercase;color:var(--a-muted)}
  .eai-arch-foot ol{margin:0;padding-left:20px;list-style:decimal;display:grid;gap:5px;font-size:13.5px}
  .eai-arch-foot ol.refs{list-style:none;padding-left:0}
  .eai-arch-foot ul{margin:0;padding:0;list-style:none;display:grid;gap:6px;font-size:13.5px}
  .eai-arch-foot ul li{display:flex;gap:8px;align-items:flex-start}
  .eai-arch-foot ul li svg{flex:none;width:18px;height:18px;color:#16a34a;margin-top:1px}
  .eai-arch-foot table{width:100%;border-collapse:collapse;font-size:13px}
  .eai-arch-foot td{padding:5px 0;border-bottom:1px solid var(--a-line);vertical-align:top}
  .eai-arch-foot td:first-child{color:var(--a-muted);width:34%;padding-right:10px}
  .eai-fc-legend{display:flex;flex-wrap:wrap;align-items:center;gap:6px 16px;font-size:12px;color:var(--a-muted);margin:2px 0 0}
  .eai-fc-legend i{display:inline-block;width:14px;height:11px;border-radius:3px;border:2px solid var(--c);background:color-mix(in srgb,var(--c) 14%,transparent);margin-right:5px;vertical-align:-1px}
  .eai-fc-legend i.dia{width:11px;height:11px;border-radius:1px;transform:rotate(45deg) scale(.85)}
  .eai-fc-legend i.grp{border:2px dashed #16a34a;background:none}
  .eai-fc{position:relative;display:grid;column-gap:104px;row-gap:64px;padding:36px 18px 14px;align-items:center}
  .eai-fc-n{position:relative;z-index:2;background:var(--a-bg);border:1.5px solid color-mix(in srgb,var(--c) 60%,var(--a-line));border-radius:12px;padding:10px 12px;display:flex;gap:10px;align-items:flex-start;box-shadow:0 2px 8px rgba(0,0,0,.07);min-width:0}
  .eai-fc-n .ic{flex:none;width:36px;height:36px;border-radius:10px;background:color-mix(in srgb,var(--c) 15%,transparent);color:var(--c);display:grid;place-items:center;position:relative}
  .eai-fc-n .ic svg{width:20px;height:20px}
  .eai-fc-n .no{display:inline-grid;place-items:center;width:19px;height:19px;border-radius:50%;background:var(--c);color:#fff;font-size:10.5px;font-weight:700;border:2px solid var(--a-bg)}
  .eai-fc-n .ic .no{position:absolute;top:-8px;left:-8px}
  .eai-fc-n .tx{min-width:0}
  .eai-fc-n .t{font-weight:700;font-size:14px;line-height:1.25}
  .eai-fc-n .tech{display:inline-block;margin-top:4px;font:600 10.5px/1.6 ui-monospace,Menlo,Consolas,monospace;padding:0 6px;border-radius:5px;background:color-mix(in srgb,var(--c) 13%,transparent);color:var(--c)}
  .eai-fc-n .d{color:var(--a-muted);font-size:12.5px;margin-top:3px;line-height:1.3}
  .eai-fc-dec{background:none;border:0;box-shadow:none;padding:0;align-self:stretch;min-height:132px;display:grid;place-items:center}
  .eai-fc-dec .dia{position:absolute;inset:0;width:100%;height:100%;overflow:visible}
  .eai-fc-dec .dia polygon{fill:color-mix(in srgb,var(--c) 12%,var(--a-bg));stroke:var(--c);stroke-width:1.8;vector-effect:non-scaling-stroke}
  .eai-fc-dec .in{position:relative;text-align:center;padding:10px 25%}
  .eai-fc-dec .no{margin-bottom:3px}
  .eai-fc-dec .d{font-size:11.5px}
  .eai-fc-g{position:absolute;z-index:0;border:2px dashed color-mix(in srgb,#16a34a 60%,transparent);border-radius:16px;background:color-mix(in srgb,#16a34a 5%,transparent)}
  .eai-fc-g span{position:absolute;top:-12px;left:14px;background:var(--a-bg);padding:0 8px;font-size:12px;font-weight:700;color:#16a34a;display:flex;align-items:center;gap:6px;white-space:nowrap}
  .eai-fc-g span svg{width:15px;height:15px}
  .eai-fc-wires{position:absolute;left:0;top:0;z-index:1;pointer-events:none;overflow:visible}
  .eai-fc-wires .w{fill:none;stroke:var(--a-muted);stroke-width:2;stroke-dasharray:7 5;stroke-linejoin:round;animation:eai-fc-flow .9s linear infinite}
  .eai-fc-wires .w.alert{stroke:#dc2626}
  .eai-fc-wires .w.ok{stroke:#16a34a}
  .eai-fc-wires marker path{fill:var(--a-muted)}
  .eai-fc-wires marker.alert path{fill:#dc2626}
  .eai-fc-wires marker.ok path{fill:#16a34a}
  @keyframes eai-fc-flow{to{stroke-dashoffset:-12}}
  .eai-fc-lbl{position:absolute;z-index:3;font-size:11.5px;font-weight:650;line-height:1.25;color:var(--a-text);background:var(--a-bg);padding:2px 6px;border-radius:6px;border:1px solid var(--a-line);max-width:96px;text-align:center}
  .eai-fc-lbl.v{max-width:170px;text-align:left}
  .eai-fc-lbl.alert{color:#dc2626;border-color:color-mix(in srgb,#dc2626 40%,transparent)}
  .eai-fc-lbl.ok{color:#16a34a;border-color:color-mix(in srgb,#16a34a 40%,transparent)}
  @media print{.eai-fc-wires .w{animation:none}}
  @media (max-width:900px){.eai-arch-flow{grid-template-columns:1fr!important}.eai-arch-link{flex-direction:row;padding:4px 0}.eai-arch-link svg{transform:rotate(90deg)}.eai-arch-foot{grid-template-columns:1fr}}
  @media print{body>*:not(.eai-arch-bg){display:none!important}.eai-arch-bg{position:static;background:none;padding:0}.eai-arch{box-shadow:none;max-height:none;width:100%}.eai-arch-h .eai-arch-btn{display:none}}
  `;
  // plain line icons for the lanes (24×24, stroke = currentColor)
  const ARCH_ICONS = {
    sensor: '<path d="M3 12h4l2.5-6 5 12 2.5-6h4"/>',
    camera: '<path d="M4 8h3l2-3h6l2 3h3v11H4z"/><circle cx="12" cy="13" r="3.5"/>',
    chip: '<rect x="6" y="6" width="12" height="12" rx="2"/><rect x="9.5" y="9.5" width="5" height="5" rx=".8"/><path d="M9 3v3M15 3v3M9 18v3M15 18v3M3 9h3M3 15h3M18 9h3M18 15h3"/>',
    ai: '<path d="M12 3l1.8 5.2L19 10l-5.2 1.8L12 17l-1.8-5.2L5 10l5.2-1.8z"/><path d="M19 15l.8 2.2L22 18l-2.2.8L19 21l-.8-2.2L16 18l2.2-.8z"/>',
    screen: '<rect x="3" y="4" width="18" height="12" rx="2"/><path d="M8 20h8M12 16v4"/>',
    bell: '<path d="M6 16v-5a6 6 0 0 1 12 0v5l2 2H4z"/><path d="M10 20.5a2 2 0 0 0 4 0"/>',
    stop: '<path d="M8 3h8l5 5v8l-5 5H8l-5-5V8z"/><path d="M8.5 12h7"/>',
    drone: '<circle cx="5.5" cy="5.5" r="2.5"/><circle cx="18.5" cy="5.5" r="2.5"/><circle cx="5.5" cy="18.5" r="2.5"/><circle cx="18.5" cy="18.5" r="2.5"/><rect x="9" y="9" width="6" height="6" rx="1.5"/><path d="M7.5 7.5 9 9M16.5 7.5 15 9M7.5 16.5 9 15M16.5 16.5 15 15"/>',
    chart: '<path d="M4 4v16h16"/><path d="M8 15l3.5-4.5 3 3L20 7"/>',
    gauge: '<path d="M4 17a8 8 0 1 1 16 0"/><path d="M12 17l4-5"/><circle cx="12" cy="17" r="1.2"/>',
    search: '<circle cx="11" cy="11" r="6.5"/><path d="M16 16l4.5 4.5"/>',
    list: '<rect x="5" y="4" width="14" height="17" rx="2"/><path d="M9 4V2.8h6V4M8.5 10h7M8.5 14h7M8.5 18h4"/>',
    power: '<path d="M12 3v8"/><path d="M7 6.3a8 8 0 1 0 10 0"/>',
    apps: '<rect x="4" y="4" width="7" height="7" rx="1.5"/><rect x="13" y="4" width="7" height="7" rx="1.5"/><rect x="4" y="13" width="7" height="7" rx="1.5"/><rect x="13" y="13" width="7" height="7" rx="1.5"/>',
    globe: '<circle cx="12" cy="12" r="9"/><path d="M3 12h18M12 3c3 3 3 15 0 18M12 3c-3 3-3 15 0 18"/>',
    share: '<circle cx="6" cy="12" r="2.5"/><circle cx="18" cy="6" r="2.5"/><circle cx="18" cy="18" r="2.5"/><path d="M8.2 10.8l7.6-3.6M8.2 13.2l7.6 3.6"/>',
    database: '<ellipse cx="12" cy="5.5" rx="7.5" ry="2.8"/><path d="M4.5 5.5v13c0 1.5 3.4 2.8 7.5 2.8s7.5-1.3 7.5-2.8v-13M4.5 12c0 1.5 3.4 2.8 7.5 2.8s7.5-1.3 7.5-2.8"/>',
    gear: '<circle cx="12" cy="12" r="3"/><path d="M12 2.5v3M12 18.5v3M2.5 12h3M18.5 12h3M5.3 5.3l2.1 2.1M16.6 16.6l2.1 2.1M5.3 18.7l2.1-2.1M16.6 7.4l2.1-2.1"/><circle cx="12" cy="12" r="6.5"/>',
    person: '<circle cx="12" cy="7.5" r="4"/><path d="M4 21a8 8 0 0 1 16 0"/>',
    map: '<path d="M3 6l6-2.5 6 2.5 6-2.5v14.5l-6 2.5-6-2.5-6 2.5z"/><path d="M9 3.5v14.5M15 6v14.5"/>',
    motor: '<rect x="3" y="8" width="11" height="9" rx="2"/><path d="M14 12.5h3"/><circle cx="19.5" cy="12.5" r="2.5"/><path d="M6 17v2M11 17v2"/>',
  };
  const ARCH_ICON = (n) => `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${ARCH_ICONS[n] || ARCH_ICONS.chip}</svg>`;
  const CHECK = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="9.5" stroke-width="1.6"/><path d="M8 12.3l2.7 2.7L16 9.5"/></svg>';
  const SHIELD = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 3l8 3v6c0 5-3.5 8-8 9-4.5-1-8-4-8-9V6z"/><path d="M8.5 12l2.5 2.5L16 9.5"/></svg>';
  const LANE_COLORS = ['#2563eb', '#0d9488', '#7c3aed', '#ea580c', '#16a34a', '#db2777'];
  const ICON_ARCH = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="3" width="7" height="6" rx="1.2"/><rect x="14" y="3" width="7" height="6" rx="1.2"/><rect x="8.5" y="15" width="7" height="6" rx="1.2"/><path d="M6.5 9v3h11V9M12 12v3"/></svg>';
  const ARROW = '<svg viewBox="0 0 34 18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M2 9h28M24 3l6 6-6 6"/></svg>';
  // ---- flow chart: spec.nodes / spec.edges / spec.groups, laid out on a grid, wires drawn after layout
  const FC_KINDS = {
    hw: { c: '#2563eb', icon: 'sensor', name: 'Hardware' },
    logic: { c: '#0d9488', icon: 'gear', name: 'Software step' },
    ai: { c: '#7c3aed', icon: 'ai', name: 'AI model' },
    decision: { c: '#d97706', icon: 'search', name: 'Decision' },
    action: { c: '#dc2626', icon: 'stop', name: 'Action' },
    store: { c: '#64748b', icon: 'database', name: 'Data storage' },
    ui: { c: '#16a34a', icon: 'screen', name: 'Screen' },
  };
  function fcHtml(spec) {
    const used = [...new Set(spec.nodes.map((n) => n.kind || 'logic'))];
    const legend = '<div class="eai-fc-legend">' + Object.keys(FC_KINDS).filter((k) => used.includes(k)).map((k) =>
      `<span><i class="${k === 'decision' ? 'dia' : ''}" style="--c:${FC_KINDS[k].c}"></i>${FC_KINDS[k].name}</span>`).join('') +
      ((spec.groups || []).length ? `<span><i class="grp"></i>${esc(spec.groups[0].label)}</span>` : '') +
      '<span>· arrows show the direction the data moves</span></div>';
    const nodes = spec.nodes.map((n, i) => {
      const k = FC_KINDS[n.kind] || FC_KINDS.logic;
      const st = `grid-column:${n.c} / span ${n.span || 1};grid-row:${n.r};--c:${k.c}`;
      const d = n.d ? `<div class="d">${fmt(n.d)}</div>` : '';
      if (n.kind === 'decision') return `<div class="eai-fc-n eai-fc-dec" data-id="${esc(n.id)}" style="${st}"><svg class="dia" viewBox="0 0 100 60" preserveAspectRatio="none" aria-hidden="true"><polygon points="50,1 99,30 50,59 1,30"/></svg><div class="in"><span class="no">${i + 1}</span><div class="t">${esc(n.t)}</div>${d}</div></div>`;
      return `<div class="eai-fc-n" data-id="${esc(n.id)}" style="${st}"><span class="ic">${ARCH_ICON(n.icon || k.icon)}<span class="no">${i + 1}</span></span><div class="tx"><div class="t">${esc(n.t)}</div>${n.tech ? `<div class="tech">${esc(n.tech)}</div>` : ''}${d}</div></div>`;
    }).join('');
    const groups = (spec.groups || []).map((g) => `<div class="eai-fc-g" data-nodes="${esc(g.nodes.join(' '))}"><span>${ARCH_ICON('chip')}${esc(g.label)}</span></div>`).join('');
    const cols = spec.cols || Math.max(...spec.nodes.map((n) => n.c + (n.span || 1) - 1));
    return legend + `<div class="eai-fc" style="grid-template-columns:repeat(${cols},minmax(0,1fr))">${groups}${nodes}<svg class="eai-fc-wires" aria-hidden="true"></svg></div>`;
  }
  function fcLayout(root, spec) {
    const wrap = root.querySelector('.eai-fc');
    if (!wrap) return;
    const box = {};
    wrap.querySelectorAll('.eai-fc-n').forEach((e) => { box[e.dataset.id] = { x: e.offsetLeft, y: e.offsetTop, w: e.offsetWidth, h: e.offsetHeight }; });
    wrap.querySelectorAll('.eai-fc-g').forEach((g) => {
      const bs = g.dataset.nodes.split(' ').map((id) => box[id]).filter(Boolean);
      if (!bs.length) return;
      const x0 = Math.min(...bs.map((b) => b.x)) - 16, y0 = Math.min(...bs.map((b) => b.y)) - 22;
      const x1 = Math.max(...bs.map((b) => b.x + b.w)) + 16, y1 = Math.max(...bs.map((b) => b.y + b.h)) + 14;
      Object.assign(g.style, { left: x0 + 'px', top: y0 + 'px', width: (x1 - x0) + 'px', height: (y1 - y0) + 'px' });
    });
    const svg = wrap.querySelector('.eai-fc-wires');
    svg.setAttribute('width', wrap.scrollWidth); svg.setAttribute('height', wrap.scrollHeight);
    wrap.querySelectorAll('.eai-fc-lbl').forEach((l) => l.remove());
    const mk = (id, cls) => `<marker id="${id}" class="${cls}" viewBox="0 0 10 10" refX="8.5" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse"><path d="M0 0L10 5L0 10z"/></marker>`;
    let out = `<defs>${mk('eai-ah', '')}${mk('eai-ah-alert', 'alert')}${mk('eai-ah-ok', 'ok')}</defs>`;
    (spec.edges || []).forEach((e) => {
      const a = box[e.from], b = box[e.to];
      if (!a || !b) return;
      const ov = (p0, p1, q0, q1) => [Math.max(p0, q0), Math.min(p1, q1)];
      let pts;
      const [ox0, ox1] = ov(a.x, a.x + a.w, b.x, b.x + b.w), [oy0, oy1] = ov(a.y, a.y + a.h, b.y, b.y + b.h);
      if (!e.route && ox1 - ox0 > 30) {                          // stacked: straight vertical
        const x = (ox0 + ox1) / 2, down = b.y > a.y;
        pts = [[x, down ? a.y + a.h : a.y], [x, down ? b.y : b.y + b.h]];
      } else if (!e.route && oy1 - oy0 > 24) {                   // side by side: straight horizontal
        const y = (oy0 + oy1) / 2, right = b.x > a.x;
        pts = [[right ? a.x + a.w : a.x, y], [right ? b.x : b.x + b.w, y]];
      } else {
        const acx = a.x + a.w / 2, acy = a.y + a.h / 2, bcx = b.x + b.w / 2, bcy = b.y + b.h / 2;
        const right = bcx > acx, down = bcy > acy;
        pts = e.route === 'v'
          ? [[acx, down ? a.y + a.h : a.y], [acx, bcy], [right ? b.x : b.x + b.w, bcy]]
          : [[right ? a.x + a.w : a.x, acy], [bcx, acy], [bcx, down ? b.y : b.y + b.h]];
      }
      const tone = e.tone ? ' ' + e.tone : '';
      const m = e.tone ? 'eai-ah-' + e.tone : 'eai-ah';
      out += `<path class="w${tone}" d="M${pts.map((p) => p.map((v) => v.toFixed(1)).join(' ')).join('L')}" marker-end="url(#${m})"${e.both ? ` marker-start="url(#${m})"` : ''}/>`;
      if (e.label) {                                             // label on the longest segment
        let best = 0, seg = [pts[0], pts[1]];
        for (let i = 1; i < pts.length; i++) { const l = Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]); if (l > best) { best = l; seg = [pts[i - 1], pts[i]]; } }
        const mx = (seg[0][0] + seg[1][0]) / 2, my = (seg[0][1] + seg[1][1]) / 2, vert = seg[0][0] === seg[1][0];
        const l = document.createElement('div');
        l.className = 'eai-fc-lbl' + (vert ? ' v' : '') + tone;
        l.innerHTML = fmt(e.label);
        l.style.left = (vert ? mx + 8 : mx) + 'px'; l.style.top = my + 'px';
        l.style.transform = vert ? 'translateY(-50%)' : 'translate(-50%,-50%)';
        wrap.appendChild(l);
      }
    });
    svg.innerHTML = out;
  }
  let archEl = null, archReturn = null, archRO = null;
  function closeArch() {
    if (!archEl) return;
    if (archRO) { archRO.disconnect(); archRO = null; }
    archEl.remove(); archEl = null;
    if (archReturn && archReturn.focus) archReturn.focus();
  }
  function openArch(spec) {
    closeArch();
    if (!document.getElementById('eai-arch-css')) {
      const s = document.createElement('style'); s.id = 'eai-arch-css'; s.textContent = ARCH_CSS; document.head.appendChild(s);
    }
    archReturn = document.activeElement;
    const lanes = spec.lanes || [], links = spec.links || [];
    const cols = lanes.map(() => 'minmax(0,1fr)').join(' 88px ');
    const flow = lanes.map((l, i) => {
      const c = l.color || LANE_COLORS[i % LANE_COLORS.length];
      const lane = `<section class="eai-arch-lane" style="--c:${c}"><h3><span class="ic">${ARCH_ICON(l.icon)}<b>${i + 1}</b></span>${esc(l.name)}</h3>` +
        (l.say ? `<p class="say">${fmt(l.say)}</p>` : '') +
        (l.items || []).map((it) => `<div class="eai-arch-box"><div class="t">${esc(it.t)}${it.tag ? `<span class="tag">${esc(it.tag)}</span>` : ''}</div>${it.d ? `<div class="d">${esc(it.d)}</div>` : ''}</div>`).join('') +
        '</section>';
      const link = i < lanes.length - 1 ? `<div class="eai-arch-link" aria-hidden="true">${ARROW}<span>${esc(links[i] || '')}</span></div>` : '';
      return lane + link;
    }).join('');
    const base = spec.base ? `<div class="eai-arch-base"><h3>${SHIELD}${esc(spec.base.name)}</h3>${spec.base.items.map((it) =>
      `<div class="eai-arch-box"><div class="t">${esc(it.t)}</div>${it.d ? `<div class="d">${esc(it.d)}</div>` : ''}</div>`).join('')}</div>` : '';
    const bg = document.createElement('div');
    bg.className = 'eai-arch-bg';
    bg.innerHTML = `<div class="eai-arch${isDark() ? ' eai-dark' : ''}" role="dialog" aria-modal="true" aria-label="${esc(spec.title)} architecture">
      <div class="eai-arch-h"><div><div class="k">Architecture</div><h2>${esc(spec.title)}</h2>${spec.pitch ? `<p class="pitch">${fmt(spec.pitch)}</p>` : ''}${spec.subtitle ? `<p class="sub">${esc(spec.subtitle)}</p>` : ''}</div><span class="sp"></span>
        <button type="button" class="eai-arch-btn" data-act="print" title="Print or save as PDF"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M6 9V3h12v6M6 18H4v-7h16v7h-2M8 14h8v7H8z"/></svg>Print</button>
        <button type="button" class="eai-arch-btn" data-act="close" aria-label="Close"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"><path d="M6 6l12 12M18 6 6 18"/></svg>Close</button></div>
      ${spec.nodes ? fcHtml(spec) : `<div class="eai-arch-flow" style="grid-template-columns:${cols}">${flow}</div>`}
      ${base}
      <div class="eai-arch-foot${spec.benefits ? ' b3' : ''}">
        <div><h4>How it works, step by step</h4><ol${spec.nodes ? ' class="refs"' : ''}>${(spec.flow || []).map((f) => `<li>${fmt(f)}</li>`).join('')}</ol></div>
        ${spec.benefits ? `<div><h4>Why it matters</h4><ul>${spec.benefits.map((b) => `<li>${CHECK}<span>${fmt(b)}</span></li>`).join('')}</ul></div>` : ''}
        <div><h4>Key facts</h4><table>${(spec.facts || []).map(([k, v]) => `<tr><td>${esc(k)}</td><td>${fmt(v)}</td></tr>`).join('')}</table></div>
      </div></div>`;
    bg.addEventListener('click', (e) => {
      const act = e.target.closest('[data-act]');
      if (e.target === bg || (act && act.dataset.act === 'close')) closeArch();
      else if (act && act.dataset.act === 'print') window.print();
    });
    // pages that do not zoom themselves (data-fit off / rem) still get a pop-up sized to the screen
    const az = Math.round(fitScale(innerWidth, innerHeight) / FIT.zoom * 100) / 100;
    if (az !== 1) { const m = bg.firstElementChild; m.style.zoom = String(az); m.style.setProperty('--az', String(az)); }
    document.body.appendChild(bg);
    archEl = bg;
    if (spec.nodes) {                                  // draw the flow-chart wires once laid out, and again on resize
      const draw = () => fcLayout(bg, spec);
      draw();
      if (window.ResizeObserver) { archRO = new ResizeObserver(draw); archRO.observe(bg.querySelector('.eai-fc')); }
      if (document.fonts && document.fonts.ready) document.fonts.ready.then(() => { if (archEl === bg) draw(); });
    }
    const closeBtn = bg.querySelector('[data-act="close"]'); if (closeBtn) closeBtn.focus();
  }
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && archEl) closeArch(); });
  window.EdgeAIArch = {
    open: openArch,
    close: closeArch,
    mountButton(target, where, spec, opts) {
      injectCss();
      const el = typeof target === 'string' ? document.querySelector(target) : target;
      if (!el) return null;
      const o = opts || {};
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'eai-techtoggle eai-archbtn' + (o.compact ? ' eai-tt-compact' : '') + (o.className ? ' ' + o.className : '');
      b.title = 'Architecture of this application (one page)';
      b.setAttribute('aria-label', 'Architecture');
      b.setAttribute('aria-haspopup', 'dialog');
      b.innerHTML = ICON_ARCH + '<span>' + esc(o.label || 'Architecture') + '</span>';
      b.addEventListener('click', () => openArch(typeof spec === 'function' ? spec() : spec));
      el.insertAdjacentElement(where || 'beforeend', b);
      return b;
    },
  };

  applyTechState();
})();
