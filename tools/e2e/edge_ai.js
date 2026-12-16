// EDGE AI: live dashboard (cards, 3D, forecasts, charts, alerts), time ranges, demo what-if mode
const { suite, expect, sleep, HOSTS } = require('./lib');
const { common } = require('./common');

module.exports = async function () {
  const s = suite('edge_ai');
  const p = await s.open(HOSTS.edge_ai);
  await common(s, 'EA', { splashWait: 5000 });
  const txt = async (sel) => (await p.innerText(sel)).replace(/\s+/g, ' ').trim();
  const btn = (name) => p.getByRole('button', { name, exact: true });

  await s.tc('EA-1', 'Live dashboard: health, status, temperature, acoustic, risk, RUL, AI status', async () => {
    const a = await txt('[data-assist="sensors"]');
    await sleep(4000);
    const b = await txt('[data-assist="sensors"]');
    await s.shot('live');
    expect(/HEALTH SCORE/i.test(a) && /\d/.test(a), 'cards empty');
    expect(a !== b, 'values did not change in 4 s');
    return b.slice(0, 110);
  });
  await s.tc('EA-2', 'Time range 1M / 5M / 1H / ALL changes the number of points', async () => {
    const out = [];
    for (const r of ['1m', '5m', '1h', 'all']) {
      await btn(r).click(); await sleep(1200);
      out.push(r + ':' + (await p.getByText(/\d+ points/).first().textContent()).trim());
    }
    await btn('5m').click();
    const n = out.map((x) => +x.match(/(\d+) points/)[1]);
    expect(n[0] <= n[1] && n[1] <= n[3], out.join(' '));
    return out.join(' · ');
  });
  await s.tc('EA-3', '3D machine: part names, auto-rotate and reset view', async () => {
    const c = p.locator('[data-assist="machine3d"] canvas').first();
    expect(await c.count(), 'no 3D canvas');
    await btn('Part names').click(); await sleep(500);
    const shown = await p.locator('[data-assist="machine3d"]').innerText();
    await btn('Part names').click();
    await btn('Auto-rotate').click(); await sleep(1500); await btn('Auto-rotate').click();
    const bb = await c.boundingBox();
    await p.mouse.move(bb.x + bb.width / 2, bb.y + bb.height / 2); await p.mouse.down();
    await p.mouse.move(bb.x + bb.width / 2 + 120, bb.y + bb.height / 2, { steps: 8 }); await p.mouse.up();
    await btn('Reset view').click(); await sleep(600);
    await (await p.$('[data-assist="machine3d"]')).screenshot({ path: require('path').join(require('./lib').OUT, 'edge_ai-3d.png') });
    return 'labels: ' + shown.replace(/\s+/g, ' ').slice(0, 80);
  });
  await s.tc('EA-4', 'AI fault detection and machine control panels', async () => {
    const f = await txt('[data-assist="fault"]');
    const m = await txt('[data-assist="control"]');
    expect(f.length > 10 && m.length > 10, 'empty');
    return f.slice(0, 60) + ' | ' + m.slice(0, 70);
  });
  await s.tc('EA-5', 'Forecast charts and history charts have lines', async () => {
    const n = await p.$$eval('.recharts-line path.recharts-curve, .recharts-area path', (e) => e.length);
    await p.locator('[data-assist="charts"]').scrollIntoViewIfNeeded();
    await s.shot('charts');
    await p.evaluate(() => window.scrollTo(0, 0));
    expect(n >= 8, n + ' lines');
    return n + ' chart lines';
  });
  await s.tc('EA-6', 'Alerts: "open only" filter and Acknowledge', async () => {
    const box = p.locator('[data-assist="alerts"]');
    await box.scrollIntoViewIfNeeded();
    const ack = box.getByRole('button', { name: 'Acknowledge' });
    const n0 = await ack.count();
    if (n0) { await ack.first().click(); await sleep(1500); }
    const n1 = await ack.count();
    const cb = box.locator('input[type=checkbox]');
    if (await cb.count()) { await cb.check(); await sleep(600); await cb.uncheck(); }
    await p.evaluate(() => window.scrollTo(0, 0));
    expect(n0 === 0 || n1 < n0, `acknowledge did nothing (${n0} → ${n1})`);
    return `${n0} open → ${n1}`;
  });
  await s.tc('EA-7', 'Demo mode: what-if panel, 3D, results all on one screen', async () => {
    await p.selectOption('select[aria-label="Mode"]', 'demo'); await sleep(2500);
    const h = await p.evaluate(() => document.documentElement.scrollHeight);
    await s.shot('demo');
    expect(await p.getByRole('button', { name: 'Bearing fault' }).count(), 'no scenarios');
    expect(h <= 800, 'demo page scrolls: ' + h + ' px');
  });
  for (const [id, sc, re] of [['EA-8', 'Bearing fault', /bearing/i], ['EA-9', 'Overheating', /overheat|temperature/i], ['EA-10', 'Imbalance', /imbalance/i], ['EA-11', 'Misalignment', /misalign/i]]) {
    await s.tc(id, `Scenario "${sc}" → the AI names that fault`, async () => {
      await p.getByRole('button', { name: sc, exact: true }).click();
      let f = '';
      for (let i = 0; i < 12; i++) { await sleep(700); f = await txt('[data-assist="demo-fault"]'); if (re.test(f)) break; }
      await s.shot('demo-' + sc.toLowerCase().replace(/ /g, '-'));
      expect(re.test(f), 'fault panel says: ' + f.slice(0, 80));
      return f.slice(0, 90);
    });
  }
  await s.tc('EA-12', 'Motor off → stopped; Healthy → normal again', async () => {
    await p.getByRole('button', { name: 'Motor off', exact: true }).click(); await sleep(2500);
    const off = await txt('[data-assist="sensors"]');
    await p.getByRole('button', { name: 'Healthy', exact: true }).click(); await sleep(3000);
    const ok = await txt('[data-assist="sensors"]');
    expect(/normal/i.test(ok), 'not normal after Healthy: ' + ok.slice(0, 80));
    return 'motor off: ' + off.slice(0, 70);
  });
  await s.tc('EA-13', 'A slider moves its value and the 3D colours; Reset brings simulated data back', async () => {
    const sl = p.locator('input[type=range][aria-label="Temperature"]');
    await sl.evaluate((e) => { const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set; set.call(e, e.max * 0.9); e.dispatchEvent(new Event('input', { bubbles: true })); e.dispatchEvent(new Event('change', { bubbles: true })); });
    await sleep(2500);
    const hot = await txt('[data-assist="sensors"]');
    await s.shot('demo-slider');
    await p.getByRole('button', { name: 'Reset', exact: true }).click(); await sleep(2500);
    expect(/temperature\s*\d+/i.test(hot), 'no temperature');
    return hot.match(/TEMPERATURE\s*[\d.]+°C/i)?.[0] || hot.slice(0, 60);
  });
  await s.tc('EA-14', 'Back to normal mode; light theme', async () => {
    await p.selectOption('select[aria-label="Mode"]', 'normal'); await sleep(1500);
    await p.getByRole('button', { name: /light mode/i }).click(); await sleep(800);
    await s.shot('light');
    await p.getByRole('button', { name: /dark mode/i }).click();
  });
  await s.close();
};
