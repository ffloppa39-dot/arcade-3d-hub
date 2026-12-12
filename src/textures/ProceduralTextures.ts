import {
  CanvasTexture, DataTexture, LinearFilter, LinearMipmapLinearFilter, NoColorSpace,
  RepeatWrapping, RGBAFormat, SRGBColorSpace, Texture,
} from 'three';

const SIZE = 1024;
const MASK = SIZE - 1;
const AREA = SIZE * SIZE;
type Pixels = Uint8ClampedArray;

export interface SurfaceMaps {
  map: Texture;
  normalMap?: Texture;
  roughnessMap?: Texture;
}

/** Repeatable, independent streams keep the road, sky and forest stable across quality changes. */
export function randomStream(seed: number): () => number {
  return () => {
    seed = Math.imul(seed, 1664525) + 1013904223 | 0;
    return (seed >>> 0) / 4294967296;
  };
}

function pixels(): Pixels { return new Uint8ClampedArray(AREA * 4); }
function rgb(data: Pixels, i: number, r: number, g: number, b: number): void {
  const j = i * 4;
  data[j] = r; data[j + 1] = g; data[j + 2] = b; data[j + 3] = 255;
}

function texture(name: string, data: Pixels, isColor = true): Texture {
  let tex: Texture;
  const canvas = typeof OffscreenCanvas !== 'undefined' ? new OffscreenCanvas(SIZE, SIZE)
    : typeof document !== 'undefined' ? document.createElement('canvas') : null;
  if (canvas) {
    canvas.width = canvas.height = SIZE;
    const context = canvas.getContext('2d', { alpha: false });
    if (!context) throw new Error('Canvas 2D is required for procedural maps');
    const frame = context.createImageData(SIZE, SIZE);
    frame.data.set(data);
    context.putImageData(frame, 0, 0);
    tex = new CanvasTexture(canvas);
  } else {
    // Also allow deterministic geometry/material tests in a DOM-less runtime.
    tex = new DataTexture(new Uint8Array(data.buffer), SIZE, SIZE, RGBAFormat);
    tex.flipY = true;
  }
  tex.name = name;
  tex.colorSpace = isColor ? SRGBColorSpace : NoColorSpace;
  tex.wrapS = tex.wrapT = RepeatWrapping;
  tex.minFilter = LinearMipmapLinearFilter;
  tex.magFilter = LinearFilter;
  tex.generateMipmaps = true;
  tex.needsUpdate = true;
  return tex;
}

// Tileable value noise. Interpolate along a scanline, reusing both row coefficients.
function octave(out: Float32Array, rand: () => number, nx: number, ny: number, weight: number): void {
  const grid = new Float32Array(nx * ny);
  for (let i = 0; i < grid.length; ++i) grid[i] = (rand() * 2 - 1) * weight;
  const dx = SIZE / nx;
  for (let y = 0; y < SIZE; ++y) {
    const v = y * ny / SIZE;
    const row = Math.floor(v), next = ((row + 1) % ny) * nx;
    const f = v - row, fy = f * f * (3 - 2 * f);
    let index = y * SIZE;
    let a = grid[row * nx] * (1 - fy) + grid[next] * fy;
    for (let x = 0; x < nx; ++x) {
      const k = (x + 1) % nx;
      const b = grid[row * nx + k] * (1 - fy) + grid[next + k] * fy;
      for (let j = 0; j < dx; ++j) {
        const t = j / dx;
        out[index++] += a + (b - a) * t * t * (3 - 2 * t);
      }
      a = b;
    }
  }
}

function noise(rand: () => number, layers: number[][]): Float32Array {
  const field = new Float32Array(AREA);
  for (const [nx, ny, gain] of layers) octave(field, rand, nx, ny, gain);
  return field;
}

/** Tangent-space normal, with a reversed v derivative because canvases upload bottom up. */
function normals(name: string, height: Float32Array, sx: number, sy = sx): Texture {
  const data = pixels();
  for (let y = 0; y < SIZE; ++y) {
    const row = y * SIZE, top = ((y - 1) & MASK) * SIZE, bottom = ((y + 1) & MASK) * SIZE;
    for (let x = 0; x < SIZE; ++x) {
      const dx = (height[row + ((x - 1) & MASK)] - height[row + ((x + 1) & MASK)]) * sx;
      const dy = (height[bottom + x] - height[top + x]) * sy;
      const scale = 127 / Math.sqrt(dx * dx + dy * dy + 1);
      rgb(data, row + x, 128 + dx * scale, 128 + dy * scale, 128 + scale);
    }
  }
  return texture(name, data, false);
}

function fracture(height: Float32Array, rand: () => number, x: number, y: number, angle: number, length: number): void {
  for (let j = 0; j < length; ++j) {
    const depth = Math.sin((j + .5) / length * Math.PI) * .82;
    const ix = Math.floor(x), iy = Math.floor(y);
    for (let b = -1; b <= 1; ++b) for (let a = -1; a <= 1; ++a) {
      const w = Math.max(0, 1 - .65 * ((ix + a - x) ** 2 + (iy + b - y) ** 2));
      height[((iy + b) & MASK) * SIZE + ((ix + a) & MASK)] -= depth * w;
    }
    if (length > 55 && j === Math.floor(length * .57)) {
      fracture(height, rand, x, y, angle + .84, Math.floor(length * .42));
    }
    angle += (rand() - .5) * .28;
    x += 1.3 * Math.cos(angle) + rand() - .5;
    y += .93 * Math.sin(angle) + (rand() - .5) * .65;
  }
}

function asphalt(rand: () => number): SurfaceMaps {
  const color = pixels(), roughness = pixels();
  const shade = noise(rand, [[4, 8, .56], [16, 32, .23], [128, 256, .31]]);
  const height = noise(rand, [[64, 128, .09], [256, 512, .34], [512, 1024, .48]]);
  const streaks = noise(rand, [[32, 2, .8], [128, 4, .3], [256, 8, .18]]);
  for (let i = 0; i < 7; ++i) fracture(height, rand, rand() * SIZE, rand() * SIZE, rand() * 6.28, 36 + rand() * 119);
  // u spans exactly one lane. Profiles at ±0.84 m sit under the tyre contact patches.
  for (let y = 0; y < SIZE; ++y) {
    const drift = .011 * Math.sin(y * Math.PI / 512);
    for (let x = 0; x < SIZE; ++x) {
      const i = y * SIZE + x;
      const u = Math.abs(x / SIZE + drift - .5) - .224;
      const rut = Math.exp(-u * u * 142) * (.85 + .17 * streaks[i]);
      const grain = (rand() - .5) * .79 + (rand() > .963 ? .82 : 0);
      const stone = height[i] + grain;
      const value = 88 + 10 * shade[i] + stone * 27 - 9 * rut + streaks[i] * 2.1;
      rgb(color, i, value * .983, value, value * 1.025 + rand() * 1.6);
      const r = 219 - 40 * rut - 17 * stone + shade[i] * 9 + 5 * streaks[i];
      rgb(roughness, i, r, r, r);
      height[i] = stone * (1 - rut * .23);
    }
  }
  return { map: texture('Asphalt · aggregate', color), normalMap: normals('Asphalt · relief', height, .34, .21),
    roughnessMap: texture('Asphalt · polished wheel paths', roughness, false) };
}

function gravel(rand: () => number): SurfaceMaps {
  const color = pixels();
  const soil = noise(rand, [[8, 8, .53], [32, 32, .27], [128, 128, .18]]);
  const height = noise(rand, [[128, 128, .28], [256, 256, .6], [512, 512, .45]]);
  for (let i = 0; i < AREA; ++i) {
    height[i] += (rand() - .5) * .52;
    const chip = height[i] * 46 + 31 * soil[i] + (height[i] > .44 ? 14 : 0);
    rgb(color, i, 137 + chip, 127 + chip, 109 + chip - 12 * soil[i]);
  }
  return { map: texture('Verge · crushed stone', color), normalMap: normals('Verge · relief', height, .73) };
}

function meadow(rand: () => number): SurfaceMaps {
  const color = pixels();
  const field = noise(rand, [[4, 4, .68], [16, 16, .41], [64, 64, .23], [256, 256, .15]]);
  const blades = noise(rand, [[32, 64, .42], [256, 128, .36], [512, 256, .4]]);
  for (let i = 0; i < AREA; ++i) {
    const h = field[i], n = blades[i] * 28 + (rand() - .5) * 37;
    rgb(color, i, 111 + h * 39 + n, 137 + h * 19 + n, 65 + h * 8 + n * .76);
  }
  for (let k = 0; k < 48000; k++) {
    const x = rand() * SIZE | 0, y = rand() * SIZE | 0;
    const bent = rand() * 2 - 1, light = (rand() - .46) * 54;
    for (let j = 0; j < 4; ++j) {
      const i = (((y + j) & MASK) * SIZE + ((x + Math.round(bent * j)) & MASK)) * 4;
      color[i] += light; color[i + 1] += light; color[i + 2] += light * .63;
    }
  }
  for (let clump = 0; clump < 93; ++clump) {
    const cx = rand() * SIZE, cy = rand() * SIZE, gold = rand() > .45;
    for (let j = 0; j < 8; ++j) {
      const x = Math.floor(cx + rand() * 39), y = Math.floor(cy + rand() * 39);
      const i = (y & MASK) * SIZE + (x & MASK);
      rgb(color, i, 235, gold ? 184 : 229, gold ? 52 : 198);
      rgb(color, (i + 1) % AREA, 202, 196, gold ? 55 : 151);
    }
  }
  return { map: texture('Pasture · fescue and alpine flowers', color) };
}

function rock(rand: () => number): [SurfaceMaps, SurfaceMaps] {
  const color = pixels(), snow = pixels();
  const strata = noise(rand, [[4, 8, .46], [8, 32, .26], [32, 64, .16], [128, 256, .09], [512, 512, .06]]);
  const folds = noise(rand, [[8, 4, .7], [32, 16, .34], [64, 64, .22], [256, 256, .13]]);
  const height = new Float32Array(AREA);
  for (let i = 0; i < AREA; ++i) {
    const joint = Math.abs(folds[i] + strata[i] * .5);
    const ridge = Math.abs(strata[i] - folds[i] * .26);
    const grit = (rand() - .5) * .8;
    const cut = Math.min(1, joint * 23, ridge * 42);
    const stone = 42 * folds[i] + 31 * ridge + 24 * grit - 29 * (1 - cut);
    height[i] = cut * .38 + folds[i] + .83 * ridge + grit * .095;
    rgb(color, i, 130 + stone + 11 * strata[i], 127 + stone, 118 + stone - 12 * strata[i]);
    const ice = Math.min(1, Math.max(0, (ridge + .63 * folds[i] + grit * .17 - .13) * 2.7));
    rgb(snow, i, 106 + stone + ice * 94, 113 + stone + ice * 94, 123 + stone + ice * 96);
  }
  return [{ map: texture('Schist · folded cliff', color), normalMap: normals('Schist · fractures', height, 1.89) },
    { map: texture('Summit · snow drifts', snow) }];
}

function galvanized(rand: () => number): SurfaceMaps {
  const color = pixels(), roughness = pixels();
  const zinc = noise(rand, [[8, 16, .54], [64, 64, .38], [128, 256, .25], [512, 512, .11]]);
  for (let y = 0; y < SIZE; ++y) {
    const brush = (rand() - .5) * 12;
    for (let x = 0; x < SIZE; ++x) {
      const i = y * SIZE + x;
      const n = brush + zinc[i] * 16 + (rand() - .5) * 15;
      rgb(color, i, 176 + n, 182 + n, 182 + n);
      const r = 189 + 44 * zinc[i] + brush;
      rgb(roughness, i, r, r, r);
    }
  }
  return { map: texture('Guardrail · hot-dip zinc', color), roughnessMap: texture('Guardrail · brushed steel', roughness, false) };
}

/** Two independent tileable cloud octaves and a sunward density sample for silver linings. */
export function createCloudTexture(): Texture {
  const rand = randomStream(0x5c101d);
  const broad = noise(rand, [[4, 4, .58], [8, 8, .36], [16, 16, .22], [32, 32, .14], [64, 64, .08]]);
  const detail = noise(rand, [[16, 16, .54], [32, 32, .29], [64, 64, .17], [128, 128, .1], [256, 256, .05]]);
  const map = pixels();
  for (let i = 0; i < AREA; i++) {
    rgb(map, i, 128 + broad[i] * 129, 128 + detail[i] * 143, 128 + (broad[i] - broad[(i + 12300) % AREA]) * 231);
  }
  return texture('Atmosphere · water vapour', map, false);
}

export class ProceduralTextures {
  readonly asphalt: SurfaceMaps;
  readonly gravel: SurfaceMaps;
  readonly grass: SurfaceMaps;
  readonly rock: SurfaceMaps;
  readonly mountain: SurfaceMaps;
  readonly guardrail: SurfaceMaps;
  private readonly maps: Texture[];

  constructor(anisotropy = 8) {
    const rand = randomStream(0xa9e8400);
    this.asphalt = asphalt(rand);
    this.gravel = gravel(rand);
    this.grass = meadow(rand);
    [this.rock, this.mountain] = rock(rand);
    this.guardrail = galvanized(rand);
    this.maps = [this.asphalt, this.gravel, this.grass, this.rock, this.mountain, this.guardrail]
      .flatMap(surface => Object.values(surface) as Texture[]);
    this.setAnisotropy(anisotropy);
  }

  setAnisotropy(value: number): void {
    for (const map of this.maps) {
      const n = Math.max(1, Math.min(value, map.name.startsWith('Asphalt') ? 16 : 8));
      if (map.anisotropy !== n) { map.anisotropy = n; map.needsUpdate = true; }
    }
  }

  owns(texture: Texture): boolean { return this.maps.includes(texture); }

  dispose(): void {
    for (const map of this.maps) map.dispose();
  }
}
