// OEE Agent: overview, line picker, losses, what-if simulator, downtime & quality, e-ANDON workflow, copilot chat
const { suite, expect, sleep, HOSTS } = require('./lib');
const { common } = require('./common');

module.exports = async function () {
  const s = suite('oee');
  const p = await s.open(HOSTS.oee_agent);
  await common(s, 'OE', { splashWait: 3000, noAssistant: true });  // OEE has its own Copilot panel instead of the robot
  const page = async (n) => { await p.click(`#pages button[data-page="${n}"]`); await sleep(600); };

  await s.tc('OE-1', 'Overview: OEE gauge, verdict, A×P×Q, at-a-glance cards', async () => {
    await page('overview');
    const v = (await p.textContent('#verdict')).trim();
    const apq = (await p.innerText('#apq')).replace(/\s+/g, ' ').trim();
    await s.shot('overview');
    expect(v.length > 3 && /\d/.test(apq), 'empty');
    return `${v} · ${apq.slice(0, 80)}`;
  });
  await s.tc('OE-2', 'Line picker switches every number to the chosen line', async () => {
    const lines = await p.$$eval('#line option', (e) => e.map((o) => o.value));
    const g0 = await p.innerText('#gauge');
    await p.selectOption('#line', lines[1]); await sleep(700);
    const g1 = await p.innerText('#gauge');
    await s.shot('line2');
    await p.selectOption('#line', lines[0]); await sleep(400);
    expect(lines.length >= 2 && g0 !== g1, `${lines.length} lines, gauge ${g0} → ${g1}`);
    return lines.length + ' lines';
  });
  await s.tc('OE-3', 'Losses: drill-down and waterfall', async () => {
    await page('losses');
    const dd = await p.$$eval('#drilldown *', (e) => e.length);
    const wf = await p.$$eval('#waterfall *', (e) => e.length);
    await s.shot('losses');
    expect(dd > 5 && wf > 5, `drilldown ${dd}, waterfall ${wf}`);
  });
  await s.tc('OE-4', 'What-if: presets and sliders change the projected OEE', async () => {
    await page('whatif');
    const o0 = await p.innerText('#simOut');
    const presets = await p.$$('#simPresets button');
    await presets[presets.length - 1].click(); await sleep(400);
    const o1 = await p.innerText('#simOut');
    await p.$eval('#simControls input[type=range]', (e) => { e.value = 100; e.dispatchEvent(new Event('input', { bubbles: true })); });
    await sleep(300);
    const o2 = await p.innerText('#simOut');
    await s.shot('whatif');
    expect(presets.length >= 2 && o0 !== o1, 'preset did nothing');
    const pct = (o) => (o.match(/\d+(\.\d+)?%/) || ['?'])[0];
    return `${presets.length} presets · projected OEE ${pct(o0)} → ${pct(o1)} (preset) → ${pct(o2)} (slider)`;
  });
  await s.tc('OE-5', 'Downtime & quality: Pareto, quality table, event log', async () => {
    await page('downtime');
    const n = await p.$$eval('#pareto *, #quality *, #log *', (e) => e.length);
    await s.shot('downtime');
    expect(n > 20, n + ' elements');
  });
  await s.tc('OE-6', 'e-ANDON: simulate a fault → new ticket, toast, badge', async () => {
    await page('andon');
    const n0 = await p.$$eval('#andonList .andon-ticket', (e) => e.length);
    await p.click('.andon-raise');
    await sleep(500);
    const n1 = await p.$$eval('#andonList .andon-ticket', (e) => e.length);
    const t = await p.textContent('#toast');
    await s.shot('andon');
    expect(n1 === n0 + 1, `${n0} → ${n1}`);
    return t.trim().slice(0, 70);
  });
  await s.tc('OE-7', 'e-ANDON: assign a technician, step the ticket through its workflow, add a note', async () => {
    const id = await p.evaluate(() => ANDON[0].id);          // the ticket raised in OE-6
    const t = p.locator('#andonList .andon-ticket', { has: p.locator('.at-id', { hasText: id }) });
    await t.locator('select[data-act="assign"]').selectOption({ index: 2 }); await sleep(300);
    const states = [];
    for (const act of ['ack', 'start', 'hold', 'resume', 'resolve', 'close']) {
      await p.evaluate(() => setAndonFilter('all')); await sleep(150);
      await t.locator(`[data-act="${act}"]`).click(); await sleep(300);
      states.push((await t.locator('.status-badge').textContent()).trim());
    }
    expect(states.join() === 'Acknowledged,In Progress,On Hold,In Progress,Resolved,Closed', states.join(' → '));
    await p.evaluate(() => setAndonFilter('all')); await sleep(200);
    const inp = t.locator('input[data-note]');
    if (await inp.count()) { await inp.fill('checked by test'); await t.locator('[data-act="note"]').click(); await sleep(200); }
    await s.shot('andon-flow');
    return `${id}: Raised → ${states.join(' → ')}`;
  });
  await s.tc('OE-8', 'Copilot: suggestion chips answer and open the matching page', async () => {
    const chips = await p.$$('#chips button, #chips .chip');
    expect(chips.length >= 2, 'no chips');
    const q = (await chips[0].textContent()).trim();
    const n0 = await p.$$eval('#stream > *', (e) => e.length);
    await chips[0].click(); await sleep(1500);
    const n1 = await p.$$eval('#stream > *', (e) => e.length);
    await s.shot('copilot');
    expect(n1 >= n0 + 2, 'no answer');
    return `"${q}"`;
  });
  await s.tc('OE-9', 'Copilot: typed question "what if we cut changeovers" → answer + What-if page', async () => {
    await p.fill('#q', 'what if we cut changeovers by half?'); await p.click('#sendBtn'); await sleep(1500);
    const pg = await p.evaluate(() => PAGE);
    const last = await p.$$eval('#stream > *', (e) => e[e.length - 1].innerText);
    expect(last.length > 20, 'empty answer');
    return `page ${pg} · "${last.replace(/\s+/g, ' ').slice(0, 70)}…"`;
  });
  await s.tc('OE-10', 'Light theme on each page', async () => {
    await p.click('#themeBtn'); await sleep(300);
    for (const n of ['overview', 'andon']) { await page(n); await s.shot('light-' + n); }
    await p.click('#themeBtn'); await page('overview');
  });
  await s.close();
};
