import { MathUtils, PerspectiveCamera, Quaternion, Vector3 } from 'three';
import type { ZeroGPhysics } from './ZeroGPhysics';

export const CAMERAS = ['chase', 'close', 'orbit', 'cockpit'] as const;
export type CameraMode = typeof CAMERAS[number];
const UP = new Vector3(0, 1, 0);
const X = new Vector3(1, 0, 0);
const REVERSE = new Quaternion().setFromAxisAngle(UP, Math.PI);
const origin = new Vector3();

export class SpaceCameraRig {
  readonly camera = new PerspectiveCamera(56, 1, .08, 1550);
  readonly cockpitEye = new Vector3(0, .70, .145);
  readonly cockpitPitch = 13;
  mode: CameraMode = 'chase';
  private orbitYaw = -.62;
  private orbitElevation = .27;
  private orbitDistance = 10;
  private orbitSpeedX = 0;
  private orbitSpeedY = 0;
  private aim = new Vector3();
  private local = new Vector3();
  private q = new Quaternion();
  private aspect = 1;

  setCamera(mode: CameraMode) {
    if (!CAMERAS.includes(mode)) return;
    this.mode = mode;
    this.orbitSpeedX = this.orbitSpeedY = 0;
    this.resize(this.aspect);
  }

  cycle() {
    this.setCamera(CAMERAS[(CAMERAS.indexOf(this.mode) + 1) % CAMERAS.length]);
  }

  resize(aspect: number) {
    const camera = this.camera;
    this.aspect = camera.aspect = aspect;
    // Keep the ship and the scope inside a portrait display.
    const narrow = MathUtils.clamp((1.14 - aspect) * 1.42, 0, 1);
    camera.fov = this.mode === 'cockpit' ? 60 :
      (this.mode === 'close' ? 62 : this.mode === 'orbit' ? 51 : 56) + narrow * 18;
    camera.near = this.mode === 'cockpit' ? .01 : .075;
    camera.updateProjectionMatrix();
  }

  orbit(x: number, y: number) {
    this.orbitYaw += x;
    this.orbitElevation = MathUtils.clamp(this.orbitElevation + y, -1.46, 1.46);
    this.orbitSpeedX = x * 6;
    this.orbitSpeedY = y * 6;
  }

  zoom(delta: number) {
    this.orbitDistance = MathUtils.clamp(this.orbitDistance * Math.exp(delta * .0011), 5.3, 42);
  }

  update(ship: ZeroGPhysics, dt: number) {
    const camera = this.camera;
    const t = ship.elapsed;
    const vibration = ship.shake * .085 + ship.throttle * .003;
    const portrait = MathUtils.clamp((1 - this.aspect) * 1.8, 0, 1);
    const local = this.local;
    if (this.mode === 'orbit') {
      this.orbitYaw += this.orbitSpeedX * dt;
      this.orbitElevation = MathUtils.clamp(this.orbitElevation + this.orbitSpeedY * dt, -1.46, 1.46);
      this.orbitSpeedX *= Math.exp(-8 * dt);
      this.orbitSpeedY *= Math.exp(-8 * dt);
      const d = this.orbitDistance * (1 + portrait * .42);
      const r = d * Math.cos(this.orbitElevation);
      local.set(Math.sin(this.orbitYaw) * r, Math.sin(this.orbitElevation) * d, -Math.cos(this.orbitYaw) * r);
      camera.up.copy(UP).applyQuaternion(ship.orientation);
      camera.position.copy(local).applyQuaternion(ship.orientation).add(ship.position);
      camera.lookAt(this.aim.copy(origin).add(ship.position));
    } else {
      let pitch: number;
      if (this.mode === 'cockpit') {
        local.copy(this.cockpitEye);
        // The +Z nose reversal converts local +13° to camera pitch −13°.
        pitch = MathUtils.degToRad(this.cockpitPitch);
      } else if (this.mode === 'close') {
        local.set(.86 - .86 * portrait, 2.1, -6.7 - 3 * portrait);
        pitch = .124;
      } else {
        local.set(0, 3.62 + portrait * .58, -10.85 - 2.85 * portrait);
        pitch = .108;
      }
      local.x += vibration * Math.cos(t * 79);
      local.y += vibration * Math.sin(t * 91);
      camera.position.copy(local).applyQuaternion(ship.orientation).add(ship.position);
      camera.quaternion.copy(ship.orientation)
        .multiply(this.q.setFromAxisAngle(X, pitch + vibration * .073 * Math.sin(t * 78)))
        .multiply(REVERSE);
      camera.up.copy(UP).applyQuaternion(ship.orientation);
    }
    camera.updateMatrixWorld(true);
  }
}
