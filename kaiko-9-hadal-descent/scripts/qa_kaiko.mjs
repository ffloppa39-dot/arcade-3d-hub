import assert from 'node:assert/strict';
import { chromium } from 'playwright';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const cycle = process.argv[2] || 'cycle1';
assert.match(cycle, /^[a-zA-Z0-9_-]+$/);
const outDir = path.resolve('qa_screenshots', cycle);
fs.mkdirSync(outDir, { recursive: true });

const PORT = 4180;
const URL = `http://127.0.0.1:${PORT}/`;

function startPreview() {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, ['node_modules/vite/bin/vite.js', 'preview', '--host', '127.0.0.1', '--port', String(PORT), '--strictPort'], {
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let ready = false;
    const onData = (buf) => {
      const s = buf.toString();
      if (!ready && s.includes('Local:')) {
        ready = true;
        resolve(child);
      }
    };
    child.stdout.on('data', onData);
    child.stderr.on('data', onData);
    child.on('exit', (code) => {
      if (!ready) reject(new Error(`vite preview exited early with code ${code}`));
    });
    setTimeout(() => {
      if (!ready) {
        child.kill();
        reject(new Error('Vite preview startup timed out'));
      }
    }, 10000).unref();
  });
}

async function waitFrames(page, n = 6) {
  await page.evaluate(async (count) => {
    for (let i = 0; i < count; i++) {
      await new Promise((r) => requestAnimationFrame(r));
    }
  }, n);
}

// Exercise the largest warning and progress ring together, including on touch layouts.
async function checkHud(page) {
  const result = await page.evaluate(() => {
    const alert = document.querySelector('.ka-alert');
    const scan = document.querySelector('.ka-scan');
    const warning = document.querySelector('[data-id=warningText]');
    const original = [alert.hidden, scan.hidden, warning.textContent];
    alert.hidden = scan.hidden = false;
    warning.textContent = 'Leviathan proximity';
    const boxes = [...document.querySelectorAll(
      '.ka-metrics > div,.ka-tools,.ka-route,.ka-vitals,.ka-scope,.ka-alert,.ka-scan,.ka-stick,.ka-actions,.ka-heave,.ka-hint'
    )].map(el => ({name:el.className || el.innerText, r:el.getBoundingClientRect(), opacity:getComputedStyle(el).opacity}))
      .filter(b => b.r.width && b.r.height && Number(b.opacity));
    const issues = [];
    for (const [i,{name,r}] of boxes.entries()) {
      if (r.left < 0 || r.top < 0 || r.right > innerWidth || r.bottom > innerHeight) issues.push(name + ' clipped');
      for (const b of boxes.slice(i+1)) {
        if (r.left < b.r.right && r.right > b.r.left && r.top < b.r.bottom && r.bottom > b.r.top)
          issues.push([name, b.name, r.toJSON(), b.r.toJSON()]);
      }
    }
    [alert.hidden, scan.hidden, warning.textContent] = original;
    return {size:[innerWidth,innerHeight], camera:__KAIKO__.getCamera(), issues};
  });
  console.log('HUD', JSON.stringify(result));
  assert.deepEqual(result.issues, []);
}

const server = await startPreview();
const consoleErrors = [];
const warnings = [];
const pageErrors = [];
const failedRequests = [];

let browser;
try {
  browser = await chromium.launch({
    headless: true,
    env: { ...process.env, TMPDIR: outDir },
    executablePath: '/Users/bo/Library/Caches/ms-playwright/chromium-1223/chrome-mac-x64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing',
    args: [
      '--use-gl=angle',
      '--use-angle=metal',
      '--ignore-gpu-blocklist',
      '--enable-webgl',
    ],
  });

  function monitor(page) {
    page.on('pageerror', err => pageErrors.push(String(err)));
    page.on('requestfailed', req => failedRequests.push(`${req.url()} (${req.failure()?.errorText})`));
    page.on('console', msg => {
      if (msg.type() === 'error') consoleErrors.push(msg.text());
      if (msg.type() === 'warning') warnings.push(msg.text());
    });
    page.on('response', r => {
      if (r.status() >= 400) failedRequests.push(r.url() + ' HTTP ' + r.status());
    });
  }
  const context = await browser.newContext({ viewport: { width: 1280, height: 720 }, deviceScaleFactor: 1 });
  const page = await context.newPage();

  monitor(page);
  if (cycle === 'deep') {
    const { verify } = await import('./qa_deep.mjs');
    await verify(page, URL, waitFrames, outDir);
  } else {
    await screenshots(page, context, browser, monitor);
  }
  console.log('WARNINGS:', warnings.length, warnings);
  console.log('CONSOLE ERRORS:', consoleErrors.length, consoleErrors);
  console.log('PAGE ERRORS:', pageErrors.length, pageErrors);
  console.log('FAILED REQUESTS:', failedRequests.length, failedRequests);
  if (warnings.length || consoleErrors.length || pageErrors.length || failedRequests.length) process.exitCode = 1;
} finally {
  try {
    await browser?.close();
  } finally {
    server.kill('SIGTERM');
  }
}

async function screenshots(page, context, browser, monitor) {
  await page.goto(URL, { waitUntil: 'domcontentloaded' });
  await page.waitForFunction(() => Boolean(window.__KAIKO__), { timeout: 30000 });
  await waitFrames(page, 8);

  const stats = await page.evaluate(() => window.__KAIKO__.getStats());
  console.log('INIT STATS:', JSON.stringify(stats));

  // 1. Cockpit 1st-Person View in Twilight Ridge with Active 3D Sonar Wave!
  await page.evaluate(() => {
    window.__KAIKO__.setQuality('high');
    window.__KAIKO__.setCamera('cockpit');
    window.__KAIKO__.teleportTo(4, -24, 34, 0.25);
    window.__KAIKO__.triggerSonar();
  });
  await waitFrames(page, 22);
  await checkHud(page);
  console.log('01 COCKPIT + SONAR');
  await page.screenshot({ path: path.join(outDir, '01_cockpit_sonar_twilight.png') });

  // 2. Chase View in Twilight Ridge (jellyfish + fish shoals + volumetric floodlights)
  await page.evaluate(() => {
    window.__KAIKO__.setCamera('chase');
    window.__KAIKO__.teleportTo(8, -32, 52, 0.2);
  });
  await page.keyboard.down('KeyW');
  await waitFrames(page, 14);
  await page.keyboard.up('KeyW');
  await checkHud(page);
  console.log('02 CHASE TWILIGHT');
  await page.screenshot({ path: path.join(outDir, '02_chase_twilight_fauna.png') });

  // 3. Scanning Black Box Core #1 with 3D Scan Beam!
  await page.evaluate(() => {
    window.__KAIKO__.setCamera('chase');
    window.__KAIKO__.teleportTo(14, -49, 77, 0.72);
  });
  await waitFrames(page, 24);
  const scanTel = await page.evaluate(() => window.__KAIKO__.getTelemetry());
  console.log('03 SCAN CORE #1:', JSON.stringify({
    scanningCoreId: scanTel.scanningCoreId,
    scanProgress: Number(scanTel.scanProgress.toFixed(2)),
    coresRecovered: scanTel.coresRecovered,
  }));
  await page.screenshot({ path: path.join(outDir, '03_scanning_blackbox.png') });

  // 4. Midnight Wreckage — Nereus-4 Sunken Ship + 3D Sonar Pulse!
  await page.evaluate(() => {
    window.__KAIKO__.setQuality('ultra');
    window.__KAIKO__.setCamera('chase');
    window.__KAIKO__.teleportTo(-7, -120, 137, 0.60);
    window.__KAIKO__.triggerSonar();
  });
  await waitFrames(page, 22);
  console.log('04 WRECK NEREUS-4 ULTRA');
  await page.screenshot({ path: path.join(outDir, '04_wreck_nereus4_sonar.png') });

  // 5. Hadal Rift — Black Smoker Hydrothermal Vents + Grounded Core #4 (Cockpit 1st-person with LIVE 3D displays!)
  await page.evaluate(() => {
    window.__KAIKO__.setQuality('high');
    window.__KAIKO__.setUpgrades({ hullLevel: 2 });
    window.__KAIKO__.setCamera('cockpit');
    window.__KAIKO__.teleportTo(-12, -266, -70, 1.98);
    window.__KAIKO__.triggerSonar();
  });
  await waitFrames(page, 20);
  console.log('05 HADAL VENTS COCKPIT');
  await page.screenshot({ path: path.join(outDir, '05_hadal_vents_cockpit.png') });

  // 6. Leviathan Predator Encounter!
  const levPos = await page.evaluate(() => window.__KAIKO__.getLeviathanPos());
  console.log('LEVIATHAN POS:', JSON.stringify(levPos));
  await page.evaluate((lp) => {
    window.__KAIKO__.setCamera('chase');
    window.__KAIKO__.teleportTo(lp.x, lp.y + 3, lp.z + 24, Math.PI);
  }, levPos);
  await waitFrames(page, 12);
  console.log('06 LEVIATHAN ENCOUNTER');
  await page.screenshot({ path: path.join(outDir, '06_leviathan_encounter.png') });

  // 7. Orbit Inspection + Systems Drawer + Hull Paint Recolor (Deep Rescue Orange)
  await page.evaluate(() => {
    window.__KAIKO__.setQuality('ultra');
    window.__KAIKO__.setCamera('orbit');
    window.__KAIKO__.teleportTo(0, -26, 20, 0);
    window.__KAIKO__.setUpgrades({
      hullColor: '#d94e1f',
      spotlightTint: '#8cecff',
      thrusterLevel: 2,
      sonarLevel: 2,
    });
    window.__KAIKO__.openDrawer(true);
  });
  await waitFrames(page, 10);
  const depth = await page.evaluate(() => Math.round(__KAIKO__.getTelemetry().depthMeters));
  assert.equal(await page.textContent('[data-id=depth]'), depth.toLocaleString('en-US'));
  console.log('07 ORBIT + SYSTEMS DRAWER');
  await page.screenshot({ path: path.join(outDir, '07_orbit_systems_drawer.png') });
  await page.evaluate(() => window.__KAIKO__.openDrawer(false));

  // 8. Low Graphics Preset (with thruster bubbles visible while thrusting)
  await page.evaluate(() => {
    window.__KAIKO__.setQuality('low');
    window.__KAIKO__.setCamera('chase');
    window.__KAIKO__.teleportTo(4, -30, 42, 0.2);
  });
  await page.keyboard.down('KeyW');
  await waitFrames(page, 24);
  await page.keyboard.up('KeyW');
  console.log('08 LOW PRESET');
  await page.screenshot({ path: path.join(outDir, '08_low_preset.png') });

  await context.close();
  // 9. Mobile Portrait (390x844, Chase and Cockpit)
  const mobileCtx = await browser.newContext({
    viewport: { width: 390, height: 844 },
    hasTouch: true,
    isMobile: true,
    deviceScaleFactor: 2,
  });
  const mPage = await mobileCtx.newPage();
  monitor(mPage);
  await mPage.goto(URL, { waitUntil: 'domcontentloaded' });
  await mPage.waitForFunction(() => Boolean(window.__KAIKO__), { timeout: 30000 });
  await mPage.evaluate(() => {
    window.__KAIKO__.setQuality('medium');
    window.__KAIKO__.setCamera('chase');
    window.__KAIKO__.teleportTo(4, -26, 38, 0.2);
    window.__KAIKO__.triggerSonar();
  });
  await waitFrames(mPage, 16);
  console.log('09 MOBILE PORTRAIT');
  await mPage.screenshot({ path: path.join(outDir, '09_mobile_portrait.png') });

  await checkHud(mPage);
  await mPage.evaluate(() => __KAIKO__.setCamera('cockpit'));
  await waitFrames(mPage, 12);
  await checkHud(mPage);
  await mPage.screenshot({ path: path.join(outDir, '09b_mobile_portrait_cockpit.png') });
  // 10. Mobile Landscape (844x390, Cockpit 1st-person!)
  await mPage.setViewportSize({ width: 844, height: 390 });
  await mPage.evaluate(() => {
    window.__KAIKO__.setCamera('cockpit');
    window.__KAIKO__.teleportTo(4, -24, 34, 0.2);
  });
  await waitFrames(mPage, 10);
  console.log('10 MOBILE LANDSCAPE COCKPIT');
  await mPage.screenshot({ path: path.join(outDir, '10_mobile_landscape_cockpit.png') });
  await checkHud(mPage);
  await mPage.evaluate(() => __KAIKO__.setCamera('chase'));
  await waitFrames(mPage, 12);
  await checkHud(mPage);
  await mPage.screenshot({ path: path.join(outDir, '11_mobile_landscape_chase.png') });
  await mPage.tap('[data-control=toggleSilent]');
  await mPage.waitForFunction(() => __KAIKO__.getTelemetry().silentRunning);
  await mPage.tap('[data-control=toggleLights]');
  await mPage.waitForFunction(() => !__KAIKO__.getTelemetry().lightsOn);
  await mPage.tap('[data-action=camera]');
  await mPage.waitForFunction(() => __KAIKO__.getCamera() === 'close');
  await mPage.tap('[data-action=systems]');
  await mPage.tap('[data-action=close]');
  await mPage.waitForSelector('.ka-drawer', {state:'hidden'});
  await mPage.waitForFunction(() => __KAIKO__.getTelemetry().sonarCooldown === 0);
  await mPage.tap('[data-control=sonarPing]');
  await mPage.waitForFunction(() => __KAIKO__.getTelemetry().sonarPulse.active);
  console.log('TOUCH OK');
  await mobileCtx.close();
}
