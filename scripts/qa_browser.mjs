import { chromium } from 'playwright';
import { preview } from 'vite';
import fs from 'node:fs';
import path from 'node:path';

const cycle = process.argv[2] || 'cycle1';
const deep = process.argv.includes('--deep') ? await import('./qa_deep.mjs') : null;
const outDir = path.resolve('qa_screenshots', cycle);
fs.mkdirSync(outDir, { recursive: true });

const PORT = 4179;
const URL = `http://127.0.0.1:${PORT}/`;

async function waitFrames(page, n = 4) {
  await page.evaluate(async (count) => {
    for (let i = 0; i < count; i++) {
      await new Promise((r) => requestAnimationFrame(r));
    }
  }, n);
}

const server = await preview({ preview: { host: '127.0.0.1', port: PORT, strictPort: true } });
const consoleErrors = [];
const pageErrors = [];
const failedRequests = [];

let browser;
try {
  browser = await chromium.launch({
    headless: true,
    executablePath: '/Users/bo/Library/Caches/ms-playwright/chromium-1223/chrome-mac-x64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing',
    args: [
      '--use-gl=angle',
      '--use-angle=metal',
      '--ignore-gpu-blocklist',
      '--enable-webgl',
    ],
  });

  const context = await browser.newContext({ viewport: { width: 1280, height: 720 }, deviceScaleFactor: 1 });
  const page = await context.newPage();

  function monitor(p) {
    p.on('console', msg => {
      if (msg.type() === 'error' || msg.type() === 'warning') consoleErrors.push(msg.text());
    });
    p.on('pageerror', err => pageErrors.push(String(err)));
    p.on('requestfailed', req => failedRequests.push(req.url() + ' ' + req.failure()?.errorText));
    p.on('response', res => { if (res.status() >= 400) failedRequests.push(res.status() + ' ' + res.url()); });
  }
  monitor(page);
  await page.goto(URL, { waitUntil: 'domcontentloaded' });
  await page.waitForFunction(() => Boolean(window.__AUTOBAHN__), null, { timeout: 30000 });
  await page.locator('.aa-loader').waitFor({ state: 'detached' });
  await waitFrames(page, 6);

  const rendererInfo = await page.evaluate(() => {
    const c = document.getElementById('game-canvas');
    const gl = c.getContext('webgl2') || c.getContext('webgl');
    const ext = gl?.getExtension('WEBGL_debug_renderer_info');
    return ext ? gl.getParameter(ext.UNMASKED_RENDERER_WEBGL) : 'unknown';
  });
  const initStats = await page.evaluate(() => window.__AUTOBAHN__.getStats());
  console.log('GPU:', rendererInfo);
  console.log('INIT STATS:', JSON.stringify(initStats));

  // 1. Forest Day Chase
  await page.evaluate(() => {
    window.__AUTOBAHN__.setQuality('high');
    window.__AUTOBAHN__.setTimeOfDay('day');
    window.__AUTOBAHN__.setCamera('chase');
    window.__AUTOBAHN__.teleportToS(420, 145, 1.875);
  });
  await page.keyboard.down('KeyW');
  await waitFrames(page, 12);
  const driveTelemetry = await page.evaluate(() => window.__AUTOBAHN__.getTelemetry());
  console.log('01 DRIVE:', JSON.stringify({
    speedKmh: Math.round(driveTelemetry.speedKmh),
    rpm: Math.round(driveTelemetry.rpm),
    gear: driveTelemetry.gear,
    roadS: Math.round(driveTelemetry.roadS),
  }));
  await page.screenshot({ path: path.join(outDir, '01_forest_day_chase.png') });
  await page.keyboard.up('KeyW');

  // 2. Cockpit First Person (straight)
  await page.evaluate(() => {
    window.__AUTOBAHN__.setCamera('cockpit');
    window.__AUTOBAHN__.teleportToS(520, 165, 1.875);
  });
  await waitFrames(page, 5);
  console.log('02 COCKPIT STRAIGHT');
  await page.screenshot({ path: path.join(outDir, '02_cockpit_first_person.png') });

  // 3. Cockpit First Person (steering left + throttle)
  await page.keyboard.down('KeyW');
  await page.keyboard.down('KeyA');
  await waitFrames(page, 14);
  const turnTelemetry = await page.evaluate(() => window.__AUTOBAHN__.getTelemetry());
  console.log('03 COCKPIT TURN:', JSON.stringify({
    speedKmh: Math.round(turnTelemetry.speedKmh),
    steerAngle: Number(turnTelemetry.steerAngle.toFixed(3)),
    bodyRoll: Number(turnTelemetry.bodyRoll.toFixed(4)),
  }));
  await page.screenshot({ path: path.join(outDir, '03_cockpit_steering_turn.png') });
  await page.keyboard.up('KeyA');
  await page.keyboard.up('KeyW');

  // 4. Road Narrowing 4->2 with signs, cones, traffic
  await page.evaluate(() => {
    window.__AUTOBAHN__.setCamera('chase');
    window.__AUTOBAHN__.teleportToS(2125, 110, 1.875);
  });
  await waitFrames(page, 6);
  console.log('04 NARROWING 4->2');
  await page.screenshot({ path: path.join(outDir, '04_narrowing_4to2_cones.png') });

  // 5. Open Sunlit Alpine Meadow at Sunset on Ultra
  await page.evaluate(() => {
    window.__AUTOBAHN__.setQuality('ultra');
    window.__AUTOBAHN__.setTimeOfDay('sunset');
    window.__AUTOBAHN__.setCamera('chase');
    window.__AUTOBAHN__.teleportToS(2760, 155, 2.15);
  });
  await waitFrames(page, 8);
  console.log('05 MEADOW SUNSET ULTRA');
  await page.screenshot({ path: path.join(outDir, '05_meadow_sunset_ultra.png') });

  // 6. Mountain Pass Climb on Overcast
  await page.evaluate(() => {
    window.__AUTOBAHN__.setQuality('high');
    window.__AUTOBAHN__.setTimeOfDay('overcast');
    window.__AUTOBAHN__.setCamera('chase');
    window.__AUTOBAHN__.teleportToS(4480, 140, 2.15);
  });
  await waitFrames(page, 6);
  console.log('06 MOUNTAIN OVERCAST');
  await page.screenshot({ path: path.join(outDir, '06_mountain_overcast.png') });

  // 7. Orbit Hero Car Reflections at Sunset Ultra
  await page.evaluate(() => {
    window.__AUTOBAHN__.setQuality('ultra');
    window.__AUTOBAHN__.setTimeOfDay('sunset');
    window.__AUTOBAHN__.setCamera('orbit');
    window.__AUTOBAHN__.teleportToS(2850, 0, 2.15);
  });
  await waitFrames(page, 8);
  console.log('07 ORBIT HERO ULTRA');
  await page.screenshot({ path: path.join(outDir, '07_orbit_hero_reflections.png') });

  // 8. Garage Menu + Live Paint Tuning
  await page.evaluate(() => {
    window.__AUTOBAHN__.setTimeOfDay('day');
    window.__AUTOBAHN__.setTuning({
      bodyColor: '#8c141c',
      rimColor: '#cbb485',
      caliperColor: '#edb611',
      engineStage: 3,
    });
    window.__AUTOBAHN__.openMenu(true);
  });
  await waitFrames(page, 5);
  console.log('08 GARAGE MENU');
  await page.screenshot({ path: path.join(outDir, '08_garage_tuning_paint.png') });
  await page.evaluate(() => window.__AUTOBAHN__.openMenu(false));

  // 9. Low Graphics Preset
  await page.evaluate(() => {
    window.__AUTOBAHN__.setQuality('low');
    window.__AUTOBAHN__.setCamera('chase');
    window.__AUTOBAHN__.teleportToS(600, 130, 1.875);
  });
  await waitFrames(page, 6);
  console.log('09 LOW PRESET');
  await page.screenshot({ path: path.join(outDir, '09_preset_low.png') });

  // 12. Drift with tire smoke & skidmarks on High
  await page.evaluate(() => {
    window.__AUTOBAHN__.setQuality('high');
    window.__AUTOBAHN__.setTimeOfDay('sunset');
    window.__AUTOBAHN__.setCamera('chase');
    window.__AUTOBAHN__.teleportToS(820, 135, 1.875);
  });
  await page.keyboard.down('KeyW');
  await page.keyboard.down('KeyD');
  await page.keyboard.down('Space');
  await waitFrames(page, 18);
  const driftTel = await page.evaluate(() => window.__AUTOBAHN__.getTelemetry());
  console.log('12 DRIFT:', JSON.stringify({
    speedKmh: Math.round(driftTel.speedKmh),
    driftIntensity: Number(driftTel.driftIntensity.toFixed(2)),
    slipAngle: Number(driftTel.slipAngle.toFixed(3)),
  }));
  await page.screenshot({ path: path.join(outDir, '12_drift_smoke_skidmarks.png') });
  await page.keyboard.up('Space');
  await page.keyboard.up('KeyD');
  await page.keyboard.up('KeyW');

  if (await page.locator('.aa-settings').getAttribute('aria-expanded') !== 'false' || driftTel.driftIntensity < .1)
    throw Error('Handbrake failed after garage close');
  await deep?.audit(page, outDir, waitFrames);
  await context.close();

  // 10. Mobile Portrait (390x844, touch enabled)
  const mobilePortrait = await browser.newContext({
    viewport: { width: 390, height: 844 },
    hasTouch: true,
    isMobile: true,
    deviceScaleFactor: 2,
  });
  const mpPage = await mobilePortrait.newPage();
  monitor(mpPage);
  await mpPage.goto(URL, { waitUntil: 'domcontentloaded' });
  await mpPage.waitForFunction(() => Boolean(window.__AUTOBAHN__), null, { timeout: 30000 });
  await mpPage.evaluate(() => {
    window.__AUTOBAHN__.setQuality('medium');
    window.__AUTOBAHN__.setTimeOfDay('sunset');
    window.__AUTOBAHN__.setCamera('chase');
    window.__AUTOBAHN__.teleportToS(2760, 140, 2.15);
  });
  await mpPage.locator('.aa-loader').waitFor({ state: 'detached' });
  await waitFrames(mpPage, 6);
  console.log('10 MOBILE PORTRAIT');
  await mpPage.screenshot({ path: path.join(outDir, '10_mobile_portrait.png') });

  await mpPage.evaluate(() => window.__AUTOBAHN__.setCamera('cockpit'));
  await waitFrames(mpPage, 10);
  await mpPage.screenshot({ path: path.join(outDir, '13_portrait_cockpit.png') });

  await deep?.touchDrive(mpPage, waitFrames, 'left');

  // 11. Mobile Landscape Cockpit (844x390, first-person view!)
  await mpPage.setViewportSize({ width: 844, height: 390 });
  await mpPage.evaluate(() => {
    window.__AUTOBAHN__.setTimeOfDay('day');
    window.__AUTOBAHN__.setCamera('cockpit');
    window.__AUTOBAHN__.teleportToS(540, 160, 1.875);
  });
  await waitFrames(mpPage, 6);
  console.log('11 MOBILE LANDSCAPE COCKPIT');
  await mpPage.screenshot({ path: path.join(outDir, '11_mobile_landscape_cockpit.png') });
  await deep?.touchDrive(mpPage, waitFrames, 'right');
  await mobilePortrait.close();

  console.log('CONSOLE ERRORS:', consoleErrors.length, consoleErrors);
  console.log('PAGE ERRORS:', pageErrors.length, pageErrors);
  console.log('FAILED REQUESTS:', failedRequests.length, failedRequests);

  if (consoleErrors.length || pageErrors.length || failedRequests.length) {
    process.exitCode = 1;
  }
} finally {
  try { await browser?.close(); } finally { await server.close(); }
}
