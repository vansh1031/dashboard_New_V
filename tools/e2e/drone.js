// Drone Inspector (simulator): connect, pre-flight, take-off, manual moves, capture + AI, mission plan/run, findings, reports, setup
const { suite, expect, sleep, HOSTS } = require('./lib');
const { common } = require('./common');

module.exports = async function () {
  const s = suite('drone');
  const p = await s.open(HOSTS.drone_inspector);
  await common(s, 'DR', { splashWait: 4000 });
  const api = (u, o) => p.evaluate(([u, o]) => fetch(u, o).then((r) => r.json()), [u, o || {}]);
  const st = () => api('/api/status');
  const tab = async (t) => { await p.click(`#tabs button[data-tab="${t}"]`); await sleep(700); };
  const waitFor = async (fn, ms) => { const t = Date.now(); while (Date.now() - t < ms) { const v = await fn(); if (v) return v; await sleep(400); } return null; };
  const caps0 = new Set((await api('/api/captures')).map ? (await api('/api/captures')).map((c) => c.id) : []);
  const reps0 = new Set(((await api('/api/reports')) || []).map((r) => r.id || r.mission_id));

  await s.tc('DR-1', 'Fly screen at 1366×768: camera, instruments, mini-map and log all visible', async () => {
    await tab('fly');
    const fpv = await (await p.$('#fpv')).boundingBox();
    const inst = await (await p.$('#instruments')).boundingBox();
    await s.shot('fly');
    expect(fpv.height >= 300, 'camera only ' + fpv.height + ' px tall');
    expect(fpv.y + fpv.height <= 768 && inst.y < 768, 'cut off');
    return `camera ${Math.round(fpv.width)}×${Math.round(fpv.height)}`;
  });
  await s.tc('DR-2', 'Connect to the simulator: link, battery and live picture', async () => {
    await p.click('#b-connect');
    const v = await waitFor(async () => { const x = await st(); return x.connected && x; }, 10000);
    expect(v, 'did not connect');
    await sleep(1500);
    const fps = (await p.textContent('#h-fps')).trim();
    return `${(await p.textContent('#c-link')).trim()} · battery ${(await p.textContent('#c-batt')).trim()} · ${fps}`;
  });
  await s.tc('DR-3', 'Take off shows the pre-flight checklist; Cancel keeps it on the ground', async () => {
    await p.click('#b-takeoff'); await p.waitForSelector('#preflight:not([hidden])', { timeout: 5000 }); await sleep(300);
    const items = await p.$$eval('#pf-list li', (e) => e.map((x) => x.className));
    await s.shot('preflight');
    await p.click('#pf-cancel'); await sleep(800);
    expect(!(await st()).flying, 'took off after Cancel');
    return items.length + ' checks: ' + items.join(', ');
  });
  await s.tc('DR-4', 'Take off for real → flying, altitude shown', async () => {
    await p.click('#b-takeoff'); await p.waitForSelector('#preflight:not([hidden])');
    await p.click('#pf-go');
    const v = await waitFor(async () => { const x = await st(); return x.flying && !x.busy && x; }, 20000);
    expect(v, 'not flying');
    return 'altitude ' + (await p.textContent('#h-alt')).trim();
  });
  await s.tc('DR-5', 'Step size 100 then Forward moves the drone ~100 cm; turn 90° rotates it', async () => {
    await p.click('#stepSeg [data-v="100"]');
    const a = (await st()).pose;
    await p.click('[data-cmd="forward"]');
    const b = await waitFor(async () => { const x = await st(); return !x.busy && Math.hypot(x.pose.x - a.x, x.pose.y - a.y) > 50 && x.pose; }, 15000);
    await p.click('#turnSeg [data-v="90"]');
    await p.click('[data-cmd="cw"]');
    const c = await waitFor(async () => { const x = await st(); return !x.busy && Math.abs(((x.pose.yaw - b.yaw + 540) % 360) - 180) > 60 && x.pose; }, 15000);
    expect(b, 'did not move'); expect(c, 'did not turn');
    await p.click('#stepSeg [data-v="50"]'); await p.click('#turnSeg [data-v="45"]');
    return `moved ${Math.round(Math.hypot(b.x - a.x, b.y - a.y))} cm, yaw ${Math.round(b.yaw)}° → ${Math.round(c.yaw)}°`;
  });
  await s.tc('DR-6', 'Keyboard: R goes up, F comes down', async () => {
    await p.mouse.click(5, 300);
    const z0 = (await st()).pose.z;
    await p.keyboard.press('r');
    const z1 = await waitFor(async () => { const x = await st(); return !x.busy && x.pose.z > z0 + 20 && x.pose.z; }, 12000);
    await p.keyboard.press('f');
    await waitFor(async () => { const x = await st(); return !x.busy && x.pose.z < z1 - 20; }, 12000);
    expect(z1, 'R did nothing');
  });
  await s.tc('DR-7', 'Capture → photo analysed by the AI and listed in Findings', async () => {
    await p.click('#b-capture');
    const got = await waitFor(async () => { const c = await api('/api/captures'); return c.find((x) => !caps0.has(x.id) && x.result) || null; }, 20000);
    expect(got, 'no analysed capture');
    await tab('findings'); await sleep(800);
    const n = await p.$$eval('#gallery .shot', (e) => e.length);
    await s.shot('findings');
    expect(n >= 1, 'gallery empty');
    return `${got.result.severity}: ${(got.result.label || got.result.summary || '').toString().slice(0, 60)}`;
  });
  await s.tc('DR-8', 'Finding detail opens with the photo and boxes; filter buttons work', async () => {
    await p.click('#gallery .shot'); await sleep(700);
    expect(!(await p.$eval('#detail', (e) => e.hidden)), 'detail not open');
    await s.shot('finding-detail');
    await p.keyboard.press('Escape'); await sleep(200);
    const counts = [];
    for (const b of await p.$$('#f-filter button')) { await b.click(); await sleep(200); counts.push((await b.textContent()).trim() + ':' + (await p.$$eval('#gallery .shot', (e) => e.length))); }
    await (await p.$$('#f-filter button'))[0].click();
    return counts.join(' ');
  });
  await s.tc('DR-9', 'Land', async () => {
    await tab('fly');
    await p.click('[data-cmd="land"]');
    expect(await waitFor(async () => { const x = await st(); return !x.flying && !x.busy; }, 20000), 'still flying');
  });
  await s.tc('DR-10', 'Plan: load the demo mission → waypoints on the map, estimate, validation', async () => {
    await tab('plan');
    await p.selectOption('#m-select', 'single_machine_test').catch(async () => p.selectOption('#m-select', { index: 1 }));
    await p.click('#m-load'); await sleep(1000);
    const wps = await p.$$eval('#wp-table tbody tr', (e) => e.length);
    await s.shot('plan');
    expect(wps >= 1, wps + ' waypoints');
    return `${wps} waypoints · ${(await p.textContent('#m-est')).trim()} · ${(await p.textContent('#m-valid')).trim().slice(0, 60)}`;
  });
  await s.tc('DR-11', 'Add a waypoint, delete it again', async () => {
    const n0 = await p.$$eval('#wp-table tbody tr', (e) => e.length);
    await p.click('#wp-add'); await sleep(300);
    const n1 = await p.$$eval('#wp-table tbody tr', (e) => e.length);
    await p.locator('#wp-table tbody tr .del').last().click(); await sleep(300);
    const n2 = await p.$$eval('#wp-table tbody tr', (e) => e.length);
    expect(n1 === n0 + 1 && n2 === n0, `${n0} → ${n1} → ${n2}`);
  });
  await s.tc('DR-12', 'Start mission: checklist, flies the waypoints, pause / resume, report written', async () => {
    await p.click('#m-start'); await p.waitForSelector('#preflight:not([hidden])', { timeout: 8000 });
    await p.click('#pf-go'); await sleep(2500);
    const run = await waitFor(async () => { const x = await st(); return /running|flying|active/i.test(x.mission.state) && x; }, 15000);
    expect(run, 'mission did not start');
    await s.shot('mission');
    await p.click('#ms-pause'); await sleep(1500);
    const ps = (await st()).mission.state;
    await p.click('#ms-resume');
    const end = await waitFor(async () => { const x = await st(); return /done|complete|finished|idle/i.test(x.mission.state) && !x.flying && x; }, 240000);
    expect(/pause/i.test(ps), 'pause → ' + ps);
    expect(end, 'mission did not finish in 4 min');
    return `paused state "${ps}", finished "${end.mission.state}"`;
  });
  await s.tc('DR-13', 'Reports: the mission report is listed and opens', async () => {
    await tab('reports'); await sleep(800);
    const rows = await p.$$eval('#rep-table tbody tr', (e) => e.length);
    await s.shot('reports');
    expect(rows >= 1, 'no reports');
    const href = await p.$eval('#rep-table a[href*="/report/"]', (a) => a.getAttribute('href')).catch(() => null);
    if (href) {
      const r = await p.context().newPage(); await r.goto(new URL(href, p.url()).href); await sleep(1500);
      await r.screenshot({ path: require('path').join(require('./lib').OUT, 'drone-report-page.png') });
      const h = await r.textContent('body'); await r.close();
      expect(h.length > 200, 'empty report page');
    }
    return rows + ' reports';
  });
  await s.tc('DR-14', 'Setup: simulator/Tello mode, limits, AI table, people detection switch, recharge', async () => {
    await tab('setup');
    const lim = await p.$$eval('#limits *', (e) => e.length);
    const ai = await p.$$eval('#ai-table tr', (e) => e.length);
    await p.click('#b-recharge'); await sleep(800);
    const pt = await p.isChecked('#peopleToggle');
    await p.click('#peopleToggle'); await sleep(500);
    const pv = (await st()).people.enabled;
    await p.click('#peopleToggle'); await sleep(300);
    await s.shot('setup');
    expect(pv !== pt, 'people switch did nothing');
    return `limits ${lim} elements, AI table ${ai} rows`;
  });
  await s.tc('DR-15', 'Emergency stop needs a second tap', async () => {
    await tab('fly');
    await p.click('#b-estop'); await sleep(200);
    expect(/again/i.test(await p.textContent('#b-estop')), 'no arming');
    await sleep(2300);
    expect(!/again/i.test(await p.textContent('#b-estop')), 'did not disarm by itself');
  });
  await s.tc('DR-16', 'Disconnect; light theme', async () => {
    await tab('setup'); await p.click('#b-disconnect');
    expect(await waitFor(async () => !(await st()).connected, 8000), 'still connected');
    await tab('fly');
    await p.click('#themeBtn'); await sleep(400); await s.shot('light'); await p.click('#themeBtn');
  });
  // clean up what this run created
  const caps = await api('/api/captures');
  for (const c of caps.filter((c) => !caps0.has(c.id))) await p.evaluate((id) => fetch('/api/captures/' + id, { method: 'DELETE' }), c.id);
  const reps = (await api('/api/reports')) || [];
  for (const r of reps.filter((r) => !reps0.has(r.id || r.mission_id))) await p.evaluate((id) => fetch('/api/reports/' + id, { method: 'DELETE' }), r.id || r.mission_id);
  await s.close();
};
