import * as THREE from 'three';
import type { GraphicsQuality } from '../contracts';

const population = { low: 3500, medium: 6500, high: 10000, ultra: 16500 };

/** Stable world-space motes. Only the wrap centre follows the camera. */
export class MarineSnow {
  readonly points: THREE.Points<THREE.BufferGeometry, THREE.ShaderMaterial>;
  private previous?: THREE.Vector3;
  private readonly velocity = new THREE.Vector3();
  private readonly flow = new THREE.Vector3();
  private readonly uniforms = {
    elapsed: { value: 0 },
    heightPx: { value: 720 },
    submarine: { value: new THREE.Vector3() },
    velocity: { value: this.velocity },
    forward: { value: new THREE.Vector3(0, 0, 1) },
    lampTint: { value: new THREE.Color(0xc9f3ff) },
    lampPower: { value: 0 },
  };

  constructor(scene: THREE.Scene, quality: GraphicsQuality = 'high') {
    let state = 936177;
    const random = () => {
      state = (Math.imul(1664525, state) + 1013904223) >>> 0;
      return state / 4294967296;
    };
    const positions = new Float32Array(population.ultra * 3);
    const seeds = new Float32Array(population.ultra * 2);
    for (let i = 0; i < population.ultra; ++i) {
      positions.set([random(), random(), random()], i * 3);
      seeds.set([random(), random()], i * 2);
    }
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', new THREE.BufferAttribute(positions, 3));
    geometry.setAttribute('aSeeds', new THREE.BufferAttribute(seeds, 2));
    const material = new THREE.ShaderMaterial({
      name: 'Bathypelagic motes',
      uniforms: this.uniforms,
      transparent: true,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
      vertexShader: /* glsl */ `
        attribute vec2 aSeeds;
        uniform float elapsed, heightPx, lampPower;
        uniform vec3 submarine, velocity, forward, lampTint;
        varying vec3 vTint;
        varying float vOpacity;
        void main() {
          float phase = aSeeds.x * 62.83;
          float bio = step(0.922, aSeeds.y);
          float nearField = step(0.66, aSeeds.x);
          vec3 span = mix(vec3(84., 64., 84.), vec3(25., 22., 25.), nearField);
          vec3 drift = vec3(0.074, -0.027 - 0.092 * aSeeds.y + 0.092 * bio, 0.033);
          vec3 p = span * position + drift * elapsed;
          p.x += 0.51 * sin(phase + p.y * 0.21 + elapsed * 0.23);
          p.z += 0.67 * cos(p.x * 0.34 + elapsed * 0.17 - phase);
          p.y += 0.26 * sin(phase + 0.36 * elapsed);
          vec3 local = mod(p - cameraPosition + 0.5 * span, span) - 0.5 * span;
          vec3 world = cameraPosition + local;
          vec3 rel = world - submarine;
          float proximity = length(rel);
          float wake = 1.0 - smoothstep(2.0, 9.0, proximity);
          world += wake * (0.14 * velocity + 0.08 * cross(velocity, rel) / max(1.0, proximity));
          vec4 view = viewMatrix * vec4(world, 1.);
          float dist = length(local);
          float range = length(local / span);
          float fade = (1.0 - smoothstep(0.34, 0.5, range))
            * smoothstep(0.85, 3.0, dist) * smoothstep(2.45, 3.8, proximity);
          float shaft = smoothstep(0.893, 0.983, dot(rel / max(0.01, proximity), forward))
            * lampPower * (1.0 - smoothstep(6.0, 42.0, proximity));
          float twinkle = 0.58 + 0.42 * sin(phase + elapsed * (1.15 + aSeeds.y));
          float lit = 0.062 + 0.073 * twinkle + 0.48 * shaft * (0.42 + twinkle);
          vec3 dust = mix(vec3(0.32, 0.52, 0.72), lampTint, shaft) * lit;
          vec3 plankton = mix(vec3(0.016, 0.48, 1.0), vec3(0.014, 1.0, 0.69), aSeeds.x)
            * (0.29 + 1.32 * twinkle + 0.7 * shaft + wake * length(velocity) * 0.09);
          vTint = mix(dust, plankton, bio);
          vOpacity = fade * (0.36 + aSeeds.y * 0.64);
          float radius = (0.015 + 0.024 * aSeeds.x + 0.038 * bio) * heightPx;
          gl_PointSize = clamp(radius / max(1.0, -view.z), 1.12, 6.0 + 6.0 * bio);
          gl_Position = projectionMatrix * view;
        }
      `,
      fragmentShader: /* glsl */ `
        varying vec3 vTint;
        varying float vOpacity;
        void main() {
          vec2 p = gl_PointCoord * 2.0 - 1.0;
          float r2 = dot(p,p);
          float halo = max(0.0, 1.0 - r2);
          float falloff = halo * (0.23 + 0.77 * halo * halo);
          gl_FragColor = vec4(vTint, falloff * vOpacity);
          #include <tonemapping_fragment>
          #include <colorspace_fragment>
        }
      `,
    });
    this.points = new THREE.Points(geometry, material);
    this.points.name = 'Marine snow · plankton';
    this.points.frustumCulled = false;
    this.points.renderOrder = 3;
    this.applyQuality(quality);
    scene.add(this.points);
  }

  applyQuality(quality: GraphicsQuality): void {
    this.points.geometry.setDrawRange(0, population[quality]);
  }

  resize(heightPx: number): void {
    this.uniforms.heightPx.value = heightPx;
  }

  update(dt: number, subPos: THREE.Vector3, lamp?: THREE.SpotLight): void {
    const u = this.uniforms;
    u.elapsed.value += dt;
    u.submarine.value.copy(subPos);
    if (!this.previous) this.previous = subPos.clone();
    if (dt > 0) {
      this.flow.subVectors(subPos, this.previous).divideScalar(dt).clampLength(0, 15);
      this.velocity.lerp(this.flow, 1 - Math.exp(-dt * 5.5));
    }
    this.previous.copy(subPos);
    if (lamp) {
      lamp.target.getWorldPosition(u.forward.value);
      lamp.getWorldPosition(this.flow);
      u.forward.value.sub(this.flow).normalize();
      u.lampTint.value.copy(lamp.color);
    }
    u.lampPower.value = lamp?.visible ? Math.min(1, lamp.intensity / 1800) : 0;
  }

  dispose(): void {
    this.points.removeFromParent();
    this.points.geometry.dispose();
    this.points.material.dispose();
  }
}
