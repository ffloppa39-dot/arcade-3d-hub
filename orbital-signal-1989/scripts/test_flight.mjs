// Node 22: node --experimental-strip-types scripts/test_flight.mjs
import assert from 'node:assert/strict';
import { Vector3 } from 'three';
import { ZeroGPhysics, neutralInput } from '../src/physics/ZeroGPhysics.ts';

const fly = (ship, seconds, command = {}, fps = 60) => {
  const input = { ...neutralInput(), ...command };
  for (let i = 0; i < Math.round(seconds * fps); i++) ship.step(input, 1 / fps);
};

for (const fps of [15, 30, 60, 120]) {
  const ship = new ZeroGPhysics();
  const captured = [];
  ship.onEvent = ev => { if (ev.type === 'capture') captured.push(ev.id); };
  ship.tracking = true;
  const input = neutralInput();
  for (let i = 0; i < 110 * fps && !ship.finished; i++) {
    const alignment = ship.localBearing.z / Math.max(.001, ship.localBearing.length());
    input.lock = ship.range < (ship.selected ? 18 : 22);
    input.thrust = !input.lock && alignment > .972 ? 1 : 0;
    ship.step(input, 1 / fps);
  }
  assert.equal(ship.phase, 'complete');
  assert.equal(new Set(captured).size, 6);
  assert.ok(ship.position.length() < 2.5 && ship.velocity.length() < .01);
  console.log(fps + ' Hz', captured.join(' > '), 'docked', ship.elapsed.toFixed(2), 's, hull', ship.hull);
  ship.freeFlight();
  assert.equal(ship.phase, 'free');
  ship.reset();
  assert.equal(ship.count, 0);
  assert.equal(ship.hull, 100);
}

const ship = new ZeroGPhysics();
ship.sas = false;
fly(ship, .5, { thrust: 1 });
const velocity = ship.velocity.clone();
fly(ship, 1);
assert.ok(ship.velocity.distanceTo(velocity) < 1e-8);
ship.sas = true;
fly(ship, 1);
assert.ok(ship.velocity.length() < velocity.length() * .2);
ship.teleport(new Vector3(0, 80, 280), velocity); // isolated braking outside any magnetic field
fly(ship, 1, { lock: true });
assert.ok(ship.velocity.length() < velocity.length() * .006);
ship.reset();
ship.teleport(ship.target.clone().add(new Vector3(0, 0, 9)));
fly(ship, 2.3, { lock: true });
assert.equal(ship.count, 0);
assert.ok(ship.lock > .9);
fly(ship, .1);
assert.equal(ship.lock, 0);
fly(ship, 2.5, { lock: true });
assert.equal(ship.count, 1);
ship.reset();
for (const [p, v] of [
  [new Vector3(19.73, 0, 5), new Vector3(0, 0, -18)],
  [ship.ice[0].position.clone().add(new Vector3(0, 0, 5)), new Vector3(0, 0, -18)],
  [ship.wings[0].position.clone().add(new Vector3(0, 0, 4)), new Vector3(0, 0, -18)],
]) {
  const hull = ship.hull;
  ship.teleport(p, v);
  fly(ship, .45);
  assert.ok(ship.hull < hull, 'expected impact near ' + p.toArray());
  assert.ok(ship.position.distanceTo(p) > .02 && Number.isFinite(ship.velocity.length()));
}
for (let i = 0; i < 10 && !ship.finished; i++) {
  ship.teleport(new Vector3(19.73, 0, 5), new Vector3(0, 0, -40));
  fly(ship, .3);
}
assert.equal(ship.phase, 'failed');
console.log('SAS, inertia, braking, timed hold/release, station, wing, ice and hull loss passed');
