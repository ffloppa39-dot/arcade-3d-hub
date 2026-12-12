import * as THREE from 'three';
import type { ITrenchField, SubCameraMode, SubTelemetry } from '../contracts';

const MODES: readonly SubCameraMode[] = ['cockpit', 'chase', 'close', 'orbit'];
const { clamp, damp, degToRad } = THREE.MathUtils;

// Exact critically damped spring for a target held constant over dt.
function follow(
  position: THREE.Vector3, velocity: THREE.Vector3, target: THREE.Vector3, omega: number, dt: number,
): void {
  const decay = Math.exp(-omega * dt);
  for (let axis = 0; axis < 3; axis++) {
    const error = position.getComponent(axis) - target.getComponent(axis);
    const speed = velocity.getComponent(axis);
    const c = (speed + error * omega) * dt;
    position.setComponent(axis, target.getComponent(axis) + (error + c) * decay);
    velocity.setComponent(axis, (speed - omega * c) * decay);
  }
}

export class SubCameraRig {
  private mode: SubCameraMode = 'cockpit';
  private readonly eye = new THREE.Vector3(0, 0.265, 0.405);
  private eyePitch = degToRad(-9);
  private time = 0;
  private snap = true;
  private lastHeading = 0;
  private headTurn = 0;
  private headLift = 0;
  private headSurge = 0;
  private readonly lastPosition = new THREE.Vector3();
  private readonly lastVelocity = new THREE.Vector3();
  private readonly position = new THREE.Vector3();
  private readonly velocity = new THREE.Vector3();
  private readonly focus = new THREE.Vector3();
  private readonly focusVelocity = new THREE.Vector3();
  private readonly target = new THREE.Vector3();
  private readonly anchor = new THREE.Vector3();
  private readonly offset = new THREE.Vector3();
  private readonly forward = new THREE.Vector3();
  private readonly angles = new THREE.Euler(0, 0, 0, 'YXZ');
  private readonly rotation = new THREE.Quaternion();
  private readonly probe = new THREE.Vector3();
  private readonly direction = new THREE.Vector3();
  private readonly normal = new THREE.Vector3();
  private readonly clearOffset = new THREE.Vector3();
  private readonly previousArm = new THREE.Vector3();
  private armObstructed = false;

  private surface?: HTMLElement;
  private originalTouchAction = '';
  private readonly pointers = new Map<number, THREE.Vector2>();
  private orbitAzimuth = 2.46;
  private orbitTilt = 0.24;
  private orbitDistance = 8.3;
  private desiredAzimuth = this.orbitAzimuth;
  private desiredTilt = this.orbitTilt;
  private desiredDistance = this.orbitDistance;

  /** Passing the world field enables terrain avoidance for all external views. */
  constructor(private readonly trench?: ITrenchField) {}

  setMode(mode: SubCameraMode): void {
    if (this.mode === mode) return;
    this.releasePointers();
    this.mode = mode;
    this.snap = true;
    if (this.surface) this.surface.style.touchAction = mode === 'orbit' ? 'none' : this.originalTouchAction;
  }

  cycleMode(): SubCameraMode {
    this.setMode(MODES[(MODES.indexOf(this.mode) + 1) % MODES.length]);
    return this.mode;
  }

  getMode(): SubCameraMode {
    return this.mode;
  }

  setCockpitEye(localPos: THREE.Vector3, pitchRad = degToRad(-9)): void {
    this.eye.copy(localPos);
    this.eyePitch = pitchRad;
    this.snap = true;
  }

  private readonly pointerDown = (e: PointerEvent): void => {
    if (this.mode !== 'orbit' || e.button !== 0 || this.pointers.size >= 2) return;
    this.pointers.set(e.pointerId, new THREE.Vector2(e.clientX, e.clientY));
    this.surface?.setPointerCapture?.(e.pointerId);
    e.preventDefault();
  };

  private readonly pointerMove = (e: PointerEvent): void => {
    const last = this.pointers.get(e.pointerId);
    if (!last) return;
    if (this.pointers.size === 2) {
      for (const other of this.pointers.values()) {
        if (other === last) continue;
        const before = last.distanceTo(other);
        const after = Math.hypot(e.clientX - other.x, e.clientY - other.y);
        if (before > 2 && after > 2) this.desiredDistance = clamp(this.desiredDistance * before / after, 4.2, 32);
      }
    } else {
      this.desiredAzimuth += (e.clientX - last.x) * 0.008;
      this.desiredTilt = clamp(this.desiredTilt + (e.clientY - last.y) * 0.007, -1.47, 1.47);
    }
    last.set(e.clientX, e.clientY);
    e.preventDefault();
  };

  private readonly pointerUp = (e: PointerEvent): void => {
    if (this.pointers.delete(e.pointerId) && this.surface?.hasPointerCapture?.(e.pointerId)) {
      this.surface.releasePointerCapture(e.pointerId);
    }
  };

  private readonly wheel = (e: WheelEvent): void => {
    if (this.mode !== 'orbit') return;
    const pixels = e.deltaY * (e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? 400 : 1);
    this.desiredDistance = clamp(this.desiredDistance * Math.exp(pixels * 0.0011), 4.2, 32);
    e.preventDefault();
  };

  private releasePointers(): void {
    for (const id of this.pointers.keys()) {
      if (this.surface?.hasPointerCapture?.(id)) this.surface.releasePointerCapture(id);
    }
    this.pointers.clear();
  }

  attachOrbitEvents(domElement: HTMLElement): void {
    this.dispose();
    this.surface = domElement;
    this.originalTouchAction = domElement.style.touchAction;
    if (this.mode === 'orbit') domElement.style.touchAction = 'none';
    domElement.addEventListener('pointerdown', this.pointerDown);
    domElement.addEventListener('pointermove', this.pointerMove);
    domElement.addEventListener('pointerup', this.pointerUp);
    domElement.addEventListener('pointercancel', this.pointerUp);
    domElement.addEventListener('lostpointercapture', this.pointerUp);
    domElement.addEventListener('wheel', this.wheel, { passive: false });
  }

  private cockpit(dt: number, t: SubTelemetry, camera: THREE.PerspectiveCamera): void {
    const delta = degToRad(t.headingDeg - this.lastHeading);
    const turnRate = this.snap || dt <= 0 ? 0 : Math.atan2(Math.sin(delta), Math.cos(delta)) / dt;
    this.offset.subVectors(t.velocity, this.lastVelocity);
    this.rotation.copy(t.quaternion).invert();
    this.offset.applyQuaternion(this.rotation).multiplyScalar(this.snap || dt <= 0 ? 0 : 1 / dt);
    this.headTurn = damp(this.headTurn, clamp(turnRate - this.offset.x * 0.045, -1.2, 1.2), 6, dt);
    this.headLift = damp(this.headLift, clamp(-this.offset.y * 0.002, -0.019, 0.019), 5, dt);
    this.headSurge = damp(this.headSurge, clamp(-this.offset.z * 0.0032, -0.042, 0.042), 5.6, dt);

    const time = this.time;
    const shake = t.collisionImpulse * 0.014 + t.pressureStress * 0.0016 + t.nearVentIntensity * 0.0022;
    this.offset.set(
      this.headTurn * 0.029 + shake * Math.sin(time * 43),
      this.headLift + 0.004 * Math.sin(time * 1.43) + shake * Math.cos(time * 57),
      this.headSurge + 0.002 * Math.sin(time * 0.84),
    );
    camera.position.copy(this.eye).add(this.offset).applyQuaternion(t.quaternion).add(t.position);
    // Three cameras look along local -Z. The vehicle looks along +Z, with +X to port.
    this.angles.set(
      this.eyePitch + this.headSurge * 0.32 + shake * 0.68 * Math.sin(time * 51),
      Math.PI + this.headTurn * 0.026,
      -this.headTurn * 0.013 + shake * 0.48 * Math.sin(time * 38),
      'YXZ',
    );
    camera.quaternion.copy(t.quaternion).multiply(this.rotation.setFromEuler(this.angles));
    camera.up.set(0, 1, 0).applyQuaternion(camera.quaternion);
  }

  /** Shorten the spring arm at the first surface, even if the intended eye is beyond an overhang. */
  private limitArm(center: THREE.Vector3, eye: THREE.Vector3): boolean {
    if (!this.trench) return false;
    this.direction.subVectors(eye, center);
    const length = this.direction.length();
    if (length < 0.05) return false;
    this.direction.divideScalar(length);
    let previous = 0;
    let d = Math.min(1.6, length);
    for (let i = 0; i < 48; i++) {
      this.probe.copy(center).addScaledVector(this.direction, d);
      const { clearance } = this.trench.sampleWaterClearance(this.probe, this.normal);
      if (clearance <= 0.39) {
        for (let j = 0; j < 5; j++) {
          const mid = (previous + d) / 2;
          this.probe.copy(center).addScaledVector(this.direction, mid);
          if (this.trench.sampleWaterClearance(this.probe, this.normal).clearance > 0.39) previous = mid;
          else d = mid;
        }
        eye.copy(center).addScaledVector(this.direction, previous);
        return true;
      }
      if (d >= length) return false;
      previous = d;
      d = Math.min(length, d + clamp((clearance - 0.30) * 0.68, 0.13, 2.25));
    }
    eye.copy(center).addScaledVector(this.direction, previous);
    return true;
  }

  private avoidTerrain(dt: number, center: THREE.Vector3, eye: THREE.Vector3, minArm: number): void {
    if (this.snap) this.armObstructed = false;
    this.offset.subVectors(eye, center);
    // At full reverse speed the spring itself can compress against the rear of the hull.
    if (this.offset.lengthSq() < minArm * minArm) eye.copy(center).add(this.offset.setLength(minArm));
    const clipped = this.limitArm(center, eye);
    if (clipped) {
      this.clearOffset.subVectors(eye, center);
      const radius = this.clearOffset.length();
      if (radius < minArm) {
        // Fold the boom up the wall instead of driving the camera through a rear propeller.
        const deficit = minArm - radius;
        const lift = Math.sqrt(minArm * minArm - radius * radius) * Math.min(1, deficit * 1.6);
        eye.y += lift * (this.clearOffset.y < -1 ? -1 : 1);
        this.limitArm(center, eye);
        if (eye.distanceToSquared(center) < radius * radius) eye.copy(center).add(this.clearOffset);
      }
    }
    // Ease away from a ledge once it clears. The final sweep keeps the interpolated eye in water.
    if (this.armObstructed && dt > 0) {
      this.offset.subVectors(eye, center);
      this.previousArm.lerp(this.offset, 1 - Math.exp(-15 * dt));
      eye.copy(center).add(this.previousArm);
      this.limitArm(center, eye);
      this.armObstructed = clipped || this.previousArm.distanceToSquared(this.offset) > 0.0004;
    } else this.armObstructed = clipped;
    this.previousArm.subVectors(eye, center);
  }

  private external(dt: number, t: SubTelemetry, camera: THREE.PerspectiveCamera): void {
    const orbit = this.mode === 'orbit', close = this.mode === 'close';
    const yaw = -degToRad(t.headingDeg);
    const portrait = close ? clamp(0.89 / camera.aspect, 1, 1.98) : clamp(1 / camera.aspect, 1, 1.6);
    this.forward.set(0, 0, 1).applyQuaternion(t.quaternion);
    this.target.copy(t.position);
    if (orbit) {
      this.orbitAzimuth = damp(this.orbitAzimuth, this.desiredAzimuth, 13, dt);
      this.orbitTilt = damp(this.orbitTilt, this.desiredTilt, 13, dt);
      this.orbitDistance = damp(this.orbitDistance, this.desiredDistance, 13, dt);
      const radius = this.orbitDistance * portrait;
      const flat = Math.cos(this.orbitTilt) * radius;
      this.offset.set(
        Math.sin(this.orbitAzimuth) * flat, Math.sin(this.orbitTilt) * radius,
        -Math.cos(this.orbitAzimuth) * flat,
      );
    } else {
      const arm = close ? 5.65 : 9.8 + 0.055 * t.speedMs;
      this.offset.set(close ? 1.9 : 0, (close ? 1.22 : 2.62) - t.pitchRad * arm * 0.68, -arm);
      this.offset.multiplyScalar(portrait);
      this.target.addScaledVector(this.forward, close ? 0.45 - (portrait - 1) * 0.82 : 3.85);
      this.target.y += close ? 0.19 : 0.41;
    }
    this.rotation.setFromAxisAngle(THREE.Object3D.DEFAULT_UP, yaw);
    this.anchor.copy(this.offset).applyQuaternion(this.rotation).add(t.position);
    if (this.snap) {
      this.position.copy(this.anchor);
      this.focus.copy(this.target);
      this.velocity.set(0, 0, 0);
      this.focusVelocity.set(0, 0, 0);
    } else {
      follow(this.position, this.velocity, this.anchor, orbit ? 24 : close ? 12 : 7.9, dt);
      follow(this.focus, this.focusVelocity, this.target, orbit ? 27 : 15, dt);
    }
    camera.position.copy(this.position);
    const shudder = t.collisionImpulse * 0.085 + t.pressureStress * 0.004;
    camera.position.y += shudder * Math.sin(this.time * 41);
    camera.position.x += shudder * 0.65 * Math.sin(this.time * 31);
    const minArm = orbit ? 4.2 : close ? 4.9 : 6.4;
    this.avoidTerrain(dt, t.position, camera.position, minArm);
    camera.up.set(0, 1, 0);
    const arm = this.direction.subVectors(t.position, camera.position);
    const framing = THREE.MathUtils.smoothstep(arm.length(), 3.4, minArm + 1.3) *
      (orbit ? 0 : THREE.MathUtils.smoothstep(arm.normalize().dot(this.forward), 0.15, 0.9));
    camera.lookAt(this.target.copy(t.position).lerp(this.focus, framing));
    if (!orbit) camera.rotateZ(t.rollRad * (close ? -0.23 : -0.12));
  }

  update(dt: number, telemetry: SubTelemetry, camera: THREE.PerspectiveCamera): void {
    const elapsed = Number.isFinite(dt) ? clamp(dt, 0, 0.25) : 0;
    this.time += elapsed;
    if (telemetry.position.distanceToSquared(this.lastPosition) > 18 * 18) this.snap = true;
    if (this.snap) this.headTurn = this.headLift = this.headSurge = 0;
    const cockpit = this.mode === 'cockpit';
    const near = cockpit ? 0.025 : 0.085;
    const fov = cockpit ? 74 : this.mode === 'chase' ? 59 + Math.min(5, telemetry.speedMs * 0.23)
      : this.mode === 'orbit' ? 48 : 55;
    const nextFov = this.snap ? fov : damp(camera.fov, fov, 4, elapsed);
    if (Math.abs(camera.fov - nextFov) > 0.0001 || camera.near !== near) {
      camera.near = near;
      camera.fov = nextFov;
      camera.updateProjectionMatrix();
    }
    if (cockpit) this.cockpit(elapsed, telemetry, camera);
    else this.external(elapsed, telemetry, camera);
    this.lastPosition.copy(telemetry.position);
    this.lastVelocity.copy(telemetry.velocity);
    this.lastHeading = telemetry.headingDeg;
    this.snap = false;
    camera.updateMatrixWorld();
  }

  dispose(): void {
    const el = this.surface;
    if (!el) return;
    this.releasePointers();
    el.style.touchAction = this.originalTouchAction;
    el.removeEventListener('pointerdown', this.pointerDown);
    el.removeEventListener('pointermove', this.pointerMove);
    el.removeEventListener('pointerup', this.pointerUp);
    el.removeEventListener('pointercancel', this.pointerUp);
    el.removeEventListener('lostpointercapture', this.pointerUp);
    el.removeEventListener('wheel', this.wheel);
    this.surface = undefined;
  }
}
