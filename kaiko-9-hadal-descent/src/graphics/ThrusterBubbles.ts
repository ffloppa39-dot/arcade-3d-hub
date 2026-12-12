import * as THREE from 'three';
import type { GraphicsQuality, LoadedSubRig, SubTelemetry } from '../contracts';

const rates = { low: 9, medium: 18, high: 32, ultra: 48 };
const lifetime = 1.8;
const capacity = Math.ceil(lifetime * rates.ultra) * 4;

function stream(size: number) {
  return new THREE.BufferAttribute(new Float32Array(capacity * size), size)
    .setUsage(THREE.DynamicDrawUsage);
}

// Store birth state in world space. Only newly emitted bubbles need CPU writes.
// The points remain children of the vehicle for visibility and scene teardown.
export class ThrusterBubbles {
  private readonly position = stream(3);
  private readonly velocity = stream(3);
  private readonly birth = stream(2);
  private readonly origin = new THREE.Vector3();
  private readonly jet = new THREE.Vector3();
  private readonly viewport = new THREE.Vector4();
  private readonly material = new THREE.ShaderMaterial({
    transparent: true, depthWrite: false, blending: THREE.AdditiveBlending,
    uniforms: {
      seconds: { value: 0 }, brightness: { value: 1 },
      heightPx: { value: 720 }, life: { value: lifetime },
    },
    vertexShader: /* glsl */ `
      attribute vec3 velocity;
      attribute vec2 birth;
      uniform float seconds, heightPx, life;
      varying float opacity;
      void main() {
        float age = seconds - birth.x;
        float t = age / life;
        if (t >= 1.0 || t < 0.0) {
          gl_Position = vec4(2., 2., 2., 1.);
          gl_PointSize = 1.;
          opacity = 0.;
          return;
        }
        vec3 p = position + velocity * (1. - exp(-1.5 * age)) / 1.5;
        p.y += age * (.14 + .32 * age);
        p.xz += .055 * t * sin(vec2(7., 5.) * age + birth.y * 80.);
        vec4 eye = viewMatrix * vec4(p, 1.);
        gl_Position = projectionMatrix * eye;
        float diameter = (.014 + .027 * birth.y) * (1. + 1.6 * t);
        float size = diameter * heightPx * projectionMatrix[1][1] / max(.01, -2. * eye.z);
        gl_PointSize = clamp(size, 1.5, 36.);
        opacity = smoothstep(0., .055, t) * (1. - smoothstep(.22, 1., t))
                * min(1., size / 1.5) * smoothstep(.3, 1.5, -eye.z);
      }
    `,
    fragmentShader: /* glsl */ `
      uniform float brightness;
      varying float opacity;
      void main() {
        vec2 p = gl_PointCoord * 2. - 1.;
        float r = length(p);
        float rim = exp(-36. * (r - .68) * (r - .68));
        vec2 glint = p + vec2(.32, .42);
        float light = .09 + .32 * rim + .67 * exp(-19. * dot(glint, glint));
        gl_FragColor = vec4(.46, .85, 1., brightness * opacity * light * (1. - smoothstep(.72, 1., r)));
        #include <tonemapping_fragment>
        #include <colorspace_fragment>
      }
    `,
  });
  private readonly points: THREE.Points;
  private readonly outlets: { node: THREE.Object3D; offset: number; radius: number }[];
  private rate = rates.high;
  private cursor = 0;
  private carry = 0;
  private last = -Infinity;

  constructor(rig: LoadedSubRig) {
    this.outlets = rig.thrusters.map(node => ({
      node,
      offset: node.getObjectByName(node.name.replace('Thruster_', 'Prop_'))?.position.x ?? 0,
      radius: node.name.startsWith('Thruster_F') ? 0.308 : 0.375,
    }));
    this.birth.array.fill(-10);
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', this.position);
    geometry.setAttribute('velocity', this.velocity);
    geometry.setAttribute('birth', this.birth);
    this.points = new THREE.Points(geometry, this.material);
    this.points.name = 'K9_Cavitation';
    this.points.frustumCulled = false;
    this.points.visible = false;
    this.points.onBeforeRender = renderer => {
      this.material.uniforms.heightPx.value = renderer.getCurrentViewport(this.viewport).w;
    };
    rig.root.add(this.points);
  }

  setQuality(quality: GraphicsQuality) {
    this.rate = rates[quality];
  }

  update(t: SubTelemetry, dt: number) {
    const u = this.material.uniforms;
    const now = u.seconds.value += dt;
    u.brightness.value = t.silentRunning ? 0.14 : 0.85;
    this.points.visible = now - this.last < lifetime;
    const heave = Math.abs(t.heaveLoad);
    if (t.thrusterLoad <= 0.08 && heave <= 0.1) {
      this.carry = 0;
      return;
    }
    const load = Math.max(t.thrusterLoad, heave);
    this.carry += Math.min(dt, 0.1) * this.rate * (0.3 + 0.7 * load);
    const count = Math.floor(this.carry);
    if (!count) return;
    this.carry -= count;
    this.last = now;
    this.points.visible = true;
    for (const { node, offset, radius } of this.outlets) {
      node.updateWorldMatrix(true, false);
      for (let i = 0; i < count; i++) {
        const angle = Math.random() * 2 * Math.PI;
        const r = radius * (0.19 + 0.53 * Math.random());
        const x = Math.cos(angle) * r, y = Math.sin(angle) * r;
        this.origin.set(offset + x, y, -radius * 1.03).applyMatrix4(node.matrixWorld);
        this.jet.set(x, y, -1).transformDirection(node.matrixWorld)
          .multiplyScalar(1.3 + load * (2.6 + 1.8 * Math.random()));
        this.position.setXYZ(this.cursor, this.origin.x, this.origin.y, this.origin.z);
        this.velocity.setXYZ(this.cursor, this.jet.x, this.jet.y, this.jet.z);
        this.birth.setXY(this.cursor, now, Math.random());
        this.cursor = (this.cursor + 1) % capacity;
      }
    }
    this.position.needsUpdate = this.velocity.needsUpdate = this.birth.needsUpdate = true;
  }
}
