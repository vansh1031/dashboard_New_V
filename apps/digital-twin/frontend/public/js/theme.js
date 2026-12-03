/*
 * Theme & config runtime.
 *
 * Loaded synchronously in <head> right after config/app-config.js so the
 * correct theme is applied before first paint (no light→dark flash).
 *
 * Responsibilities
 *   1. Turn APP_CONFIG colours / fonts into CSS custom properties.
 *   2. Resolve the active theme (saved choice → config default → OS).
 *   3. Apply brand text, render the header theme toggle.
 *   4. Expose `window.AppTheme` so other modules (globe, 3D scene, charts)
 *      can read settings and react to theme changes.
 */
(function () {
  'use strict';

  const STORAGE_THEME = 'twinops.theme';
  const STORAGE_BG_PREFIX = 'twinops.globeBg2.';  // v2: new default (deep-sky photo)
  const THEMES = ['light', 'dark'];

  const config = window.APP_CONFIG || {};
  const listeners = [];
  const root = document.documentElement;
  const systemDark = window.matchMedia ? window.matchMedia('(prefers-color-scheme: dark)') : null;

  // ---- storage (may be blocked in private mode / sandboxed frames) -------
  function readStore(key) {
    try { return window.localStorage.getItem(key); } catch (e) { return null; }
  }
  function writeStore(key, value) {
    try { window.localStorage.setItem(key, value); } catch (e) { /* ignore */ }
  }

  // ---- tokens --------------------------------------------------------------
  const toKebab = (key) => key.replace(/([a-z])([A-Z0-9])/g, '$1-$2').toLowerCase();

  function cssBlock(selector, vars) {
    const lines = Object.keys(vars || {}).map((k) => `  --${toKebab(k)}: ${vars[k]};`);
    return lines.length ? `${selector} {\n${lines.join('\n')}\n}\n` : '';
  }

  function injectTokens() {
    const colors = config.colors || {};
    const type = config.typography || {};
    const fonts = {
      fontBody: type.bodyFont,
      fontHeading: type.headingFont,
      fontMono: type.monoFont,
    };
    Object.keys(fonts).forEach((k) => { if (!fonts[k]) delete fonts[k]; });

    const css = cssBlock(':root', fonts)
      + THEMES.map((t) => cssBlock(`:root[data-theme="${t}"]`, colors[t])).join('');

    const style = document.createElement('style');
    style.id = 'app-config-tokens';
    style.textContent = css;
    document.head.appendChild(style);
  }

  // ---- theme resolution ----------------------------------------------------
  function resolveInitialTheme() {
    // Opened from the EdgeAI dashboard (?theme=dark|light): start in the dashboard theme.
    // The user can still switch here; the next open from the dashboard resets it.
    let fromDashboard = null;
    try { fromDashboard = new URLSearchParams(location.search).get('theme'); } catch (e) {}
    if (THEMES.includes(fromDashboard)) {
      writeStore(STORAGE_THEME, fromDashboard);
      return fromDashboard;
    }
    const saved = readStore(STORAGE_THEME);
    if (THEMES.includes(saved)) return saved;
    const preferred = (config.theme && config.theme.default) || 'system';
    if (THEMES.includes(preferred)) return preferred;
    return systemDark && systemDark.matches ? 'dark' : 'light';
  }

  let current = resolveInitialTheme();

  function applyTheme(theme) {
    root.setAttribute('data-theme', theme);
    root.style.colorScheme = theme;
  }

  function setTheme(theme, persist) {
    if (!THEMES.includes(theme) || theme === current) return;
    current = theme;
    if (persist !== false) writeStore(STORAGE_THEME, theme);
    applyTheme(theme);
    updateToggle();
    applyLogos();
    listeners.forEach((fn) => {
      try { fn(theme); } catch (e) { console.error('[theme] listener failed', e); }
    });
  }

  // Follow the OS only while the user has never picked a theme themselves.
  if (systemDark && systemDark.addEventListener) {
    systemDark.addEventListener('change', (e) => {
      const userPicked = THEMES.includes(readStore(STORAGE_THEME));
      const followsSystem = !config.theme || !THEMES.includes(config.theme.default);
      if (!userPicked && followsSystem) setTheme(e.matches ? 'dark' : 'light', false);
    });
  }

  // ---- globe background preference -----------------------------------------
  function backgroundIds() {
    return (config.backgrounds || []).map((b) => b.id);
  }

  // The globe keeps one look whatever the app theme is (config.globe.fixedTheme).
  // Set fixedTheme to null in app-config.js to make it follow light/dark again.
  function globeTheme(theme) {
    const fixed = config.globe && config.globe.fixedTheme;
    return THEMES.includes(fixed) ? fixed : (theme || current);
  }

  function getBackground(theme) {
    const t = globeTheme(theme);
    const saved = readStore(STORAGE_BG_PREFIX + t);
    if (saved && backgroundIds().includes(saved)) return saved;
    const globeCfg = (config.globe && config.globe[t]) || {};
    return globeCfg.background || (t === 'dark' ? 'starfield' : 'daylight');
  }

  function setBackground(id) {
    if (!backgroundIds().includes(id)) return;
    writeStore(STORAGE_BG_PREFIX + globeTheme(), id);
    listeners.forEach((fn) => {
      try { fn(current, { background: id }); } catch (e) { console.error('[theme] listener failed', e); }
    });
  }

  // ---- DOM: brand + toggle ---------------------------------------------------
  const ICON_SUN = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4"/></svg>';
  const ICON_MOON = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><path d="M21 12.8A9 9 0 1111.2 3a7 7 0 009.8 9.8z"/></svg>';
  let toggleBtn = null;

  function updateToggle() {
    if (!toggleBtn) return;
    const toDark = current === 'light';
    toggleBtn.innerHTML = toDark ? ICON_MOON : ICON_SUN;
    toggleBtn.title = toDark ? 'Switch to dark mode' : 'Switch to light mode';
    toggleBtn.setAttribute('aria-label', toggleBtn.title);
  }

  function renderToggle() {
    if (config.theme && config.theme.showToggle === false) return;
    const anchor = document.getElementById('authWidget');
    if (!anchor || !anchor.parentNode) return;
    toggleBtn = document.createElement('button');
    toggleBtn.type = 'button';
    toggleBtn.id = 'themeToggleBtn';
    toggleBtn.className = 'theme-toggle';
    toggleBtn.addEventListener('click', () => setTheme(current === 'dark' ? 'light' : 'dark'));
    anchor.parentNode.insertBefore(toggleBtn, anchor);
    updateToggle();
  }

  function applyLogos() {
    const brand = config.brand || {};
    const light = brand.logo;
    const dark = brand.logoDark || light;
    document.querySelectorAll('.app-splash__logo--light').forEach((img) => { if (light) img.src = light; });
    document.querySelectorAll('.app-splash__logo--dark').forEach((img) => { if (dark) img.src = dark; });
    const header = document.querySelector('#header .brand-logo');
    if (header) {
      const src = brand.useDarkLogoInHeader && current === 'dark' ? dark : light;
      if (src && header.getAttribute('src') !== src) header.src = src;
    }
  }

  function applyBrand() {
    const brand = config.brand || {};
    applyLogos();
    if (brand.pageTitle) document.title = brand.pageTitle;
    const box = document.getElementById('brandText');
    if (!box) return;
    const h1 = box.querySelector('h1');
    const sub = box.querySelector('.sub');
    if (h1 && brand.name) h1.textContent = brand.name;
    if (sub && brand.tagline) sub.textContent = brand.tagline;
  }

  // ---- boot ------------------------------------------------------------------
  injectTokens();
  applyTheme(current);

  document.addEventListener('DOMContentLoaded', () => {
    applyBrand();
    renderToggle();
  });

  window.AppTheme = {
    config,
    get: () => current,
    set: (theme) => setTheme(theme),
    toggle: () => setTheme(current === 'dark' ? 'light' : 'dark'),
    /** fn(theme, change?) — change is { background } for background-only updates. */
    onChange: (fn) => { if (typeof fn === 'function') listeners.push(fn); },
    getBackground,
    setBackground,
    /** Reads a CSS custom property for the active theme, e.g. cssVar('--text'). */
    cssVar: (name) => getComputedStyle(root).getPropertyValue(name).trim(),
    globe: (theme) => Object.assign({}, config.globe || {}, (config.globe || {})[globeTheme(theme)] || {}),
    globeTheme: () => globeTheme(),
    scene3d: (theme) => ((config.scene3d || {})[theme || current]) || {},
  };
})();
