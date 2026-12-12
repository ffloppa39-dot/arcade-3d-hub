// Run after npm run build. Playwright serves the production files in-process.
import assert from 'node:assert/strict';
import { mkdir } from 'node:fs/promises';
import path from 'node:path';
import { chromium } from 'playwright';

const out = path.resolve('qa_screenshots/night');
await mkdir(out, { recursive: true });
const browser = await chromium.launch({
  headless: true,
  executablePath: '/Users/bo/Library/Caches/ms-playwright/chromium-1223/chrome-mac-x64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing',
  args: ['--use-gl=angle', '--use-angle=metal', '--ignore-gpu-blocklist', '--enable-webgl'],
});
try {
  const page = await browser.newPage({ viewport: { width: 1600, height: 900 }, deviceScaleFactor: 1 });
  const errors = [];
  const record = message => { errors.push(message); console.error(message); };
  page.on('console', m => { if (['error', 'warning'].includes(m.type())) record(m.text()); });
  page.on('pageerror', e => record(e.message));
  page.on('requestfailed', r => record(r.url() + ' ' + r.failure()?.errorText));
  page.on('response', r => { if (r.status() >= 400) record(r.status() + ' ' + r.url()); });
  await page.route('https://apex.test/**', route => {
    const pathname = new URL(route.request().url()).pathname;
    return route.fulfill({ path: path.join('dist', pathname === '/' ? 'index.html' : pathname) });
  });
  const ready = async () => {
    await page.waitForFunction(() => !!window.__AUTOBAHN__);
    await page.locator('.aa-loader').waitFor({ state: 'detached' });
  };
  const frames = n => page.evaluate(async n => {
    for (let i = 0; i < n; ++i) await new Promise(requestAnimationFrame);
    const gl = document.querySelector('#game-canvas').getContext('webgl2');
    if (gl.isContextLost() || gl.getError() !== gl.NO_ERROR) throw Error('WebGL context or draw error');
  }, n);
  await page.goto('https://apex.test/');
  await ready();
  const gpu = await page.evaluate(() => {
    const gl = document.querySelector('#game-canvas').getContext('webgl2');
    return gl.getParameter(gl.getExtension('WEBGL_debug_renderer_info').UNMASKED_RENDERER_WEBGL);
  });
  console.log(gpu);
  assert.match(gpu, /Metal/);
  const time = page.getByLabel('Time of day', { exact: true });
  await page.locator('.aa-settings').click();
  await page.getByLabel('Graphics', { exact: true }).selectOption('high');
  await time.selectOption({ label: 'Night' });
  await page.locator('.aa-close').click();
  await frames(4);
  assert.equal(await page.evaluate(() => window.__AUTOBAHN__.getTimeOfDay()), 'night');
  await page.reload();
  await ready();
  assert.equal(await time.inputValue(), 'night');
  const stats = await page.evaluate(() => window.__AUTOBAHN__.getStats());
  assert.equal(stats.timeOfDay, 'night');
  assert.equal(stats.quality, 'high');
  assert.ok(stats.hasSteeringWheel && !stats.heroFallback && stats.trafficCount > 0);
  console.log('Restored garage and loaded models', stats);
  // The manual switch is off for both captures. Night must keep the beams on.
  await page.keyboard.press('KeyL');
  await frames(4);
  assert.equal(await page.evaluate(() => window.__AUTOBAHN__.getTelemetry().headlightsOn), false);
  await page.evaluate(() => window.__AUTOBAHN__.teleportToS(2125, 105));
  await frames(12);
  for (const [camera, s] of [['chase', 2760], ['cockpit', 2800]]) {
    await page.evaluate(([camera, station]) => {
      const game = window.__AUTOBAHN__;
      game.setCamera(camera);
      game.teleportToS(station, 135, 2.15);
    }, [camera, s]);
    await frames(8);
    const frame = await page.evaluate(() => {
      const game = window.__AUTOBAHN__, t = game.getTelemetry();
      return {
        view: game.getCamera(), s: Math.round(t.roadS), kmh: Math.round(t.speedKmh),
        trafficAhead: game.getTraffic().filter(car => car.s > t.roadS && car.s - t.roadS < 250).length,
      };
    });
    console.log(frame);
    assert.equal(frame.view, camera);
    assert.ok(frame.kmh > 0);
    await page.screenshot({ path: path.join(out, 'night_' + camera + '.png') });
  }
  await page.setViewportSize({ width: 1280, height: 720 });
  await page.evaluate(() => {
    window.__AUTOBAHN__.setCamera('chase');
    window.__AUTOBAHN__.teleportToS(520, 0);
  });
  for (const quality of ['low', 'medium', 'high', 'ultra']) {
    await page.evaluate(quality => window.__AUTOBAHN__.setQuality(quality), quality);
    await frames(8);
    const fps = await page.evaluate(async () => {
      const raf = () => new Promise(requestAnimationFrame);
      const start = await raf();
      let now, n = 0;
      do { now = await raf(); ++n; } while (now - start < 1500);
      return (n * 1000 / (now - start)).toFixed(1);
    });
    console.log('Night at 1280x720', quality, fps, 'fps');
    assert.equal(await page.evaluate(() => window.__AUTOBAHN__.getQuality()), quality);
    await frames(2);
  }
  for (const tod of ['day', 'sunset', 'overcast', 'night']) {
    await page.evaluate(tod => window.__AUTOBAHN__.setTimeOfDay(tod), tod);
    await frames(5);
    assert.equal(await time.inputValue(), tod);
  }
  await page.close();
  assert.deepEqual(errors, []);
  console.log('No console warnings, errors, failed requests or WebGL errors.');
} finally {
  await browser.close();
}
