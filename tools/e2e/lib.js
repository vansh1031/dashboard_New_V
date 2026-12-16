// Tiny test harness for the end-to-end checks (Playwright + the launcher running).
//   node tools/e2e/run.js [app ...]      results → tools/e2e/out/report.md, screenshots → tools/e2e/out/
const fs = require('fs');
const path = require('path');
const { chromium } = require('playwright');

const OUT = process.env.E2E_OUT || path.join(__dirname, 'out');
fs.mkdirSync(OUT, { recursive: true });
const DASH = process.env.E2E_DASH || 'http://localhost:8090/';
const HOSTS = {
  digital_twin: 'http://digital-twin.localhost:3007/',
  edge_ai: 'http://edge-ai.localhost:8080/',
  hazard_zone: 'http://hazard-zone.localhost:8765/start',
  oee_agent: 'http://oee-agent.localhost:8090/apps/oee_agent/',
  predictive_maintenance: 'http://predictive-maintenance.localhost:5000/',
  drone_inspector: 'http://drone-inspector.localhost:8000/',
};
const results = [];
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function suite(app) {
  const s = { app, browser: null, page: null, errors: [] };
  s.open = async (url, { w = 1366, h = 768, theme = 'dark' } = {}) => {
    if (!s.browser) s.browser = await chromium.launch();
    if (s.page) await s.page.close();
    const ctx = await s.browser.newContext({ viewport: { width: w, height: h }, acceptDownloads: true });
    s.page = await ctx.newPage();
    s.page.on('pageerror', (e) => s.errors.push(e.message));
    // confirm() → OK; prompt() → its default text, or a tester name where a name is asked
    s.page.on('dialog', (d) => d.accept(d.type() === 'prompt' ? (d.defaultValue() || 'E2E tester') : undefined).catch(() => {}));
    const u = new URL(url);
    u.searchParams.set('theme', theme);
    u.searchParams.set('dash', DASH);
    await s.page.goto(u.href, { waitUntil: 'domcontentloaded', timeout: 30000 });
    return s.page;
  };
  s.shot = async (name, opts) => {
    const f = path.join(OUT, `${app}-${name}.png`);
    // a screenshot is evidence, not the check: a slow one (software 3D in headless) must not fail the test
    try { await s.page.screenshot(Object.assign({ path: f, timeout: 45000 }, opts || {})); }
    catch (e) { console.log(`   (screenshot ${name} skipped: ${String(e.message).split('\n')[0]})`); return '(no screenshot)'; }
    return path.basename(f);
  };
  // tc('DT-12', 'Clicking a name tag selects the machine', async (p) => { ...; return 'note' })
  s.tc = async (id, title, fn) => {
    const t0 = Date.now();
    const before = s.errors.length;
    let status = 'PASS', note = '';
    try {
      const r = await fn(s.page);
      if (typeof r === 'string') note = r;
    } catch (e) {
      status = 'FAIL';
      note = String(e && e.message || e).split('\n')[0].slice(0, 240);
      try { note += ' · ' + await s.shot(id + '-fail'); } catch (_) { /* ignore */ }
    }
    const errs = s.errors.slice(before);
    if (errs.length && status === 'PASS') { status = 'FAIL'; note = 'page error: ' + errs[0].slice(0, 200); }
    results.push({ app, id, title, status, note, ms: Date.now() - t0 });
    console.log(`${status === 'PASS' ? '✔' : '✘'} ${id.padEnd(8)} ${title}${note ? '  — ' + note : ''}`);
  };
  s.close = async () => { if (s.browser) await s.browser.close(); };
  return s;
}

function expect(cond, msg) { if (!cond) throw new Error(msg || 'expectation failed'); }

function writeReport() {
  const by = {};
  results.forEach((r) => (by[r.app] = by[r.app] || []).push(r));
  const pass = results.filter((r) => r.status === 'PASS').length;
  let md = `# End-to-end test report\n\nRun: ${new Date().toISOString().slice(0, 16).replace('T', ' ')} UTC · ` +
    `${pass} / ${results.length} passed\n\n`;
  for (const [app, rs] of Object.entries(by)) {
    md += `## ${app}\n\n| ID | Test | Result | Note |\n|---|---|---|---|\n`;
    rs.forEach((r) => { md += `| ${r.id} | ${r.title} | ${r.status === 'PASS' ? '✅ pass' : '❌ FAIL'} | ${r.note.replace(/\|/g, '/')} |\n`; });
    md += '\n';
  }
  fs.writeFileSync(path.join(OUT, 'report.md'), md);
  return { pass, total: results.length };
}

module.exports = { suite, expect, sleep, HOSTS, DASH, OUT, results, writeReport };
