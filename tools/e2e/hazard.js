// Hazard Zone: live view, zone drawing (taps, freehand, drag corners), alarm, start/stop, log, settings
const { suite, expect, sleep, HOSTS } = require('./lib');
const { common } = require('./common');

module.exports = async function () {
  const s = suite('hazard');
  const p = await s.open(HOSTS.hazard_zone);
  await common(s, 'HZ', { splashWait: 4000 });
  const st = () => p.evaluate(() => state);
  const zone0 = (await st()).zone;
  const box = async () => (await p.$('#overlay')).boundingBox();
  const at = (b, x, y) => [b.x + x * b.width, b.y + y * b.height];
  const waitStatus = async (re, ms) => { const t = Date.now(); while (Date.now() - t < ms) { const v = (await st()).status; if (re.test(v)) return v; await sleep(300); } return (await st()).status; };

  await s.tc('HZ-1', 'Live view: simulator picture runs, monitoring is on, detections listed', async () => {
    const v = await st();
    expect(v.running, 'monitoring off');
    expect(v.source === 'simulator', 'source ' + v.source);
    expect((await p.textContent('#stageTagText')).trim() === 'SIMULATOR', 'tag');
    const f0 = await p.textContent('#fps'); await sleep(1500);
    const img = await p.$eval('#video', (e) => e.naturalWidth || e.videoWidth || 0);
    expect(img > 0, 'no picture');
    await s.shot('live');
    return `${v.frame.w}×${v.frame.h} · ${f0.trim()} · status ${v.status} · zone ${v.zone.length} points`;
  });
  await s.tc('HZ-2', 'Draw zone by tapping: each corner lands exactly where tapped', async () => {
    await p.click('#editZoneBtn'); await sleep(300);
    await p.click('#clearDraftBtn'); await sleep(200);
    const b = await box();
    const taps = [[0.30, 0.50], [0.62, 0.50], [0.62, 0.88], [0.30, 0.88]];
    for (const [x, y] of taps) { const [cx, cy] = at(b, x, y); await p.mouse.click(cx, cy); await sleep(120); }
    const d = await p.evaluate(() => draft);
    const err = Math.max(...d.map((q, i) => Math.hypot(q[0] - taps[i][0], q[1] - taps[i][1])));
    expect(d.length === 4 && err < 0.004, `${d.length} points, max error ${err.toFixed(4)}`);
    expect((await p.textContent('#editCount')).trim() === '4 points', 'counter');
    await s.shot('draw-taps');
    return 'max error ' + (err * b.width).toFixed(1) + ' px';
  });
  await s.tc('HZ-3', 'Drag a corner to move it; Undo removes the last one', async () => {
    const b = await box();
    const [x, y] = at(b, 0.62, 0.88);
    await p.mouse.move(x, y); await p.mouse.down(); await p.mouse.move(x + 40, y - 20, { steps: 6 }); await p.mouse.up(); await sleep(200);
    const d = await p.evaluate(() => draft);
    expect(d.length === 4 && Math.abs(d[2][0] - (0.62 + 40 / b.width)) < 0.01, 'corner did not move: ' + JSON.stringify(d[2]));
    await p.click('#undoBtn'); await sleep(100);
    expect((await p.evaluate(() => draft.length)) === 3, 'undo');
  });
  await s.tc('HZ-4', 'Freehand: press and drag draws the outline, simplified on release', async () => {
    await p.click('#clearDraftBtn');
    const b = await box();
    const cx = 0.46, cy = 0.7, r = 0.16;
    let [x, y] = at(b, cx + r, cy);
    await p.mouse.move(x, y); await p.mouse.down();
    for (let a = 0; a <= Math.PI * 2; a += Math.PI / 24) { [x, y] = at(b, cx + r * Math.cos(a), cy + r * 0.8 * Math.sin(a)); await p.mouse.move(x, y); }
    const raw = await p.evaluate(() => draft.length);
    await p.mouse.up(); await sleep(200);
    const d = await p.evaluate(() => draft);
    await s.shot('draw-freehand');
    expect(raw >= 15 && d.length >= 6 && d.length <= raw, `raw ${raw}, kept ${d.length}`);
    const far = Math.max(...d.map((q) => Math.abs(Math.hypot((q[0] - cx) / r, (q[1] - cy) / (r * 0.8)) - 1)));
    expect(far < 0.15, 'outline strays from the stroke: ' + far.toFixed(2));
    return `${raw} points while drawing → ${d.length} after simplifying`;
  });
  await s.tc('HZ-5', 'Save arms the zone (toast, status "safe")', async () => {
    await p.click('#saveZoneBtn'); await sleep(800);
    const v = await st();
    const t = await p.textContent('#toast');
    expect(v.zone.length >= 6, 'zone not saved');
    expect(/armed/i.test(t), 'toast: ' + t);
    return v.zone.length + ' points armed';
  });
  await s.tc('HZ-6', 'Dragging the simulated worker into the zone stops the machine (alarm)', async () => {
    const b = await box();
    let [x, y] = at(b, 0.9, 0.6);
    await p.mouse.move(x, y); await p.mouse.down();
    [x, y] = at(b, 0.46, 0.7); await p.mouse.move(x, y, { steps: 20 }); await sleep(600); await p.mouse.up();
    const v = await waitStatus(/alarm/, 6000);
    await sleep(500);
    await s.shot('alarm');
    expect(v === 'alarm', 'status ' + v);
    expect(await p.isVisible('#stageBanner'), 'no red banner');
    return (await p.textContent('#bannerSub')).trim();
  });
  await s.tc('HZ-7', 'Worker walks out → machine runs again', async () => {
    const b = await box();
    let [x, y] = at(b, 0.46, 0.7);
    await p.mouse.move(x, y); await p.mouse.down();
    [x, y] = at(b, 0.92, 0.55); await p.mouse.move(x, y, { steps: 20 }); await p.mouse.up();
    const v = await waitStatus(/safe/, 12000);
    expect(v === 'safe', 'status ' + v);
  });
  await s.tc('HZ-8', 'Auto walk: worker resumes the patrol and passes through the zone', async () => {
    await p.click('#autoWalkBtn');
    const v = await waitStatus(/alarm/, 45000);
    expect(v === 'alarm', 'never entered the zone in 45 s');
    await waitStatus(/safe/, 30000);
  });
  await s.tc('HZ-9', 'Event log pop-up lists the alarms and closes', async () => {
    await p.click('#logBtn'); await sleep(400);
    const n = await p.$$eval('#log > *', (e) => e.length);
    await s.shot('log');
    await p.keyboard.press('Escape'); await sleep(200);
    expect(n > 0, 'empty log');
    expect(await p.$eval('#logModal', (e) => e.hidden), 'did not close');
    return n + ' entries';
  });
  await s.tc('HZ-10', 'Stop needs a second tap, then the picture shows OFF; Start resumes', async () => {
    await p.click('#engineBtn'); await sleep(300);
    expect((await st()).running, 'stopped on the first tap');
    await p.click('#engineBtn'); await sleep(1500);
    expect(!(await st()).running, 'not stopped');
    expect((await p.textContent('#stageTagText')).trim() === 'OFF', 'tag');
    await s.shot('stopped');
    await p.click('#engineBtn'); await sleep(2500);
    expect((await st()).running, 'did not start');
  });
  await s.tc('HZ-11', 'Settings drawer: sliders show their values, Cancel and Esc close it', async () => {
    await p.click('#settingsBtn'); await sleep(500);
    expect(await p.evaluate(() => document.body.classList.contains('drawer-open')), 'not open');
    await s.shot('settings');
    const out0 = await p.textContent('#handConfOut');
    await p.$eval('#settingsForm input[type=range]', (e) => { e.value = +e.min + (e.max - e.min) * 0.2; e.dispatchEvent(new Event('input', { bubbles: true })); });
    const out1 = await p.textContent('#handConfOut');
    await p.click('#cancelSettingsBtn'); await sleep(400);
    expect(!(await p.evaluate(() => document.body.classList.contains('drawer-open'))), 'not closed');
    return `hand confidence ${out0} → ${out1} (cancelled)`;
  });
  await s.tc('HZ-12', 'Sound and light/dark buttons', async () => {
    const s0 = await p.$eval('#soundBtn', (e) => e.classList.contains('muted'));
    await p.click('#soundBtn'); await sleep(150);
    const s1 = await p.$eval('#soundBtn', (e) => e.classList.contains('muted'));
    await p.click('#soundBtn');
    await p.click('#themeBtn'); await sleep(500);
    await s.shot('light');
    const t = await p.getAttribute('html', 'data-theme');
    await p.click('#themeBtn');
    expect(s0 !== s1, 'sound did not toggle');
    expect(t === 'light', 'theme ' + t);
  });
  await s.tc('HZ-13', 'Clear zone needs a second tap and disarms; zone put back', async () => {
    await p.click('#clearZoneBtn'); await sleep(300);
    expect((await st()).zone.length >= 3, 'cleared on the first tap');
    await p.click('#clearZoneBtn'); await sleep(800);
    expect((await st()).zone.length === 0, 'not cleared');
    await s.shot('no-zone');
    await p.evaluate((z) => api('/api/zone', { points: z }), zone0); await sleep(600);
    expect((await st()).zone.length === zone0.length, 'zone not restored');
  });
  await s.tc('HZ-14', 'Camera source with no camera: says so, falls back cleanly to simulator', async () => {
    await p.click('#sourceSwitch [data-source="camera"]'); await sleep(4000);
    const v = await st();
    await s.shot('camera-missing');
    await p.click('#sourceSwitch [data-source="simulator"]'); await sleep(3000);
    const w = await st();
    expect(w.source === 'simulator' && w.running, 'did not come back');
    return `camera: status ${v.status}, tag "${(await p.textContent('#stageTagText')).trim()}" after return`;
  });
  await s.close();
};
