import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

export async function audit(page, out, waitFrames) {
  const frames = n => waitFrames(page, n);
  const snap = name => page.screenshot({ path: path.join(out, name + '.png') });
  const key = page.keyboard;
  const state = () => page.evaluate(() => window.__AUTOBAHN__.getTelemetry());
  const move = (s, speed, d = 1.875) => page.evaluate(args => window.__AUTOBAHN__.teleportToS(...args), [s, speed, d]);
  await page.locator('.aa-settings').click();
  const files = fs.readdirSync('dist/assets/audio').filter(f => f.endsWith('.mp3'));
  assert.equal(files.length, 16);
  const decoded = await page.evaluate(async files => {
    const ctx = new AudioContext();
    try {
      await ctx.resume();
      return await Promise.all(files.map(async f => {
        const response = await fetch('./assets/audio/' + f);
        if (response.status !== 200) throw Error(f);
        return (await ctx.decodeAudioData(await response.arrayBuffer())).duration;
      }));
    } finally { await ctx.close(); }
  }, files);
  assert(decoded.every(d => d > 0));
  console.log('MP3 HTTP 200 + decode:', decoded.length);
  const expected = { engineStage: 3 };
  for (const field of ['bodyColor', 'rimColor', 'caliperColor']) {
    const swatch = page.locator('[data-paint="' + field + '"][aria-pressed="false"]').last();
    expected[field] = await swatch.getAttribute('data-color');
    await swatch.click();
  }
  const engine = page.getByLabel('Engine', { exact: true });
  await engine.selectOption('0');
  await engine.selectOption({ label: 'Apex 900' });
  await page.locator('.aa-close').click();
  await key.press('Space');
  assert.equal(await page.locator('.aa-settings').getAttribute('aria-expanded'), 'false');
  await page.reload();
  await page.waitForFunction(() => !!window.__AUTOBAHN__);
  const saved = await page.evaluate(() => JSON.parse(localStorage.getItem('autobahn-apex:garage:v1')).tuning);
  for (const [k, v] of Object.entries(expected)) {
    assert.equal(saved[k], v);
    if (k !== 'engineStage') assert.equal(await page.locator('[data-paint="' + k + '"][aria-pressed="true"]').getAttribute('data-color'), v);
  }
  assert.equal(await engine.inputValue(), '3');
  console.log('Garage restored:', saved);
  await move(520, 0);
  for (const q of ['low', 'medium', 'high', 'ultra']) {
    await page.evaluate(q => window.__AUTOBAHN__.setQuality(q), q);
    for (const tod of ['sunset', 'overcast', 'night', 'day']) {
      await page.evaluate(t => window.__AUTOBAHN__.setTimeOfDay(t), tod);
      await frames(8);
      const result = await page.evaluate(async () => {
        const raf = () => new Promise(r => requestAnimationFrame(r));
        const start = await raf();
        let now = start, n = 0;
        do { now = await raf(); n++; } while (now - start < 1500);
        const c = document.querySelector('#game-canvas');
        return [window.__AUTOBAHN__.getQuality(), window.__AUTOBAHN__.getTimeOfDay(),
          +(1000*n/(now-start)).toFixed(1), c.width, c.height, c.getContext('webgl2').getError()];
      });
      console.log('Benchmark', ...result);
      assert.deepEqual(result.slice(0,2), [q,tod]);
      assert.equal(result.at(-1), 0);
      if (tod === 'day') await snap('preset_' + q);
    }
  }
  await page.evaluate(() => {
    window.__AUTOBAHN__.setQuality('medium');
    window.__AUTOBAHN__.setCamera('cockpit');
  });
  for (const code of ['KeyA','KeyD']) {
    await move(540, 125);
    await frames(10);
    await key.down(code);
    await frames(12);
    const t = await state();
    console.log(code, t.steerAngle, t.roadD);
    assert(t.steerAngle * (code === 'KeyA' ? 1 : -1) > .05);
    await snap('turn_' + code);
    await key.up(code);
  }
  await page.evaluate(() => window.__AUTOBAHN__.setCamera('chase'));
  await move(800, 0);
  await key.down('KeyW');
  const auto = await page.evaluate(async () => {
    const start = performance.now();
    const seen = new Set();
    do {
      seen.add(window.__AUTOBAHN__.getTelemetry().gear);
      await new Promise(r => requestAnimationFrame(r));
    } while (performance.now() - start < 4200);
    return [...seen];
  });
  const t = await state();
  console.log('Launch', t.speedKmh, auto);
  assert(t.speedKmh > 45 && t.gear >= 2);
  const gears = [];
  for (let i=0; i<8; i++) {
    const {gear} = await state();
    gears.push(gear);
    if (gear === 8) break;
    await key.press('KeyE');
    await frames(10);
  }
  console.log('Manual shifts', gears);
  assert.deepEqual([...new Set([...auto, ...gears])], [1,2,3,4,5,6,7,8]);
  await key.up('KeyW');
  await move(1200, 165);
  const visuals = () => page.evaluate(() => window.__AUTOBAHN__.getStats());
  const beforeBrake = await visuals();
  await key.down('KeyS');
  await frames(15);
  const brake = await state();
  console.log('Brake', brake.speedKmh, brake.isBraking, brake.activeSpoilerLift);
  assert(brake.isBraking && brake.activeSpoilerLift > .65 && brake.speedKmh < 160);
  const underBrake = await visuals();
  console.log('Brake lights / spoiler radians', underBrake.brakeIntensity, underBrake.spoilerAngle);
  assert(underBrake.brakeIntensity > beforeBrake.brakeIntensity && underBrake.spoilerAngle > beforeBrake.spoilerAngle + .2);
  await snap('braking');
  await key.up('KeyS');
  await move(900, 125, 6);
  await key.down('KeyW');
  await key.down('KeyD');
  await page.waitForFunction(() => window.__AUTOBAHN__.getTelemetry().collisionImpulse > 0, null, {timeout: 5000});
  await key.up('KeyD');
  const hit = await state();
  await frames(45);
  const recovered = await state();
  console.log('Rail hit/recovery', hit.roadD, recovered.roadD, recovered.roadS-hit.roadS);
  assert(hit.roadD > 7 && recovered.roadS > hit.roadS + 8);
  await key.up('KeyW');
  // Recycle traffic well before the taper so outer-lane drivers have room to merge.
  await move(7200, 150);
  await frames(3);
  await move(1040, 180);
  await frames(3);
  const fleet = () => page.evaluate(() => window.__AUTOBAHN__.getTraffic().filter(c => c.direction > 0));
  const outer = (await fleet()).filter(c => c.d > 5 && c.s < 1900).sort((a,b) => b.s-a.s);
  assert(outer.length, 'No outer-lane traffic on approach');
  const lead = outer[0];
  await move(lead.s - 38, 105);
  console.log('Outer lane', lead);
  await page.waitForFunction(id => {
    const c = window.__AUTOBAHN__.getTraffic().find(c => c.id === id);
    return c && c.d < 4.8;
  }, lead.id, {timeout: 15000});
  await snap('traffic_lane_change');
  await page.waitForFunction(id => {
    const c = window.__AUTOBAHN__.getTraffic().find(c => c.id === id);
    return c && c.d < 2.2;
  }, lead.id, {timeout: 10000});
  const merged = (await fleet()).find(c => c.id === lead.id);
  console.log('Merged', merged);
  assert(merged.s > lead.s && merged.s < 2200);

  await move(2070, 110);
  await key.down('KeyW');
  const traffic = () => page.evaluate(() => window.__AUTOBAHN__.getTraffic().filter(c => c.direction > 0 && c.s > 1810 && c.s < 2550));
  console.log('Cars near taper', (await traffic()).length);
  await page.waitForFunction(() => window.__AUTOBAHN__.getTelemetry().roadS > 2210);
  await snap('merge');
  await page.waitForFunction(() => window.__AUTOBAHN__.getTelemetry().roadS > 2370);
  const after = (await traffic()).filter(c => c.s > 2200);
  assert(after.length && after.every(c => c.d < 2.4));
  console.log('Past taper', (await state()).roadS, 'merged traffic', after.length);
  await key.up('KeyW');
}

export async function touchDrive(page, waitFrames, direction) {
  const session = await page.context().newCDPSession(page);
  try {
    const touchPoints = await page.evaluate(direction => ['gas', direction].map((name, id) => {
      const r = document.querySelector('[data-pad="' + name + '"]').getBoundingClientRect();
      return { id, x: r.x + r.width / 2, y: r.y + r.height / 2 };
    }), direction);
    await session.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints });
    await waitFrames(page, 8);
    const t = await page.evaluate(() => window.__AUTOBAHN__.getTelemetry());
    assert(t.throttle > .3 && t.steerAngle * (direction === 'left' ? 1 : -1) > .03);
    await session.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    await waitFrames(page, 12);
    assert.equal(await page.locator('[data-pad].is-pressed').count(), 0);
    console.log('Multitouch gas +', direction, t.throttle, t.steerAngle);
  } finally { await session.detach(); }
}
