import { MathUtils, Vector3 } from 'three';
import type { PerspectiveCamera } from 'three';
import type { CameraMode, PlayerTelemetry } from '../contracts';

const MODES: readonly CameraMode[] = ['chase', 'close', 'cockpit', 'hood', 'bumper', 'orbit'];
const { clamp, smoothstep } = MathUtils;
const Y = new Vector3(0, 1, 0);

/** Critically damped boom in the moving car frame. Absolute vehicle speed
 * never stretches the boom, even on a slow device or across the lap seam. */
export class CameraRig {
  private mode: CameraMode;
  private snap = true;
  private spring = new Vector3();
  private velocity = new Vector3();
  private aim = new Vector3();
  private target = new Vector3();
  private offset = new Vector3();
  private scratch = new Vector3();
  private forward = new Vector3();
  private direction = new Vector3();
  private right = new Vector3();
  private up = new Vector3();
  private elapsed = 0;
  private shake = 0;
  private orbitAngle = .72;
  private elevation = .245;
  private radius = 6.55;
  private idle = 0;
  private pointers = new Map<number, { x: number; y: number }>();
  private cockpitEye = new Vector3(.397, 1.245, -.165);
  private cockpitLookBias = 0;
  private cockpitRoll = 0;
  private cockpitPitch = 0;
  private events?: AbortController;
  private element?: HTMLElement;
  private touchAction = '';

  constructor(mode: CameraMode = 'chase') { this.mode = mode; }

  setMode(mode: CameraMode) {
    if (this.mode === mode) return;
    this.mode = mode;
    this.snap = true;
    this.idle = 0;
    this.pointers.clear();
    if (this.element) this.element.style.touchAction = mode === 'orbit' ? 'none' : this.touchAction;
  }

  cycleMode(): CameraMode {
    this.setMode(MODES[(MODES.indexOf(this.mode) + 1) % MODES.length]);
    return this.mode;
  }

  getMode(): CameraMode { return this.mode; }

  setCockpitEye(localEye: Vector3) {
    this.cockpitEye.copy(localEye);
  }

  attachOrbitEvents(domElement: HTMLElement) {
    this.dispose();
    this.element = domElement;
    this.touchAction = domElement.style.touchAction;
    if (this.mode === 'orbit') domElement.style.touchAction = 'none';
    this.events = new AbortController();
    const signal = this.events.signal;
    const span = () => {
      const [a, b] = this.pointers.values();
      return a && b ? Math.max(2, Math.hypot(a.x-b.x, a.y-b.y)) : 0;
    };
    domElement.addEventListener('pointerdown', event => {
      if (this.mode !== 'orbit' || event.button !== 0) return;
      this.pointers.set(event.pointerId, { x: event.clientX, y: event.clientY });
      domElement.setPointerCapture?.(event.pointerId);
      this.idle = 0;
    }, { signal });
    domElement.addEventListener('pointermove', event => {
      const p = this.pointers.get(event.pointerId);
      if (!p || this.mode !== 'orbit') return;
      const dx = event.clientX - p.x, dy = event.clientY - p.y;
      const before = span();
      p.x = event.clientX;
      p.y = event.clientY;
      if (before) {
        this.radius = clamp(this.radius * before/span(), 3.55, 13.5);
      } else {
        this.orbitAngle -= dx * .007;
        this.elevation = clamp(this.elevation + dy*.0058, -.018, 1.39);
      }
      this.idle = 0;
    }, { signal });
    const end = (event: PointerEvent) => { this.pointers.delete(event.pointerId); };
    for (const event of ['pointerup', 'pointercancel', 'lostpointercapture'] as const) {
      domElement.addEventListener(event, end, { signal });
    }
    domElement.addEventListener('wheel', event => {
      if (this.mode !== 'orbit') return;
      event.preventDefault();
      this.idle = 0;
      const scale = event.deltaMode === 1 ? .035 : .0011;
      this.radius = clamp(this.radius*Math.exp(event.deltaY*scale), 3.55, 13.5);
    }, { passive: false, signal });
  }

  private damp(dt: number, frequency: number) {
    if (this.snap) {
      this.spring.copy(this.offset);
      this.velocity.setScalar(0);
      this.aim.copy(this.target);
      return;
    }
    // Exact critical-damping solution. Independent of the render frame rate.
    const decay = Math.exp(-frequency*dt);
    this.spring.sub(this.offset);
    this.scratch.copy(this.velocity).addScaledVector(this.spring, frequency);
    this.spring.addScaledVector(this.scratch, dt).multiplyScalar(decay).add(this.offset);
    this.velocity.addScaledVector(this.scratch, -frequency*dt).multiplyScalar(decay);
    this.aim.lerp(this.target, 1 - Math.exp(-frequency*dt));
  }

  update(dt: number, t: PlayerTelemetry, camera: PerspectiveCamera) {
    dt = clamp(dt, 0, .18);
    this.elapsed += dt;
    const speed = smoothstep(t.speedKmh, 0, 320);
    const portrait = clamp(1/camera.aspect - .86, 0, 1.65);
    const { forward, direction, right, up, offset, target } = this;
    forward.set(0, 0, 1).applyQuaternion(t.worldQuaternion);
    up.copy(Y).applyQuaternion(t.worldQuaternion);
    right.crossVectors(forward, up).normalize();
    direction.copy(forward);
    let fov = 56 + 18*speed;
    let frequency = 12.5;
    const fixed = this.mode === 'hood' || this.mode === 'bumper' || this.mode === 'cockpit';
    if (this.mode === 'orbit') {
      if (!this.pointers.size && (this.idle += dt) > 3) this.orbitAngle += dt*.105;
      const radius = this.radius*(1 + .71*portrait);
      const distance = Math.cos(this.elevation)*radius;
      target.copy(up).multiplyScalar(.76);
      offset.copy(target).addScaledVector(forward, -Math.cos(this.orbitAngle)*distance)
        .addScaledVector(right, Math.sin(this.orbitAngle)*distance)
        .addScaledVector(up, Math.sin(this.elevation)*radius);
      fov = 44;
      frequency = 27;
    } else if (this.mode === 'cockpit') {
      // Authentic LHD driver's eye inside the Mercedes-AMG GT 63 S cabin:
      // +X is driver-left (-right), +Y is up, +Z is forward.
      this.cockpitLookBias = MathUtils.damp(this.cockpitLookBias, -t.steerAngle * 0.48 - t.slipAngle * 0.55, 8.5, dt);
      this.cockpitRoll = MathUtils.damp(this.cockpitRoll, t.bodyRoll, 16, dt);
      this.cockpitPitch = MathUtils.damp(this.cockpitPitch, t.bodyPitch, 16, dt);
      const eyeX = this.cockpitEye.x;
      const eyeY = this.cockpitEye.y + t.suspensionOffset * .85;
      // Subtle head push-back on acceleration, lean forward under braking
      const headZ = this.cockpitEye.z + clamp(this.cockpitPitch * 0.45, -0.025, 0.025);
      offset.copy(forward).multiplyScalar(headZ)
        .addScaledVector(right, -eyeX + clamp(this.cockpitRoll * 0.35, -0.022, 0.022))
        .addScaledVector(up, eyeY);
      target.copy(offset)
        .addScaledVector(forward, 26)
        .addScaledVector(right, this.cockpitLookBias * 5.2)
        .addScaledVector(up, -3.75 - 15 * this.cockpitPitch);
      fov = 72 + speed * 5 + portrait * 12;
    } else if (fixed) {
      const hood = this.mode === 'hood';
      const height = (hood ? 1.225 : .49) + t.suspensionOffset*.55;
      offset.copy(forward).multiplyScalar(hood ? .71 : 2.595).addScaledVector(up, height);
      target.copy(offset).addScaledVector(forward, 32)
        .addScaledVector(up, (hood ? -2.2 : -.30) - 17*t.bodyPitch);
      fov = (hood ? 65 : 69) + speed*12 + portrait*4;
    } else {
      const close = this.mode === 'close';
      // Follow the path more closely than the rear quarter panels. Opposite
      // lock leaves the flank visible and the road in the middle of the frame.
      if (t.speedMs > 1) {
        this.scratch.copy(t.worldVelocity).normalize();
        direction.lerp(this.scratch, close ? .62 : .86).normalize();
      }
      const arm = (close ? 5.55 : 6.92) + (close ? .13 : .31)*speed + 1.75*portrait;
      const height = (close ? 1.49 : 2.24) + .24*speed + .29*portrait;
      offset.copy(direction).multiplyScalar(-arm)
        .addScaledVector(up, height + t.suspensionOffset*.32)
        .addScaledVector(right, -t.slipAngle*(close ? .66 : 1.08));
      target.copy(direction).multiplyScalar((close ? 5.2 : 6.65) + 2.35*speed)
        .addScaledVector(up, (close ? .79 : .86) + .08*speed);
      frequency = close ? 17 : 13;
      if (close) fov = 55 + 15*speed;
    }

    if (fixed) {
      this.spring.copy(offset);
      this.aim.copy(target);
    } else this.damp(dt, frequency);
    this.shake = Math.max(t.collisionImpulse, this.shake*Math.exp(-7.8*dt));
    camera.position.copy(t.worldPosition).add(this.spring);
    this.scratch.copy(t.worldPosition).add(this.aim);
    if (this.mode !== 'orbit') {
      const noise = this.elapsed;
      const vibration = speed*speed*(fixed ? .004 : .008) + .133*this.shake;
      camera.position.addScaledVector(up, vibration*(Math.sin(97*noise) + .36*Math.sin(156*noise)))
        .addScaledVector(right, .66*vibration*Math.sin(83*noise));
      this.scratch.addScaledVector(right, .29*this.shake*Math.cos(69*noise));
    }
    camera.up.copy(up).lerp(Y, this.mode === 'cockpit' ? .05 : fixed ? .12 : .48).normalize();
    camera.lookAt(this.scratch);
    const desiredNear = this.mode === 'cockpit' ? .045 : .09;
    const next = this.snap ? fov : MathUtils.damp(camera.fov, fov, 5.2, dt);
    if (Math.abs(next - camera.fov) > .001 || Math.abs(camera.near - desiredNear) > .005) {
      camera.fov = next;
      camera.near = desiredNear;
      camera.updateProjectionMatrix();
    }
    this.snap = false;
  }

  dispose() {
    this.events?.abort();
    this.pointers.clear();
    if (this.element) this.element.style.touchAction = this.touchAction;
    this.element = undefined;
  }
}
