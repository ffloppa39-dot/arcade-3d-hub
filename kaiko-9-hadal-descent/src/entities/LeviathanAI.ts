import * as THREE from 'three';
import type { ITrenchField, LoadedLeviathanRig, SubTelemetry } from '../contracts';

export type LeviathanState = 'patrol' | 'investigate' | 'hunt' | 'retreat';
export interface LeviathanUpdate {
  distance: number;
  alert: number;
  strikeDamage: number;
  callEvent: boolean;
}

const MIN_Y = -345, MAX_Y = -105;
const { clamp, damp } = THREE.MathUtils;
const patrol = new THREE.CatmullRomCurve3([
  [7, -149, 100], [-16, -130, 145], [-32, -117, 176], [1, -145, 132],
  [33, -177, 62], [16, -209, 17], [-24, -249, -49], [-14, -280, -91],
  [11, -322, -151], [26, -339, -192], [-1, -311, -163], [9, -275, -107],
  [-6, -237, -25], [29, -196, 23], [51, -162, 57],
].map(([x, y, z]) => new THREE.Vector3(x, y, z)), true);
patrol.arcLengthDivisions = 600;
const loopLength = patrol.getLength();

function bind(node?: THREE.Object3D) {
  return node ? { node, rest: node.quaternion.clone() } : undefined;
}
type Joint = ReturnType<typeof bind>;

export class LeviathanAI {
  private mode: LeviathanState = 'patrol';
  private readonly spawn: THREE.Vector3;
  private readonly jaw: Joint;
  private readonly tail: Joint;
  private readonly fin: Joint;
  private readonly stalk: Joint;
  private readonly bulb: Joint;
  private readonly luminous: number[];
  private readonly lamp: number;
  private readonly target = new THREE.Vector3();
  private readonly lastKnown = new THREE.Vector3();
  private readonly retreatPoint = new THREE.Vector3();
  private readonly delta = new THREE.Vector3();
  private readonly normal = new THREE.Vector3();
  private readonly probe = new THREE.Vector3();
  private readonly heading = new THREE.Vector3();
  private readonly euler = new THREE.Euler(0, 0, 0, 'YXZ');
  private readonly rotation = new THREE.Quaternion();

  private loopFraction = 0;
  private yaw = 0;
  private pitch = 0;
  private speed = 0;
  private phase = 0;
  private jawOpen = 0;
  private time = 0;
  private stateTime = 0;
  private unseen = 0;
  private exposure = 0;
  private searchDuration = 0;
  private alert = 0;
  private sightTimer = 0;
  private clearSight = true;
  private previousPulseAge = -1;
  private callTimer = 0;
  private callEvent = false;
  private strikeDamage = 0;

  constructor(private readonly rig: LoadedLeviathanRig) {
    const p = rig.root.position;
    this.spawn = p.y >= MIN_Y && p.y <= MAX_Y ? p.clone() : patrol.getPointAt(0);
    this.jaw = bind(rig.jawLower);
    this.tail = bind(rig.tailMid);
    this.fin = bind(rig.tailFin);
    this.stalk = bind(rig.root.getObjectByName('LureStalk'));
    this.bulb = bind(rig.lureBulb);
    this.luminous = rig.biolumMaterials.map(mat => mat.emissiveIntensity);
    this.lamp = rig.lureLight?.intensity ?? 0;
    this.reset();
  }

  get state(): LeviathanState {
    return this.mode;
  }

  reset(): void {
    this.mode = 'patrol';
    this.rig.root.position.copy(this.spawn);
    this.time = this.phase = this.alert = this.jawOpen = this.stateTime = 0;
    this.speed = 4.1;
    this.previousPulseAge = -1;
    this.sightTimer = this.unseen = this.exposure = this.searchDuration = 0;
    this.callTimer = 8;
    this.rejoinPatrol();
    patrol.getTangentAt(this.loopFraction, this.heading);
    this.yaw = Math.atan2(this.heading.x, this.heading.z);
    this.pitch = Math.asin(this.heading.y);
    this.rig.root.rotation.set(-this.pitch, this.yaw, 0, 'YXZ');
    this.animate(0);
  }

  private rejoinPatrol(): void {
    let best = Infinity;
    for (let i = 0; i < 96; i++) {
      patrol.getPointAt(i / 96, this.probe);
      const d = this.probe.distanceToSquared(this.rig.root.position);
      if (d < best) {
        best = d;
        this.loopFraction = i / 96;
      }
    }
  }

  private transition(next: LeviathanState, sub: THREE.Vector3): void {
    this.mode = next;
    this.stateTime = this.unseen = this.exposure = 0;
    if (next === 'hunt' || (next === 'investigate' && this.callTimer <= 0)) {
      this.callEvent = true;
      this.callTimer = 17;
    }
    if (next === 'retreat') {
      const p = this.rig.root.position;
      this.delta.subVectors(p, sub);
      if (this.delta.lengthSq() < 0.01) this.delta.copy(this.heading).negate();
      this.delta.normalize();
      this.retreatPoint.copy(p).addScaledVector(this.delta, 54);
      this.retreatPoint.x += this.delta.z * 19;
      this.retreatPoint.z -= this.delta.x * 19;
      this.retreatPoint.y += p.y < -265 ? 14 : -14;
    }
    if (next === 'patrol') this.rejoinPatrol();
  }

  private checkSight(sub: THREE.Vector3, distance: number, field: ITrenchField): boolean {
    const p = this.rig.root.position;
    // Sample the same solid field as the vehicle. A shelf masks light, but sound can bend around it.
    let range = 0.95;
    while (range < distance) {
      this.probe.lerpVectors(p, sub, range / distance);
      const { clearance } = field.sampleWaterClearance(this.probe, this.normal);
      if (clearance < 0.45) return false;
      range += clamp(clearance * 0.57, 0.25, 5.5);
    }
    return true;
  }

  private sense(dt: number, t: SubTelemetry, field: ITrenchField, ping: boolean): void {
    const p = this.rig.root.position;
    const distance = p.distanceTo(t.position);
    this.stateTime += dt;
    this.sightTimer -= dt;
    this.callTimer -= dt;
    if (this.mode === 'retreat') {
      if (this.stateTime >= 10.5) this.transition('patrol', t.position);
      return;
    }
    if (t.hullIntegrity <= 0 || t.missionStage === 'complete') {
      if (this.mode !== 'patrol') this.transition('retreat', t.position);
      return;
    }
    if (this.sightTimer <= 0) {
      this.clearSight = distance < 145 && this.checkSight(t.position, distance, field);
      this.sightTimer = distance < 32 ? 0.095 : 0.22;
    }
    const dark = t.silentRunning && !t.lightsOn;
    const light = t.lightsOn && this.clearSight && distance <= (t.silentRunning ? 28 : 85);
    const noiseRange = t.noiseLevel > 0.23 ? 22 + (t.noiseLevel - 0.23) * 146 : 0;
    const heard = distance < noiseRange * (this.clearSight ? 1 : 0.52);
    const close = this.clearSight && distance < (dark ? 6.5 : t.silentRunning ? 11 : 18);
    const sonar = ping && p.distanceToSquared(t.sonarPulse.origin) <= 140 * 140;
    const contact = light || heard || close;
    if (contact || sonar) {
      this.lastKnown.copy(contact ? t.position : t.sonarPulse.origin);
      this.unseen = 0;
      this.searchDuration = sonar ? 7 + distance / 7 : 6;
    } else {
      this.unseen += dt;
    }

    if (this.mode === 'patrol') {
      if (contact || sonar) this.transition('investigate', t.position);
      else if (distance < 105 && this.callTimer <= 0) {
        this.callEvent = true;
        this.callTimer = 27;
      }
      return;
    }
    const escaped = dark && this.unseen > (this.clearSight ? 1.35 : 0.65);
    if (this.mode === 'investigate') {
      this.exposure = contact && this.clearSight ? this.exposure + dt : Math.max(0, this.exposure - dt);
      const canReach = t.position.y < MAX_Y + 8;
      if (canReach && distance < 62 && this.exposure >= (distance < 20 ? 0.65 : 1.65)) {
        this.transition('hunt', t.position);
      } else if (this.unseen > this.searchDuration || (escaped && distance < 35)) {
        this.transition('retreat', t.position);
      }
      return;
    }

    if (escaped || this.unseen > 4.5 || distance > 145 || this.stateTime > 25 || t.position.y > MAX_Y + 17) {
      this.transition('retreat', t.position);
      return;
    }
    if (this.clearSight && distance < 10.7 && this.stateTime > 0.36) {
      const facing = this.delta.subVectors(t.position, p).normalize().dot(this.heading);
      if ((facing > 0.68 || distance < 4.4) && this.checkSight(t.position, distance, field)) {
        this.strikeDamage = 24;
        this.transition('retreat', t.position);
      }
    }
  }

  private swim(dt: number, t: SubTelemetry, field: ITrenchField): void {
    const root = this.rig.root, p = root.position;
    let cruise: number;
    let turnRate = 1.1;
    switch (this.mode) {
      case 'patrol':
        cruise = 4.9 + 0.65 * Math.sin(this.time * 0.28);
        this.loopFraction = (this.loopFraction + dt * cruise / loopLength) % 1;
        patrol.getPointAt((this.loopFraction + 15 / loopLength) % 1, this.target);
        this.target.x += Math.sin(this.time * 0.46) * 4.6;
        this.target.y += Math.sin(this.time * 0.59) * 2.3;
        break;
      case 'investigate':
        this.target.copy(this.lastKnown);
        cruise = 7.8;
        turnRate = 1.48;
        break;
      case 'hunt':
        this.target.copy(this.lastKnown);
        if (this.unseen <= 0) {
          const lead = Math.min(1.35, p.distanceTo(t.position) / 23);
          this.target.addScaledVector(t.velocity, lead);
        }
        cruise = this.target.distanceToSquared(p) < 24 * 24 ? 19.4 : 15.1;
        turnRate = 2.25;
        // Losing both cues makes it hesitate. A lunge already within biting range still carries through.
        if (this.unseen > 0.12 && t.silentRunning && !t.lightsOn) {
          cruise = 4.2;
          turnRate = 0.98;
        }
        break;
      case 'retreat':
        this.target.copy(this.retreatPoint);
        cruise = this.stateTime < 3 ? 10.8 : 6.6;
        turnRate = 1.74;
        break;
    }
    this.target.y = clamp(this.target.y, MIN_Y, MAX_Y);
    this.delta.subVectors(this.target, p).normalize();
    this.probe.copy(p).addScaledVector(this.heading, 6.7);
    const ahead = field.sampleWaterClearance(this.probe, this.normal);
    if (ahead.clearance < 8.5) this.delta.addScaledVector(ahead.normal, (8.5 - ahead.clearance) * 0.20);
    if (this.delta.lengthSq() < 1e-6) this.delta.copy(this.heading);
    this.delta.normalize();
    const desiredYaw = Math.atan2(this.delta.x, this.delta.z);
    const turn = Math.atan2(Math.sin(desiredYaw - this.yaw), Math.cos(desiredYaw - this.yaw));
    this.yaw += clamp(turn * 3.4, -turnRate, turnRate) * dt;
    this.pitch = damp(this.pitch, Math.asin(clamp(this.delta.y, -0.96, 0.96)), 3.5, dt);
    const flat = Math.cos(this.pitch);
    this.heading.set(Math.sin(this.yaw) * flat, Math.sin(this.pitch), Math.cos(this.yaw) * flat);
    // Brake before a sharp reversal so the head does not circle a stationary target indefinitely.
    const aligned = clamp(this.heading.dot(this.delta), 0, 1);
    this.speed = damp(this.speed, cruise * (0.15 + 0.85 * aligned), aligned > 0.65 ? 1.7 : 4.4, dt);
    p.addScaledVector(this.heading, this.speed * dt);
    for (let i = 0; i < 3; i++) {
      p.y = clamp(p.y, MIN_Y, MAX_Y);
      const here = field.sampleWaterClearance(p, this.normal);
      if (here.clearance >= 5.2) break;
      p.addScaledVector(here.normal, 5.24 - here.clearance);
    }
    p.y = clamp(p.y, MIN_Y, MAX_Y);
    this.phase += dt * (1.95 + this.speed * 0.18);
    root.rotation.set(
      -this.pitch + Math.sin(0.5 * this.phase) * 0.021,
      this.yaw + Math.sin(this.phase) * 0.036,
      clamp(-turn * 0.18, -0.23, 0.23) + 0.036 * Math.sin(this.phase * 0.57),
      'YXZ',
    );
  }

  private bend(joint: Joint, x: number, y: number, z: number): void {
    if (!joint) return;
    this.euler.set(x, y, z, 'YXZ');
    joint.node.quaternion.copy(joint.rest).multiply(this.rotation.setFromEuler(this.euler));
  }

  private animate(dt: number): void {
    const wave = this.phase;
    const power = 0.72 + Math.min(0.62, this.speed / 23);
    this.bend(this.tail, 0.029 * Math.sin(wave * 0.53), 0.23 * power * Math.sin(wave - 0.65), 0);
    this.bend(this.fin, 0, 0.35 * power * Math.sin(wave - 1.53), 0.021 * Math.sin(wave));
    const gape = this.mode === 'hunt' ? 0.47 : this.mode === 'investigate' ? 0.135 : 0.028;
    this.jawOpen = damp(this.jawOpen, gape, this.mode === 'retreat' ? 24 : 5, dt);
    this.bend(this.jaw, this.jawOpen + 0.016 * Math.sin(0.59 * wave), 0, 0);
    this.bend(this.stalk, 0.035 * Math.sin(wave * 0.65), 0.07 * Math.cos(wave * 0.47), 0);
    this.bend(this.bulb, 0.16 * Math.cos(wave * 0.65 - 0.44), 0, 0.18 * Math.sin(wave * 0.47));
    const glow = 0.90 + 0.11 * Math.sin(this.time * 1.68) + this.alert * 1.35;
    for (let i = 0; i < this.luminous.length; i++) {
      this.rig.biolumMaterials[i].emissiveIntensity = this.luminous[i] * glow;
    }
    if (this.rig.lureLight) this.rig.lureLight.intensity = this.lamp * (glow + 0.10 * Math.sin(1.83 * wave));
  }

  update(dt: number, subTelemetry: SubTelemetry, trench: ITrenchField): LeviathanUpdate {
    this.callEvent = false;
    this.strikeDamage = 0;
    const pulse = subTelemetry.sonarPulse;
    const ping = pulse.active && (this.previousPulseAge < 0 || pulse.age < this.previousPulseAge);
    this.previousPulseAge = pulse.active ? pulse.age : -1;
    const elapsed = Number.isFinite(dt) ? clamp(dt, 0, 10) : 0;
    const steps = Math.max(1, Math.ceil(elapsed * 30 - 1e-8));
    const h = elapsed / steps;
    for (let i = 0; i < steps; i++) {
      this.time += h;
      this.sense(h, subTelemetry, trench, ping && i === 0);
      this.swim(h, subTelemetry, trench);
      const desired = this.mode === 'hunt' ? 1 : this.mode === 'investigate' ? 0.55 :
        this.mode === 'retreat' ? 0.23 : 0;
      this.alert = damp(this.alert, desired, this.mode === 'hunt' ? 3.7 : 1.65, h);
    }
    this.animate(elapsed);
    return {
      distance: this.rig.root.position.distanceTo(subTelemetry.position),
      alert: this.alert, strikeDamage: this.strikeDamage, callEvent: this.callEvent,
    };
  }
}
