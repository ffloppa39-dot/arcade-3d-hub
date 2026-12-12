import { MathUtils, Quaternion, Vector3 } from 'three';

export const CAPTURE_RADIUS = 18;
export const CAPTURE_SECONDS = 2.5;
export const ICE_COUNT = 900;
export const SOLID_ICE = 350;
export const SIGNAL_COUNT = 6;
export type Mission = 'collect' | 'return' | 'complete' | 'failed' | 'free';
export interface FlightInput {
  thrust: number;
  strafe: number;
  lift: number;
  yaw: number;
  pitch: number;
  roll: number;
  lookX: number;
  lookY: number;
  lock: boolean;
}
export const neutralInput = (): FlightInput => ({
  thrust: 0, strafe: 0, lift: 0, yaw: 0, pitch: 0, roll: 0, lookX: 0, lookY: 0, lock: false,
});

export interface Capsule {
  id: string;
  frequency: number;
  origin: Vector3;
  position: Vector3;
  velocity: Vector3;
  captured: boolean;
  capturedAt: number;
}
export interface Boulder {
  position: Vector3;
  rotation: Quaternion;
  scale: number;
  radius: number;
}
export interface Wing {
  position: Vector3;
  rotation: Quaternion;
  initial: Quaternion;
  axis: Vector3;
  spin: number;
}
export type FlightEvent =
  | { type: 'collision'; point: Vector3; strength: number; body: string }
  | { type: 'capture'; id: string }
  | { type: 'complete' | 'failed' | 'restart' };

export function randomSequence(seed: number) {
  return () => {
    seed = Math.imul(seed, 1664525) + 1013904223 | 0;
    return (seed >>> 0) / 4294967296;
  };
}

const X = new Vector3(1, 0, 0);
const Y = new Vector3(0, 1, 0);
const Z = new Vector3(0, 0, 1);
const START = new Vector3(-26, -8, 82);
const SIGNALS = [
  [-26, -7, 46], [-76, 18, 2], [-48, 41, -91],
  [54, 13, -128], [156, -26, -8], [88, -37, 186],
];
const { clamp } = MathUtils;
const drag = (rate: number, dt: number) => 1 - Math.exp(-rate * dt);
const HULL_RADIUS = 1.53;

/** SI units. All transforms use the GLB convention +Z nose, +Y roof, -X starboard. */
export class ZeroGPhysics {
  position = START.clone();
  orientation = new Quaternion().setFromAxisAngle(Y, Math.PI);
  velocity = new Vector3();
  angularVelocity = new Vector3();
  sas = true;
  tracking = false;
  hull = 100;
  elapsed = 0;
  stationAngle = 0;
  phase: Mission = 'collect';
  count = 0;
  lock = 0;
  braking = false;
  beam = false;
  docking = false;
  guide = false;
  throttle = 0;
  jets = 0;
  shake = 0;
  target = new Vector3();
  targetVelocity = new Vector3();
  selected: Capsule | null = null;
  range = 0;
  relativeSpeed = 0;
  localBearing = new Vector3();
  localVelocity = new Vector3();
  forward = new Vector3();
  pitch = 0;
  roll = 0;
  heading = 0;
  lastInput = neutralInput();
  onEvent?: (event: FlightEvent) => void;

  readonly capsules: Capsule[] = SIGNALS.map((p, i) => ({
    id: 'SIG-0' + (i + 1), frequency: [136.42, 137.08, 139.35, 141.73, 143.21, 145.88][i],
    origin: new Vector3(...p), position: new Vector3(...p), velocity: new Vector3(),
    capturedAt: -100, captured: false,
  }));
  readonly ice: Boulder[] = [];
  readonly wings: Wing[] = [];
  private damageCooldown = 0;
  private rebound = 0;
  private dockSide = 1;
  private delta = new Vector3();
  private closest = new Vector3();
  private tmp = new Vector3();
  private axis = new Vector3();
  private torque = new Vector3();
  private drive = new Vector3();
  private q = new Quaternion();
  private inv = new Quaternion();
  private spin = new Quaternion();

  constructor() {
    this.scatter();
    this.reset();
  }

  get finished() { return this.phase === 'failed' || this.phase === 'complete'; }
  get targetId() { return this.selected?.id ?? 'ZARYA-7'; }
  get inRange() { return this.range <= CAPTURE_RADIUS; }

  private scatter() {
    const random = randomSequence(19890714);
    const vector = () => new Vector3(random() - .5, random() - .5, random() - .5).normalize();
    const quat = () => new Quaternion().setFromAxisAngle(vector(), random() * Math.PI * 2);
    const safe = (p: Vector3, r: number) => {
      if (p.length() < 28 + r || p.distanceTo(START) < 15 + r) return false;
      if (Math.abs(p.x + 26) < r + 6 && Math.abs(p.y + 8) < r + 6 && p.z > 36 && p.z < 101) return false;
      return !this.capsules.some(c => p.distanceTo(c.origin) < 12 + r);
    };
    const wingAnchors = [[-52, 2, 30], [11, -19, 32], [-47, -17, 58], [12, 13, -16],
      [-75, -24, 43], [-17, 8, -70], [46, 15, 53], [-9, 24, 81]];
    while (this.wings.length < 18) {
      const i = this.wings.length;
      const p = i < wingAnchors.length ? new Vector3(...wingAnchors[i]) :
        vector().multiplyScalar(48 + random() * 155);
      if (i >= wingAnchors.length && !safe(p, 6)) continue;
      this.wings.push({ position: p, rotation: new Quaternion(), initial: quat(), axis: vector(),
        spin: (.038 + random() * .115) * (random() > .5 ? 1 : -1) });
    }
    const anchors = [[-49, -12, 68, .73], [-13, -19, 68, .48], [11, 2, 47, .81],
      [-68, 15, 27, .61], [-15, 9, 40, .32], [-43, 4, 60, .28], [-5, -6, 37, .2],
      [-1, -16, 58, .26], [-33, -9, 67, .17], [-42, -30, 22, 1.08]];
    while (this.ice.length < ICE_COUNT) {
      const i = this.ice.length;
      let p: Vector3, scale: number;
      if (i < anchors.length) {
        const [x, y, z, size] = anchors[i];
        p = new Vector3(x, y, z);
        scale = size;
      } else {
        const az = random() * Math.PI * 2;
        const radius = i < SOLID_ICE ? 29 + random() * 216 : 258 + random() * 410;
        p = new Vector3(Math.sin(az) * radius, (random() + random() - 1) * (55 + radius * .19),
          Math.cos(az) * radius);
        p.y += p.x * .125;
        scale = (.095 + Math.pow(random(), 3) * 1.12) * (i < SOLID_ICE ? 1 : 1.75);
        if (!safe(p, scale * 3) || this.wings.some(w => w.position.distanceTo(p) < scale * 3 + 6)) continue;
      }
      this.ice.push({ position: p, rotation: quat(), scale, radius: scale * 2.92 });
    }
  }

  reset() {
    this.elapsed = this.count = this.lock = this.shake = this.throttle = this.jets = 0;
    this.rebound = this.damageCooldown = this.stationAngle = 0;
    this.hull = 100;
    this.phase = 'collect';
    this.sas = true;
    this.beam = this.docking = this.braking = this.guide = this.tracking = false;
    this.position.copy(START);
    this.orientation.setFromAxisAngle(Y, Math.PI);
    this.velocity.setScalar(0);
    this.angularVelocity.setScalar(0);
    this.lastInput = neutralInput();
    this.selected = null;
    for (const c of this.capsules) { c.captured = false; c.capturedAt = -100; }
    this.moveObjects();
    this.findTarget();
    this.telemetry();
    this.onEvent?.({ type: 'restart' });
  }

  freeFlight() {
    if (this.phase === 'complete') {
      this.phase = 'free';
      this.docking = this.tracking = false;
      this.position.set(0, 0, this.dockSide * 10);
      this.orientation.setFromAxisAngle(Y, this.dockSide > 0 ? 0 : Math.PI);
      this.findTarget();
      this.telemetry();
    }
  }

  teleport(position: Vector3, velocity = new Vector3()) {
    this.position.copy(position);
    this.velocity.copy(velocity).clampLength(0, 60);
    this.angularVelocity.setScalar(0);
    this.lock = this.shake = this.rebound = this.damageCooldown = 0;
    this.beam = this.docking = this.braking = false;
    this.findTarget();
    this.telemetry();
  }

  private moveObjects() {
    const t = this.elapsed;
    this.stationAngle = t * .029;
    for (let i = 0; i < SIGNAL_COUNT; i++) {
      const c = this.capsules[i];
      if (c.captured) continue;
      const a = t * .083 + 1.8 * i, b = t * .107 + i, d = t * .061 - 2 * i;
      c.position.set(Math.sin(a) * 2, Math.sin(b) * 1.3, Math.sin(d) * 2.4).add(c.origin);
      c.velocity.set(.166 * Math.cos(a), .1391 * Math.cos(b), .1464 * Math.cos(d));
    }
    for (const w of this.wings) w.rotation.setFromAxisAngle(w.axis, t * w.spin).multiply(w.initial);
  }

  private findTarget() {
    let nearest: Capsule | null = null;
    let distance = Infinity;
    for (const c of this.capsules) {
      if (c.captured) continue;
      const dist = c.position.distanceToSquared(this.position);
      if (dist < distance) { distance = dist; nearest = c; }
    }
    if (this.selected !== nearest) this.lock = 0;
    this.selected = nearest;
    this.targetVelocity.setScalar(0);
    this.guide = false;
    if (nearest) {
      this.target.copy(nearest.position);
      this.targetVelocity.copy(nearest.velocity);
      this.range = Math.sqrt(distance);
    } else {
      this.range = this.position.length();
      const radial = Math.hypot(this.position.x, this.position.y);
      if (!this.docking && Math.abs(this.position.z) > 1) this.dockSide = Math.sign(this.position.z);
      this.guide = this.phase === 'return' && radial > 1.48 &&
        (Math.abs(this.position.z) < 10 || radial > .18 * Math.abs(this.position.z));
      this.target.set(0, 0, this.guide ? this.dockSide * (this.docking ? 10 : 17) : 0);
    }
    this.relativeSpeed = this.velocity.distanceTo(this.targetVelocity);
  }

  private telemetry() {
    this.inv.copy(this.orientation).invert();
    this.localBearing.subVectors(this.target, this.position).applyQuaternion(this.inv);
    this.localVelocity.copy(this.velocity).applyQuaternion(this.inv);
    this.forward.copy(Z).applyQuaternion(this.orientation);
    this.pitch = Math.asin(clamp(this.forward.y, -1, 1));
    this.heading = Math.atan2(this.forward.x, -this.forward.z);
    this.tmp.copy(Y).applyQuaternion(this.inv);
    this.roll = Math.atan2(this.tmp.x, this.tmp.y);
  }

  step(input: FlightInput, seconds: number) {
    if (this.finished || seconds <= 0) return;
    const dt = Math.min(seconds, .125);
    const steps = Math.ceil(dt * 90);
    Object.assign(this.lastInput, input);
    if (Math.abs(input.yaw) + Math.abs(input.pitch) + Math.abs(input.lookX) + Math.abs(input.lookY) > .0001) {
      this.tracking = false;
    }
    for (let i = 0; i < steps && !this.finished; ++i) {
      const h = dt / steps;
      this.elapsed += h;
      this.damageCooldown -= h;
      this.rebound -= h;
      this.shake *= Math.exp(-h * 6);
      this.moveObjects();
      this.findTarget();
      this.braking = input.lock;
      this.beam = input.lock && !!this.selected && this.inRange;
      this.docking = input.lock && this.phase === 'return' && this.range <= 22;
      this.rotate(input, h, steps);
      this.translate(input, h);
      this.collide();
      if (this.finished) break;
      this.findTarget();
      this.decode(h);
    }
    this.telemetry();
  }

  private rotate(input: FlightInput, dt: number, steps: number) {
    const omega = this.angularVelocity;
    this.torque.set(-input.pitch * 1.36, -input.yaw * 1.58, input.roll * 1.8);
    if (this.sas || this.docking || this.tracking) omega.lerp(this.torque, drag(11.5, dt));
    else omega.addScaledVector(this.torque, 3.1 * dt).clampLength(0, 2.45);
    if (this.tracking || this.docking) {
      // Use a shortest-arc correction in ship space. The current roll is preserved.
      if (this.docking) this.delta.set(0, 0, -this.dockSide);
      else this.delta.subVectors(this.target, this.position).normalize();
      this.delta.applyQuaternion(this.inv.copy(this.orientation).invert());
      const angle = Math.acos(clamp(this.delta.z, -1, 1));
      this.axis.set(-this.delta.y, this.delta.x, 0);
      if (this.axis.lengthSq() < 1e-10) this.axis.copy(Y);
      this.axis.setLength(Math.min(2.15, angle * 4.7));
      omega.x = this.axis.x;
      omega.y = this.axis.y;
    }
    this.axis.copy(omega).multiplyScalar(dt);
    this.axis.x -= input.lookY / steps;
    this.axis.y -= input.lookX / steps;
    const radians = this.axis.length();
    if (radians > 1e-8) this.orientation.multiply(this.q.setFromAxisAngle(this.axis.normalize(), radians)).normalize();
  }

  private translate(input: FlightInput, dt: number) {
    const v = this.velocity;
    this.drive.set(-input.strafe * 13, input.lift * 13, input.thrust * (input.thrust > 0 ? 23 : 15))
      .clampLength(0, 24).applyQuaternion(this.orientation);
    if (this.rebound > 0) this.drive.multiplyScalar(.08);
    if (this.docking) {
      // First centre on the approach axis, then draw the tug into the open collar.
      this.drive.subVectors(this.target, this.position).multiplyScalar(1.06).clampLength(0, 5.2);
      v.lerp(this.drive, drag(4.6, dt));
    } else if (this.beam && this.selected) {
      this.delta.subVectors(this.target, this.position);
      if (this.range < .001) this.delta.copy(Z).applyQuaternion(this.orientation);
      this.drive.copy(this.delta).normalize().multiplyScalar(clamp((this.range - 7.5) * .78, -2.6, 3.1))
        .add(this.targetVelocity);
      v.lerp(this.drive, drag(5.4, dt));
    } else if (input.lock) {
      v.multiplyScalar(Math.exp(-5.2 * dt));
    } else if (this.sas) {
      v.lerp(this.drive, drag(this.drive.lengthSq() > .01 ? 1.32 : 1.95, dt));
    } else {
      v.addScaledVector(this.drive, .79 * dt).clampLength(0, 60);
    }
    if (v.lengthSq() < .000001) v.setScalar(0);
    this.position.addScaledVector(v, dt);
    this.throttle += ((input.lock ? 0 : Math.max(0, input.thrust)) - this.throttle) * drag(8, dt);
    const firing = Math.max(Math.abs(input.strafe), Math.abs(input.lift), -input.thrust,
      this.angularVelocity.length() * .7, (Math.abs(input.lookX) + Math.abs(input.lookY)) * 24,
      input.lock ? Math.min(1, v.length() / 3 + .15) : 0);
    this.jets += (Math.min(1, firing) - this.jets) * drag(13, dt);
  }

  private decode(dt: number) {
    if (this.beam && this.selected && this.inRange) {
      if (this.relativeSpeed < 3.65) this.lock = Math.min(1, this.lock + dt / CAPTURE_SECONDS);
      if (this.lock >= 1 - 1e-8) {
        const capsule = this.selected;
        capsule.captured = true;
        capsule.capturedAt = this.elapsed;
        this.count++;
        this.lock = 0;
        this.beam = false;
        if (this.count === SIGNAL_COUNT) this.phase = 'return';
        this.findTarget();
        this.onEvent?.({ type: 'capture', id: capsule.id });
      }
    } else {
      this.lock = 0;
      this.beam = false;
    }
    if (this.phase === 'return' && Math.hypot(this.position.x, this.position.y) < 1.56 &&
        Math.abs(this.position.z) <= 1.85 && this.velocity.length() < 3.2) {
      this.phase = 'complete';
      this.relativeSpeed = 0;
      this.velocity.setScalar(0);
      this.angularVelocity.setScalar(0);
      this.docking = this.braking = false;
      this.onEvent?.({ type: 'complete' });
    }
  }

  /** Sphere contacts plus a rotating station frame and capsule-shaped solar spars. */
  private collide() {
    if (this.position.lengthSq() < 29 * 29) this.stationContact();
    for (const w of this.wings) {
      if (this.position.distanceToSquared(w.position) > 90) continue;
      this.inv.copy(w.rotation).invert();
      this.delta.subVectors(this.position, w.position).applyQuaternion(this.inv);
      this.closest.set(clamp(this.delta.x, -5.42, 5.27), clamp(this.delta.y, .03, .86),
        clamp(this.delta.z, -1.36, 1.36)).applyQuaternion(w.rotation).add(w.position);
      this.contact(this.closest, .52, 'SOLAR ARRAY');
    }
    for (let i = 0; i < SOLID_ICE; i++) {
      const b = this.ice[i];
      if (this.position.distanceToSquared(b.position) < (b.radius + HULL_RADIUS) ** 2) {
        this.contact(b.position, b.radius, 'RING ICE');
      }
    }
  }

  private stationContact() {
    const p = this.position;
    const radius = Math.max(.0001, Math.hypot(p.x, p.y));
    const a = Math.atan2(p.y, p.x);
    const x = Math.cos(a), y = Math.sin(a);
    this.contact(this.closest.set(19.73 * x, 19.73 * y, 0), 2.12, 'HABITAT');
    // Annular bay with a navigable central opening on both faces.
    if (radius > 1.62 && radius < 7.2 && Math.abs(p.z) < 5.6) {
      const r = clamp(radius, 3.32, 5.24);
      this.closest.set(x * r, y * r, clamp(p.z, -3.08, 3.72));
      if (p.distanceToSquared(this.closest) < 1e-8) {
        const inner = radius - 3.32, outer = 5.24 - radius;
        if (Math.min(inner, outer) < Math.min(3.72 - p.z, p.z + 3.08)) {
          const goal = inner < outer ? 1.6 : 6.96;
          p.x = x * goal; p.y = y * goal;
        } else p.z = p.z > 0 ? 5.44 : -4.8;
      } else this.contact(this.closest, .1, 'DOCK COLLAR');
    }
    if (radius > 3 && Math.abs(p.z) < 3.2) {
      const increment = Math.PI / 3;
      const spoke = this.stationAngle + Math.round((a - this.stationAngle) / increment) * increment;
      const sx = Math.cos(spoke), sy = Math.sin(spoke);
      const r = clamp(p.x * sx + p.y * sy, 5.05, 18.35);
      this.contact(this.closest.set(sx * r, sy * r, 0), .88, 'TRUSS');
    }
    this.spin.setFromAxisAngle(Z, this.stationAngle);
    this.contact(this.closest.set(-13.6, 14.25, 5.3).applyQuaternion(this.spin), 4.38, 'UPLINK');
  }

  private contact(center: Vector3, radius: number, body: string) {
    const distance = this.delta.subVectors(this.position, center).length();
    const separation = HULL_RADIUS + radius;
    if (distance >= separation) return;
    if (distance > .00001) this.delta.multiplyScalar(1 / distance);
    else if (this.velocity.lengthSq() > .0001) this.delta.copy(this.velocity).normalize().negate();
    else this.delta.copy(X);
    this.position.addScaledVector(this.delta, separation - distance + .021);
    const speed = -this.velocity.dot(this.delta);
    if (speed < 0) return;
    this.velocity.addScaledVector(this.delta, speed * 1.42 + .92);
    this.rebound = .23;
    if (this.damageCooldown > 0 || speed < 1.15) return;
    const damage = clamp(Math.round(speed * 1.17), 2, 44);
    this.hull = Math.max(0, this.hull - damage);
    this.damageCooldown = .7;
    this.shake = Math.min(1, .23 + speed * .04);
    this.onEvent?.({ type: 'collision', point: this.position.clone().addScaledVector(this.delta, -HULL_RADIUS),
      strength: this.shake, body });
    if (this.hull <= 0) {
      this.phase = 'failed';
      this.onEvent?.({ type: 'failed' });
    }
  }
}
