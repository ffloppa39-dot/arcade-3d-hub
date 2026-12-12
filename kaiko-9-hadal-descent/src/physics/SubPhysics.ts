import * as THREE from 'three';
import type { ITrenchField, SubControlInput, SubTelemetry, SubUpgradeConfig } from '../contracts';
import type { MissionState } from '../entities/MissionSystem';

const CRUSH_DEPTH = [6200, 8800, 11500];
const SONAR_RANGE = [180, 240, 320];
const DRIVE_POWER = [1, 1.29, 1.63];
const PING_COOLDOWN = 4.2;
const PING_COST = 1.8;
const HULL_RADIUS = 2.7;
const CONTACT_SKIN = 0.016;
// A single centre sample can miss a sharp basalt flute between the arms or beside a propeller.
// Local support spheres cover the exported nose, grippers, light bar, skids and aft drive.
const SUPPORTS = [
  [0, -0.2, 2.48, 0.51], [0, 0.78, 1.20, 0.95], [0, 0, -2.33, 0.84],
  ...[-1, 1].flatMap(side => [
    [side * 0.90, -0.53, 2.37, 0.74], [side * 1.19, -0.03, -1.79, 0.78],
    [side * 1.20, 0.08, 0.59, 0.77], [side * 0.84, -0.9, -1.39, 0.77],
    [side * 0.88, -0.86, 1.17, 0.79], [side * 0.56, 0.75, -1.72, 0.79],
    [side * 1.22, 0.55, -2.34, 0.63], // tips of the aft hydroplane
  ]),
].map(([x, y, z, radius]) => ({ local: new THREE.Vector3(x, y, z), radius }));
const TAU = Math.PI * 2;
const { clamp, damp } = THREE.MathUtils;

function axis(value: number): number {
  return Number.isFinite(value) ? clamp(value, -1, 1) : 0;
}

function makeTelemetry(): SubTelemetry {
  return {
    position: new THREE.Vector3(), quaternion: new THREE.Quaternion(), velocity: new THREE.Vector3(),
    speedMs: 0, depthMeters: 1800, zone: 'twilight', headingDeg: 0, pitchRad: 0, rollRad: 0,
    hullIntegrity: 100, pressureStress: 0, battery: 100, temperatureC: 1.5, noiseLevel: 0,
    lightsOn: true, silentRunning: false, thrusterLoad: 0, heaveLoad: 0,
    joystickX: 0, joystickY: 0, propSpinAngle: 0, collisionImpulse: 0, hullCreakEvent: false,
    nearVentIntensity: 0, sonarCooldown: 0,
    sonarPulse: {
      active: false, origin: new THREE.Vector3(), radius: 0, maxRadius: 180, intensity: 0, age: 0,
    },
    scanningCoreId: null, scanProgress: 0, coresRecovered: 0, totalCores: 0, missionStage: 'exploring',
    leviathanDistance: Infinity, leviathanAlert: 0, nearestObjectiveDir: new THREE.Vector3(),
    nearestObjectiveDist: 0, nearestObjectiveLabel: '',
  };
}

/** Metres, seconds and radians throughout integration. Only the depth gauge uses ocean metres. */
export class SubPhysics {
  private readonly t = makeTelemetry();
  private readonly angles = new THREE.Euler(0, 0, 0, 'YXZ');
  private readonly forward = new THREE.Vector3();
  private readonly right = new THREE.Vector3();
  private readonly normal = new THREE.Vector3();
  private readonly contactPoint = new THREE.Vector3();
  private readonly surfaceNormal = new THREE.Vector3();
  private readonly gradient = new THREE.Vector3();
  private readonly previousPos = new THREE.Vector3();
  private readonly probe = new THREE.Vector3();
  private mission?: MissionState;
  private yaw = 0;
  private yawRate = 0;
  private pitchRate = 0;
  private rollRate = 0;
  private surge = 0;
  private strafe = 0;
  private boost = 0;
  private boostReserve = 1;
  private pingRemaining = 0;
  private pingNoise = 0;
  private creakTimer = 0;
  private impactTimer = 0;
  private time = 0;

  constructor(private readonly trench: ITrenchField, private upgrades: SubUpgradeConfig) {
    this.resetToStart();
  }

  setUpgrades(config: SubUpgradeConfig): void {
    this.upgrades = config;
    // An outgoing wave keeps the range it had at launch.
    if (!this.t.sonarPulse.active) this.t.sonarPulse.maxRadius = SONAR_RANGE[config.sonarLevel];
  }

  getCrushDepth(): number {
    return CRUSH_DEPTH[this.upgrades.hullLevel];
  }

  resetToStart(): void {
    const t = this.t;
    this.mission = undefined;
    this.time = this.pingRemaining = this.pingNoise = 0;
    this.boostReserve = 1;
    t.hullIntegrity = t.battery = 100;
    t.lightsOn = true;
    t.silentRunning = false;
    t.sonarCooldown = 0;
    t.propSpinAngle = 0;
    const pulse = t.sonarPulse;
    pulse.active = false;
    pulse.radius = pulse.age = pulse.intensity = 0;
    pulse.maxRadius = SONAR_RANGE[this.upgrades.sonarLevel];
    this.teleportTo(this.trench.extractionPoint);
    pulse.origin.copy(t.position);
    t.missionStage = 'exploring';
    t.scanningCoreId = null;
    t.scanProgress = t.coresRecovered = 0;
    t.totalCores = this.trench.initialBlackBoxes.length;
    t.nearestObjectiveDir.set(0, 0, 0);
    t.nearestObjectiveDist = Infinity;
    t.nearestObjectiveLabel = '';
    for (const core of this.trench.initialBlackBoxes) {
      const distance = core.position.distanceTo(t.position);
      if (distance >= t.nearestObjectiveDist) continue;
      t.nearestObjectiveDir.subVectors(core.position, t.position).normalize();
      t.nearestObjectiveDist = distance;
      t.nearestObjectiveLabel = core.name;
    }
    t.leviathanDistance = Infinity;
    t.leviathanAlert = 0;
  }

  /** Positive heading turns to starboard (-X). Position and orientation change without a collision hit. */
  teleportTo(pos: THREE.Vector3, headingRad = 0): void {
    const t = this.t;
    this.yaw = headingRad % TAU;
    this.yawRate = this.pitchRate = this.rollRate = 0;
    this.surge = this.strafe = this.boost = 0;
    this.creakTimer = this.impactTimer = 0;
    t.pitchRad = t.rollRad = t.joystickX = t.joystickY = 0;
    t.thrusterLoad = t.heaveLoad = t.collisionImpulse = t.noiseLevel = 0;
    t.pressureStress = t.nearVentIntensity = 0;
    t.temperatureC = 1.5;
    t.hullCreakEvent = false;
    t.position.copy(pos);
    t.velocity.set(0, 0, 0);
    this.previousPos.copy(this.trench.extractionPoint);
    this.resolveContact(16);
    this.refreshPose();
  }

  applyDamage(amount: number): void {
    if (!(amount > 0)) return;
    this.t.hullIntegrity = Math.max(0, this.t.hullIntegrity - amount);
    if (this.t.hullIntegrity === 0) {
      this.t.missionStage = 'hull_breach';
      this.t.scanningCoreId = null;
      this.t.scanProgress = 0;
      if (this.mission) this.mission.missionStage = 'hull_breach';
    }
  }

  repairHull(): void {
    this.t.hullIntegrity = 100;
    if (this.t.missionStage === 'hull_breach') {
      this.t.missionStage = this.t.coresRecovered >= this.t.totalCores ? 'extracting' : 'exploring';
      if (this.mission) this.mission.missionStage = this.t.missionStage;
    }
  }

  getTelemetry(): SubTelemetry {
    return this.t;
  }

  private refreshPose(): void {
    const t = this.t;
    t.quaternion.setFromEuler(this.angles.set(-t.pitchRad, -this.yaw, t.rollRad, 'YXZ'));
    t.headingDeg = ((this.yaw * 180 / Math.PI) % 360 + 360) % 360;
    t.speedMs = t.velocity.length();
    t.depthMeters = this.trench.worldYToDepth(t.position.y);
    t.zone = this.trench.getDepthZone(t.position.y);
  }

  private steer(dt: number, input: SubControlInput): void {
    const t = this.t;
    const turn = axis(input.yaw);
    const pitch = axis(input.pitch);
    const trim = t.silentRunning ? 0.7 : 1;
    this.yawRate = damp(this.yawRate, turn * 1.02 * trim, 4.6, dt);
    this.yaw = (this.yaw + this.yawRate * dt) % TAU;

    // The centre of buoyancy sits above the mass centre. Roll and pitch settle even at rest.
    const targetPitch = pitch * 0.54 + 0.095 * t.heaveLoad - 0.039 * this.surge;
    const bank = this.yawRate * (0.095 + 0.11 * Math.abs(this.surge)) + 0.118 * this.strafe;
    this.pitchRate += (22 * (targetPitch - t.pitchRad) - 7.5 * this.pitchRate) * dt;
    this.rollRate += (29 * (bank - t.rollRad) - 7.9 * this.rollRate) * dt;
    t.pitchRad = clamp(t.pitchRad + this.pitchRate * dt, -0.75, 0.75);
    t.rollRad = clamp(t.rollRad + this.rollRate * dt, -0.43, 0.43);
    t.joystickX = damp(t.joystickX, clamp(turn + 0.45 * this.strafe, -1, 1), 11, dt);
    t.joystickY = damp(t.joystickY, clamp(pitch - 0.55 * this.surge + 0.25 * t.heaveLoad, -1, 1), 11, dt);
  }

  private propel(dt: number, input: SubControlInput): void {
    const t = this.t;
    const x = axis(input.strafe), y = axis(input.heave), z = axis(input.surge);
    const scale = 1 / Math.max(1, Math.hypot(x, y, z));
    this.surge = damp(this.surge, z * scale, 6.8, dt);
    this.strafe = damp(this.strafe, x * scale, 6, dt);
    t.heaveLoad = damp(t.heaveLoad, y * scale, 5.6, dt);
    const load = Math.min(1, Math.hypot(this.surge, this.strafe, t.heaveLoad, 0.3 * this.yawRate));
    const boosting = input.boost && !t.silentRunning && t.battery > 1 && load > 0.1 && this.boostReserve > 0;
    if (boosting) this.boostReserve = Math.max(0, this.boostReserve - dt / 5.5);
    else if (!input.boost || t.silentRunning) this.boostReserve = Math.min(1, this.boostReserve + dt / 8);
    this.boost = damp(this.boost, boosting ? 1 : 0, 6, dt);
    const throttle = (t.silentRunning ? 0.34 : 1) * (t.battery < 0.5 ? 0.54 : 1);
    t.thrusterLoad = Math.min(1, load * throttle * (0.84 + 0.3 * this.boost));
    const force = DRIVE_POWER[this.upgrades.thrusterLevel] * throttle * (1 + 1.14 * this.boost);

    const sin = Math.sin(this.yaw), cos = Math.cos(this.yaw), flat = Math.cos(t.pitchRad);
    this.forward.set(-sin * flat, Math.sin(t.pitchRad), cos * flat);
    this.right.set(-cos, 0, -sin);
    const v = t.velocity;
    // Semi-implicit quadratic drag. Broadside motion meets more resistance than bow-first motion.
    const drag = 0.30 + 0.039 * v.length() + 0.47 * (1 - load) + (t.silentRunning ? 0.25 : 0);
    v.multiplyScalar(1 / (1 + dt * drag));
    v.addScaledVector(this.right, -v.dot(this.right) * dt * 0.39);
    v.y /= 1 + 0.12 * dt;
    v.addScaledVector(this.forward, this.surge * (this.surge > 0 ? 8.4 : 5.4) * force * dt);
    v.addScaledVector(this.right, this.strafe * 6.25 * force * dt);
    v.y += t.heaveLoad * 7.45 * force * dt;

    const propSpeed = (1.6 + t.thrusterLoad * 25 + this.boost * 11) * (this.surge < -0.05 ? -1 : 1);
    t.propSpinAngle = (t.propSpinAngle + dt * propSpeed) % TAU;
    if (t.battery <= 0.01) t.lightsOn = false;
    const lights = t.lightsOn ? (t.silentRunning ? 0.027 : 0.15) : 0;
    const recharge = t.position.distanceToSquared(this.trench.extractionPoint) <= 11 * 11 ? 2.5 :
      (!t.lightsOn && !boosting ? 0.17 : 0);
    t.battery = clamp(t.battery + (recharge - lights - 0.085 * t.thrusterLoad - 1.2 * this.boost) * dt, 0, 100);
  }

  private launchSonar(): void {
    const t = this.t;
    if (this.pingRemaining > 1e-7 || t.battery < PING_COST) return;
    t.battery -= PING_COST;
    const pulse = t.sonarPulse;
    pulse.active = true;
    pulse.origin.copy(t.position);
    pulse.age = pulse.radius = 0;
    pulse.maxRadius = SONAR_RANGE[this.upgrades.sonarLevel];
    pulse.intensity = this.pingNoise = t.noiseLevel = t.sonarCooldown = 1;
    this.pingRemaining = PING_COOLDOWN;
  }

  private updateSonarAndNoise(dt: number): void {
    const t = this.t;
    const pulse = t.sonarPulse;
    this.pingRemaining = Math.max(0, this.pingRemaining - dt);
    if (this.pingRemaining < 1e-7) this.pingRemaining = 0;
    t.sonarCooldown = this.pingRemaining / PING_COOLDOWN;
    if (pulse.active) {
      pulse.age += dt;
      pulse.radius = Math.min(pulse.maxRadius, pulse.age * 95);
      pulse.intensity = 1 - THREE.MathUtils.smoothstep(pulse.radius / pulse.maxRadius, 0.76, 1);
      if (pulse.radius >= pulse.maxRadius) {
        pulse.active = false;
        // Apply any range change made while the previous wave was travelling.
        pulse.maxRadius = SONAR_RANGE[this.upgrades.sonarLevel];
        pulse.radius = Math.min(pulse.radius, pulse.maxRadius);
      }
    }
    this.pingNoise *= Math.exp(-dt * 2.15);
    const motor = t.silentRunning ? 0.007 + 0.044 * t.thrusterLoad :
      0.055 + 0.65 * t.thrusterLoad + 0.23 * this.boost;
    t.noiseLevel = Math.min(1, Math.max(this.pingNoise, 0.93 * t.collisionImpulse, damp(t.noiseLevel, motor, 7, dt)));
  }

  private thermalCurrent(dt: number): void {
    const t = this.t, p = t.position;
    let heat = 0;
    for (const vent of this.trench.vents) {
      const h = p.y - vent.position.y;
      if (h < -2 || h > vent.plumeHeight + 6) continue;
      const r = Math.max(0.1, vent.plumeRadius);
      const dx = p.x - vent.position.x, dz = p.z - vent.position.z;
      const radial = (dx * dx + dz * dz) / (r * r);
      if (radial > 2.56) continue;
      const vertical = THREE.MathUtils.smoothstep(h, -2, 0) *
        (1 - THREE.MathUtils.smoothstep(h, vent.plumeHeight * 0.65, vent.plumeHeight + 6));
      heat = Math.max(heat, vertical * (1 - THREE.MathUtils.smoothstep(Math.sqrt(radial), 0.1, 1.6)));
    }
    t.nearVentIntensity = heat;
    t.temperatureC = damp(t.temperatureC, 1.5 + 112 * heat, heat > 0 ? 3.9 : 0.9, dt);
    if (heat <= 0) return;
    const swirl = this.time * 2.4 + p.y * 0.24;
    t.velocity.x += Math.sin(swirl) * 2.5 * heat * dt;
    t.velocity.z += Math.cos(0.83 * swirl) * 1.9 * heat * dt;
    t.velocity.y += (9.8 + Math.sin(swirl * 2.3) * 1.6) * heat * heat * dt;
    if (t.temperatureC > 72 && heat > 0.69) this.applyDamage((heat - 0.69) * 25 * dt);
  }

  private updatePressure(dt: number): void {
    const t = this.t;
    const excessKm = Math.max(0, this.trench.worldYToDepth(t.position.y) - this.getCrushDepth()) / 1000;
    const stress = Math.max(Math.min(1, excessKm / 1.6), 0.86 * t.nearVentIntensity);
    t.pressureStress = damp(t.pressureStress, stress, stress > t.pressureStress ? 1.8 : 1.1, dt);
    if (excessKm > 0) this.applyDamage((0.12 + excessKm * (0.46 + 0.17 * excessKm)) * dt);
    this.creakTimer -= dt;
    if (t.pressureStress > 0.045 && this.creakTimer <= 0) {
      t.hullCreakEvent = true;
      this.creakTimer = 1.55 + 4.2 * (1 - t.pressureStress) + 0.46 * Math.sin(5.7 * this.time);
    }
  }

  /** Return the deepest contact and retain its world point and outward normal for projection. */
  private penetration(): number {
    const { position, quaternion } = this.t;
    const center = this.trench.sampleWaterClearance(position, this.normal);
    let depth = HULL_RADIUS - center.clearance;
    if (center.clearance > 7) return depth;
    this.contactPoint.copy(position);
    this.surfaceNormal.copy(center.normal);
    for (const support of SUPPORTS) {
      this.probe.copy(support.local).applyQuaternion(quaternion).add(position);
      const hit = this.trench.sampleWaterClearance(this.probe, this.normal);
      if (support.radius - hit.clearance <= depth) continue;
      depth = support.radius - hit.clearance;
      this.surfaceNormal.copy(hit.normal);
      this.contactPoint.copy(this.probe);
    }
    return depth;
  }

  // The wall field is a local tangent-plane approximation. Its clearance can change faster than
  // one metre per metre at a sharp ridge. Use the local derivative for a short Newton correction.
  private projectContact(depth: number): void {
    const p = this.contactPoint;
    const h = 0.028;
    for (let index = 0; index < 3; index++) {
      const coordinate = p.getComponent(index);
      this.probe.copy(p).setComponent(index, coordinate + h);
      const positive = this.trench.sampleWaterClearance(this.probe, this.normal).clearance;
      this.probe.setComponent(index, coordinate - h);
      const negative = this.trench.sampleWaterClearance(this.probe, this.normal).clearance;
      this.gradient.setComponent(index, (positive - negative) / (2 * h));
    }
    let slope = this.gradient.length();
    if (slope < 0.08 || depth > 3) {
      this.gradient.copy(this.surfaceNormal);
      if (this.gradient.lengthSq() < 1e-10) this.gradient.set(0, 1, 0);
      slope = 1;
    }
    const n = this.gradient.normalize();
    this.t.position.addScaledVector(n, (depth + CONTACT_SKIN) / clamp(slope, 0.32, 4));
    const incoming = -this.t.velocity.dot(n);
    if (incoming <= 0) return;
    // Preserve all tangential momentum. Low-speed contact has no bounce or repeated damage.
    this.t.velocity.addScaledVector(n, incoming * (incoming > 1.8 ? 1.14 : 1));
    if (incoming > 0.8) this.t.collisionImpulse = Math.max(this.t.collisionImpulse, Math.min(1, incoming / 10));
    if (incoming > 4 && this.impactTimer <= 0) {
      this.applyDamage((incoming - 4) * 0.83);
      this.impactTimer = 0.48;
    }
  }

  private resolveContact(passes = 7): void {
    const t = this.t;
    t.quaternion.setFromEuler(this.angles.set(-t.pitchRad, -this.yaw, t.rollRad, 'YXZ'));
    for (let pass = 0; pass < passes; pass++) {
      if (t.position.y > 0) {
        t.position.y = 0;
        t.velocity.y = Math.min(0, t.velocity.y);
      }
      const depth = this.penetration();
      if (depth <= 1e-5) return;
      this.projectContact(depth);
    }
    if (this.penetration() > 1e-5 || t.position.y > 0) {
      // An unresolved concave corner must never move the hull into rock.
      t.position.copy(this.previousPos);
    }
  }

  update(
    dt: number, input: SubControlInput, missionState?: MissionState,
    leviathanDist = Infinity, leviathanAlert = 0,
  ): SubTelemetry {
    const t = this.t;
    if (input.reset) {
      this.resetToStart();
      return t;
    }
    this.mission = missionState;
    if (missionState) {
      t.scanningCoreId = missionState.scanningCoreId;
      t.scanProgress = missionState.scanProgress;
      t.coresRecovered = missionState.coresRecovered;
      t.totalCores = missionState.totalCores;
      t.missionStage = missionState.missionStage;
      t.nearestObjectiveDir.copy(missionState.nearestObjectiveDir);
      t.nearestObjectiveDist = missionState.nearestObjectiveDist;
      t.nearestObjectiveLabel = missionState.nearestObjectiveLabel;
    }
    t.leviathanDistance = leviathanDist;
    t.leviathanAlert = clamp(leviathanAlert, 0, 1);
    t.hullCreakEvent = false;
    if (t.hullIntegrity <= 0 || t.missionStage === 'hull_breach') {
      this.applyDamage(t.hullIntegrity || 1);
      return t;
    }
    if (input.toggleLights && (t.lightsOn || t.battery >= 0.5)) t.lightsOn = !t.lightsOn;
    if (input.toggleSilent) t.silentRunning = !t.silentRunning;
    if (input.sonarPing) this.launchSonar();

    // Integrate short swept segments even on slow mobile frames. Edge inputs are consumed only once.
    const elapsed = Number.isFinite(dt) ? clamp(dt, 0, 10) : 0;
    const steps = Math.ceil(elapsed * 120 - 1e-8);
    const h = steps > 0 ? elapsed / steps : 0;
    for (let i = 0; i < steps && t.hullIntegrity > 0; i++) {
      this.time += h;
      this.impactTimer -= h;
      t.collisionImpulse *= Math.exp(-5.7 * h);
      this.steer(h, input);
      this.propel(h, input);
      this.thermalCurrent(h);
      this.previousPos.copy(t.position);
      t.position.addScaledVector(t.velocity, h);
      this.resolveContact();
      this.updatePressure(h);
      this.updateSonarAndNoise(h);
    }
    this.refreshPose();
    return t;
  }
}
