// Predictive Maintenance: dashboard, trends, ML studio (train → use → delete), live prediction, health, settings
const { suite, expect, sleep, HOSTS } = require('./lib');
const { common } = require('./common');

module.exports = async function () {
  const s = suite('predictive');
  const p = await s.open(HOSTS.predictive_maintenance);
  await common(s, 'PM', { splashWait: 4000 });
  const tab = async (t) => { await p.click(`#tabs button[data-tab="${t}"]`); await sleep(900); };
  const api = (u, o) => p.evaluate(([u, o]) => fetch(u, o).then((r) => r.json()), [u, o || {}]);
  const MODEL = 'e2e-test-model';

  await s.tc('PM-1', 'Dashboard: health gauge, RUL, anomaly, model and live sensor cards', async () => {
    await tab('dashboard');
    const conn = (await p.textContent('#connText')).trim();
    const v0 = await p.$$eval('[id^="val-"]', (e) => e.map((x) => x.textContent));
    await sleep(3000);
    const v1 = await p.$$eval('[id^="val-"]', (e) => e.map((x) => x.textContent));
    const hi = (await p.textContent('#hiValue')).trim();
    await s.shot('dashboard');
    expect(v0.length >= 5, v0.length + ' sensor cards');
    expect(v0.join() !== v1.join(), 'values frozen');
    expect(!/unreachable|connecting/i.test(conn), 'connection: ' + conn);
    expect(/\d/.test(hi), 'health index ' + hi);
    return `${conn} · health ${hi} · RUL ${(await p.textContent('#rulValue')).trim()} · ${v1.join(' / ')}`;
  });
  await s.tc('PM-2', 'Trend chart follows the sensor picked in the list or by clicking a card', async () => {
    const opts = await p.$$eval('#trendSensor option', (e) => e.map((o) => o.value));
    await p.selectOption('#trendSensor', opts[2]); await sleep(400);
    await p.click('#card-' + opts[0]); await sleep(400);
    expect((await p.$eval('#trendSensor', (e) => e.value)) === opts[0], 'card click did not switch the trend');
  });
  await s.tc('PM-3', 'Recommendations and alerts lists fill and scroll inside their boxes', async () => {
    const recs = await p.$$eval('#recsDash > *', (e) => e.length);
    const al = await p.$$eval('#alertList > *', (e) => e.length);
    const h = await p.evaluate(() => document.documentElement.scrollHeight);
    expect(recs > 0 || al > 0, 'both empty');
    return `${recs} recommendations, ${al} alerts, page ${h} px tall`;
  });
  await s.tc('PM-4', 'ML studio: dataset, algorithms, target and features are offered', async () => {
    await tab('ml');
    const algos = await p.$$eval('#mlAlgo option', (e) => e.map((o) => o.textContent.trim()));
    const feats = await p.$$eval('#mlFeatures input', (e) => e.length);
    const tgts = await p.$$eval('#mlTarget option', (e) => e.length);
    await s.shot('ml');
    expect(algos.length >= 3 && feats >= 3 && tgts >= 3, `${algos.length} algos, ${feats} features, ${tgts} targets`);
    return algos.join(', ');
  });
  await s.tc('PM-5', 'Train a model → metrics, test chart, importance; listed as live', async () => {
    await p.selectOption('#mlTarget', 'temperature').catch(() => {});
    await p.fill('#mlName', MODEL);
    await p.click('#mlTrainBtn');
    await p.waitForFunction(() => !document.querySelector('#mlTrainBtn').disabled, null, { timeout: 120000 });
    const msg = (await p.textContent('#mlMsg')).trim();
    await sleep(800);
    await s.shot('ml-trained');
    const r2 = await p.$$eval('#mlMetrics .metric b', (e) => e.map((x) => x.textContent));
    const rows = await p.$$eval('#modelTable tr', (e) => e.map((x) => x.textContent));
    expect(/Trained/.test(msg), msg);
    expect(rows.some((r) => r.includes(MODEL)), 'not in the model list');
    return `${msg.slice(0, 80)} · R² ${r2[0]}`;
  });
  await s.tc('PM-6', 'Live prediction tab: model running, predicted line drawn; Stop and Use again', async () => {
    await tab('predict'); await sleep(4000);
    const latest = (await p.textContent('#predLatest')).trim();
    await s.shot('prediction');
    await p.click('#predStop'); await sleep(800);
    const off = (await api('/api/models')).active;
    await p.click('#predActivate'); await sleep(800);
    const on = (await api('/api/models')).active;
    expect(/\d/.test(latest), 'no predicted value: ' + latest);
    expect(off === null && on === MODEL, `stop → ${off}, use → ${on}`);
    return `predicted ${latest}`;
  });
  await s.tc('PM-7', 'Health tab: health trend, RUL, per-sensor scores; learn baseline', async () => {
    await tab('health');
    const bars = await p.$$eval('#scoreBars > *', (e) => e.length);
    await p.click('#baselineBtn'); await sleep(1200);
    const b = (await p.textContent('#baselineText')).trim();
    await s.shot('health');
    expect(bars >= 3, bars + ' score bars');
    expect(/Learned|baseline/i.test(b), b);
    return `RUL ${(await p.textContent('#rulBig')).trim()} · ${b}`;
  });
  await s.tc('PM-8', 'Maintenance done (with confirm) restarts the health trend', async () => {
    await p.click('#maintBtn'); await sleep(1500);
    const h = (await api('/api/live')).health;
    return 'health after reset: ' + JSON.stringify(h && (h.index ?? h.hi ?? h)).slice(0, 60);
  });
  await s.tc('PM-9', 'Settings: data source, port scan and the sensor limits table', async () => {
    await tab('settings'); await sleep(800);
    const modes = await p.$$eval('#srcMode option', (e) => e.map((o) => o.value));
    const ports = await p.$$eval('#srcPort option', (e) => e.length);
    const lim = await p.$$eval('#limitsTable tr', (e) => e.length);
    await s.shot('settings');
    expect(modes.length >= 2 && ports >= 1 && lim >= 5, `${modes} / ${ports} ports / ${lim} rows`);
    return `sources: ${modes.join(', ')} · status: ${(await p.textContent('#srcStatus')).trim().slice(0, 60)}`;
  });
  await s.tc('PM-10', 'Delete the test model from the list (with confirm)', async () => {
    await tab('ml'); await sleep(600);
    await p.click(`#modelTable [data-del="${MODEL}"]`); await sleep(1200);  // must not be covered by the robot
    const m = await api('/api/models');
    await p.evaluate(() => fetch('/api/health/baseline', { method: 'DELETE' }));
    expect(!m.models.some((x) => x.name === MODEL), 'still there');
  });
  await s.tc('PM-11', 'Light theme on all tabs', async () => {
    await p.click('#themeBtn'); await sleep(500);
    for (const t of ['dashboard', 'ml', 'health']) { await tab(t); await s.shot('light-' + t); }
    await p.click('#themeBtn');
    await tab('dashboard');
  });
  await s.tc('PM-12', 'Header stays on one line at 1280 px', async () => {
    await p.setViewportSize({ width: 1280, height: 720 }); await sleep(600);
    const h = await p.$eval('header', (e) => e.getBoundingClientRect().height);
    await s.shot('1280');
    await p.setViewportSize({ width: 1366, height: 768 });
    expect(h < 80, 'header ' + h + ' px tall');
    return 'header ' + Math.round(h) + ' px';
  });
  await s.close();
};
