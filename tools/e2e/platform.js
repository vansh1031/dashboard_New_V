// Launcher + dashboard
const { suite, expect, sleep, DASH } = require('./lib');
const http = require('http');
const get = (u) => new Promise((ok, no) => http.get(u, (r) => { let b = ''; r.on('data', (d) => (b += d)); r.on('end', () => ok(b)); }).on('error', no));

module.exports = async function () {
  const s = suite('platform');
  await s.tc('PL-1', 'Launcher reports every app online', async () => {
    const d = JSON.parse(await get(DASH + 'api/apps'));
    const bad = d.apps.filter((a) => a.status !== 'online');
    expect(d.apps.length === 6, d.apps.length + ' apps');
    expect(!bad.length, 'not online: ' + bad.map((a) => a.key + '=' + a.status).join(', '));
    return d.apps.map((a) => a.key).join(', ');
  });
  const p = await s.open(DASH);
  await sleep(2500);
  await s.tc('PL-2', 'Dashboard shows six cards with status, logo, theme and refresh buttons', async () => {
    expect((await p.$$('.tile')).length === 6, 'cards');
    const st = await p.$$eval('.status span:last-child', (e) => e.map((x) => x.textContent));
    expect(st.every((t) => /Running|Ready/.test(t)), 'status: ' + st.join(','));
    expect(await p.$('#themeBtn') && await p.$('#refreshBtn') && await p.$('.brand img'), 'header');
    await s.shot('cards-dark');
  });
  await s.tc('PL-3', 'Theme button switches light/dark and is remembered', async () => {
    const t0 = await p.getAttribute('html', 'data-theme');
    await p.click('#themeBtn'); await sleep(300);
    const t1 = await p.getAttribute('html', 'data-theme');
    await p.reload(); await sleep(1500);
    const t2 = await p.getAttribute('html', 'data-theme');
    await s.shot('cards-' + t2);
    await p.click('#themeBtn'); await sleep(300);
    expect(t0 !== t1 && t1 === t2, `${t0} → ${t1} → after reload ${t2}`);
  });
  await s.tc('PL-4', 'Refresh button re-checks the apps', async () => {
    await p.click('#refreshBtn'); await sleep(1500);
    expect(!(await p.$eval('#refreshBtn', (b) => b.disabled)), 'stuck');
  });
  await s.tc('PL-5', 'Architecture pop-up on the dashboard', async () => {
    await p.click('.dash-archbtn'); await p.waitForSelector('.eai-arch-bg', { timeout: 3000 }); await sleep(400);
    await s.shot('architecture');
    await p.click('.eai-arch-bg [data-act="close"]'); await sleep(300);
  });
  await s.tc('PL-6', 'Ctrl + / Ctrl − / Ctrl 0 are left to the browser (not blocked)', async () => {
    const blocked = await p.evaluate(() => ['=', '-', '0'].map((k) => {
      const e = new KeyboardEvent('keydown', { key: k, ctrlKey: true, cancelable: true, bubbles: true });
      document.dispatchEvent(e); return e.defaultPrevented;
    }));
    expect(!blocked.some(Boolean), 'blocked: ' + blocked);
    const other = await p.evaluate(() => { const e = new KeyboardEvent('keydown', { key: 'p', ctrlKey: true, cancelable: true, bubbles: true }); document.dispatchEvent(e); return e.defaultPrevented; });
    expect(other, 'Ctrl+P (kiosk) not blocked');
  });
  for (const [k, host] of [['digital_twin', 'digital-twin.localhost'], ['edge_ai', 'edge-ai.localhost'], ['hazard_zone', 'hazard-zone.localhost'],
    ['oee_agent', 'oee-agent.localhost'], ['predictive_maintenance', 'predictive-maintenance.localhost'], ['drone_inspector', 'drone-inspector.localhost']]) {
    await s.tc('PL-7-' + k.split('_')[0], `Card opens ${k} on its own host (own zoom) and "Dashboard" comes back`, async () => {
      const t0 = Date.now();
      await Promise.all([p.waitForNavigation({ timeout: 20000 }), p.click(`.tile[onclick*="'${k}'"]`)]);
      const u = new URL(p.url());
      expect(u.hostname === host, 'host ' + u.hostname);
      expect(u.searchParams.get('theme') && u.searchParams.get('dash'), 'theme/dash not handed over');
      await p.waitForSelector('.eai-home', { timeout: 15000 });
      const ms = Date.now() - t0;
      await Promise.all([p.waitForNavigation({ timeout: 10000 }), p.click('.eai-home')]);
      expect(new URL(p.url()).host === 'localhost:8090', 'came back to ' + p.url());
      await sleep(800);
      return 'opened in ' + ms + ' ms';
    });
  }
  await s.tc('PL-8', 'Dashboard at 1920×1080 and 1366×768: cards fit, no scroll', async () => {
    for (const [w, h] of [[1920, 1080], [1366, 768]]) {
      await p.setViewportSize({ width: w, height: h }); await sleep(500);
      const sh = await p.evaluate(() => [document.documentElement.scrollWidth, document.documentElement.scrollHeight]);
      expect(sh[0] <= w && sh[1] <= h, `${w}×${h}: page ${sh.join('×')}`);
      await s.shot('cards-' + w);
    }
  });
  await s.close();
};
