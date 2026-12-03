/*
 * Startup splash controller.
 *
 * Hides #appSplash once ALL of these are true:
 *   - the page and every local script/font has loaded (window "load"),
 *   - the globe has drawn its texture ("app:globe-ready", fired by script.js),
 *   - it has been visible for at least `splash.minDurationMs`.
 * `splash.maxWaitMs` is a safety net: the splash never blocks longer than that.
 */
(function () {
  'use strict';

  const cfg = Object.assign(
    { enabled: true, minDurationMs: 1200, maxWaitMs: 8000 },
    (window.APP_CONFIG && window.APP_CONFIG.splash) || {}
  );
  const shownAt = Date.now();
  let pageLoaded = false;
  let globeReady = false;
  let done = false;

  function splashEl() { return document.getElementById('appSplash'); }

  function hide() {
    if (done) return;
    done = true;
    const el = splashEl();
    if (!el) return;
    const wait = Math.max(0, cfg.minDurationMs - (Date.now() - shownAt));
    setTimeout(() => {
      el.classList.add('is-hidden');
      el.setAttribute('aria-busy', 'false');
      setTimeout(() => el.remove(), 600);
    }, wait);
  }

  function check() { if (pageLoaded && globeReady) hide(); }

  if (!cfg.enabled) {
    document.addEventListener('DOMContentLoaded', () => { const el = splashEl(); if (el) el.remove(); });
    return;
  }

  // The globe is only on the home view; if the page opens on another view
  // (e.g. #plant), don't wait for it.
  if (/^#(plant|region)/.test(window.location.hash)) globeReady = true;

  window.addEventListener('app:globe-ready', () => { globeReady = true; check(); });
  window.addEventListener('load', () => { pageLoaded = true; check(); });
  setTimeout(hide, cfg.maxWaitMs);
})();
