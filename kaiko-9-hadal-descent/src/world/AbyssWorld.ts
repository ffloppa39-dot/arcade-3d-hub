import * as THREE from 'three';
import type { BlackBoxInfo, GraphicsQuality, SubTelemetry, ThermalVentInfo } from '../contracts';
import { loadPropModel } from '../graphics/AssetLoader';
import { patchMaterialWithSonar } from '../graphics/SonarShader';
import { ledgeRadius, TrenchField, type Bank, type CoreOutcrop, type Ledge } from './TrenchField';

const PI2 = Math.PI * 2;
const { min, max, sin, cos, abs, floor, exp } = Math;
const { clamp, smoothstep } = THREE.MathUtils;

function generator(seed: number) {
  return () => {
    seed = (Math.imul(1664525, seed) + 1013904223) >>> 0;
    return seed / 4294967296;
  };
}

function texture(pixels: Uint8Array, size: number, srgb = false) {
  const tex = new THREE.DataTexture(pixels, size, size);
  tex.colorSpace = srgb ? THREE.SRGBColorSpace : THREE.NoColorSpace;
  tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
  tex.minFilter = THREE.LinearMipmapLinearFilter;
  tex.magFilter = THREE.LinearFilter;
  tex.generateMipmaps = true;
  tex.anisotropy = 4;
  tex.needsUpdate = true;
  return tex;
}

/** Periodic lattice noise shared by rock strata, micro-pitting and particle masks. */
function noise(x: number, y: number, period: number): number {
  const ix = floor(x), iy = floor(y);
  const tx = x - ix, ty = y - iy;
  const u = tx * tx * (3 - 2 * tx), v = ty * ty * (3 - 2 * ty);
  const mask = period - 1;
  const a = hash(ix & mask, iy & mask), b = hash((ix + 1) & mask, iy & mask);
  const c = hash(ix & mask, (iy + 1) & mask), d = hash((ix + 1) & mask, (iy + 1) & mask);
  return (a + u * (b - a)) * (1 - v) + (c + u * (d - c)) * v;
}

function hash(x: number, y: number) {
  let n = Math.imul(x, 0x9e3779b1) ^ Math.imul(y, 0x85ebca77);
  n = Math.imul(n ^ (n >>> 16), 0x7feb352d);
  return ((n ^ (n >>> 15)) >>> 0) / 4294967296;
}

function basaltMaterial() {
  const n = 512;
  const height = new Float32Array(n * n);
  const albedo = new Uint8Array(n * n * 4);
  const normal = new Uint8Array(n * n * 4);
  const roughness = new Uint8Array(n * n * 4);
  for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) {
    const u = x / n, v = y / n;
    const i = x + y * n;
    const broad = noise(u * 4, v * 4, 4);
    const grain = noise(u * 128, v * 128, 128);
    const warp = noise(u * 16, v * 16, 16);
    const pits = noise(u * 64, v * 64, 64);
    const fleck = noise(u * 32, v * 32, 32);
    const layer = v * 8 + 1.42 * broad + 0.45 * warp + 0.11 * fleck + 0.058 * pits;
    const seam = abs(sin(Math.PI * layer));
    const fracture = abs(noise(u * 8 + 0.6 * warp + 0.12 * pits, v * 8 + 0.5 * broad, 8) - 0.51);
    const joint = smoothstep(fracture, 0.009, 0.045);
    const cracks = min(0.6 + 0.4 * smoothstep(seam, 0.034, 0.19), 0.22 + 0.78 * joint);
    const crystal = hash(x, y);
    const flaky = abs(2 * fleck - 1) * 0.42 + 0.58 * (1 - abs(2 * pits - 1));
    const h = 0.24 * broad + 0.16 * warp + 0.061 * seam + 0.139 * cracks
      + 0.13 * flaky + 0.13 * grain + 0.097 * crystal;
    height[i] = h;
    const l = 14 + 136 * h + 11 * crystal + 17 * fleck + 6 * pits - 12 * (1 - cracks);
    const k = 4 * i;
    albedo[k] = l * 0.87 + 7 * pits;
    albedo[k + 1] = l * 0.96 + 5 * warp;
    albedo[k + 2] = l * 1.06;
    albedo[k + 3] = 255;
    roughness[k + 1] = 158 + 79 * (1 - h) + 18 * warp;
    roughness[k + 3] = 255;
  }
  for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) {
    const i = x + y * n;
    const dx = (height[y * n + (x + n - 1) % n] - height[y * n + (x + 1) % n]) * 4.7;
    const dy = (height[x + ((y + n - 1) % n) * n] - height[x + ((y + 1) % n) * n]) * 4.7;
    const l = 127 / Math.sqrt(1 + dx * dx + dy * dy);
    normal[4 * i] = 128 + l * dx;
    normal[4 * i + 1] = 128 + l * dy;
    normal[4 * i + 2] = 128 + l;
    normal[4 * i + 3] = 255;
  }
  const mat = new THREE.MeshStandardMaterial({
    name: 'Pillow basalt · laminated tholeiite',
    map: texture(albedo, n, true), normalMap: texture(normal, n), roughnessMap: texture(roughness, n),
    vertexColors: true, roughness: 0.94, metalness: 0.06,
  });
  patchMaterialWithSonar(mat);
  return mat;
}

function makeHalo() {
  const size = 128;
  const rgba = new Uint8Array(size * size * 4);
  for (let i = 0; i < size * size; i++) {
    const x = 2 * ((i % size + 0.5) / size) - 1;
    const y = 2 * ((floor(i / size) + 0.5) / size) - 1;
    const r = Math.hypot(x, y);
    const a = (1 - smoothstep(r, 0.6, 1)) * (0.36 * exp(-r * 4.5) + 0.72 * exp(-r * r * 160)
      + 0.27 * exp(-abs(y) * 114 - abs(x) * 3.5));
    rgba.set([255, 255, 255, min(255, 255 * a)], 4 * i);
  }
  return texture(rgba, size);
}

function glowSprite(map: THREE.Texture, color: number, size: number) {
  const glow = new THREE.Sprite(new THREE.SpriteMaterial({
    map, color, fog: false, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending,
  }));
  glow.scale.setScalar(size);
  glow.renderOrder = 4;
  return glow;
}

function patchObject(root: THREE.Object3D, artifact = false) {
  root.traverse(node => {
    if (!(node instanceof THREE.Mesh)) return;
    const mats = Array.isArray(node.material) ? node.material : [node.material];
    for (const mat of mats) {
      if (mat instanceof THREE.MeshStandardMaterial) patchMaterialWithSonar(mat, { isArtifact: artifact });
    }
  });
}

type Vertex = (u: number, v: number, p: THREE.Vector3, uv: THREE.Vector2) => void;

/** Compute normals on a continuous surface before cutting into culling tiles.
 * Local 16-bit indices avoid high-index truncation on some ANGLE/Metal drivers. */
function surface(
  field: TrenchField, root: THREE.Group, material: THREE.MeshStandardMaterial,
  label: string, nx: number, ny: number, vertex: Vertex, reverse = false, tile = 64,
) {
  const count = (nx + 1) * (ny + 1);
  const points = new Float32Array(3 * count);
  const colors = new Float32Array(3 * count);
  const uvs = new Float32Array(2 * count);
  const indices = new Uint32Array(6 * nx * ny);
  const p = new THREE.Vector3(), uv = new THREE.Vector2();
  for (let j = 0; j <= ny; j++) for (let i = 0; i <= nx; i++) {
    const a = i + j * (nx + 1);
    vertex(i / nx, j / ny, p, uv);
    p.toArray(points, 3 * a);
    uv.toArray(uvs, 2 * a);
    const depth = smoothstep(-p.y, 10, 352);
    let heat = 0;
    if (p.y < -225) for (const vent of field.vents) {
      heat = max(heat, 1 - smoothstep(p.distanceToSquared(vent.position), 20, 1450));
    }
    const bands = sin(p.y * 0.54 + sin(p.z * 0.26) + 0.3 * cos(p.x)) * 0.08;
    const exposure = 0.85 + bands + 0.17 * sin(p.z * 0.13 + p.x * 0.092 + p.y * 0.08)
      + 0.08 * cos(p.z * 0.66 - p.y * 0.41);
    colors[a * 3] = exposure * (0.63 - 0.21 * depth + 0.92 * heat);
    colors[a * 3 + 1] = exposure * (0.77 - 0.32 * depth + 0.1 * heat);
    colors[a * 3 + 2] = exposure * (0.98 - 0.49 * depth - 0.23 * heat);
    if (i === nx || j === ny) continue;
    const b = a + 1, c = a + nx + 1, d = c + 1;
    const offset = 6 * (j * nx + i);
    indices[offset] = a;
    indices[offset + 1] = reverse ? c : b;
    indices[offset + 2] = reverse ? b : c;
    indices[offset + 3] = b;
    indices[offset + 4] = reverse ? c : d;
    indices[offset + 5] = reverse ? d : c;
  }
  const source = new THREE.BufferGeometry();
  source.setAttribute('position', new THREE.BufferAttribute(points, 3));
  source.setAttribute('color', new THREE.BufferAttribute(colors, 3));
  source.setAttribute('uv', new THREE.BufferAttribute(uvs, 2));
  source.setIndex(new THREE.BufferAttribute(indices, 1));
  source.computeVertexNormals();
  for (let row = 0; row < ny; row += tile) for (let col = 0; col < nx; col += tile) {
    const width = min(tile, nx - col), height = min(tile, ny - row);
    const geometry = new THREE.BufferGeometry();
    for (const [key, attr] of Object.entries(source.attributes)) {
      const stride = (width + 1) * attr.itemSize;
      const data = new Float32Array(stride * (height + 1));
      for (let j = 0; j <= height; j++) {
        const first = ((row + j) * (nx + 1) + col) * attr.itemSize;
        data.set(attr.array.subarray(first, first + stride), j * stride);
      }
      geometry.setAttribute(key, new THREE.BufferAttribute(data, attr.itemSize));
    }
    const index = new Uint16Array(6 * width * height);
    for (let j = 0; j < height; j++) for (let i = 0; i < width; i++) {
      const a = j * (width + 1) + i, b = a + 1, c = a + width + 1, d = c + 1;
      const k = 6 * (j * width + i);
      index[k] = a; index[k + 1] = reverse ? c : b; index[k + 2] = reverse ? b : c;
      index[k + 3] = b; index[k + 4] = reverse ? c : d; index[k + 5] = reverse ? d : c;
    }
    geometry.setIndex(new THREE.BufferAttribute(index, 1));
    geometry.computeBoundingSphere();
    const mesh = new THREE.Mesh(geometry, material);
    mesh.name = label;
    mesh.receiveShadow = true;
    mesh.castShadow = label === 'Basalt overhang' || label.startsWith('Core outcrop');
    root.add(mesh);
  }
}

function buildLedge(field: TrenchField, root: THREE.Group, mat: THREE.MeshStandardMaterial, l: Ledge) {
  const rings = 44;
  surface(field, root, mat, 'Basalt overhang', 144, rings, (u, v, p, uv) => {
    const a = u * PI2, row = v * rings;
    const t = clamp((row - 14) / 26, 0, 1);
    const r = min(1, row / 14, (rings - row) / 4) * ledgeRadius(t);
    const relief = (0.25 * sin(a * 37 + t * 19) + 0.13 * sin(a * 53 - 12 * t)
      + 0.12 * cos(a * 19 + t * 34)) * smoothstep(r, 0.26, 0.94);
    p.x = l.x + cos(a) * (l.rx * r + relief);
    p.z = l.z + sin(a) * (l.rz * r + relief);
    p.y = l.y - l.thickness * t + (t === 0 ? 0.09 : 0.26) * sin(p.x * 0.8 + p.z * 0.73);
    uv.set((p.x + 0.29 * p.z) * 0.052, (p.z - p.y * 1.46) * 0.052);
  }, false, 144);
}

function buildOutcrop(field: TrenchField, root: THREE.Group, mat: THREE.MeshStandardMaterial, rock: CoreOutcrop) {
  const { id, top, foot, rim, base } = rock;
  const height = top.y - foot.y;
  const sides = Math.ceil(height * 2), rings = 9 + sides + 1;
  const repeats = Math.round(Math.PI * (rim + base) / 9);
  const length = top.distanceTo(foot);
  surface(field, root, mat, 'Core outcrop ' + id, 64, rings, (u, v, p, uv) => {
    const a = u * PI2, row = Math.round(v * rings), phase = 1.71 * id;
    const lip = clamp((row - 4) / 4, 0, 1);
    const t = clamp((row - 9) / sides, 0, 1);
    const drop = lip * lip * (0.31 + 0.12 * sin(a * 5 + phase) + 0.07 * cos(a * 9));
    const depth = height * t + drop * (1 - t);
    const along = depth / height;
    // Deep vertical joints intersect less regular, nearly horizontal bedding.
    const ribs = 0.063 * sin(3 * a + phase + along) + 0.044 * cos(7 * a - phase)
      + 0.029 * sin(13 * a + 3 * along) + 0.017 * cos(19 * a - phase);
    const beds = sin(3.3 * depth + 0.54 * sin(4 * a) + phase);
    const edge = (rim + (base - rim) * along) * min(1, 0.93 + ribs)
      - 0.22 * smoothstep(beds, 0.36, 1);
    // Even the diagonal of the feet fits on this flat, 2.1 m wide seat.
    // Start eroding only beyond it. Close the underside inside solid terrain.
    const r = row === rings ? 0 : row <= 4 ? 1.05 * row / 4 : 1.05 + (edge - 1.05) * lip;
    p.lerpVectors(top, foot, along);
    p.x += r * cos(a);
    p.z += r * sin(a);
    // Split the UVs at the broken edge. Wrap whole texture tiles around the
    // sides so the basalt grain stays legible even on the underside of a lip.
    if (row <= 8) uv.set(p.x / 8, p.z / 8);
    else uv.set(u * repeats, -along * length / 9);
  });
}

function buildCanyon(field: TrenchField, root: THREE.Group) {
  const mat = basaltMaterial();
  for (const side of [-1, 1] as Bank[]) {
    surface(field, root, mat, 'Fault wall', 512, 256, (u, v, p, uv) => {
      const y = v * 416 - 372, z = -420 + u * 840;
      p.set(field.wallX(side, y, z), y, z);
      uv.set((p.z + 0.17 * p.x) / 19.5, (p.y + 0.11 * p.x) / 19.5);
    }, side < 0);
    surface(field, root, mat, 'Terminal scarp', 48, 64, (u, v, p, uv) => {
      p.set(u * 320 - 160, v * 416 - 372, side * 420);
      uv.set(p.x / 22, p.y / 22);
    }, side > 0);
  }
  surface(field, root, mat, 'Axial rift', 512, 192, (u, v, p, uv) => {
    const x = v * 320 - 160, z = u * 840 - 420;
    p.set(x, field.floorHeight(x, z), z);
    uv.set(x / 18.5, z / 18.5);
  });
  for (const ledge of field.ledges) buildLedge(field, root, mat, ledge);
  for (const rock of field.outcrops) buildOutcrop(field, root, mat, rock);
}

/** Batch by asset primitive and region, preserving each glTF bind transform. */
function instances(root: THREE.Group, model: THREE.Group, name: string, poses: THREE.Matrix4[]) {
  if (!poses.length) return;
  model.updateMatrixWorld(true);
  patchObject(model);
  const matrix = new THREE.Matrix4();
  model.traverse(node => {
    if (!(node instanceof THREE.Mesh)) return;
    const batch = new THREE.InstancedMesh(node.geometry, node.material, poses.length);
    batch.name = name;
    batch.receiveShadow = true;
    batch.castShadow = name !== 'Basalt colonnade' && name !== 'Rift pinnacles';
    poses.forEach((pose, i) => batch.setMatrixAt(i, matrix.multiplyMatrices(pose, node.matrixWorld)));
    batch.computeBoundingSphere();
    root.add(batch);
  });
}

function geology(
  field: TrenchField, root: THREE.Group, spire: THREE.Group, arch: THREE.Group,
) {
  const random = generator(191961);
  const transform = new THREE.Object3D();
  const pose = (x: number, y: number, z: number, width: number, height: number, yaw = random() * PI2,
    lean = 0, pitch = 0) => {
    transform.position.set(x, y, z);
    transform.scale.set(width, height, width);
    transform.rotation.set(pitch, yaw, lean, 'ZXY');
    transform.updateMatrix();
    return transform.matrix.clone();
  };
  // Reservoirs on the shadowed ledges and the approach to the archway.
  const pillars = [
    pose(-38, -32, 33, 1.17, 1.57), pose(-49, -33, 48, 1.4, 2.64),
    pose(-44, -31, 17, 0.84, 0.79), pose(-36, -32.4, 23, 0.86, 0.64),
    pose(48, -64, 70, 1.48, 2.71), pose(56, -63, 63, 1.24, 1.75),
    pose(54, -62.6, 81, 1.33, 1.13), pose(42, -63, 97, 1.12, 0.8),
    pose(-66, -136, 166, 1.8, 2.55), pose(-52, -135.8, 181, 1.1, 1.6),
    pose(-42, -135.6, 175, 0.92, 0.72), pose(-35, -135.7, 171, 0.76, 0.69),
    pose(66, -195.1, 48, 1.25, 1.62), pose(73, -196, 62, 0.89, 2.1),
    pose(48, -196, 61, 1.0, 1.22), pose(40, -196, 59, 0.63, 0.63),
    pose(-58, -282, -94, 1.41, 1.83), pose(-61, -281, -75, 1.28, 1.32),
    pose(58, -308, -123, 1.21, 2.31), pose(48, -309, -94, 0.94, 1.1),
  ];
  const arcs = [
    pose(46, -194.42, 42, 1.22, 1.132, 0.18).scale(new THREE.Vector3(1, 1, 0.57)),
    pose(69, -63.12, 89, 0.89, 1.14, -0.28),
    pose(-69, -135.1, 177, 1.1, 1.45, 0.3),
    pose(-62, -280.2, -79, 0.74, 1.26, 1.44),
    pose(48, -308.2, -130, 0.77, 0.9, -0.17),
    pose(-36, field.floorHeight(-36, -182) - 3.6, -182, 1.2, 2.18, 1.12),
  ];
  instances(root, arch, 'Midnight archways', arcs);
  instances(root, spire, 'Pinnacles', pillars);
  for (let sector = 0; sector < 7; sector++) {
    const zStart = -420 + 120 * sector;
    const floorRocks: THREE.Matrix4[] = [];
    for (const side of [-1, 1] as Bank[]) {
      const cliffs: THREE.Matrix4[] = [];
      for (let i = 0; i < 13; i++) {
        const z = zStart + random() * 120;
        const y = -36 - random() * 316;
        const x = field.wallX(side, y - 1, z) + side * 1.55;
        const size = 0.62 + random() * 1.25;
        const lean = side * (0.1 + random() * 0.22);
        cliffs.push(pose(x, y - 1, z, size, size * 1.46, random() * PI2, lean, 0.12 * sin(z)));
      }
      for (let i = 0; i < 13; i++) {
        const z = zStart + random() * 120;
        const x = field.wallX(side, -342, z) - side * (9 + random() * 28);
        const y = field.floorHeight(x, z);
        if (Math.hypot(x - 12, z + 165) < 21 || field.vents.some(v => Math.hypot(x - v.position.x, z - v.position.z) < 12)) continue;
        floorRocks.push(pose(x, y - 3, z, 0.68 + random() * 1.21, 0.5 + random() * 2.1));
      }
      instances(root, spire, 'Basalt colonnade', cliffs);
    }
    instances(root, spire, 'Rift pinnacles', floorRocks);
  }

  const pebble = new THREE.Group();
  const mat = new THREE.MeshStandardMaterial({ color: 0x525966, flatShading: true, roughness: 0.93 });
  pebble.add(new THREE.Mesh(new THREE.DodecahedronGeometry(1, 0), mat));
  const stones: THREE.Matrix4[] = [];
  for (const l of field.ledges) {
    for (let i = 0; i < 88; i++) {
      const a = random() * PI2, r = 0.93 * Math.sqrt(random());
      const x = l.x + l.rx * r * cos(a), z = l.z + l.rz * r * sin(a);
      const scale = 0.22 + random() ** 3 * 2.62;
      if (field.wallX(Math.sign(l.x) as Bank, l.y, z) * Math.sign(l.x) < abs(x)) continue;
      stones.push(pose(x, l.y - 0.16, z, scale, scale * (0.27 + 0.48 * random()),
        random() * PI2, random() * 0.37, random() * 0.44));
    }
  }
  instances(root, pebble, 'Talus', stones);
}

const PLUME_SIZE = 98;
const EMBER_COUNT = 230;

function makeSmokeMap() {
  const n = 128;
  const pixel = new Uint8Array(n * n * 4);
  for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) {
    const u = x / n, v = y / n, d = 2 * Math.hypot(u - 0.5, v - 0.5);
    const billow = 0.56 * noise(u * 8, v * 8, 8) + 0.31 * noise(u * 16, v * 16, 16)
      + 0.13 * noise(u * 32, v * 32, 32);
    const a = (1 - smoothstep(d, 0.12 + 0.18 * billow, 0.59 + 0.43 * billow));
    pixel.set([255 * billow, 0, 0, 255 * a], 4 * (x + y * n));
  }
  return texture(pixel, n);
}

function thermalPlume(vent: ThermalVentInfo, map: THREE.Texture, time: { value: number }) {
  const random = generator(4799 + vent.id);
  const plane = new THREE.PlaneGeometry(1, 1);
  const smoke = new THREE.InstancedBufferGeometry();
  smoke.setIndex(plane.index);
  smoke.setAttribute('position', plane.getAttribute('position'));
  smoke.setAttribute('uv', plane.getAttribute('uv'));
  smoke.setAttribute('seeds', new THREE.InstancedBufferAttribute(
    Float32Array.from({ length: PLUME_SIZE * 4 }, random), 4));
  smoke.instanceCount = PLUME_SIZE;
  const uniforms = {
    elapsed: time, height: { value: vent.plumeHeight }, radius: { value: vent.plumeRadius },
    seed: { value: vent.id * 0.631 }, sootMap: { value: map },
  };
  const mat = new THREE.ShaderMaterial({
    name: 'Suspended iron sulphide',
    uniforms,
    transparent: true, depthWrite: false,
    vertexShader: /* glsl */ `
      attribute vec4 seeds;
      uniform float elapsed, height, seed, radius;
      varying vec2 st;
      varying float alpha, warmth, edge;
      void main() {
        float t = fract(seeds.x + elapsed * (0.075 + 0.024 * seeds.y) + seed);
        float angle = 6.283 * seeds.z + elapsed * (0.15 + seeds.w * 0.16);
        float spread = 0.095 + t * radius * (0.11 + seeds.w * 0.46);
        // Local positions of the three highest orifices on the chimney GLB.
        vec3 outlet = seeds.y < 0.68 ? vec3(-0.35, 13.57, -0.6) :
                      (seeds.y < 0.87 ? vec3(2.32, 10.43, -0.41) : vec3(-2.95, 8.37, 0.08));
        vec3 pos = outlet + vec3(cos(angle) * spread, t * (height - outlet.y), sin(angle) * spread);
        pos.x += t * (2.9 + 1.7 * sin(11.0 * t - elapsed * 0.4 + seed));
        pos.z += t * 1.6 * cos(9.0 * t - elapsed * 0.34);
        float size = (1.72 + radius * (1.0 - exp(-2.8 * t))) * (0.83 + 0.49 * seeds.w);
        vec4 mv = modelViewMatrix * vec4(pos, 1.0);
        float c = cos(angle), s = sin(angle);
        mv.xy += mat2(c, s, -s, c) * position.xy * size;
        gl_Position = projectionMatrix * mv;
        st = uv;
        alpha = (1.0 - smoothstep(0.37, 1.0, t)) * smoothstep(0.0, 0.026, t)
          * (1.0 - smoothstep(43.0, 121.0, -mv.z)) * smoothstep(0.4, 4.5, -mv.z);
        warmth = exp(-11.0 * t);
        edge = seeds.w;
      }
    `,
    fragmentShader: /* glsl */ `
      uniform sampler2D sootMap;
      varying vec2 st;
      varying float alpha, warmth, edge;
      void main() {
        vec4 soot = texture2D(sootMap, st);
        vec3 smoke = vec3(0.004, 0.007, 0.012) * (0.33 + soot.r * edge * 2.5);
        smoke += vec3(0.19, 0.029, 0.004) * warmth * soot.r;
        gl_FragColor = vec4(smoke, alpha * soot.a * (0.18 + 0.31 * soot.r));
        #include <tonemapping_fragment>
        #include <colorspace_fragment>
      }
    `,
  });
  const puffs = new THREE.Mesh(smoke, mat);
  puffs.name = 'Black smoker · mineral plume';
  puffs.renderOrder = 1;
  smoke.boundingSphere = new THREE.Sphere(new THREE.Vector3(0, vent.plumeHeight / 2, 0), vent.plumeHeight * 0.77);
  const particles = new THREE.BufferGeometry();
  particles.setAttribute('position', new THREE.BufferAttribute(
    Float32Array.from({ length: EMBER_COUNT * 3 }, random), 3));
  particles.boundingSphere = smoke.boundingSphere.clone();
  const cinders = new THREE.Points(particles, new THREE.ShaderMaterial({
    name: 'Hot mineral sparks',
    uniforms, transparent: true, blending: THREE.AdditiveBlending, depthWrite: false,
    vertexShader: /* glsl */ `
      uniform float elapsed, seed, radius;
      varying float alpha;
      void main() {
        float t = fract(position.x + elapsed * (0.099 + 0.096 * position.y));
        float a = position.z * 6.283 + t * 1.31 + seed;
        float r = (0.45 + 0.51 * position.y) * radius * (0.4 + 0.36 * t);
        vec3 p = vec3(cos(a) * r, 0.53 + t * (9.0 + 18.0 * position.y), sin(a) * r);
        p.x += sin(p.y * 0.37 + elapsed * 1.8) * (0.28 + t);
        vec4 mv = modelViewMatrix * vec4(p, 1.);
        gl_Position = projectionMatrix * mv;
        gl_PointSize = clamp((30. + 54. * position.y) / max(0.5, -mv.z), 1., 7.);
        alpha = (1.0 - t) * (1.0 - smoothstep(41., 106., -mv.z))
              * (0.52 + 0.48 * sin(seed + position.z * 78. + elapsed * 4.1));
      }
    `,
    fragmentShader: /* glsl */ `
      varying float alpha;
      void main() {
        float r = length(gl_PointCoord - 0.5);
        gl_FragColor = vec4(3.6, 0.44, 0.025, (1. - smoothstep(.06, .5, r)) * alpha);
        #include <tonemapping_fragment>
        #include <colorspace_fragment>
      }
    `,
  }));
  cinders.name = 'Smoker · embers';
  cinders.renderOrder = 2;
  return { puffs, cinders };
}

const levels = {
  low:    { density: 0.35, lights: 1, emergency: 0 },
  medium: { density: 0.62, lights: 2, emergency: 0.78 },
  high:   { density: 0.87, lights: 3, emergency: 0.92 },
  ultra:  { density: 1.0,  lights: 6, emergency: 1 },
};

function wreckLighting(wreck: THREE.Group, halo: THREE.Texture) {
  wreck.traverse(node => {
    if (!(node instanceof THREE.Mesh)) return;
    for (const mat of Array.isArray(node.material) ? node.material : [node.material]) {
      if (mat instanceof THREE.MeshStandardMaterial && mat.name === 'Mat_WreckEmergency') {
        mat.emissiveIntensity = 5.5;
      }
    }
  });
  // Local coordinates follow the wreck's list. Keep the halos on actual strip
  // lights, with the light sources further out to graze the plating and ribs.
  return [
    { name: 'Bridge', strip: [-0.93, 8.91, 7.68], source: [-2.8, 8.75, 9.15], power: 88 },
    { name: 'Hull tear', strip: [-2.68, 4.35, 1.12], source: [-3.15, 4.65, -1.65], power: 118 },
  ].map(({ name, strip, source, power }) => {
    const light = new THREE.PointLight(0xffa44c, 0, 18, 1.9);
    light.name = 'Nereus-4 · ' + name;
    light.position.fromArray(source);
    const glow = glowSprite(halo, 0xffa44c, 6.8);
    glow.name = light.name + ' glow';
    glow.position.fromArray(strip);
    wreck.add(light, glow);
    return { light, glow, power };
  });
}

interface Locator {
  id: number;
  model: THREE.Group;
  glow: THREE.Sprite;
  lightMaterials: THREE.MeshStandardMaterial[];
}

function extractionBuoy(field: TrenchField, halo: THREE.Texture) {
  const root = new THREE.Group();
  root.name = 'ExtractionBeacon';
  root.position.copy(field.extractionPoint);
  // The mooring centre coincides with the mission target. Its illuminated head
  // floats overhead, clear of both the starting vehicle and the chase camera.
  const buoy = new THREE.Group();
  buoy.position.y = 8.2;
  root.add(buoy);
  const paint = new THREE.MeshStandardMaterial({ color: 0xf0ac2a, metalness: 0.34, roughness: 0.48 });
  const metal = new THREE.MeshStandardMaterial({ color: 0x435367, metalness: 0.76, roughness: 0.33 });
  const strip = new THREE.MeshStandardMaterial({
    color: 0x5af6ee, emissive: 0x19f5dd, emissiveIntensity: 3.6, roughness: 0.28,
  });
  const ring = (r: number, thickness: number, y: number, mat: THREE.MeshStandardMaterial) => {
    const shape = new THREE.Mesh(new THREE.TorusGeometry(r, thickness, 9, 52), mat);
    shape.rotation.x = PI2 * 0.25;
    shape.position.y = y;
    buoy.add(shape);
  };
  ring(1.67, 0.22, 0, paint);
  ring(1.74, 0.035, -0.205, strip);
  ring(1.64, 0.071, 0.34, metal);
  ring(0.54, 0.09, -0.61, strip);
  buoy.add(new THREE.Mesh(new THREE.CapsuleGeometry(0.55, 1.46, 8, 24), paint));
  const arm = new THREE.CylinderGeometry(0.059, 0.059, 1.51, 8);
  for (let j = 0; j < 6; j++) {
    const a = j * PI2 / 6;
    const strut = new THREE.Mesh(arm, metal);
    strut.position.set(0.99 * cos(a), -0.04, 0.99 * sin(a));
    strut.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), new THREE.Vector3(cos(a), 0.27, sin(a)).normalize());
    buoy.add(strut);
  }
  const tether = new THREE.Mesh(new THREE.CylinderGeometry(0.031, 0.031, 38, 6), metal);
  tether.position.y = 19;
  buoy.add(tether);
  const lens = new THREE.Mesh(new THREE.SphereGeometry(0.29, 16, 10), strip);
  lens.position.y = -1.19;
  buoy.add(lens);
  const bloom = glowSprite(halo, 0x24ffe2, 8.2);
  bloom.position.y = -1.48;
  buoy.add(bloom);
  patchObject(root);
  return { root, strip, bloom };
}

function release(root: THREE.Object3D) {
  const materials = new Set<THREE.Material>();
  const textures = new Set<THREE.Texture>();
  const geometry = new Set<THREE.BufferGeometry>();
  root.traverse(node => {
    if (node instanceof THREE.PointLight) node.dispose();
    if (node instanceof THREE.InstancedMesh) node.dispose();
    if (!(node instanceof THREE.Mesh || node instanceof THREE.Points || node instanceof THREE.Sprite)) return;
    if (!(node instanceof THREE.Sprite)) geometry.add(node.geometry);
    for (const mat of Array.isArray(node.material) ? node.material : [node.material]) materials.add(mat);
  });
  for (const mat of materials) {
    for (const slot of Object.values(mat)) if (slot instanceof THREE.Texture) textures.add(slot);
    mat.dispose();
  }
  for (const geo of geometry) geo.dispose();
  for (const map of textures) map.dispose();
  root.removeFromParent();
  root.clear();
}

export class AbyssWorld {
  readonly root = new THREE.Group();
  private readonly rocks = new THREE.Group();
  private readonly halo = makeHalo();
  private readonly soot = makeSmokeMap();
  private readonly clock = { value: 0 };
  private readonly locators: Locator[] = [];
  private readonly plumes: ReturnType<typeof thermalPlume>[] = [];
  private readonly outletGlows: THREE.Sprite[] = [];
  private readonly ventLights: THREE.PointLight[] = [];
  private readonly nearestVents: ThermalVentInfo[];
  private readonly bioLights: THREE.PointLight[] = [];
  private emergencyLights: ReturnType<typeof wreckLighting> = [];
  private readonly beaconLight = new THREE.PointLight(0xffa33d, 0, 12, 2);
  private readonly buoy: ReturnType<typeof extractionBuoy>;
  private building?: Promise<void>;
  private disposed = false;

  constructor(
    private readonly scene: THREE.Scene,
    private readonly field: TrenchField = new TrenchField(),
    private quality: GraphicsQuality = 'high',
  ) {
    this.root.name = 'Mariana · Hadal Rift';
    this.rocks.name = 'Trench geology';
    this.buoy = extractionBuoy(field, this.halo);
    this.nearestVents = [...field.vents];
    this.root.add(this.rocks, this.buoy.root, this.beaconLight);
    this.scene.add(this.root);
  }

  build(): Promise<void> {
    return this.building ??= this.assemble();
  }

  private async assemble(): Promise<void> {
    if (this.disposed) return;
    const models = Promise.all([
      loadPropModel('wreck_research_vessel'),
      loadPropModel('hydrothermal_vent'),
      loadPropModel('blackbox_beacon'),
      loadPropModel('rock_spire'),
      loadPropModel('rock_arch'),
    ]);
    buildCanyon(this.field, this.rocks);
    const [wreck, vent, core, spire, arch] = await models;
    if (this.disposed) {
      for (const model of [wreck, vent, core, spire, arch]) release(model);
      return;
    }
    geology(this.field, this.rocks, spire, arch);
    wreck.name = 'Nereus-4 wreck';
    wreck.position.copy(this.field.wreckPosition);
    wreck.rotation.set(-0.184, 2.47, -0.33, 'YXZ');
    patchObject(wreck);
    this.emergencyLights = wreckLighting(wreck, this.halo);
    this.root.add(wreck);

    patchObject(vent);
    for (const info of this.field.vents) {
      const model = vent.clone(true);
      model.name = 'Black smoker ' + info.id;
      model.position.copy(info.position);
      model.rotation.y = 1.93 * info.id;
      const plume = thermalPlume(info, this.soot, this.clock);
      const glow = glowSprite(this.halo, 0xff5413, 11.2);
      glow.position.set(-0.35, 13.93, -0.6);
      this.outletGlows.push(glow);
      model.add(plume.puffs, plume.cinders, glow);
      this.plumes.push(plume);
      this.root.add(model);
      const light = new THREE.PointLight(0xff5d1b, 0, 38, 1.76);
      light.name = 'Volcanic light ' + info.id;
      this.ventLights.push(light);
      this.root.add(light);
    }
    // Align the feet once, even for the standby asset whose pivot sits 5 mm low.
    // The five group origins remain exactly at their mission coordinates.
    const feetY = new THREE.Box3().setFromObject(core).min.y;
    if (Number.isFinite(feetY)) for (const part of core.children) part.position.y -= feetY;
    for (const record of this.field.initialBlackBoxes) {
      const model = core.clone(true);
      model.name = 'Black box ' + record.id;
      model.position.copy(record.position);
      model.rotation.y = record.id * 1.84;
      const lightMaterials: THREE.MeshStandardMaterial[] = [];
      const perBox = (material: THREE.Material) => {
        if (!(material instanceof THREE.MeshStandardMaterial) || material.name !== 'Mat_BeaconGlow') return material;
        const light = material.clone();
        lightMaterials.push(light);
        return light;
      };
      model.traverse(node => {
        if (!(node instanceof THREE.Mesh)) return;
        node.material = Array.isArray(node.material) ? node.material.map(perBox) : perBox(node.material);
      });
      patchObject(model, true);
      const glow = glowSprite(this.halo, 0xffac39, 4.8);
      glow.position.y = 1.24;
      model.add(glow);
      this.locators.push({ id: record.id, model, glow, lightMaterials });
      this.root.add(model);
    }
    for (const p of [[0, -7.5, 0], [-7.7, -17, 16.6], [36, -40.1, 74], [38, -159, 84]]) {
      const light = new THREE.PointLight(0x2feaff, 10, 17, 1.93);
      light.name = 'Pelagic glow';
      light.position.fromArray(p);
      this.bioLights.push(light);
      this.root.add(light);
    }
    this.applyQuality(this.quality);
  }

  applyQuality(q: GraphicsQuality): void {
    this.quality = q;
    const { lights, density, emergency } = levels[q];
    for (const { light, glow, power } of this.emergencyLights) {
      light.visible = glow.visible = emergency > 0;
      light.intensity = power * emergency;
    }
    this.ventLights.forEach((light, i) => { light.visible = i < lights; });
    this.bioLights.forEach((light, i) => { light.visible = q === 'ultra' || (q === 'high' && i === 0); });
    this.beaconLight.visible = q !== 'low';
    for (const { puffs, cinders } of this.plumes) {
      puffs.geometry.instanceCount = Math.round(PLUME_SIZE * density);
      cinders.geometry.setDrawRange(0, Math.round(EMBER_COUNT * density));
    }
  }

  update(
    dt: number, subPos: THREE.Vector3, telemetry: SubTelemetry,
    blackBoxes: ReadonlyArray<BlackBoxInfo>,
  ): void {
    if (this.disposed) return;
    const time = this.clock.value += dt;
    const pulse = telemetry.sonarPulse;
    // Keep remote terrain available to an acoustic return, independent of the
    // much shorter optical visibility radius. No per-frame vertex edits.
    const fog = this.scene.fog;
    const optical = fog instanceof THREE.FogExp2 ? 2.33 / fog.density + 24 : 270;
    for (const mesh of this.rocks.children) {
      if (!(mesh instanceof THREE.Mesh)) continue;
      const bounds = mesh instanceof THREE.InstancedMesh ? mesh.boundingSphere : mesh.geometry.boundingSphere;
      if (bounds) mesh.visible = bounds.center.distanceToSquared(subPos) < (bounds.radius + optical) ** 2
        || (pulse.active && bounds.center.distanceToSquared(pulse.origin) < (bounds.radius + pulse.radius + 6) ** 2);
    }

    const wreckFade = 1 - smoothstep(subPos.distanceTo(this.field.wreckPosition), 45, 92);
    for (const { glow } of this.emergencyLights) {
      glow.material.opacity = 0.54 * levels[this.quality].emergency * wreckFade;
    }

    this.nearestVents.sort((a, b) => a.position.distanceToSquared(subPos) - b.position.distanceToSquared(subPos));
    for (let i = 0; i < this.ventLights.length; i++) {
      const light = this.ventLights[i];
      const vent = this.nearestVents[i];
      const ripple = 0.93 + 0.097 * sin(time * 6.25 + vent.id) + 0.043 * cos(time * 11.7 - vent.id * 2.23);
      const d = vent.position.distanceTo(subPos);
      const glow = this.outletGlows[vent.id - 1];
      glow.material.opacity = ripple * 0.72 * (1 - smoothstep(d, 35, 94));
      if (!light.visible) continue;
      light.position.copy(vent.position);
      // Lift the bounce above the sulphide apron so it reaches the outer shelf.
      light.position.y += 5.1;
      light.position.z += 2.65;
      light.intensity = 260 * ripple * (1 - smoothstep(d, 65, 130));
    }

    const returning = telemetry.missionStage === 'extracting' || telemetry.missionStage === 'complete';
    const extraction = this.buoy;
    const distance = subPos.distanceTo(this.field.extractionPoint);
    const flash = 0.5 + 0.5 * cos(time * 3.6);
    extraction.strip.emissiveIntensity = (returning ? 6.2 : 2.9) * (0.62 + 0.55 * flash);
    extraction.bloom.material.opacity = (0.46 + flash * 0.54) * (1 - smoothstep(distance, 65, returning ? 290 : 106));
    extraction.bloom.scale.setScalar((returning ? 15.0 : 7.7) + flash * 1.6);

    let nearest = Infinity;
    this.beaconLight.intensity = 0;
    for (const { id, model, glow, lightMaterials } of this.locators) {
      const box = blackBoxes.find(item => item.id === id);
      const recovered = box?.scanned === true;
      const scan = box?.scanProgress ?? 0;
      const d = model.position.distanceTo(subPos);
      const wave = 0.5 + 0.5 * sin(time * 4.3 + 1.61 * id);
      const ping = model.position.distanceTo(pulse.origin);
      const echo = pulse.active && !recovered && ping <= pulse.maxRadius
        ? smoothstep(pulse.radius - ping, -0.7, 1.5)
          * (1 - smoothstep(pulse.radius - ping, 24, 104)) * Math.sqrt(pulse.intensity) : 0;
      const emission = (recovered ? 0.14 : 0.9 + wave ** 3 * 0.82) * (1 - smoothstep(d, 38, 97));
      glow.material.color.setHex(recovered ? 0x2dffdb : 0xffaa24);
      glow.material.opacity = min(1, emission + echo);
      glow.material.color.multiplyScalar(1.1 + 4.7 * echo);
      glow.material.depthTest = echo < 0.05;
      glow.scale.setScalar(3.4 + 1.8 * wave + echo * (6.0 + d * 0.09));
      for (const mat of lightMaterials) {
        mat.emissive.setHex(recovered ? 0x22de9a : 0xffb52d);
        mat.emissiveIntensity = recovered ? 0.68 : 2.8 + 4.9 * wave ** 3 + scan * 2.5;
      }
      if (d < nearest) {
        nearest = d;
        this.beaconLight.position.copy(model.position);
        this.beaconLight.position.y += 1.58;
        this.beaconLight.color.setHex(recovered ? 0x1cdbc2 : 0xff9428);
        this.beaconLight.intensity = (recovered ? 0.65 : 4.4 + 3.7 * wave) * (1 - smoothstep(d, 40, 74));
      }
    }
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    release(this.root);
    this.soot.dispose();
    this.rocks.clear();
    this.locators.length = this.plumes.length = this.outletGlows.length = 0;
    this.ventLights.length = this.bioLights.length = 0;
    this.emergencyLights.length = 0;
  }
}
