// Renders dashboard/bg-room-light.jpg and bg-room-dark.jpg from tools/render-bg/room.html.
// Usage (from the repository root, needs Node + Playwright, run on a dev PC, not needed on the Jetson):
//   node tools/render-bg/render.js
const { chromium } = require('playwright');
const http = require('http');
const fs = require('fs');
const path = require('path');
const ROOT = path.resolve(__dirname, '..', '..');
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.svg': 'image/svg+xml' };
const server = http.createServer((req, res) => {
  const p = path.join(ROOT, decodeURIComponent(req.url.split('?')[0]));
  if (!p.startsWith(ROOT) || !fs.existsSync(p)) { res.writeHead(404); return res.end(); }
  res.writeHead(200, { 'Content-Type': TYPES[path.extname(p)] || 'application/octet-stream' });
  fs.createReadStream(p).pipe(res);
}).listen(0, async () => {
  const port = server.address().port;
  const b = await chromium.launch({ args: ['--use-gl=angle', '--use-angle=swiftshader', '--ignore-gpu-blocklist'] });
  for (const theme of ['light', 'dark']) {
    const p = await b.newPage({ viewport: { width: 1920, height: 1080 } });
    p.on('pageerror', (e) => console.error(e.message));
    await p.goto(`http://127.0.0.1:${port}/tools/render-bg/room.html?theme=${theme}`);
    await p.waitForFunction('window.RENDERED === true', null, { timeout: 60000 });
    await p.waitForTimeout(300);
    const out = path.join(ROOT, 'dashboard', `bg-room-${theme}.jpg`);
    await p.screenshot({ path: out, type: 'jpeg', quality: 82 });
    console.log('wrote', out, fs.statSync(out).size, 'bytes');
    await p.close();
  }
  await b.close(); server.close();
});
