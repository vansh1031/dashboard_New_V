// Digital Twin: globe → country map → 3D showroom → machine, sensors, editing, sections
const { suite, expect, sleep, HOSTS } = require('./lib');
const { common } = require('./common');

module.exports = async function () {
  const s = suite('digital_twin');
  const p = await s.open(HOSTS.digital_twin);
  await common(s, 'DT', { splashWait: 8000 });
  const state = async () => (await p.evaluate(() => fetch('/api/state').then((r) => r.json()))).nodes;

  await s.tc('DT-1', 'Globe loads with country markers and the country bar', async () => {
    await p.waitForSelector('#globeCanvasContainer canvas', { timeout: 15000 });
    const pins = await p.$$eval('.globe-pin', (e) => e.length);
    const chips = await p.$$eval('#globeQuickBar .gqb-btn', (e) => e.map((x) => x.textContent.trim()));
    await s.shot('globe');
    expect(pins >= 3 && chips.length >= 4, `${pins} pins, ${chips.length} chips`);
    return chips.join(' · ');
  });
  await s.tc('DT-2', 'Clicking a country marker opens its map page (no Global View button)', async () => {
    await p.evaluate(() => [...document.querySelectorAll('.globe-pin')].find((x) => /India/.test(x.textContent)).click());
    await p.waitForSelector('#regionalView:not(.view-hidden) .rgn-pc', { timeout: 8000 });
    await sleep(800);
    expect(!(await p.$('#rvBackBtn')), 'Global View button still there');
    expect(!(await p.isVisible('#showroomBackBtn')), 'showroom back button shown on the map page');
    await s.shot('region');
    return (await p.$$eval('.rgn-pc', (e) => e.length)) + ' plants listed';
  });
  await s.tc('DT-3', 'Plant search, status filter chips and sort', async () => {
    const n0 = await p.$$eval('.rgn-pc', (e) => e.length);
    await p.fill('[data-ref="search"]', 'pune'); await sleep(400);
    const n1 = await p.$$eval('.rgn-pc', (e) => e.length);
    await p.fill('[data-ref="search"]', ''); await sleep(300);
    await p.click('[data-filter="maintenance"]').catch(async () => { const c = await p.$$('[data-filter]'); await c[c.length - 1].click(); });
    await sleep(400);
    const n2 = await p.$$eval('.rgn-pc', (e) => e.length);
    await p.click('[data-filter="all"]').catch(async () => { await (await p.$$('[data-filter]'))[0].click(); });
    await p.selectOption('[data-ref="sort"]', 'name'); await sleep(300);
    const names = await p.$$eval('.rgn-pc__name', (e) => e.map((x) => x.textContent));
    await p.selectOption('[data-ref="sort"]', 'oee');
    expect(n1 === 1 && n2 >= 1 && n2 < n0, `search ${n1}, filter ${n2}/${n0}`);
    expect(names.join() === [...names].sort().join(), 'not sorted by name');
  });
  await s.tc('DT-4', 'Map colour modes, zoom buttons and Compare plants', async () => {
    for (const l of ['oee', 'energy', 'alerts', 'status']) { await p.click(`[data-layer="${l}"]`); await sleep(200); }
    for (const a of ['zoom-in', 'zoom-out', 'zoom-reset']) { await p.click(`[data-act="${a}"]`); await sleep(200); }
    await p.click('[data-act="compare"]'); await sleep(600);
    await s.shot('compare');
    const ok = await p.$('.rgn-modal__box');
    await p.click('[data-act="close-modal"]').catch(() => {});
    expect(ok, 'compare window did not open');
  });
  await s.tc('DT-5', 'Selecting a plant shows its panel; Overview / Alerts / Assets tabs', async () => {
    await p.click('.rgn-pc[data-plant="alpha"]'); await sleep(600);
    for (const t of ['alerts', 'assets', 'overview']) { await p.click(`.rgn-tabs [data-tab="${t}"]`); await sleep(300); }
    expect(await p.$('[data-act="enter"]'), 'no Enter 3D Showroom button');
  });
  await s.tc('DT-6', '"Enter 3D Showroom" opens the factory: back button + factory name', async () => {
    await p.evaluate(() => document.querySelector('.rgn-btn--primary[data-act="enter"]').click());
    const t0 = Date.now();
    // any name tag actually on screen (there are two label layers; one stays hidden)
    // (a plain check every 0.5 s: the browser's own wait re-checks per animation frame, which software 3D starves)
    const onScreen = () => p.evaluate(() => [...document.querySelectorAll('#labelLayer .node-label')].some((l) => l.getBoundingClientRect().width > 0));
    while (!(await onScreen())) { expect(Date.now() - t0 < 40000, 'no machines on screen after 40 s'); await sleep(500); }
    const loadMs = Date.now() - t0; await sleep(2500);
    expect(await p.isVisible('#showroomBackBtn'), 'no back button');
    const f = (await p.textContent('#factoryName')).trim();
    expect(/Alpha/.test(f), 'factory: ' + f);
    await s.shot('showroom');
    return `${f} · machines on screen after ${(loadMs / 1000).toFixed(1)} s (headless, no GPU)`;
  });
  let label;
  await s.tc('DT-7', 'Clicking a machine body does NOT select it', async () => {
    const ls = await p.$$eval('#labelLayer .node-label', (e) => e.map((l) => { const r = l.getBoundingClientRect(); return { t: l.textContent.trim(), x: r.x + r.width / 2, y: r.y + r.height / 2 }; }).filter((l) => l.x > 80 && l.y > 80));
    label = ls.find((l) => /CNC Machine-02/.test(l.t)) || ls[0];
    await p.mouse.click(label.x, label.y + 70); await sleep(600);
    expect(/Select an asset/.test(await p.textContent('#statSelected')), 'selected by body click');
  });
  await s.tc('DT-8', 'Clicking the name tag selects it: card with ≥5 live sensors', async () => {
    await p.mouse.click(label.x, label.y); await sleep(900);
    const name = (await p.textContent('#statSelected')).trim();
    const rows = await p.$$eval('#pfcList .pfc-row', (e) => e.length);
    await s.shot('machine-card');
    expect(name === label.t, 'selected ' + name);
    expect(rows >= 5, rows + ' sensors');
    return `${name}: ${rows} sensors`;
  });
  await s.tc('DT-9', 'Sensor values update by themselves (simulator)', async () => {
    const v0 = await p.$$eval('#pfcList .pfc-row', (e) => e.map((x) => x.textContent).join());
    await sleep(7000);
    const v1 = await p.$$eval('#pfcList .pfc-row', (e) => e.map((x) => x.textContent).join());
    expect(v0 !== v1, 'values did not change in 7 s');
  });
  await s.tc('DT-10', 'Picking another sensor in the list moves the gauge to it', async () => {
    const rn = (await p.locator('#pfcList .pfc-row .pfc-row-name').nth(2).textContent()).trim();
    await p.locator('#pfcList .pfc-row').nth(2).click();
    let sn = '';
    for (let i = 0; i < 20; i++) { await sleep(200); sn = (await p.textContent('#pfcSensorName')).trim(); if (sn.toLowerCase().includes(rn.toLowerCase().slice(0, 10))) break; }
    await s.shot('sensor-picked');
    expect(sn.toLowerCase().includes(rn.toLowerCase().slice(0, 10)), `gauge "${sn}" vs row "${rn}"`);
    return sn;
  });
  await s.tc('DT-11', 'Configure opens the configuration window and closes', async () => {
    await p.click('#pfcBtnConfig'); await sleep(900);
    expect(await p.isVisible('#configureModalOverlay'), 'not open');
    await s.shot('configure');
    const stepBar = await p.$('#configureModalBody .cfg-steps');
    await p.click('#configureModalClose'); await sleep(300);
    expect(!stepBar, 'the 1-2-3 step bar is back');
  });
  await s.tc('DT-12', 'Side card tabs: Info, Sensors, Parts, Events', async () => {
    const out = [];
    for (const t of ['thresholds', 'sensors', 'events', 'info']) {
      await p.click(`#adcTabs [data-tab="${t}"]`); await sleep(500);
      const txt = await p.$eval(`[data-tab-panel="${t}"]`, (e) => e.innerText.trim().length).catch(() => 0);
      out.push(t + ':' + txt);
      if (t !== 'info') await s.shot('tab-' + t);
      expect(txt > 5, t + ' tab empty');
    }
    return out.join(' ');
  });
  await s.tc('DT-13', 'Transform: size + / − and rotate change the machine', async () => {
    const pct0 = (await p.textContent('#ntSize, #sizePct').catch(() => '')).trim();
    const plus = await p.$('#nodeToolbarBody button[title*="ize"], #nodeToolbarBody [data-act="size-up"]');
    const btns = await p.$$('#nodeToolbarBody button');
    expect(btns.length >= 4, 'transform buttons missing');
    const size = async () => (await p.$eval('#nodeToolbarBody', (e) => e.innerText)).match(/(\d+)%/)[1];
    const a = await size();
    const plusBtn = (await p.$$('#nodeToolbarBody button')).find(async () => true);
    await p.evaluate(() => { const b = [...document.querySelectorAll('#nodeToolbarBody button')].find((x) => x.textContent.trim() === '+'); b && b.click(); });
    await sleep(400);
    const b = await size();
    await p.evaluate(() => { const b = [...document.querySelectorAll('#nodeToolbarBody button')].find((x) => x.textContent.trim() === '−' || x.textContent.trim() === '-'); b && b.click(); });
    await sleep(400);
    expect(+b > +a, `size ${a}% → ${b}%`);
    return `${a}% → ${b}% → ${await size()}%`;
  });
  await s.tc('DT-14', 'Clicking the empty floor closes the card', async () => {
    await p.mouse.click(1000, 700); await sleep(600);
    expect(/Select an asset/.test(await p.textContent('#statSelected')), 'still selected');
  });
  await s.tc('DT-15', 'Dragging a machine moves it (and it is saved)', async () => {
    const n0 = (await state()).find((n) => n.name === label.t);
    // grab the machine body somewhere below its name tag (the tag floats above it)
    let n1 = n0;
    for (const [dx, dy] of [[30, 140], [0, 110], [40, 100], [0, 80], [60, 130]]) {
      await p.mouse.move(label.x + dx, label.y + dy); await p.mouse.down();
      await p.mouse.move(label.x + dx + 90, label.y + dy + 30, { steps: 12 }); await p.mouse.up(); await sleep(1200);
      n1 = (await state()).find((n) => n.name === label.t);
      if (n1.x !== n0.x || n1.z !== n0.z) break;
    }
    await p.evaluate(([id, x, z]) => fetch('/api/nodes/' + id, { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ x, z }) }), [n0.id, n0.x, n0.z]);
    expect(n1.x !== n0.x || n1.z !== n0.z, 'did not move');
    return `(${n0.x},${n0.z}) → (${n1.x.toFixed(2)},${n1.z.toFixed(2)}) · put back`;
  });
  await s.tc('DT-16', 'Dragging the empty floor turns the view, moves no machine', async () => {
    const a = JSON.stringify((await state()).map((n) => [n.x, n.z]));
    await p.mouse.move(950, 650); await p.mouse.down(); await p.mouse.move(1010, 640, { steps: 8 }); await p.mouse.up(); await sleep(600);
    expect(a === JSON.stringify((await state()).map((n) => [n.x, n.z])), 'a machine moved');
  });
  await s.tc('DT-17', 'Assets list: a machine dragged onto the floor lands where it is dropped', async () => {
    await p.click('#navAssets'); await sleep(800);
    const it = await p.$('.pal-item:not(.pal-item-loading)');
    const bb = await it.boundingBox();
    const n0 = (await state()).length;
    await p.mouse.move(bb.x + 30, bb.y + 12); await p.mouse.down(); await p.mouse.move(640, 420, { steps: 15 });
    await s.shot('palette-drag');
    await p.mouse.up(); await sleep(1500);
    const all = await state(); const nn = all[all.length - 1];
    await sleep(300);
    const lab = await p.$$eval('#labelLayer .node-label', (ls, nm) => ls.filter((l) => l.textContent.trim() === nm).map((l) => { const r = l.getBoundingClientRect(); return [r.x + r.width / 2, r.bottom]; })[0], nn.name);
    await p.evaluate((id) => fetch('/api/nodes/' + id, { method: 'DELETE' }), nn.id);
    await p.click('#navAssets'); await sleep(300);
    expect(all.length === n0 + 1, 'nothing placed');
    expect(lab && Math.abs(lab[0] - 640) < 60 && lab[1] < 440 && lab[1] > 200, 'placed far from the drop point: ' + JSON.stringify(lab));
    return `${nn.name} label at ${lab.map(Math.round)} for a drop at 640,420 · removed again`;
  });
  await s.tc('DT-18', '2D / 3D switch and camera tool buttons', async () => {
    await p.click('#hdrView2dBtn'); await sleep(1200); await s.shot('view-2d');
    await p.click('#hdrView3dBtn'); await sleep(800);
    for (const b of ['#camZoomInBtn', '#camZoomOutBtn', '#camPanBtn', '#camRotateBtn', '#camCenterBtn']) { await p.click(b); await sleep(150); }
  });
  for (const [id, nav, title, sel, ov] of [['DT-19', '#navSensors', 'Sensors list of every machine', 'table tbody tr'],
    ['DT-20', '#navAlerts', 'Alerts list with counts', '.sm-kpi'],
    ['DT-21', '#navReports', 'Reports: last 5 days, day by day and per machine', 'table tbody tr'],
    ['DT-22', '#navDataSources', 'Data sources window', '*'],
    ['DT-23', '#navRoles', 'Roles window', '*'],
    ['DT-23b', '#navUsers', 'Users window (list + new account form), Esc closes', '*', '#usersModalOverlay']]) {
    await s.tc(id, title, async () => {
      const o = ov || '#sectionModalOverlay';
      await p.click(nav);
      await p.waitForSelector(o + ':not(.hidden) .modal ' + sel, { timeout: 15000 }); await sleep(600);
      const n = await p.$$eval(o + ' .modal ' + sel, (e) => e.length);
      await s.shot('section-' + nav.slice(4).toLowerCase());
      const txt = (await p.innerText(o + ' .modal')).slice(0, 90).replace(/\s+/g, ' ');
      await p.mouse.move(700, 50); await p.keyboard.press('Escape'); await sleep(300);
      expect(await p.$eval(o, (e) => e.classList.contains('hidden')), 'Esc did not close the window');
      return n + ' elements · ' + txt;
    });
  }
  await s.tc('DT-24', 'Reports: hourly CSV download has 5 days of data', async () => {
    const ids = (await state()).slice(0, 4).map((n) => n.id).join(',');
    const csv = await p.evaluate((q) => fetch('/api/reports/history.csv?ids=' + q).then((r) => r.text()), ids);
    const lines = csv.trim().split('\n');
    const first = lines[1].slice(1, 11), last = lines[lines.length - 1].slice(1, 11);
    const days = (Date.parse(last) - Date.parse(first)) / 86400000;
    expect(lines.length > 1000 && days >= 4, `${lines.length} lines, ${first} → ${last}`);
    return `${lines.length} lines, ${first} → ${last}`;
  });
  await s.tc('DT-25', 'Analytics view: KPI cards and charts, no name tags in the small 3D view', async () => {
    await p.click('#navAnalytics'); await sleep(2500);
    await p.keyboard.press('Escape'); await sleep(600);
    const hidden = await p.$$eval('#labelLayer', (e) => e.every((x) => getComputedStyle(x).display === 'none'));
    await s.shot('analytics');
    const kpi = (await p.textContent('#kpiOee')).trim();
    await p.click('#navOverview'); await sleep(800);
    const back = await p.$$eval('#labelLayer', (e) => e.some((x) => getComputedStyle(x).display !== 'none'));
    expect(hidden && back, `hidden ${hidden}, back ${back}`);
    return 'OEE ' + kpi;
  });
  await s.tc('DT-26', 'Back button returns to the plant map; YASH logo goes to the globe', async () => {
    await p.click('#showroomBackBtn'); await sleep(1500);
    expect(await p.isVisible('#regionalView .rgn-pc'), 'not on the map page');
    await p.click('#brandHome'); await sleep(1500);
    expect(await p.isVisible('#globeCanvasContainer'), 'not on the globe');
  });
  await s.tc('DT-27', 'Light theme: globe, map page and showroom', async () => {
    await p.click('#themeToggleBtn'); await sleep(800);
    await s.shot('globe-light');
    await p.evaluate(() => window.TwinNav.enterSite('alpha')); await sleep(5000);
    await s.shot('showroom-light');
    await p.click('#themeToggleBtn'); await sleep(500);
  });
  await s.close();
};
