import * as THREE from 'three';
import type { BlackBoxInfo, DepthZone, ITrenchField, ThermalVentInfo } from '../contracts';

export type Bank = -1 | 1;

/** Eroded overhang. The same horizontal sections drive the mesh and collision field. */
export interface Ledge {
  x: number;
  y: number;
  z: number;
  rx: number;
  rz: number;
  thickness: number;
}

/** A leaning buttress from a level landing to a foot buried in the local shelf. */
export interface CoreOutcrop {
  id: number;
  top: THREE.Vector3;
  foot: THREE.Vector3;
  rim: number;
  base: number;
  faces: THREE.Plane[];
}

const { abs, cos, sin, sqrt, max, min } = Math;
const ramp = (t: number) => t <= 0 ? 0 : t >= 1 ? 1 : t * t * (3 - 2 * t);

export function ledgeRadius(t: number): number {
  // t goes from the top of the table to the foot inside the cliff.
  return 0.95 + 0.05 * ramp(t * 7) - 0.78 * ramp((t - 0.18) / 0.82);
}

export class TrenchField implements ITrenchField {
  readonly extractionPoint = new THREE.Vector3(0, -14, 0);
  readonly wreckPosition = new THREE.Vector3(-38, -134, 150);
  readonly initialBlackBoxes: ReadonlyArray<Omit<BlackBoxInfo, 'scanned' | 'scanProgress'>> = [
    this.core(1, 'Relay Pod', 22, -52, 85),
    this.core(2, 'Nereus-4 Bridge', -34, -128, 155),
    this.core(3, 'Archway Vault', 46, -186, 42),
    this.core(4, 'Smoker Basin', -28, -268, -75),
    this.core(5, 'Hadal Heart', 12, -338, -165),
  ];

  // Shelves extend back into the cliff, leaving the centre of the trench open
  // vertically. The Nereus shelf is recessed on its southern approach.
  readonly ledges: readonly Ledge[] = [
    { x: -93, y: -30, z: 26, rx: 63, rz: 35, thickness: 36 },
    { x: 103, y: -62, z: 84, rx: 71, rz: 38, thickness: 43 },
    { x: -98, y: -134.35, z: 172, rx: 84, rz: 36, thickness: 58 },
    { x: 109, y: -194, z: 53, rx: 95, rz: 23, thickness: 44 },
    { x: -110, y: -279, z: -77, rx: 85, rz: 39, thickness: 48 },
    { x: 94, y: -307, z: -116, rx: 68, rz: 43, thickness: 54 },
    { x: -100, y: -85, z: -157, rx: 67, rz: 53, thickness: 47 },
    { x: 98, y: -102, z: 212, rx: 79, rz: 57, thickness: 56 },
    { x: -99, y: -218, z: -256, rx: 65, rz: 51, thickness: 57 },
    { x: 97, y: -240, z: 301, rx: 67, rz: 52, thickness: 61 },
  ];

  // The relay and smoker landings project past the lips of their shelves.
  // The Nereus landing is alongside the split hull, clear of the exposed ribs.
  readonly outcrops: readonly CoreOutcrop[] = [
    this.outcrop(1, 2.9, 8.6, 45, -67, 86),
    this.outcrop(2, 2.0, 4.2, -34, -138, 157),
    this.outcrop(3, 2.6, 5.6, 47, -197, 43),
    this.outcrop(4, 2.7, 7.7, -38, -284, -77),
    this.outcrop(5, 3.2, 10.8, 15, -365, -169),
  ];

  private outcrop(id: number, rim: number, base: number, x: number, y: number, z: number): CoreOutcrop {
    const top = this.initialBlackBoxes.find(core => core.id === id)!.position;
    const foot = new THREE.Vector3(x, y, z);
    // Tangent planes to the two horizontal rims form a cheap convex collision
    // envelope. Their tilt includes the lateral reach of an overhanging shelf.
    const faces = [new THREE.Plane(new THREE.Vector3(0, 1, 0), -top.y),
      new THREE.Plane(new THREE.Vector3(0, -1, 0), foot.y)];
    for (let i = 0; i < 16; i++) {
      const a = i * Math.PI / 8, nx = cos(a), nz = sin(a);
      const ny = (nx * (x - top.x) + nz * (z - top.z) + base - rim) / (top.y - y);
      const n = new THREE.Vector3(nx, ny, nz);
      faces.push(new THREE.Plane(n, -n.dot(top) - rim).normalize());
    }
    return { id, top, foot, rim, base, faces };
  }

  readonly vents: ReadonlyArray<ThermalVentInfo> = [
    this.vent(1, -53, -279, -61, 46, 9),
    this.vent(2, -42, -279, -92, 35, 7),
    this.vent(3, 42, -307, -114, 49, 10),
    this.vent(4, -12, this.floorHeight(-12, -155), -155, 46, 9),
    this.vent(5, 38, this.floorHeight(38, -182), -182, 56, 11),
    this.vent(6, 3, this.floorHeight(3, -199), -199, 32, 7),
  ];

  private vent(id: number, x: number, y: number, z: number, plumeHeight: number, plumeRadius: number) {
    return { id, position: new THREE.Vector3(x, y, z), plumeHeight, plumeRadius };
  }

  private core(id: number, name: string, x: number, y: number, z: number) {
    return { id, name, position: new THREE.Vector3(x, y, z), depthMeters: this.worldYToDepth(y) };
  }

  worldYToDepth(y: number): number {
    return 1800 + min(364, max(0, -y)) * 25;
  }

  getDepthZone(y: number): DepthZone {
    return y > -96 ? 'twilight' : y > -232 ? 'midnight' : 'hadal';
  }

  /** Horizontal section of one bank, including hanging strata and fluted basalt. */
  wallX(side: Bank, y: number, z: number): number {
    const bend = 28 * sin((z + 6) / 35) + 9 * sin(z / 89) + 4 * cos(y * 0.037 + z * 0.021);
    const strata = y + 2.5 * sin(z * 0.092) + side * z * 0.048;
    const flute = z + side * 3.5 * sin(y * 0.049) + y * 0.053;
    const span = 68 + 12 * ramp((y + 364) / 155) + 8 * sin(z * 0.052 + side * 0.93)
      + 6.6 * sin(y * 0.044 + side * z * 0.024)
      + 3.1 * sin(strata * 0.17) + 1.15 * sin(strata * 0.51)
      + 5.3 * sin(flute * 0.164) - 4.7 * abs(sin(flute * 0.277))
      + 1.7 * sin(flute * 0.47 + strata * 0.29) + 0.55 * sin(flute * 1.03 - strata * 0.81);
    const basin = ramp((-y - 194) / 50) * ramp((y + 341) / 45) * ramp((-z - 8) / 41);
    return bend + side * max(54 + 22 * basin, span + 9 * basin);
  }

  floorHeight(x: number, z: number): number {
    const split = x - 14 * sin(z * 0.047);
    const bed = 4.9 + 2.65 * sin(x * 0.069 + z * 0.024) + 2.1 * cos(z * 0.083)
      + 1.25 * sin(0.23 * x - z * 0.17) + 0.67 * sin(z * 0.45 + x * 0.26)
      + 0.36 * cos(z * 0.79 - x * 0.65);
    return -364 + max(0, bed) * ramp((abs(split) - 1.3) / 12)
      + 24 * ramp((abs(split) - 36) / 60) + 26 * ramp((abs(z) - 340) / 80);
  }

  sampleWaterClearance(pos: THREE.Vector3, outNormal = new THREE.Vector3()) {
    const { x, y, z } = pos;
    const left = this.wallX(-1, y, z);
    const right = this.wallX(1, y, z);
    let floorY = this.floorHeight(x, z);
    let clearance = 420 - abs(z);
    outNormal.set(0, 0, z >= 0 ? -1 : 1);

    // Project the implicit distances onto the local unit normal. Central differences
    // are evaluated only on nearby surfaces, never by raycasting the terrain meshes.
    const h = 0.25;
    const side: Bank = x - left < right - x ? -1 : 1;
    const dx = side === -1 ? x - left : right - x;
    const dy = side * (this.wallX(side, y + h, z) - this.wallX(side, y - h, z)) / (2 * h);
    const dz = side * (this.wallX(side, y, z + h) - this.wallX(side, y, z - h)) / (2 * h);
    // Avoid distant, steep flutes dominating the field far out in open water.
    const bankDist = dx / (1 + (sqrt(1 + dy * dy + dz * dz) - 1) * (1 - ramp((dx - 4) / 16)));
    if (bankDist < clearance) {
      clearance = bankDist;
      outNormal.set(-side, dy, dz).normalize();
    }
    if (y - floorY < clearance + 12) {
      const fx = (this.floorHeight(x - h, z) - this.floorHeight(x + h, z)) / (2 * h);
      const fz = (this.floorHeight(x, z - h) - this.floorHeight(x, z + h)) / (2 * h);
      const floorDist = (y - floorY) / sqrt(1 + fx * fx + fz * fz);
      if (floorDist < clearance) {
        clearance = floorDist;
        outNormal.set(fx, 1, fz).normalize();
      }
    }

    for (const ledge of this.ledges) {
      const above = y - ledge.y;
      const below = -above - ledge.thickness;
      const px = (x - ledge.x) / ledge.rx;
      const pz = (z - ledge.z) / ledge.rz;
      const r = sqrt(px * px + pz * pz);
      if (above >= 0 && r <= 0.95) floorY = max(floorY, ledge.y);
      if (max(above, below, (r - 1) * min(ledge.rx, ledge.rz)) > max(0, clearance)) continue;
      const t = -above / ledge.thickness;
      const rx = px / (max(r, 1e-6) * ledge.rx);
      const rz = pz / (max(r, 1e-6) * ledge.rz);
      const ry = (ledgeRadius(t + 0.002) - ledgeRadius(t - 0.002)) / (0.004 * ledge.thickness);
      const radial = (r - ledgeRadius(t)) / max(1e-6, sqrt(rx * rx + ry * ry + rz * rz));
      const vertical = max(above, below);
      const corner = radial > 0 && vertical > 0;
      const ledgeDist = corner ? Math.hypot(radial, vertical) : max(vertical, radial);
      if (ledgeDist < clearance) {
        clearance = ledgeDist;
        if (corner) {
          outNormal.set(rx, ry, rz).setLength(radial);
          outNormal.y += above > 0 ? above : -below;
          outNormal.normalize();
        } else if (ledgeDist === above) outNormal.set(0, 1, 0);
        else if (ledgeDist === below) outNormal.set(0, -1, 0);
        else outNormal.set(rx, ry, rz).normalize();
      }
    }

    for (const { top, foot, rim, faces } of this.outcrops) {
      if (y >= top.y && (x - top.x) ** 2 + (z - top.z) ** 2 <= rim * rim) floorY = max(floorY, top.y);
      if (max(y - top.y, foot.y - y) > max(0, clearance)) continue;
      let face = faces[0], distance = face.distanceToPoint(pos);
      for (let i = 1; i < faces.length && distance < clearance; i++) {
        const d = faces[i].distanceToPoint(pos);
        if (d > distance) { distance = d; face = faces[i]; }
      }
      if (distance < clearance) {
        clearance = distance;
        outNormal.copy(face.normal);
      }
    }

    return {
      clearance,
      normal: outNormal,
      floorY,
      centerlineX: (left + right) * 0.5,
      centerlineZ: 153 * ramp((-y - 3) / 125) - 330 * ramp((-y - 128) / 217),
      canyonHalfWidth: (right - left) * 0.5,
    };
  }
}
