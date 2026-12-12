import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { DRACOLoader } from 'three/addons/loaders/DRACOLoader.js';
import { RoundedBoxGeometry } from 'three/addons/geometries/RoundedBoxGeometry.js';
import type { LoadedVehicleRig, PlayerTelemetry, TimeOfDay, TrafficVehicleClass, TuningConfig } from '../contracts';

const MODELS = './assets/models/';
const CORNERS = ['FL', 'FR', 'RL', 'RR'] as const;
const TYPES: TrafficVehicleClass[] = ['sedan', 'suv', 'hatchback', 'coupe', 'van'];
type Vehicle = TrafficVehicleClass | 'hero';
type Standard = THREE.MeshStandardMaterial;
type Rig = LoadedVehicleRig;

// One decoder pool across all concurrent car and scenery requests. Release the
// workers when the batch settles, including on a bad URL or corrupt payload.
let pool: { loader: GLTFLoader; draco: DRACOLoader; pending: number } | undefined;

export async function loadModelGroup(url: string): Promise<THREE.Group> {
  if (!pool) {
    const draco = new DRACOLoader();
    draco.setDecoderPath('./draco/');
    draco.setWorkerLimit(Math.max(1, Math.min(3, (globalThis.navigator?.hardwareConcurrency ?? 4) - 1)));
    pool = { draco, loader: new GLTFLoader().setDRACOLoader(draco), pending: 0 };
  }
  const batch = pool;
  batch.pending++;
  try {
    const gltf = await batch.loader.loadAsync(url);
    if (!gltf.scene?.children.length) throw new Error('Empty glTF scene');
    gltf.scene.userData.modelUrl = url;
    return gltf.scene;
  } finally {
    if (--batch.pending === 0) {
      batch.draco.dispose();
      pool = undefined;
    }
  }
}

const MATERIALS = {
  Mat_BodyPaint: 'bodyMaterials',
  Mat_Rim: 'rimMaterials',
  Mat_Caliper: 'caliperMaterials',
  Mat_Headlight_Emissive: 'headlightMaterials',
  Mat_DRL_Emissive: 'drlMaterials',
  Mat_Taillight_Emissive: 'taillightMaterials',
  Mat_Brake_Emissive: 'brakeMaterials',
  Mat_Reverse_Emissive: 'reverseMaterials',
  Mat_BlinkerL_Emissive: 'blinkerLeftMaterials',
  Mat_BlinkerR_Emissive: 'blinkerRightMaterials',
} as const;
type MaterialName = keyof typeof MATERIALS;
const EMISSION: Partial<Record<MaterialName, [number, number]>> = {
  Mat_Headlight_Emissive: [0xd9edff, .14], Mat_DRL_Emissive: [0xd5ebff, 4.7],
  Mat_Taillight_Emissive: [0xff0811, 2.25], Mat_Brake_Emissive: [0xff0206, .05],
  Mat_Reverse_Emissive: [0xf5faff, .01], Mat_BlinkerL_Emissive: [0xff7205, .01],
  Mat_BlinkerR_Emissive: [0xff7205, .01],
};

function physical(material: Standard): THREE.MeshPhysicalMaterial {
  if (material instanceof THREE.MeshPhysicalMaterial) return material.clone();
  const output = new THREE.MeshPhysicalMaterial();
  THREE.MeshStandardMaterial.prototype.copy.call(output, material);
  output.defines = { STANDARD: '', PHYSICAL: '' };
  return output;
}

function rigMaterial(source: THREE.Material, rig: Rig, hero: boolean): THREE.Material {
  if (!(source instanceof THREE.MeshStandardMaterial)) return source;
  const name = source.name.replace(/\.\d+$/, '');
  if (name === 'Mat_Glass') {
    const glass = physical(source);
    glass.color.setHex(hero ? 0x263d4b : 0x233443);
    Object.assign(glass, {
      transparent: true, opacity: hero ? .44 : .72,
      depthWrite: false, roughness: .085, metalness: .26, clearcoat: .9,
      clearcoatRoughness: .045, envMapIntensity: 1.18, ior: 1.5, transmission: 0,
      side: hero ? THREE.FrontSide : THREE.DoubleSide,
    });
    glass.forceSinglePass = true;
    return glass;
  }
  const slot = MATERIALS[name as MaterialName];
  if (!slot) return source; // Immutable trim and optical materials are safe to share.
  let m: Standard;
  if (name === 'Mat_BodyPaint') {
    const paint = physical(source);
    Object.assign(paint, hero
      ? { clearcoat: 1, clearcoatRoughness: .04, metalness: .85, roughness: .18, envMapIntensity: 1.5 }
      : { clearcoat: .82, clearcoatRoughness: .12, metalness: .62, roughness: .25, envMapIntensity: 1.15 });
    m = paint;
  } else {
    m = source.clone();
    const lamp = EMISSION[name as MaterialName];
    if (lamp) {
      m.emissive.setHex(lamp[0]);
      m.emissiveIntensity = lamp[1];
    }
  }
  rig[slot].push(m);
  return m;
}

interface HeroState {
  lift: number;
  airbrake: number;
  hingeY: number;
  hingeX: number;
  wheelSteerVisual: number;
  steeringWheelRest?: THREE.Quaternion;
  steeringWheelAxis: THREE.Vector3;
  manualLights: boolean;
  cabin: THREE.PointLight;
  interior: { material: Standard; intensity: number }[];
  sky: TimeOfDay;
  rig: Rig;
}
const heroes = new WeakMap<THREE.Object3D, HeroState>();

// Vertical photometric profile shared by both projectors. The brightest band
// reaches the road about 18 m ahead. The soft cutoff keeps the beam out of
// the rear windows of nearby traffic, even when the road is banked.
const BEAM_ANGLE = .205;
const BEAM_INTENSITY: Record<TimeOfDay, number> = { day: 125, sunset: 520, overcast: 330, night: 6800 };
function lowBeamProfile(): THREE.DataTexture {
  const height = 128, pixels = new Uint8Array(height * 4);
  const pitch = Math.atan2(1.775, 40 - 2.37);
  for (let y = 0; y < height; y++) {
    const down = pitch - Math.atan(((y + .5) * 2 / height - 1) * Math.tan(BEAM_ANGLE));
    const central = .65 * Math.exp(-(((down - .039) / .026) ** 2));
    const near = .18 * Math.exp(-(((down - .076) / .048) ** 2));
    const light = .006 + (central + near) * THREE.MathUtils.smoothstep(down, .003, .026);
    pixels.fill(Math.round(light * 255), 4 * y, 4 * y + 3);
    pixels[4 * y + 3] = 255;
  }
  const map = new THREE.DataTexture(pixels, 1, height);
  map.magFilter = map.minFilter = THREE.LinearFilter;
  map.needsUpdate = true;
  return map;
}
const lowBeam = lowBeamProfile();

function headlamps(root: THREE.Group): THREE.SpotLight[] {
  return [1, -1].map(side => {
    const beam = new THREE.SpotLight(0xe4f0ff, 0, 87, .166, .83, 2);
    beam.name = side === 1 ? 'LowBeam_L' : 'LowBeam_R';
    beam.position.set(side * .72, .655, 2.37);
    beam.target.position.set(side * 1.46, -1.12, 40);
    beam.visible = false;
    root.add(beam, beam.target);
    return beam;
  });
}

function intensity(materials: Standard[], value: number): void {
  for (let i = 0; i < materials.length; i++) materials[i].emissiveIntensity = value;
}

function lighting(state: HeroState): void {
  const on = state.manualLights || state.sky !== 'day';
  const night = state.sky === 'night';
  const rig = state.rig;
  intensity(rig.headlightMaterials, night ? 14 : on ? 7.5 : .14);
  intensity(rig.drlMaterials, night ? 7.2 : 4.7);
  intensity(rig.taillightMaterials, night ? 5.7 : on ? 2.8 : 1.75);
  state.cabin.visible = night;
  for (const { material, intensity } of state.interior) {
    // Keep the fine print on the instrument textures below the bloom cutoff.
    material.emissiveIntensity = night ? (material.name === 'Mat_Ambient' ? 2.85 : 1.24) : intensity;
  }
  for (const beam of rig.headlightSpotLights ?? []) {
    beam.visible = on;
    beam.distance = night ? 135 : 87;
    beam.angle = night ? BEAM_ANGLE : .166;
    beam.map = night ? lowBeam : null;
    beam.intensity = on ? BEAM_INTENSITY[state.sky] : 0;
  }
}

/** Called by the graphics engine so a change of sky works even in a paused garage. */
export function setHeroTimeOfDay(root: THREE.Object3D, sky: TimeOfDay): void {
  const state = heroes.get(root);
  if (state && state.sky !== sky) {
    state.sky = sky;
    lighting(state);
  }
}

function buildRig(root: THREE.Group, hero: boolean): Rig {
  const rig: Rig = {
    root, bodyMaterials: [], rimMaterials: [], caliperMaterials: [], wheelPivotsFront: [], wheelSpins: [],
    headlightMaterials: [], drlMaterials: [], taillightMaterials: [], brakeMaterials: [], reverseMaterials: [],
    blinkerLeftMaterials: [], blinkerRightMaterials: [],
    activeSpoiler: root.getObjectByName('ActiveSpoiler'),
    steeringWheel: root.getObjectByName('SteeringWheel'),
  };
  const replacements = new Map<THREE.Material, THREE.Material>();
  const prepare = (material: THREE.Material) => {
    let result = replacements.get(material);
    if (!result) {
      result = rigMaterial(material, rig, hero);
      replacements.set(material, result);
    }
    return result;
  };
  root.traverse(object => {
    if (!(object instanceof THREE.Mesh)) return;
    const m = object.material;
    object.material = Array.isArray(m) ? m.map(prepare) : prepare(m);
    object.castShadow = Array.isArray(m) ? m.some(mat => !mat.transparent) : !m.transparent;
    object.receiveShadow = true;
  });
  for (const corner of CORNERS) {
    const pivot = root.getObjectByName('WheelPivot_' + corner);
    const spin = root.getObjectByName('WheelSpin_' + corner) ?? root.getObjectByName('Wheel_' + corner);
    if (pivot && corner[0] === 'F') rig.wheelPivotsFront.push(pivot);
    if (spin) rig.wheelSpins.push(spin);
  }
  if (hero) {
    rig.headlightSpotLights = headlamps(root);
    const cabin = new THREE.PointLight(0xffbb83, .26, 1.06, 2);
    cabin.name = 'AMG interior courtesy light';
    cabin.position.set(.21, 1.19, .035);
    (root.getObjectByName('CarRoot') ?? root).add(cabin);
    const interior: HeroState['interior'] = [];
    for (const material of replacements.values()) {
      if (material instanceof THREE.MeshStandardMaterial &&
          (material.name === 'Mat_Ambient' || material.name === 'Mat_Widescreen')) {
        interior.push({ material, intensity: material.emissiveIntensity });
      }
    }
    const state: HeroState = {
      rig, cabin, interior, lift: 0, airbrake: 0, manualLights: false, sky: 'day',
      hingeY: rig.activeSpoiler?.position.y ?? 0, hingeX: rig.activeSpoiler?.rotation.x ?? 0,
      wheelSteerVisual: 0,
      steeringWheelRest: rig.steeringWheel ? rig.steeringWheel.quaternion.clone() : undefined,
      steeringWheelAxis: new THREE.Vector3(0, 0, 1),
    };
    heroes.set(root, state);
    lighting(state);
  }
  return rig;
}

async function vehicle(kind: Vehicle, url: string): Promise<THREE.Group> {
  let root: THREE.Group;
  try {
    root = await loadModelGroup(url);
  } catch (error) {
    console.warn('[Autobahn] Vehicle unavailable, using procedural reserve:', url, error);
    root = fallback(kind);
    root.userData.proceduralFallback = true;
  }
  root.name = kind === 'hero' ? 'Mercedes_AMG_GT63S' : 'Traffic_' + kind;
  root.userData.vehicleClass = kind;
  root.add(contactShadow(kind));
  return root;
}

export async function loadHeroMercedes(url = MODELS + 'mercedes_amg_gt63s.glb'): Promise<Rig> {
  return buildRig(await vehicle('hero', url), true);
}

export async function loadTrafficTemplates(): Promise<Record<TrafficVehicleClass, THREE.Group>> {
  const entries = await Promise.all(TYPES.map(async kind =>
    [kind, await vehicle(kind, MODELS + 'traffic_' + kind + '.glb')] as const));
  return Object.fromEntries(entries) as Record<TrafficVehicleClass, THREE.Group>;
}

export function instantiateTrafficRig(template: THREE.Group, paintHex: string): Rig {
  const rig = buildRig(template.clone(true), false);
  for (const paint of rig.bodyMaterials) paint.color.set(paintHex);
  return rig;
}

export function applyTuningAppearance(rig: Rig, tuning: TuningConfig): void {
  for (const m of rig.bodyMaterials) m.color.set(tuning.bodyColor);
  for (const m of rig.rimMaterials) m.color.set(tuning.rimColor);
  for (const m of rig.caliperMaterials) m.color.set(tuning.caliperColor);
}

/** Local rig animation only. The simulation owns the world transform of rig.root. */
export function updateHeroVehicleVisuals(rig: Rig, telemetry: PlayerTelemetry, dt: number): void {
  const delta = THREE.MathUtils.clamp(dt, 0, .15);
  const steer = telemetry.steerAngle; // Already signed in local +Y coordinates.
  for (const pivot of rig.wheelPivotsFront) {
    pivot.rotation.y = THREE.MathUtils.damp(pivot.rotation.y, steer, 25, delta);
  }
  for (const spin of rig.wheelSpins) spin.rotation.x = telemetry.wheelSpinAngle;
  const state = heroes.get(rig.root);
  if (state) {
    if (state.manualLights !== telemetry.headlightsOn) {
      state.manualLights = telemetry.headlightsOn;
      lighting(state);
    }
    if (state.sky === 'night') {
      for (const beam of rig.headlightSpotLights ?? []) {
        beam.shadow.camera.up.set(0, 1, 0).applyQuaternion(rig.root.quaternion);
      }
    }
    if (rig.steeringWheel && state.steeringWheelRest) {
      // Visual steering wheel rotation: ~4.2x road wheel angle (~1.9 rad max lock), damped smoothly.
      state.wheelSteerVisual = THREE.MathUtils.damp(state.wheelSteerVisual, steer * 4.2, 18, delta);
      const spinQuat = new THREE.Quaternion().setFromAxisAngle(state.steeringWheelAxis, state.wheelSteerVisual);
      rig.steeringWheel.quaternion.copy(state.steeringWheelRest).multiply(spinQuat);
    }
    const wing = rig.activeSpoiler;
    if (wing) {
      const speed = Math.abs(telemetry.speedKmh);
      const airbrake = speed > 45 && telemetry.brake > .63;
      const target = airbrake ? 1 : Math.max(telemetry.activeSpoilerLift,
        THREE.MathUtils.smoothstep(speed, 110, 128));
      state.lift = THREE.MathUtils.damp(state.lift, target, airbrake ? 10 : 4.8, delta);
      state.airbrake = THREE.MathUtils.damp(state.airbrake, airbrake ? 1 : 0, 9, delta);
      wing.position.y = state.hingeY + .103 * state.lift;
      wing.rotation.x = state.hingeX + .157 * state.lift + .43 * state.airbrake;
    }
  }
  intensity(rig.brakeMaterials, telemetry.isBraking || telemetry.brake > .03 ? (state?.sky === 'night' ? 11 : 7.7) : .05);
  intensity(rig.reverseMaterials, telemetry.isReversing || telemetry.gear === -1 ? 4.3 : .01);
}

// A contact penumbra remains underneath the chassis even with shadows disabled.
const SIZE: Record<Vehicle, [number, number, number, number, number]> = {
  hero: [5.05, 1.95, 1.44, 2.95, .355], sedan: [4.8, 1.86, 1.44, 2.86, .34],
  suv: [4.85, 1.98, 1.72, 2.9, .39], hatchback: [4.3, 1.8, 1.46, 2.64, .32],
  coupe: [4.65, 1.88, 1.35, 2.76, .34], van: [5.15, 1.96, 1.98, 3.2, .36],
};

function contactShadow(kind: Vehicle): THREE.Mesh {
  const [l, w] = SIZE[kind], n = 64;
  const pixels = new Uint8Array(4 * n * n);
  for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) {
    const d = Math.pow((x + .5) / n * 2 - 1, 4) + Math.pow((y + .5) / n * 2 - 1, 4);
    pixels[(x + y * n) * 4 + 3] = Math.round(207 * Math.exp(-d * 3.5));
  }
  const map = new THREE.DataTexture(pixels, n, n);
  map.magFilter = map.minFilter = THREE.LinearFilter;
  map.needsUpdate = true;
  const shade = new THREE.Mesh(new THREE.PlaneGeometry(w * 1.49, l * 1.26), new THREE.MeshBasicMaterial({
    map, transparent: true, opacity: .94, depthWrite: false, polygonOffset: true,
    polygonOffsetFactor: -1, polygonOffsetUnits: -2, toneMapped: false,
  }));
  shade.position.y = .022;
  shade.rotation.x = -Math.PI / 2;
  shade.name = 'ContactShadow';
  return shade;
}

/** Used only when the requested file could not be loaded or parsed. */
function fallback(kind: Vehicle): THREE.Group {
  const root = new THREE.Group(), car = new THREE.Group();
  car.name = 'CarRoot';
  root.add(car);
  const [length, width, height, wheelbase, radius] = SIZE[kind];
  const hero = kind === 'hero';
  const mat = (name: string, color: number, metalness = .4, roughness = .29) =>
    new THREE.MeshStandardMaterial({ name, color, metalness, roughness });
  const paint = mat('Mat_BodyPaint', 0x516377), trim = mat('Mat_Trim', 0x12151b);
  const glass = mat('Mat_Glass', 0x263344), rim = mat('Mat_Rim', 0xb6bdc5, .8);
  const tire = mat('Mat_Tire', 0x191a1d, .04, .8), caliper = mat('Mat_Caliper', 0xed2027);
  function part(parent: THREE.Object3D, geo: THREE.BufferGeometry, m: Standard, name: string, x: number, y: number, z: number) {
    const mesh = new THREE.Mesh(geo, m);
    mesh.name = name;
    mesh.position.set(x, y, z);
    parent.add(mesh);
    return mesh;
  }
  const rounded = (x: number, y: number, z: number, r: number) => new RoundedBoxGeometry(x, y, z, 3, r);
  const belt = height * .62;
  part(car, rounded(width, belt - .17, length, .23), paint, 'BodyShell', 0, (belt + .17) / 2, 0);
  part(car, rounded(width * .98, .15, length - .11, .07), trim, 'BodyTrim_Black', 0, .205, 0);
  const cabin = kind === 'van' ? .78 : kind === 'suv' || kind === 'hatchback' ? .69 : .585;
  const canopy = rounded(width * .91, height - belt + .14, length * cabin, .24);
  const pos = canopy.getAttribute('position');
  for (let i = 0; i < pos.count; i++) {
    const u = pos.getY(i) / (height - belt + .14) + .5;
    pos.setX(i, pos.getX(i) * (1 - u * .17));
    pos.setZ(i, pos.getZ(i) * (1 - u * (kind === 'van' ? .12 : .33)));
  }
  canopy.computeVertexNormals();
  part(car, canopy, glass, 'Glass_Windows', 0, (height + belt) / 2 - .09, -.27);
  part(car, rounded(width * .68, .077, length * cabin * .57, .038), paint, 'Roof', 0, height - .0385, -.27);
  part(car, rounded(width * .65, .26, .095, .043), trim, 'Grille', 0, belt * .6, length / 2 - .044);
  if (hero) part(car, rounded(width * .67, .056, .235, .023), paint, 'ActiveSpoiler', 0, belt, -length * .42);
  for (const corner of CORNERS) {
    const front = corner[0] === 'F', sign = corner[1] === 'L' ? 1 : -1;
    const pivot = new THREE.Group();
    pivot.name = (hero ? 'WheelPivot_' : 'Wheel_') + corner;
    pivot.position.set(sign * (hero ? front ? .84 : .855 : width * .432), radius, wheelbase * (front ? .5 : -.5));
    car.add(pivot);
    const spin = hero ? new THREE.Group() : pivot;
    if (hero) { spin.name = 'WheelSpin_' + corner; pivot.add(spin); }
    const cylinder = (r: number, w: number) => new THREE.CylinderGeometry(r, r, w, 32).rotateZ(Math.PI / 2);
    part(spin, cylinder(radius, .28), tire, 'Tyre_' + corner, 0, 0, 0);
    part(spin, cylinder(radius * .72, .03), rim, 'Alloy_' + corner, sign * .136, 0, 0);
    part(spin, cylinder(radius * .6, .02), trim, 'Hub_' + corner, sign * .15, 0, 0);
    for (let j = 0; j < 5; j++) {
      part(spin, rounded(.026, .036, radius * 1.3, .012), rim, 'Spoke', sign * .169, 0, 0).rotation.x = j * Math.PI / 5;
    }
    part(pivot, rounded(.045, .125, .075, .018), caliper, 'Caliper_' + corner, sign * .158, 0, -.145);
  }
  const lamps = (name: MaterialName, node: string, color: number, x: number, y: number, w: number, front: boolean) => {
    const lamp = mat(name, color);
    for (const side of x === 0 ? [1] : [-1, 1]) {
      part(car, rounded(w, .063, .09, .028), lamp, node, side * x, y, (length / 2 - .04) * (front ? 1 : -1));
    }
  };
  lamps('Mat_Headlight_Emissive', 'Light_Headlight', 0xe2ebff, width * .34, belt * .8, .38, true);
  lamps('Mat_DRL_Emissive', 'Light_DRL', 0xffffff, width * .34, belt * .88, .39, true);
  lamps('Mat_Taillight_Emissive', 'Light_Taillight', 0xb10007, width * .34, belt * .8, .46, false);
  lamps('Mat_Brake_Emissive', 'Light_Brake', 0xa90709, width * .34, belt * .71, .42, false);
  lamps('Mat_Reverse_Emissive', 'Light_Reverse', 0x888c90, width * .24, belt * .60, .125, false);
  for (const side of ['L', 'R'] as const) {
    const amber = mat('Mat_Blinker' + side + '_Emissive', 0xb35a02);
    part(car, rounded(.13, .069, .095, .025), amber, 'Light_Blinker_' + side, (side === 'L' ? 1 : -1) * width * .4, belt * .6, .043 - length / 2);
  }
  return root;
}

/** The same API is available to hosts that prefer an injectable loader instance. */
export class VehicleLoader {
  readonly loadHeroMercedes = loadHeroMercedes;
  readonly loadTrafficTemplates = loadTrafficTemplates;
  readonly instantiateTrafficRig = instantiateTrafficRig;
  readonly applyTuningAppearance = applyTuningAppearance;
  readonly updateHeroVehicleVisuals = updateHeroVehicleVisuals;
}
