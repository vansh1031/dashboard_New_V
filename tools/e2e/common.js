// Checks every app shares: splash, back-to-dashboard button, Ask-AI bot, tech labels,
// architecture pop-up, light/dark, nothing sticking out sideways.
const { expect, sleep } = require('./lib');

async function common(s, P, opts = {}) {
  const p = s.page;
  await s.tc(P + '-C1', 'Splash shows the app name and goes away', async () => {
    const sp = await p.$('#yashSplash, #splash, #appSplash');
    expect(sp, 'no splash element');
    await sleep(opts.splashWait || 7000);
    const gone = await p.evaluate(() => {
      const e = document.querySelector('#yashSplash, #splash, #appSplash');
      if (!e) return true;
      const cs = getComputedStyle(e);
      return cs.visibility === 'hidden' || cs.opacity === '0' || cs.display === 'none';
    });
    expect(gone, 'splash still covers the app');
  });
  await s.tc(P + '-C2', 'Page fits 1366×768 sideways (no horizontal scroll)', async () => {
    const w = await p.evaluate(() => document.documentElement.scrollWidth);
    expect(w <= 1366, 'page is ' + w + ' px wide');
    const h = await p.evaluate(() => document.documentElement.scrollHeight);
    return 'page height ' + h + ' px';
  });
  await s.tc(P + '-C3', '"Dashboard" button bottom-left, widens on hover', async () => {
    const b = await p.$('.eai-home');
    expect(b, 'no dashboard button');
    const w0 = (await b.boundingBox()).width;
    await b.hover(); await sleep(350);
    const w1 = (await b.boundingBox()).width;
    await p.mouse.move(700, 300);
    expect(w1 > w0 + 40, `does not widen (${w0} → ${w1})`);
    expect((await b.getAttribute('href')).startsWith('http://localhost:8090'), 'wrong target');
  });
  if (!opts.noAssistant) {
    await s.tc(P + '-C4', 'Ask-AI robot opens the chat, answers a suggestion, Esc closes', async () => {
      await p.click('.eai-fab');
      await p.waitForSelector('.eai-root.eai-open .eai-panel', { timeout: 3000 });
      const chips = await p.$$('.eai-chip');
      expect(chips.length >= 2, 'no suggestions');
      const q = (await chips[0].textContent()).trim();
      const n0 = await p.$$eval('.eai-msg.eai-bot', (e) => e.length);
      await chips[0].click();
      await p.waitForFunction((n) => document.querySelectorAll('.eai-msg.eai-bot').length > n, n0, { timeout: 8000 });
      await sleep(400);
      const a = await p.$$eval('.eai-msg.eai-bot', (e) => e[e.length - 1].textContent.trim());
      expect(a.length > 10 && !/no answer/i.test(a), 'empty answer');
      await s.shot('assistant');
      await p.keyboard.press('Escape');
      await sleep(300);
      expect(!(await p.$('.eai-root.eai-open')), 'chat did not close');
      return `"${q}" → "${a.slice(0, 70)}…"`;
    });
  }
  await s.tc(P + '-C5', 'Tech labels switch hides and shows the (i) markers', async () => {
    const t = await p.$('.eai-techtoggle:not(.eai-archbtn)');
    expect(t, 'no tech-labels switch');
    const on0 = await t.getAttribute('aria-pressed');
    await t.click(); await sleep(300);
    const off = await p.evaluate(() => document.documentElement.classList.contains('eai-tech-off'));
    await t.click(); await sleep(300);
    const on1 = await t.getAttribute('aria-pressed');
    expect(on0 === on1, 'state not restored');
    expect(off === (on0 === 'true'), 'markers did not toggle');
    return (await p.$$eval('.eai-tip', (e) => e.length)) + ' markers';
  });
  await s.tc(P + '-C6', 'Architecture pop-up opens and closes', async () => {
    await p.click('.eai-archbtn');
    await p.waitForSelector('.eai-arch-bg', { timeout: 3000 });
    await sleep(500);
    await s.shot('architecture');
    const fits = await p.$eval('.eai-arch', (e) => { const r = e.getBoundingClientRect(); return r.right <= innerWidth && r.bottom <= innerHeight; });
    await p.click('.eai-arch-bg [data-act="close"]');
    await sleep(300);
    expect(!(await p.$('.eai-arch-bg')), 'did not close');
    expect(fits, 'pop-up bigger than the screen');
  });
}
module.exports = { common };
