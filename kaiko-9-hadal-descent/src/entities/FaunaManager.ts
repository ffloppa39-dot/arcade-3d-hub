import * as THREE from 'three';
import type { GraphicsQuality, ITrenchField } from '../contracts';

const FISH_PER_SHOAL = 60;
const LEVEL = { low: 0.35, medium: 0.65, high: 1, ultra: 1 };

// Priority order keeps both depth zones populated when the quality setting changes.
const CROWNS = [
  [-9.5, -14.4, 16.6], [36, -42, 74], [5, -108, 153], [38, -161, 84], [-16, -201, -5],
  [14.5, -20, 26], [17, -80, 121], [-46, -118, 167], [12, -184, 31], [31, -10, 43],
  [-10, -40, 61], [4, -61, 90], [-16, -84, 113], [6, -146, 119],
];
const NURSERIES = [[4.5, -13.4, 17.8], [15, -58, 91], [-6, -122, 136], [24, -175, 49]];
const AURA = [0x72e7ff, 0xff66bd, 0xafa0ff, 0x5dfff2];

interface Jelly {
  root: THREE.Group;
  home: THREE.Vector3;
  phase: number;
  bell?: THREE.Object3D;
  tendrils?: THREE.Object3D;
  bellScale?: THREE.Vector3;
  tentacleScale?: THREE.Vector3;
  halo: THREE.Sprite;
}

interface Fish {
  position: THREE.Vector3;
  velocity: THREE.Vector3;
  force: THREE.Vector3;
  size: number;
  phase: number;
}

interface Batch {
  mesh: THREE.InstancedMesh;
  bind: THREE.Matrix4;
}

interface Shoal {
  index: number;
  home: THREE.Vector3;
  center: THREE.Vector3;
  flow: THREE.Vector3;
  fish: Fish[];
  batches: Batch[];
  lights: { material: THREE.MeshStandardMaterial; strength: number }[];
  count: number;
  sleeping: boolean;
}

// A soft additive halo avoids allocating a separate dynamic point light for every medusa.
function makeHalo(): THREE.DataTexture {
  const size = 64;
  const pixels = new Uint8Array(size * size * 4);
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const r = Math.hypot(x + 0.5 - size / 2, y + 0.5 - size / 2) / (size / 2);
      const base = (y * size + x) * 4;
      pixels[base] = pixels[base + 1] = pixels[base + 2] = 255;
      pixels[base + 3] = 255 * Math.max(0, 1 - r) ** 2 * Math.exp(-2 * r * r);
    }
  }
  const texture = new THREE.DataTexture(pixels, size, size);
  texture.magFilter = texture.minFilter = THREE.LinearFilter;
  texture.needsUpdate = true;
  return texture;
}

/** Four local boids simulations. Each GLB primitive is drawn once per shoal. */
export class FaunaManager {
  private readonly group = new THREE.Group();
  private readonly jellies: Jelly[] = [];
  private readonly shoals: Shoal[] = [];
  private readonly pose = new THREE.Object3D();
  private readonly transform = new THREE.Matrix4();
  private readonly delta = new THREE.Vector3();
  private readonly alignment = new THREE.Vector3();
  private readonly cohesion = new THREE.Vector3();
  private readonly normal = new THREE.Vector3();
  private haloTexture?: THREE.DataTexture;
  private quality: GraphicsQuality = 'high';
  private time = 0;

  constructor(private readonly trench?: ITrenchField) {
    this.group.name = 'PelagicFauna';
  }

  init(jellyTemplate: THREE.Object3D, fishTemplate: THREE.Object3D): void {
    this.clear();
    this.time = 0;
    this.haloTexture = makeHalo();
    for (let i = 0; i < CROWNS.length; i++) {
      const specimen = jellyTemplate.clone(true);
      const root = new THREE.Group();
      root.name = 'CrownJelly_' + (i + 1);
      root.add(specimen);
      const phase = i * 2.39996;
      root.scale.setScalar(0.91 + 0.16 * Math.cos(phase));
      const home = new THREE.Vector3().fromArray(CROWNS[i]);
      const bell = specimen.getObjectByName('Bell');
      const tendrils = specimen.getObjectByName('Tentacles');
      const halo = new THREE.Sprite(new THREE.SpriteMaterial({
        map: this.haloTexture, color: AURA[i % AURA.length], transparent: true,
        blending: THREE.AdditiveBlending, depthWrite: false, toneMapped: false,
      }));
      halo.position.y = 1.91;
      root.add(halo);
      this.group.add(root);
      this.jellies.push({
        root, home, phase, bell, tendrils, halo, bellScale: bell?.scale.clone(), tentacleScale: tendrils?.scale.clone(),
      });
    }

    // Clone the hierarchy for bind matrices. Geometry, textures and all unmodified materials stay shared.
    const source = fishTemplate.clone(true);
    source.updateMatrixWorld(true);
    for (let i = 0; i < NURSERIES.length; i++) {
      const school: Shoal = {
        index: i, home: new THREE.Vector3().fromArray(NURSERIES[i]),
        center: new THREE.Vector3(), flow: new THREE.Vector3(),
        fish: [], batches: [], lights: [], count: 0, sleeping: false,
      };
      this.schoolPath(school);
      const materialFor = (original: THREE.Material): THREE.Material => {
        if (!(original instanceof THREE.MeshStandardMaterial) || !/FishBiolum/i.test(original.name)) return original;
        const material = original.clone();
        school.lights.push({ material, strength: material.emissiveIntensity });
        return material;
      };
      source.traverse(node => {
        if (!(node instanceof THREE.Mesh)) return;
        const material = Array.isArray(node.material) ? node.material.map(materialFor) : materialFor(node.material);
        const mesh = new THREE.InstancedMesh(node.geometry, material, FISH_PER_SHOAL);
        mesh.name = 'Lanternfish_' + (i + 1) + '_' + node.name;
        mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
        mesh.boundingSphere = new THREE.Sphere(school.center, 19);
        school.batches.push({ mesh, bind: node.matrixWorld.clone() });
        this.group.add(mesh);
      });
      const tint = new THREE.Color();
      for (let j = 0; j < FISH_PER_SHOAL; j++) {
        const phase = j * 2.39996 + i * 1.714;
        school.fish.push({
          position: new THREE.Vector3(), velocity: new THREE.Vector3(), force: new THREE.Vector3(),
          size: 0.81 + 0.23 * Math.sin(phase * 13.75) + 0.17 * Math.cos(phase * 7), phase,
        });
        tint.setRGB(0.82 + 0.18 * Math.cos(phase), 0.90 + 0.1 * Math.sin(phase), 1);
        for (const { mesh } of school.batches) mesh.setColorAt(j, tint);
      }
      this.shoals.push(school);
    }
    this.setQuality(this.quality);
  }

  addToScene(scene: THREE.Scene): void {
    if (this.group.parent !== scene) scene.add(this.group);
  }

  setQuality(q: GraphicsQuality): void {
    this.quality = q;
    const crowns = Math.round(CROWNS.length * LEVEL[q]);
    const count = Math.round(FISH_PER_SHOAL * LEVEL[q]);
    this.jellies.forEach((jelly, i) => {
      jelly.root.visible = i < crowns;
      if (jelly.root.visible) this.drift(jelly);
    });
    for (const school of this.shoals) {
      for (let i = school.count; i < count; i++) this.placeFish(school, i);
      school.count = count;
      for (const { mesh } of school.batches) mesh.count = count;
      this.upload(school);
    }
  }

  private drift(jelly: Jelly): void {
    const { phase, root, home, bell, tendrils, bellScale, tentacleScale, halo } = jelly;
    const t = this.time;
    const beat = (1.55 + 0.18 * Math.cos(phase)) * t + phase;
    const pulse = 0.72 * Math.sin(beat) + 0.28 * Math.sin(2 * beat + 0.6);
    root.position.set(
      home.x + 1.85 * Math.sin(t * 0.17 + phase),
      home.y + 1.55 * Math.sin(t * 0.38 + phase) - 0.16 * Math.cos(beat),
      home.z + 1.52 * Math.cos(t * 0.14 + phase),
    );
    root.rotation.set(0.113 * Math.sin(t * 0.43 + phase), phase + t * 0.086, 0.125 * Math.cos(t * 0.33 - phase));
    if (bell && bellScale) {
      const width = 1 - pulse * 0.082;
      bell.scale.set(bellScale.x * width, bellScale.y * (1 + 0.065 * pulse), bellScale.z * width);
    }
    if (tendrils && tentacleScale) {
      const stretch = 1 + 0.042 * Math.sin(beat - 0.76);
      tendrils.scale.set(tentacleScale.x, tentacleScale.y * stretch, tentacleScale.z);
      tendrils.rotation.x = 0.048 * Math.sin(beat * 0.67);
      tendrils.rotation.z = 0.052 * Math.cos(beat * 0.72 + phase);
    }
    halo.scale.setScalar(8.2 + pulse * 0.9);
    halo.material.opacity = 0.22 + pulse * 0.075;
  }

  private schoolPath(school: Shoal): void {
    const t = this.time * 0.218 + school.index * 1.89;
    const base = school.home;
    school.center.set(base.x + 9 * Math.sin(t), base.y + 1.65 * Math.sin(t * 0.73), base.z + 6.2 * Math.cos(t));
    school.flow.set(1.962 * Math.cos(t), 0.263 * Math.cos(t * 0.73), -1.352 * Math.sin(t));
  }

  private placeFish(school: Shoal, i: number): void {
    const fish = school.fish[i], phase = fish.phase;
    const radius = 1.35 + (i * 0.754877666 % 1) * 5.75;
    fish.position.set(Math.cos(phase) * radius, 1.95 * Math.sin(phase * 8.7), Math.sin(phase) * radius * 0.64);
    fish.position.add(school.center);
    fish.velocity.copy(school.flow);
    fish.velocity.y += Math.cos(phase) * 0.23;
  }

  private flock(school: Shoal, sub: THREE.Vector3, dt: number): void {
    const { fish, center, flow, count } = school;
    const nearBank = this.trench && this.trench.sampleWaterClearance(center, this.normal).clearance < 16;
    // Compute the steering forces from one common frame before advancing any boid.
    for (let i = 0; i < count; i++) {
      const { position: p, velocity: v, force: a, phase } = fish[i];
      a.subVectors(center, p).multiplyScalar(0.15);
      a.y *= 2.45;
      a.addScaledVector(flow, 0.74).addScaledVector(v, -0.74);
      this.cohesion.set(0, 0, 0);
      this.alignment.set(0, 0, 0);
      let neighbors = 0;
      for (let j = 0; j < count; j++) {
        if (i === j) continue;
        const other = fish[j];
        this.delta.subVectors(other.position, p);
        const sq = this.delta.lengthSq();
        if (sq > 18) continue;
        this.cohesion.add(this.delta);
        this.alignment.add(other.velocity);
        neighbors++;
        if (sq < 2.89) a.addScaledVector(this.delta, -2.75 * (1 - sq / 2.89) / Math.max(0.08, sq));
      }
      if (neighbors > 0) {
        a.addScaledVector(this.cohesion, 0.21 / neighbors);
        a.addScaledVector(this.alignment, 0.82 / neighbors).addScaledVector(v, -0.82);
      }
      a.y += 0.21 * Math.sin(1.89 * this.time + phase);
      a.x += 0.24 * Math.cos(this.time * 1.71 + phase);
      this.delta.subVectors(p, sub);
      const distance = this.delta.length();
      if (distance < 12) {
        const flee = (1 - distance / 12) ** 2;
        a.addScaledVector(this.delta, 21 * flee / Math.max(0.1, distance));
        a.y += (i % 2 ? -1 : 1) * 4.9 * flee;
      }
      a.clampLength(0, 13);
    }

    for (let i = 0; i < count; i++) {
      const { position: p, velocity: v } = fish[i];
      v.addScaledVector(fish[i].force, dt).clampLength(0, 5.8);
      p.addScaledVector(v, dt);
      this.delta.subVectors(p, sub);
      if (this.delta.lengthSq() < 2.85 ** 2) {
        if (this.delta.lengthSq() < 1e-6) this.delta.set(i % 2 ? -1 : 1, 0, 0);
        this.delta.normalize();
        p.copy(sub).addScaledVector(this.delta, 2.85);
        v.addScaledVector(this.delta, Math.max(0, 2.7 - v.dot(this.delta)));
      }
      if (nearBank && this.trench) {
        const water = this.trench.sampleWaterClearance(p, this.normal);
        if (water.clearance < 0.65) {
          p.addScaledVector(water.normal, 0.68 - water.clearance);
          v.addScaledVector(water.normal, Math.max(0, 0.72 - v.dot(water.normal)));
        }
      }
    }
  }

  private upload(school: Shoal): void {
    let radiusSq = 0;
    for (let i = 0; i < school.count; i++) {
      const fish = school.fish[i], v = fish.velocity;
      const wave = this.time * (7.2 + 0.47 * v.length()) + fish.phase;
      this.pose.position.copy(fish.position);
      this.pose.rotation.set(
        -Math.atan2(v.y, Math.hypot(v.x, v.z)), Math.atan2(v.x, v.z) + 0.074 * Math.sin(wave),
        0.12 * Math.cos(wave * 0.53), 'YXZ',
      );
      this.pose.scale.setScalar(fish.size);
      this.pose.updateMatrix();
      for (const batch of school.batches) {
        batch.mesh.setMatrixAt(i, this.transform.multiplyMatrices(this.pose.matrix, batch.bind));
      }
      radiusSq = Math.max(radiusSq, fish.position.distanceToSquared(school.center));
    }
    for (const { mesh } of school.batches) {
      mesh.instanceMatrix.needsUpdate = true;
      if (mesh.boundingSphere) mesh.boundingSphere.radius = Math.sqrt(radiusSq) + 1.4;
    }
    const glint = 0.89 + 0.16 * Math.sin(school.index * 1.98 + this.time * 3.45);
    for (const light of school.lights) light.material.emissiveIntensity = light.strength * glint;
  }

  update(dt: number, subPos: THREE.Vector3): void {
    const elapsed = Number.isFinite(dt) ? THREE.MathUtils.clamp(dt, 0, 0.5) : 0;
    this.time += elapsed;
    for (const jelly of this.jellies) {
      if (jelly.root.visible) this.drift(jelly);
    }
    const steps = Math.max(1, Math.ceil(elapsed * 30 - 1e-8));
    for (const school of this.shoals) {
      this.schoolPath(school);
      const sleep = school.center.distanceToSquared(subPos) > 185 * 185;
      if (sleep !== school.sleeping) {
        school.sleeping = sleep;
        for (const { mesh } of school.batches) mesh.visible = !sleep;
        if (!sleep) for (let i = 0; i < school.count; i++) this.placeFish(school, i);
      }
      if (sleep) continue;
      for (let step = 0; step < steps; step++) this.flock(school, subPos, elapsed / steps);
      this.upload(school);
    }
  }

  private clear(): void {
    for (const jelly of this.jellies) jelly.halo.material.dispose();
    this.haloTexture?.dispose();
    this.haloTexture = undefined;
    for (const school of this.shoals) {
      for (const { mesh } of school.batches) mesh.dispose();
      for (const light of school.lights) light.material.dispose();
    }
    this.group.clear();
    this.jellies.length = this.shoals.length = 0;
  }

  dispose(): void {
    this.clear();
    this.group.removeFromParent();
  }
}
