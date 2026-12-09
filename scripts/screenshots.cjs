// Store screenshots from the demo town, at App Store and Google Play sizes.
// Usage: npm run screenshots   (needs Playwright with Chromium installed)
// Output: store/screenshots/<device>/<n>-<name>.png
const { chromium } = require('playwright');
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');

const root = path.join(__dirname, '..');
const outDir = path.join(root, 'store', 'screenshots');
const DEVICES = [
  { name: 'iphone-6.9', width: 440, height: 956, scale: 3 }, // 1320 x 2868
  { name: 'iphone-6.5', width: 428, height: 926, scale: 3 }, // 1284 x 2778
  { name: 'android-phone', width: 360, height: 780, scale: 3 }, // 1080 x 2340
];
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.json': 'application/json', '.webmanifest': 'application/manifest+json', '.png': 'image/png' };

function serve() {
  const server = http.createServer((req, res) => {
    const url = new URL(req.url, 'http://x');
    let file = path.join(root, decodeURIComponent(url.pathname));
    if (!file.startsWith(root)) return res.writeHead(403).end();
    if (fs.existsSync(file) && fs.statSync(file).isDirectory()) file = path.join(file, 'index.html');
    if (!fs.existsSync(file)) return res.writeHead(404).end();
    res.writeHead(200, { 'Content-Type': TYPES[path.extname(file)] ?? 'application/octet-stream' });
    fs.createReadStream(file).pipe(res);
  });
  return new Promise((r) => server.listen(0, '127.0.0.1', () => r(server)));
}

(async () => {
  const server = await serve();
  const base = `http://localhost:${server.address().port}/`;
  const browser = await chromium.launch();
  for (const d of DEVICES) {
    const dir = path.join(outDir, d.name);
    fs.mkdirSync(dir, { recursive: true });
    const ctx = await browser.newContext({ viewport: { width: d.width, height: d.height }, deviceScaleFactor: d.scale, isMobile: true, hasTouch: true });
    const page = await ctx.newPage();
    // Block live OSM and remote config calls so every run looks the same.
    await page.route(/^https:\/\//, (r) => r.abort());
    await page.goto(base);
    const shot = (n) => page.screenshot({ path: path.join(dir, `${n}.png`) });

    await page.click('#demo-town');
    await page.waitForSelector('#route-panel:not([hidden])');
    // Pick the "Scenic" suggestion so the route goes past landmarks.
    await page.click('#trip-choices .choice:nth-child(3)');
    await page.waitForFunction(() => document.querySelector('#trip-choices .choice:nth-child(3)')?.classList.contains('on') && document.getElementById('map-busy').hidden);
    await page.waitForTimeout(400);
    await shot('1-route');

    await page.click('#start-walk');
    await page.waitForSelector('#s-learn.on');
    await page.click('#more-landmarks');
    await page.waitForTimeout(400);
    await shot('2-study');

    await page.click('#set-off');
    await page.uncheck('#gps-toggle');
    await page.click('#ack');
    await page.click('#hint');
    await page.click('#hint');
    await shot('3-walk-hint');

    await page.click('#peek');
    await page.waitForTimeout(400);
    await shot('4-map-check');
    await page.waitForTimeout(5200);

    // Walk the route with a detour so the results map shows on-route and off-route sections.
    await page.evaluate(() => {
      const w = globalThis.__wo.walk;
      const pts = w.route.coords;
      const dense = [];
      for (let i = 1; i < pts.length; i++) {
        const [a, b] = [pts[i - 1], pts[i]];
        const n = Math.max(1, Math.round(Math.hypot(b[0] - a[0], (b[1] - a[1]) * 0.62) / 0.0002));
        for (let k = 0; k < n; k++) dense.push([a[0] + ((b[0] - a[0]) * k) / n, a[1] + ((b[1] - a[1]) * k) / n]);
      }
      // A wrong turn in the middle of the walk: up to ~120 m off the route and back.
      const from = Math.floor(dense.length * 0.4);
      const to = Math.floor(dense.length * 0.52);
      const track = dense.map(([lat, lon], i) => {
        const bump = i > from && i < to ? Math.sin((Math.PI * (i - from)) / (to - from)) * 0.0011 : 0;
        return { lat: lat - bump, lon: lon - bump * 0.4, acc: 8, t: Date.now() - (dense.length - i) * 5000 };
      });
      w.track = track;
      w.startedAt = Date.now() - 31 * 60000;
    });
    for (let i = 0; i < 8 && (await page.isVisible('#s-walk')); i++) await page.click('#arrived');
    await page.waitForSelector('#s-result.on');
    await page.waitForTimeout(400);
    await shot('5-results');

    await page.click('#result-practise');
    await page.click('#ack');
    await page.waitForSelector('#s-study.on');
    await page.waitForTimeout(400);
    await shot('6-practise-study');
    await ctx.close();
    console.log(`${d.name}: done`);
  }
  await browser.close();
  server.close();
})();
