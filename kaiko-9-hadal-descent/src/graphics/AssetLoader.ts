import * as THREE from 'three';
import { DRACOLoader } from 'three/addons/loaders/DRACOLoader.js';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { CockpitDisplays } from './CockpitDisplays';
import { ThrusterBubbles } from './ThrusterBubbles';
import type { GraphicsQuality, LoadedLeviathanRig, LoadedSubRig, SubTelemetry, SubUpgradeConfig } from '../contracts';

const X = new THREE.Vector3(1, 0, 0);
const Z = new THREE.Vector3(0, 0, 1);
const stations = ['FL', 'FR', 'RL', 'RR'];
const BEAM_ANGLE = 0.272;
const BEAM_POWER = 2100;
let decoder: DRACOLoader | undefined;
let gltfLoader: GLTFLoader | undefined;

function loader(): GLTFLoader {
  if (!gltfLoader) {
    decoder = new DRACOLoader().setDecoderPath('./draco/').setWorkerLimit(3);
    gltfLoader = new GLTFLoader().setDRACOLoader(decoder);
  }
  return gltfLoader;
}

export function disposeAssetLoader(): void {
  decoder?.dispose();
  decoder = gltfLoader = undefined;
}

function named<T extends THREE.Object3D>(
  parent: THREE.Object3D, object: T, name: string, x = 0, y = 0, z = 0,
): T {
  object.name = name;
  object.position.set(x, y, z);
  parent.add(object);
  return object;
}

function fallbackMaterial(name: string, color: number, glow = 0) {
  const m = new THREE.MeshStandardMaterial({
    color, roughness: 0.44, metalness: 0.32,
    emissive: glow ? color : 0, emissiveIntensity: glow,
  });
  m.name = name;
  return m;
}

// Self-contained standby assets keep the controls, lighting and scanner functional
// during a failed fetch or while the production models are still exporting.
function standbySub(): THREE.Group {
  const root = new THREE.Group();
  root.name = 'SubRoot';
  const paint = fallbackMaterial('Mat_HullPaint', 0xf6a921);
  const frame = fallbackMaterial('Mat_TitaniumFrame', 0x384859);
  const glass = fallbackMaterial('Mat_AcrylicDome', 0x8accf2);
  const led = fallbackMaterial('Mat_Floodlight_Emissive', 0xe5faff, 8);
  const bronze = fallbackMaterial('Mat_Propeller', 0xc6a15a);
  const shell = new THREE.SphereGeometry(1, 36, 20);
  named(root, new THREE.Mesh(shell, paint), 'HullShell', 0, 0, -0.78).scale.set(1, 0.98, 1.78);
  named(root, new THREE.Mesh(shell, glass), 'AcrylicDome', 0, 0.12, 1.04).scale.set(1.01, 1.02, 1.19);
  named(root, new THREE.Mesh(new THREE.TorusGeometry(0.96, 0.094, 12, 52), frame), 'HullFrame', 0, 0.08, 1.0);
  const cabin = named(root, new THREE.Group(), 'CockpitInterior', 0, 0, 0);
  named(cabin, new THREE.Mesh(new THREE.BoxGeometry(1.6, 0.35, 0.3), frame), 'Console', 0, -0.46, 1.18);
  named(cabin, new THREE.Mesh(new THREE.BoxGeometry(0.58, 0.22, 0.02),
    fallbackMaterial('Mat_Console', 0x06e2cd, 1.8)), 'Display', 0, -0.41, 1.01);
  const stick = named(cabin, new THREE.Group(), 'Joystick_Main', 0.34, -0.39, 0.83);
  named(stick, new THREE.Mesh(new THREE.CapsuleGeometry(0.032, 0.23), frame), 'Grip', 0, 0.1);
  named(root, new THREE.Group(), 'CockpitEye', 0, 0.265, 0.405);
  named(root, new THREE.Group(), 'Light_ScanBeam', 0, -0.2, 2.55);
  named(root, new THREE.Mesh(shell, fallbackMaterial('Mat_Strobe_Emissive', 0xff7908, 5)),
    'Light_Strobe', 0, 1.03, -0.6).scale.setScalar(0.1);
  for (const side of [-1, 1]) {
    const suffix = side === 1 ? 'L' : 'R';
    named(root, new THREE.Mesh(shell, led), 'Light_FloodMain', side * 0.35, 1.08, 1.23).scale.setScalar(0.12);
    const arm = named(root, new THREE.Group(), 'Arm_' + suffix, side * 0.69, -0.74, 0.61);
    named(arm, new THREE.Mesh(new THREE.CapsuleGeometry(0.075, 1.63), frame), 'ArmLink', 0, 0, 0.86)
      .rotation.x = Math.PI / 2;
    for (const end of ['F', 'R']) {
      const nozzle = named(root, new THREE.Group(), 'Thruster_' + end + suffix, 1.22 * side, 0, end === 'F' ? 0.5 : -1.61);
      named(nozzle, new THREE.Mesh(new THREE.TorusGeometry(0.3, 0.077, 10, 24), paint), 'Shroud');
      const prop = named(nozzle, new THREE.Group(), 'Prop_' + end + suffix);
      for (let j = 0; j < 5; j++) {
        const a = Math.PI * 0.4 * j;
        const blade = named(prop, new THREE.Mesh(shell, bronze), 'Blade', 0.12 * Math.sin(a), 0.12 * Math.cos(a));
        blade.rotation.z = -a;
        blade.scale.set(0.04, 0.122, 0.026);
      }
    }
  }
  return root;
}

function standbyProp(name: string): THREE.Group {
  if (name === 'kaiko9_sub') return standbySub();
  const group = new THREE.Group();
  const stone = fallbackMaterial('Mat_Basalt', 0x4f5661);
  const steel = fallbackMaterial('Mat_Frame', 0x627583);
  const glow = fallbackMaterial('Mat_Biolum_Body', 0x25e6eb, 2);
  const globe = new THREE.SphereGeometry(1, 18, 12);
  const oval = (parent: THREE.Object3D, title: string, mat: THREE.Material,
    x: number, y: number, z: number, w: number, h: number, l: number) =>
    named(parent, new THREE.Mesh(globe, mat), title, x, y, z).scale.set(w, h, l);
  switch (name) {
    case 'leviathan_angler': {
      group.name = 'LeviathanRoot';
      oval(group, 'BodyMain', stone, 0, 0, 1.5, 2.9, 2.75, 6.1);
      const jaw = named(group, new THREE.Group(), 'JawLower', 0, -1, 4.3);
      oval(jaw, 'Jaw', steel, 0, -0.25, 1.65, 2.31, 0.76, 2.1);
      const tail = named(group, new THREE.Group(), 'TailMid', 0, 0, -2.6);
      oval(tail, 'Peduncle', stone, 0, 0, -1.3, 1.2, 1.68, 2.8);
      oval(tail, 'TailFin', steel, 0, 0, -4.05, 0.2, 2.4, 1.22);
      const stalk = named(group, new THREE.Group(), 'LureStalk', 0, 2.5, 5.5);
      oval(stalk, 'LureBulb', fallbackMaterial('Mat_Biolum_Lure', 0x54fff6, 4), 0, 0.4, 2.35, 0.36, 0.36, 0.36);
      break;
    }
    case 'jellyfish_giant':
      oval(group, 'Bell', fallbackMaterial('Mat_JellyBell', 0xe56ca8, 1.1), 0, 1.3, 0, 1.7, 1.1, 1.7);
      for (let j = 0; j < 12; j++) oval(group, 'Tentacles', glow, Math.cos(j), -0.85, Math.sin(j), 0.03, 1.9, 0.03);
      break;
    case 'abyss_fish':
      oval(group, 'Lanternfish', steel, 0, 0, 0, 0.1, 0.14, 0.36);
      oval(group, 'Photophores', glow, 0, 0, 0, 0.11, 0.019, 0.26);
      break;
    case 'wreck_research_vessel':
      oval(group, 'Nereus_4', steel, 0, 2.7, 0, 4.2, 3.1, 14);
      named(group, new THREE.Mesh(new THREE.BoxGeometry(5.2, 3.35, 6.3), stone), 'Bridge', 0, 6, 3);
      break;
    case 'blackbox_beacon':
      named(group, new THREE.Mesh(new THREE.BoxGeometry(1.32, 0.87, 0.87),
        fallbackMaterial('Mat_Case', 0xef8714)), 'DataCore', 0, 0.44, 0);
      oval(group, 'Locator', fallbackMaterial('Mat_BeaconGlow', 0xff9c0f, 4.5), 0, 1.03, 0, 0.13, 0.18, 0.13);
      break;
    case 'rock_arch':
      named(group, new THREE.Mesh(new THREE.TorusGeometry(11, 4, 9, 25, Math.PI), stone), 'BasaltArch');
      break;
    case 'hydrothermal_vent':
      named(group, new THREE.Mesh(new THREE.CylinderGeometry(1.1, 4.1, 14, 10), stone), 'BlackSmoker', 0, 7);
      oval(group, 'Magma', fallbackMaterial('Mat_VentGlow', 0xff3504, 7), 0, 13.96, 0, 0.91, 0.16, 0.91);
      break;
    default:
      named(group, new THREE.Mesh(new THREE.ConeGeometry(3.5, 18, 9), stone), 'BasaltSpire', 0, 9);
  }
  return group;
}

export async function loadPropModel(name: string): Promise<THREE.Group> {
  const key = (name.split('/').pop() || '').replace(/\.glb$/i, '');
  let root: THREE.Group;
  try {
    const gltf = await loader().loadAsync(`./assets/models/${encodeURIComponent(key)}.glb`);
    root = gltf.scene;
    if (!root?.children.length) throw new Error('Empty glTF scene');
  } catch (error) {
    console.warn(`[KAIKO-9] ${key}.glb unavailable, using standby geometry.`, error);
    root = standbyProp(key);
    root.userData.standby = true;
  }
  root.name ||= key;
  root.traverse(node => {
    if (!(node instanceof THREE.Mesh)) return;
    node.receiveShadow = true;
    node.castShadow = !node.material.transparent;
  });
  return root;
}

function eachMaterial(root: THREE.Object3D, visit: (m: THREE.MeshStandardMaterial) => void): void {
  const seen = new Set<THREE.Material>();
  root.traverse(node => {
    if (!(node instanceof THREE.Mesh)) return;
    for (const mat of Array.isArray(node.material) ? node.material : [node.material]) {
      if (mat instanceof THREE.MeshStandardMaterial && !seen.has(mat)) {
        seen.add(mat);
        visit(mat);
      }
    }
  });
}

// Integrate scattering from the visible entry face into the conical light volume.
// Unit-length cone in local +Z. Uniform scaling preserves the camera/ray transform.
function shaftMaterial() {
  return new THREE.ShaderMaterial({
    name: 'Suspended silt · volumetric floodlight',
    uniforms: {
      uTint: { value: new THREE.Color(0xe2f2ff) },
      uPower: { value: 1 },
      uDetail: { value: 2 },
      uTime: { value: 0 },
      uSlope: { value: Math.tan(BEAM_ANGLE) },
    },
    transparent: true, depthWrite: false, side: THREE.DoubleSide,
    forceSinglePass: true, blending: THREE.AdditiveBlending,
    vertexShader: /* glsl */ `
      varying vec3 localPoint, localEye, n;
      void main() {
        localPoint = position;
        n = normal;
        mat3 scaledBasis = mat3(modelViewMatrix);
        localEye = -transpose(scaledBasis) * modelViewMatrix[3].xyz /
                    max(0.0001, dot(scaledBasis[0], scaledBasis[0]));
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
      }
    `,
    fragmentShader: /* glsl */ `
      uniform float uPower, uDetail, uTime, uSlope;
      uniform vec3 uTint;
      varying vec3 localPoint, localEye, n;
      void main() {
        bool inside = localEye.z > 0.0 && localEye.z < 1.0 && length(localEye.xy) < localEye.z * uSlope + 0.001;
        if (inside == gl_FrontFacing) discard;
        vec3 ray = normalize(localPoint - localEye);
        vec3 entry = inside ? localEye : localPoint;
        float facing = abs(dot(normalize(n), ray));
        float fresnel = smoothstep(0.004, 0.15, facing);
        float density = 0.0;
        int steps = uDetail < 0.5 ? 3 : (uDetail < 1.5 ? 5 : (uDetail < 2.5 ? 8 : 13));
        for (int i = 0; i < 13; ++i) {
          if (i >= steps) break;
          float t = (float(i) + 0.5) / float(steps);
          vec3 p = entry + ray * (t * t);
          float radius = max(0.001, 0.001 + uSlope * p.z);
          float radial = length(p.xy) / radius;
          float falloff = 1.0 - smoothstep(0.08, 1.0, radial);
          float attenuation = exp(-8.1 * max(0.0, p.z)) * smoothstep(0., 0.009, p.z)
            * (1. - smoothstep(0.58, 1., p.z));
          float filaments = 1.;
          if (uDetail > 1.5) {
            vec2 a = p.xy / radius;
            float warp = sin(9.2 * a.x + 3.8 * a.y - 0.48 * uTime + 21. * p.z);
            filaments += 0.077 * warp + 0.075 * sin(16. * a.y + 1.4 * warp + 0.27 * uTime);
            if (uDetail > 2.5) filaments += 0.065 * sin(53. * a.x + 32. * a.y + warp);
          }
          density += 2.0 * t * falloff * attenuation * filaments;
        }
        float phase = 1.45 - 0.81 * pow(max(0., ray.z), 3.0) + 1.24 * pow(max(-ray.z, 0.), 5.0);
        // The first few metres are too narrow to be resolved by the fixed
        // sample budget at side angles. Approximate their optical thickness
        // from the view angle of the entry surface, fading towards the rim.
        float nearLamp = pow(facing, 2.1) * 0.31 * exp(-12.0 * max(0.0, entry.z));
        float scatter = phase * density / float(steps) + (inside ? 0.0 : nearLamp);
        gl_FragColor = vec4(uTint * scatter * uPower * fresnel, 1.);
        #include <tonemapping_fragment>
        #include <colorspace_fragment>
      }
    `,
  });
}

function addFloodlights(rig: LoadedSubRig): void {
  const geometry = new THREE.CylinderGeometry(Math.tan(BEAM_ANGLE) + 0.001, 0.001, 1, 40)
    .rotateX(Math.PI / 2).translate(0, 0, 0.5);
  const material = shaftMaterial();
  for (const side of [1, -1]) {
    const label = side > 0 ? 'L' : 'R';
    const direction = new THREE.Vector3(0.125 * side, -0.115, 1).normalize();
    const lamp = new THREE.SpotLight(0xe2f2ff, BEAM_POWER, 94, BEAM_ANGLE, 0.58, 2);
    named(rig.root, lamp, 'K9_Flood_' + label, side * 0.34, 1.085, 1.325);
    lamp.userData.kaikoFlood = true;
    lamp.target.name = 'K9_Target_' + label;
    lamp.target.position.copy(lamp.position).addScaledVector(direction, 10);
    rig.root.add(lamp.target);
    lamp.shadow.camera.near = 0.2;
    lamp.shadow.focus = 1.025;
    const cone = named(rig.root, new THREE.Mesh(geometry, material), 'K9_Shaft_' + label);
    cone.position.copy(lamp.position);
    cone.quaternion.setFromUnitVectors(Z, direction);
    cone.scale.setScalar(lamp.distance);
    cone.renderOrder = 2;
    cone.userData.kaikoRay = true;
    rig.floodSpotLights.push(lamp);
    rig.volumetricCones.push(cone);
  }
}

interface RigMotion {
  time: number;
  range: number;
  lights: number;
  reach: number;
  heave: number;
  rests: Map<THREE.Object3D, THREE.Quaternion>;
  delta: THREE.Quaternion;
  euler: THREE.Euler;
}

const effects = new WeakMap<LoadedSubRig, { displays: CockpitDisplays; bubbles: ThrusterBubbles }>();

export function setSubEffectsQuality(rig: LoadedSubRig, quality: GraphicsQuality): void {
  effects.get(rig)?.bubbles.setQuality(quality);
}

const motion = new WeakMap<LoadedSubRig, RigMotion>();

function motionFor(rig: LoadedSubRig): RigMotion {
  let state = motion.get(rig);
  if (state) return state;
  state = {
    time: 0, range: 94, lights: 1, reach: 0, heave: 0,
    rests: new Map(), delta: new THREE.Quaternion(), euler: new THREE.Euler(),
  };
  for (const node of [...rig.arms, ...rig.thrusters, ...rig.propellers]) {
    state.rests.set(node, node.quaternion.clone());
  }
  motion.set(rig, state);
  return state;
}

export async function loadHeroSubmersible(): Promise<LoadedSubRig> {
  const root = await loadPropModel('kaiko9_sub');
  const nodes = (names: string[]) => names.map(name => root.getObjectByName(name))
    .filter((node): node is THREE.Object3D => Boolean(node));
  const eye = root.getObjectByName('CockpitEye');
  const eyeLocal = new THREE.Vector3(0, 0.265, 0.405);
  if (eye) root.worldToLocal(eye.getWorldPosition(eyeLocal));
  const joystick = root.getObjectByName('Joystick_Main');
  const rig: LoadedSubRig = {
    root, hullMaterials: [], strobeMaterials: [], floodlightMaterials: [],
    thrusters: nodes(stations.map(s => 'Thruster_' + s)),
    propellers: nodes(stations.map(s => 'Prop_' + s)),
    arms: nodes(['Arm_L', 'Arm_R']),
    joystick, joystickRestQuat: joystick?.quaternion.clone(),
    scanOrigin: root.getObjectByName('Light_ScanBeam'),
    floodSpotLights: [], volumetricCones: [], cockpitEyeLocal: eyeLocal,
  };
  eachMaterial(root, material => {
    if (material.name === 'Mat_HullPaint') rig.hullMaterials.push(material);
    if (material.name === 'Mat_Floodlight_Emissive') rig.floodlightMaterials.push(material);
    if (material.name === 'Mat_Strobe_Emissive') rig.strobeMaterials.push(material);
    if (material.name === 'Mat_AcrylicDome') {
      // Front faces reflect the environment from outside. From the pilot's eye
      // the convex viewport is back-facing, so no tint or refraction covers the HUD.
      material.side = THREE.FrontSide;
      material.transparent = true;
      material.depthWrite = false;
      material.opacity = 0.22;
      material.roughness = 0.076;
      material.metalness = 0.22;
      material.envMapIntensity = 1.85;
      if (material instanceof THREE.MeshPhysicalMaterial) {
        material.ior = 1.49;
        material.clearcoat = 1;
        material.clearcoatRoughness = 0.044;
      }
    }
  });
  root.getObjectByName('AcrylicDome')?.traverse(node => { node.castShadow = false; });
  addFloodlights(rig);
  effects.set(rig, { displays: new CockpitDisplays(root), bubbles: new ThrusterBubbles(rig) });
  motionFor(rig);
  return rig;
}

export function applySubUpgradesVisual(rig: LoadedSubRig, config: SubUpgradeConfig): void {
  for (const material of rig.hullMaterials) material.color.set(config.hullColor);
  const color = new THREE.Color(config.spotlightTint);
  // Shorter wavelengths retain more reach in seawater.
  const state = motionFor(rig);
  state.range = 88 + 28 * (color.b - color.r) + 3 * config.hullLevel;
  for (const material of rig.floodlightMaterials) {
    material.emissive.copy(color);
    material.color.copy(color);
  }
  for (const lamp of rig.floodSpotLights) {
    lamp.color.copy(color);
    lamp.distance = state.range;
  }
  for (const cone of rig.volumetricCones) {
    (cone.material as THREE.ShaderMaterial).uniforms.uTint.value.copy(color);
    cone.scale.setScalar(state.range);
  }
}

export function updateSubVisuals(rig: LoadedSubRig, telemetry: SubTelemetry, dt: number): void {
  const state = motionFor(rig);
  const { delta, rests, euler } = state;
  const { damp } = THREE.MathUtils;
  state.time += dt;
  rig.root.position.copy(telemetry.position);
  rig.root.quaternion.copy(telemetry.quaternion);
  state.heave = damp(state.heave, telemetry.heaveLoad, 6.4, dt);
  state.reach = damp(state.reach, telemetry.scanningCoreId == null ? 0 : 1, 4.2, dt);
  const phase = state.time % 1.72;
  const flash = Math.exp(-phase * 22) + 0.8 * Math.exp(-Math.abs(phase - 0.225) * 29);
  for (const m of rig.strobeMaterials) m.emissiveIntensity = 0.09 + 8.6 * flash;
  for (const node of rig.thrusters) {
    node.quaternion.copy(rests.get(node)!).multiply(delta.setFromAxisAngle(X, -0.54 * state.heave));
  }
  for (const node of rig.propellers) {
    const sign = node.name.endsWith('L') ? 1 : -1;
    node.quaternion.copy(rests.get(node)!).multiply(delta.setFromAxisAngle(Z, sign * telemetry.propSpinAngle));
  }
  if (rig.joystick && rig.joystickRestQuat) {
    euler.set(telemetry.joystickY * 0.3, 0, telemetry.joystickX * 0.34);
    delta.setFromEuler(euler).premultiply(rig.joystickRestQuat);
    rig.joystick.quaternion.slerp(delta, 1 - Math.exp(-12 * dt));
  }
  for (const arm of rig.arms) {
    const sign = arm.name.endsWith('L') ? 1 : -1;
    euler.set((-0.165 + 0.018 * Math.sin(5 * state.time)) * state.reach, -sign * 0.12 * state.reach, 0);
    arm.quaternion.copy(rests.get(arm)!).multiply(delta.setFromEuler(euler));
  }
  const fx = effects.get(rig);
  fx?.displays.update(telemetry, dt);
  fx?.bubbles.update(telemetry, dt);
  const level = !telemetry.lightsOn ? 0 : telemetry.silentRunning ? 0.072 : 1;
  state.lights = damp(state.lights, level, 13.5, dt);
  if (Math.abs(state.lights - level) < 0.0015) state.lights = level;
  const range = state.range * (0.37 + 0.63 * Math.sqrt(state.lights));
  for (const m of rig.floodlightMaterials) m.emissiveIntensity = 8.2 * state.lights;
  for (const lamp of rig.floodSpotLights) {
    lamp.intensity = BEAM_POWER * state.lights;
    lamp.distance = range;
    lamp.shadow.autoUpdate = state.lights > 0;
  }
  for (const cone of rig.volumetricCones) {
    const u = (cone.material as THREE.ShaderMaterial).uniforms;
    cone.visible = state.lights > 0;
    cone.scale.setScalar(range);
    u.uPower.value = state.lights;
    u.uTime.value = state.time;
  }
}

export async function loadLeviathanRig(): Promise<LoadedLeviathanRig> {
  const root = await loadPropModel('leviathan_angler');
  const lureBulb = root.getObjectByName('LureBulb');
  const lureLight = new THREE.PointLight(0x5bffed, 9.5, 14, 2);
  if (lureBulb) lureBulb.add(lureLight);
  else named(root, lureLight, 'Lure', 0, 2.85, 7.3);
  const biolumMaterials: THREE.MeshStandardMaterial[] = [];
  eachMaterial(root, mat => {
    if (/^Mat_(Biolum|EscaHeart)/.test(mat.name)) biolumMaterials.push(mat);
  });
  return {
    root, jawLower: root.getObjectByName('JawLower'), tailMid: root.getObjectByName('TailMid'),
    tailFin: root.getObjectByName('TailFin'), lureBulb, lureLight, biolumMaterials,
  };
}
