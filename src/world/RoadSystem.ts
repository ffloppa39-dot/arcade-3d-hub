import { MathUtils, Vector3 } from 'three';
import type { BiomeType, IRoadSystem, RoadSample, RoadZoneInfo } from '../contracts';

const LENGTH = 8400;
const STEP = 2;
const N = LENGTH / STEP;
const TAU = 2 * Math.PI;
const OMEGA = TAU / LENGTH;
const clamp = MathUtils.clamp;

export function ramp(x: number, start: number, end: number): number {
  const t = clamp((x - start) / (end - start), 0, 1);
  return t * t * (3 - 2 * t);
}

// Knots of the signed bend profile. A positive deflection turns towards +d.
// Integrating a smooth curvature function avoids curvature jumps at spline knots.
const BENDS = [
  [0, 0], [210, 0], [460, 1.2], [660, 1.65], [940, -.55], [1120, -1.45],
  [1440, 1.62], [1660, 2.15], [1900, .12], [2210, 0], [2510, 1.7],
  [2710, 1.84], [2890, .05], [3150, -1.5], [3380, .15], [3610, 2.5],
  [3830, 2.2], [3990, -.05], [4130, -1.45], [4360, 2.65], [4580, 1.52],
  [4760, -1.61], [4940, .16], [5150, 1.82], [5490, .15], [5810, 1.75],
  [5990, 1.81], [6180, -.77], [6410, -.4], [6650, 1.72], [6870, .6],
  [7110, -.4], [7410, 1.9], [7640, 1.45], [7890, .24], [8100, -.5],
  [8310, 0], [8400, 0],
];

// Arc distance, altitude, vertical speed per metre. End conditions are periodic.
const PROFILE = [
  [0, 3, -.01], [210, 2, .01], [620, 8, 0], [1220, 3, 0], [1920, 15, 0],
  [2200, 13, 0], [2650, 21, 0], [3000, 15, 0], [3350, 22, .042],
  [3890, 55, .063], [4280, 77, .04], [4700, 100, .061], [5290, 132, .022],
  [5560, 135, 0], [5920, 123, -.046], [6340, 112, -.012], [6590, 109, -.031],
  [6990, 89, -.06], [7400, 64, -.062], [7820, 37, -.065], [8190, 13, -.065],
  [8400, 3, -.01],
];

function biomeAt(s: number): BiomeType {
  if (s < 2200 || s >= 6900) return 'forest';
  if (s < 3600) return 'meadow';
  if (s < 5400) return 'mountain';
  return 'valley';
}

function emptySample(): RoadSample {
  return {
    s: 0, position: new Vector3(), tangent: new Vector3(), right: new Vector3(), up: new Vector3(),
    bankAngle: 0, curvature: 0, slope: 0, lanesForward: 2, asphaltHalfWidth: 7.5,
    shoulderWidth: 1.75, totalHalfWidth: 9.25, biome: 'forest',
    isNarrowingZone: false, narrowingDistanceAhead: Infinity,
  };
}

/** Continuous cliff mask. The rock face is on the left, with a drop to the right. */
export function passWeight(s: number): number {
  return ramp(s, 3300, 3780) * (1 - ramp(s, 5130, 5630));
}

/** The same height field is used for the rendered verges, prop roots and queries. */
export function terrainAt(f: RoadSample, d: number): number {
  const s = f.s;
  const edge = Math.abs(d) - f.totalHalfWidth;
  const bed = f.position.y + f.right.y * d;
  if (edge <= 0) return bed - .085;
  const pass = passWeight(s);
  const field = ramp(s, 1990, 2540) * (1 - ramp(s, 3240, 3760))
    + ramp(s, 5230, 5660) * (1 - ramp(s, 6610, 7150));
  const x = f.position.x + f.right.x * d;
  const z = f.position.z + f.right.z * d;
  // World-space waves are continuous at s=0. The crossfall flattens outside the verge.
  const slow = Math.sin(x * .016 + z * .011) * .52 + Math.sin(z * .027 - x * .009) * .48;
  const swells = Math.sin(x * .034 - z * .041) * Math.sin(z * .013 + x * .017);
  const knoll = Math.sin(x * .081 + z * .051) * Math.cos(z * .076 - x * .021);
  const detail = Math.sin(x * .28 - z * .14) * Math.cos(z * .236 + x * .141);
  const grade = f.right.y * Math.sign(d) * (f.totalHalfWidth + 5 * (1 - Math.exp(-edge / 5)));
  const berm = (1.65 - 1.35 * field) * ramp(edge, 2, 14) * (1 - ramp(edge, 18, 50));
  const hills = slow * ramp(edge, 0, 78) * (10 + 5 * field)
    + swells * ramp(edge, 0, 39) * 4.8 + knoll * ramp(edge, 1, 19) * 1.25
    + detail * ramp(edge, 0, 7) * .23 + ramp(edge, 20, 162) * (23 - field * 16);
  const cut = d < 0
    ? (1.5 + .45 * slow + .31 * knoll + .16 * detail) * Math.min(edge, 32)
      * ramp(edge, 1.2, 8) + (20 + 21 * swells) * ramp(edge, 28, 107)
    : -ramp(edge, 1.6, 91) * (66 + 15 * swells) - ramp(edge, 27, 195) * 29;
  return f.position.y + grade - .085 + berm + hills * (1 - pass * .68) + cut * pass;
}

interface Station {
  p: Vector3;
  t: Vector3;
  k: number;
  bank: number;
}

/**
 * Arc-length Hermite spline, parameterised in metres including elevation.
 * The table includes a duplicate end station so the last interval needs no special case.
 */
export class RoadSystem implements IRoadSystem {
  readonly totalLength = LENGTH;
  readonly zones: ReadonlyArray<RoadZoneInfo> = [2200, 3600, 4560, 5100, 5840, 6900]
    .map((sStart, i) => ({ sStart, sEnd: sStart + 160, type: i % 2 ? 'widen_2_to_4' : 'narrow_4_to_2' }));
  private readonly stations: Station[] = [];
  private readonly scratch = emptySample();
  private readonly offset = new Vector3();

  constructor() {
    const yaw = new Float64Array(N + 1);
    const arc = new Float64Array(N + 1);
    const sin = new Float64Array(N + 1);
    const cos = new Float64Array(N + 1);
    let b = 0, h = 0;
    for (let i = 0; i <= N; i++) {
      const s = i * STEP;
      if (s > BENDS[b + 1][0]) b++;
      if (s > PROFILE[h + 1][0]) h++;
      const [s0, y0, g0] = PROFILE[h], [s1, y1, g1] = PROFILE[h + 1];
      const span = s1 - s0, u = (s - s0) / span;
      const a = (y1 - y0) * 3 - span * (2 * g0 + g1);
      const c = (y0 - y1) * 2 + span * (g0 + g1);
      const y = y0 + u * (span * g0 + u * (a + c * u));
      const grade = g0 + u * (2 * a + 3 * c * u) / span;
      const k = MathUtils.lerp(BENDS[b][1], BENDS[b + 1][1], ramp(s, BENDS[b][0], BENDS[b + 1][0]));
      this.stations.push({ p: new Vector3(0, y, 0), t: new Vector3(0, grade, 0), k, bank: 0 });
      if (i) yaw[i] = yaw[i - 1] + .5 * STEP * (this.stations[i - 1].k + k);
      arc[i] = Math.sqrt(1 - grade * grade);
      sin[i] = Math.sin(s * OMEGA);
      cos[i] = Math.cos(s * OMEGA);
    }

    // Close the loop by solving for two very long wavelength corrections to the
    // heading. Both position and first derivative meet without a seam or a kink.
    const scale = TAU / yaw[N];
    let p = 0, q = 0;
    for (let iteration = 0; iteration < 7; iteration++) {
      let x = 0, z = 0, xp = 0, xq = 0, zp = 0, zq = 0;
      for (let i = 0; i <= N; i++) {
        const angle = yaw[i] * scale + p * sin[i] + q * (cos[i] - 1);
        const t = this.stations[i].t;
        t.x = -Math.sin(angle) * arc[i];
        t.z = Math.cos(angle) * arc[i];
        if (i === N) break;
        x += t.x; z += t.z;
        xp -= sin[i] * t.z; xq -= (cos[i] - 1) * t.z;
        zp += sin[i] * t.x; zq += (cos[i] - 1) * t.x;
      }
      if (Math.abs(x) + Math.abs(z) < 1e-8) break;
      const det = xp * zq - xq * zp;
      p -= (x * zq - xq * z) / det;
      q -= (xp * z - x * zp) / det;
    }
    for (let i = 0; i <= N; i++) {
      const st = this.stations[i];
      st.k = st.k * scale + (p * cos[i] - q * sin[i]) * OMEGA;
      st.bank = MathUtils.degToRad(5) * Math.tanh(st.k * 730);
      if (i) {
        const prev = this.stations[i - 1];
        st.p.x = prev.p.x + .5 * STEP * (st.t.x + prev.t.x);
        st.p.z = prev.p.z + .5 * STEP * (st.t.z + prev.t.z);
      }
    }
    this.stations[N] = this.stations[0];
  }

  wrapS(s: number): number {
    if (!Number.isFinite(s)) return 0;
    return s >= 0 && s < LENGTH ? s : ((s % LENGTH) + LENGTH) % LENGTH;
  }

  private outerLane(s: number): number {
    let width = 1;
    for (const zone of this.zones) {
      if (s < zone.sStart) break;
      const widening = zone.type === 'widen_2_to_4';
      if (s < zone.sEnd) {
        const t = ramp(s, zone.sStart, zone.sEnd);
        return widening ? t : 1 - t;
      }
      width = widening ? 1 : 0;
    }
    return width;
  }

  sample(s: number, f = emptySample()): RoadSample {
    s = this.wrapS(s);
    const i = Math.floor(s / STEP), t = s / STEP - i;
    const a = this.stations[i], b = this.stations[i + 1];
    const t2 = t * t, w = t2 * (3 - 2 * t);
    f.s = s;
    f.position.copy(a.p).lerp(b.p, w)
      .addScaledVector(a.t, STEP * t * (1 - t) ** 2).addScaledVector(b.t, STEP * t2 * (t - 1));
    f.tangent.subVectors(b.p, a.p).multiplyScalar(6 * t * (1 - t) / STEP)
      .addScaledVector(a.t, 1 - 4 * t + 3 * t2).addScaledVector(b.t, 3 * t2 - 2 * t).normalize();
    f.slope = f.tangent.y;
    f.curvature = MathUtils.lerp(a.k, b.k, t);
    f.bankAngle = MathUtils.lerp(a.bank, b.bank, t);
    f.right.set(-f.tangent.z, 0, f.tangent.x).normalize();
    f.up.crossVectors(f.right, f.tangent);
    f.right.multiplyScalar(Math.cos(f.bankAngle)).addScaledVector(f.up, -Math.sin(f.bankAngle));
    f.up.crossVectors(f.right, f.tangent);
    const outer = this.outerLane(s);
    f.lanesForward = 1 + outer;
    f.asphaltHalfWidth = 4.3 + 3.2 * outer;
    f.shoulderWidth = 1.4 + .35 * outer;
    f.totalHalfWidth = f.asphaltHalfWidth + f.shoulderWidth;
    f.biome = biomeAt(s);
    f.narrowingDistanceAhead = Infinity;
    f.isNarrowingZone = false;
    for (const zone of this.zones) {
      if (zone.type === 'narrow_4_to_2' && s >= zone.sStart - 420 && s <= zone.sEnd) {
        f.narrowingDistanceAhead = zone.sEnd - s;
        f.isNarrowingZone = s >= zone.sStart - 220;
        break;
      }
    }
    return f;
  }

  private laneCenters(s: number, sign: number): number[] {
    const outer = this.outerLane(this.wrapS(s));
    const inner = 2.15 - .275 * outer;
    return outer < .5 ? [sign * inner] : [sign * inner, sign * (inner + 2.15 + 1.6 * outer)];
  }

  getForwardLaneCenters(s: number): number[] { return this.laneCenters(s, 1); }
  getOncomingLaneCenters(s: number): number[] { return this.laneCenters(s, -1); }

  // A hint is trusted only inside the unique local corridor. Teleports, off-track
  // cameras and arbitrary terrain queries fall back to a global coarse search.
  private nearest(x: number, y: number, z: number, horizontal: boolean, hintS?: number): RoadSample {
    const f = this.scratch;
    const delta = this.offset;
    let s = this.wrapS(hintS ?? 0);
    if (hintS !== undefined && Number.isFinite(hintS)) {
      this.sample(s, f);
      delta.set(x, y, z).sub(f.position);
      if (delta.lengthSq() > 100 * 100) hintS = undefined;
    } else hintS = undefined;
    if (hintS === undefined) {
      let best = Infinity;
      for (let i = 0; i < N; i += 10) {
        const p = this.stations[i].p;
        const d2 = (x - p.x) ** 2 + (z - p.z) ** 2 + (horizontal ? 0 : (y - p.y) ** 2);
        if (d2 < best) { best = d2; s = i * STEP; }
      }
    }
    for (let step = 0; step < 7; step++) {
      this.sample(s, f);
      delta.set(x, y, z).sub(f.position);
      if (horizontal) delta.y = 0;
      const along = delta.dot(f.tangent);
      if (Math.abs(along) < 1e-8) break;
      const k = f.curvature * (f.tangent.x * delta.z - f.tangent.z * delta.x);
      const gradient = horizontal ? 1 - f.tangent.y ** 2 : 1;
      const shift = clamp(along / Math.max(.2, gradient - k), -100, 100);
      s = this.wrapS(s + shift);
    }
    return f;
  }

  projectWorldPoint(worldPos: Vector3, hintS?: number) {
    const x = finite(worldPos.x), y = finite(worldPos.y), z = finite(worldPos.z);
    const f = this.nearest(x, y, z, false, hintS);
    const delta = this.offset.set(x, y, z).sub(f.position);
    // A fresh frame prevents future queries from mutating a caller's projection.
    return { s: f.s, d: delta.dot(f.right), heightAboveRoad: delta.dot(f.up), sample: this.sample(f.s) };
  }

  getTerrainHeight(x: number, z: number): number {
    x = finite(x); z = finite(z);
    const f = this.nearest(x, 0, z, true);
    // Solve in the horizontal projection of the banked basis, accounting for
    // grade. Simply dotting with right would lower the outside of steep bends.
    const lateral = () => ((x - f.position.x) * f.tangent.z - (z - f.position.z) * f.tangent.x)
      / (f.right.x * f.tangent.z - f.right.z * f.tangent.x);
    const d = lateral();
    const ds = (d * f.right.y * f.slope) / (1 - f.slope ** 2);
    if (Math.abs(ds) > 1e-6) this.sample(f.s + ds / Math.max(.25, 1 - f.curvature * d), f);
    return terrainAt(f, lateral());
  }
}

function finite(value: number): number {
  return Number.isFinite(value) ? clamp(value, -1e8, 1e8) : 0;
}
