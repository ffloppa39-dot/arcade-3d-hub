import assert from 'node:assert/strict';
import fs from 'node:fs';

export async function verify(page, url, frames, out) {
  const audio = new Map();
  page.on('response', r => {
    if (r.url().endsWith('.mp3')) audio.set(r.url().split('/').pop(), r.status());
  });
  await page.addInitScript(() => {
    window.decoded = [];
    const decode = AudioContext.prototype.decodeAudioData;
    AudioContext.prototype.decodeAudioData = async function (...args) {
      window.audioCtx = this;
      const result = await decode.apply(this, args);
      window.decoded.push(result.duration);
      return result;
    };
    window.lcd = {};
    const draw = CanvasRenderingContext2D.prototype.fillText;
    CanvasRenderingContext2D.prototype.fillText = function (text, x, y, ...rest) {
      if (this.canvas.width === 1024 && this.canvas.height === 384) {
        if (y === 207) lcd.depth = text;
        if (text.endsWith(' MPa')) lcd.pressure = text;
        if (y === 34 && text.endsWith(' M')) lcd.range = text;
      }
      return draw.call(this, text, x, y, ...rest);
    };
  });
  const sample = () => page.evaluate(() => ({
    ...__KAIKO__.getTelemetry(), ...__KAIKO__.getStats(), lcd,
  }));
  const key = async code => { await page.keyboard.press(code); await frames(page, 2); };
  const click = action => page.click('[data-action="' + action + '"]');
  const choose = (field, value) => page.click('[data-field="' + field + '"][data-value="' + value + '"]');
  const ready = () => page.waitForFunction(() => !!window.__KAIKO__);
  const reset = () => page.evaluate(() => __KAIKO__.teleportTo(4, -24, 34, 0));
  await page.goto(url);
  await ready();
  const gpu = await page.evaluate(() => {
    const gl = document.querySelector('#game-canvas').getContext('webgl2');
    return gl.getParameter(gl.getExtension('WEBGL_debug_renderer_info').UNMASKED_RENDERER_WEBGL);
  });
  console.log('GPU', gpu);
  assert.match(gpu, /Metal/i);
  await page.click('#game-canvas');
  await page.waitForFunction(() => decoded.length === 11 && audioCtx.state === 'running');
  assert.deepEqual([...audio.keys()].sort(), fs.readdirSync('public/assets/audio').filter(f => f.endsWith('.mp3')).sort());
  assert([...audio.values()].every(n => n === 200));
  assert(await page.evaluate(() => decoded.every(n => n > 0)));
  console.log('Audio OK', audio.size);
  for (const mode of ['close','orbit','cockpit','chase','close','orbit','cockpit']) {
    await key('KeyC');
    assert.equal((await sample()).cameraMode, mode);
  }
  await page.evaluate(() => __KAIKO__.setQuality('low'));
  for (const [code, check] of Object.entries({
    KeyW: t => t.velocity.z > 0 && t.joystickY < 0,
    KeyS: t => t.velocity.z < 0 && t.joystickY > 0,
    KeyA: t => t.headingDeg > 180 && t.rollRad < 0,
    KeyD: t => t.headingDeg > 0 && t.headingDeg < 180 && t.rollRad > 0,
    KeyQ: t => t.velocity.y < 0, KeyE: t => t.velocity.y > 0,
    KeyZ: t => t.velocity.x > 0, KeyX: t => t.velocity.x < 0,
    ArrowUp: t => t.pitchRad > 0, ArrowDown: t => t.pitchRad < 0,
  })) {
    await reset();
    await page.keyboard.down(code);
    await frames(page, 9);
    const t = await sample();
    await page.keyboard.up(code);
    assert(check(t), code + JSON.stringify(t));
    if (/^Key[WASD]$/.test(code)) assert(t.hasJoystick && t.joystickTilt > .01);
  }
  await reset();
  await page.keyboard.down('KeyW');
  await frames(page, 12);
  const loud = await sample();
  await key('KeyF');
  await frames(page, 18);
  const quiet = await sample();
  assert(quiet.silentRunning && quiet.noiseLevel < loud.noiseLevel && quiet.lampIntensity < loud.lampIntensity);
  await page.keyboard.up('KeyW');
  await key('KeyF');
  assert(!(await sample()).silentRunning);
  await key('KeyL');
  assert(!(await sample()).lightsOn);
  await key('KeyL');
  assert((await sample()).lightsOn);
  console.log('Piloting OK', loud.lcd, loud.noiseLevel, quiet.noiseLevel, loud.lampIntensity, quiet.lampIntensity);
  await key('Space');
  const ping = await sample();
  await key('Space');
  await frames(page, 6);
  const next = await sample();
  assert(ping.sonarPulse.active && next.sonarPulse.radius > ping.sonarPulse.radius && next.sonarCooldown < ping.sonarCooldown);
  await page.evaluate(() => __KAIKO__.setUpgrades({ sonarLevel: 0 }));
  assert.equal((await sample()).sonarPulse.maxRadius, 240);
  await page.waitForFunction(() => !__KAIKO__.getTelemetry().sonarCooldown);
  await frames(page, 6);
  const end = await sample();
  console.log('Sonar at rest', end.sonarPulse, end.lcd);
  assert(!end.sonarPulse.active);
  const core = () => page.evaluate(() => __KAIKO__.teleportTo(14, -49, 77, .72));
  await core();
  await frames(page, 6);
  const scan = await sample();
  assert(scan.nearestObjectiveDist < 14 && scan.scanBeamVisible && scan.scanProgress > 0 && scan.coresRecovered === 0);
  await reset();
  await frames(page, 3);
  assert.equal((await sample()).scanProgress, 0);
  await core();
  await page.waitForFunction(() => __KAIKO__.getTelemetry().coresRecovered === 1);
  await page.waitForTimeout(450);
  await page.screenshot({path: out + '/core-recovered.png'});
  const done = await sample();
  console.log('Recovered', done.nearestObjectiveLabel, done.depthMeters, done.lcd);
  assert(!done.scanBeamVisible && !done.scanningCoreId && done.coresRecovered === 1);
  assert.equal(done.nearestObjectiveLabel.toUpperCase(), 'NEREUS-4 BRIDGE');
  assert(await page.isHidden('.ka-scan'));
  assert.equal(done.lcd.pressure, (done.depthMeters * .0101).toFixed(1) + ' MPa');
  assert.equal(Number(done.lcd.depth.replace(/\D/g,'')), Math.round(done.depthMeters));
  await click('systems');
  await reset();
  await page.waitForFunction(() => document.querySelector('[data-id=depth]').textContent === '2,400');
  await page.click('[data-field=filmGrain]');
  const upgrades = { thrusterLevel: 2, hullLevel: 2, sonarLevel: 2, hullColor: '#d94e1f', spotlightTint: '#8cecff' };
  await choose('hullLevel', 0);
  for (const [field, value] of Object.entries(upgrades)) await choose(field, value);
  await click('close');
  await key('Space');
  assert((await sample()).sonarPulse.active);
  assert.equal(await page.locator('.ka-drawer[open]').count(), 0);
  await page.waitForSelector('.ka-drawer', {state:'hidden'});
  await page.waitForFunction(() => !__KAIKO__.getTelemetry().sonarPulse.active);
  const fps = {};
  for (const q of ['low','medium','high','ultra']) {
    await click('systems');
    await choose('quality', q);
    await click('close');
    assert.equal((await sample()).quality, q);
    await reset();
    await frames(page, 14);
    fps[q] = await page.evaluate(async () => {
      const frame = () => new Promise(requestAnimationFrame);
      const start = await frame();
      let n = 0, now;
      do { now = await frame(); n++; } while (now - start < 4000);
      return +(1000 * n / (now - start)).toFixed(1);
    });
    console.log(q, fps[q]);
  }
  await page.screenshot({path: out + '/cockpit-upgraded.png'});
  await page.reload();
  await ready();
  const saved = await page.evaluate(() => JSON.parse(localStorage['kaiko-9:config:v1']));
  assert.deepEqual(saved.upgrades, upgrades);
  assert.deepEqual(saved.graphics, {autoQuality:false, quality:'ultra', filmGrain:false});
  assert.equal((await sample()).quality, 'ultra');
  await click('systems');
  await page.keyboard.press('Escape');
  await key('Space');
  assert((await sample()).sonarPulse.active);
  assert.equal(await page.locator('.ka-drawer[open]').count(), 0);
  await page.waitForSelector('.ka-drawer', {state:'hidden'});
  fs.writeFileSync(out + '/benchmark.json', JSON.stringify({gpu, fps}, null, 2));
  await page.evaluate(() => __KAIKO__.setQuality('low'));
  for (const [i, coords] of [[22,-45,85],[-34,-121,155],[46,-179,42],[-28,-261,-75],[12,-331,-165]].entries()) {
    await page.evaluate(p => __KAIKO__.teleportTo(...p), coords);
    await frames(page, 4);
    const entry = await sample();
    console.log('Core', i + 1, entry.nearestObjectiveDist, entry.hullIntegrity);
    assert.equal(entry.scanningCoreId, i + 1);
    await page.waitForFunction(n => __KAIKO__.getTelemetry().coresRecovered === n, i + 1);
  }
  assert.equal((await sample()).missionStage, 'extracting');
  await page.evaluate(() => __KAIKO__.teleportTo(0,-14,0));
  await page.waitForSelector('[data-action=finish]');
  await frames(page, 12);
  assert.equal(await page.textContent('[data-id=cores]'), '5 / 5');
  assert.equal(await page.textContent('[data-id=depth]'), '2,150');
  await page.screenshot({path: out + '/mission-complete.png'});
  await click('finish');
  await reset();
  await frames(page, 12);
  console.log('Free dive', (await sample()).missionStage, await page.textContent('[data-id=label]'));
  assert.equal(await page.textContent('[data-id=label]'), 'Free dive');
  assert.equal((await sample()).missionStage, 'exploring');
  assert(await page.isHidden('[data-id=arrow]'));
  await page.screenshot({path: out + '/free-dive.png'});
  await key('KeyR');
  await frames(page, 8);
  assert.equal((await sample()).coresRecovered, 0);
  assert.equal(await page.textContent('[data-id=label]'), 'Relay Pod');
  assert.equal(end.sonarPulse.maxRadius, 180);
  assert.equal(end.lcd.range, '180 M');

  // Verify the opposite outcome with the weakest pressure hull at hadal depth.
  await page.evaluate(() => {
    __KAIKO__.setUpgrades({ hullLevel: 0 });
    __KAIKO__.teleportTo(12, -331, -165);
  });
  await page.waitForFunction(() => __KAIKO__.getTelemetry().pressureStress > .5);
  assert((await sample()).hullIntegrity < 100);
  await page.waitForSelector('.ka-result[open]', {timeout: 60000});
  assert.equal((await sample()).missionStage, 'hull_breach');
  assert.equal(await page.textContent('[data-id=hull]'), '0%');
  await page.screenshot({path: out + '/hull-breach.png'});
  await click('finish');
  await frames(page, 8);
  const relaunched = await sample();
  assert.equal(relaunched.hullIntegrity, 100);
  assert.equal(relaunched.coresRecovered, 0);
  assert.equal(relaunched.missionStage, 'exploring');
  console.log('Pressure, hull breach and relaunch OK');
}
