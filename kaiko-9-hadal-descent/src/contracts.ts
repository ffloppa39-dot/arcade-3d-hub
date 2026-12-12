import * as THREE from 'three';

export type GraphicsQuality = 'low' | 'medium' | 'high' | 'ultra';
export type SubCameraMode = 'cockpit' | 'chase' | 'close' | 'orbit';
export type DepthZone = 'twilight' | 'midnight' | 'hadal';
export type TouchMode = 'auto' | 'on' | 'off';

export interface SubGraphicsSettings {
  quality: GraphicsQuality;
  autoQuality: boolean;
  filmGrain: boolean;
}

export interface SubUpgradeConfig {
  thrusterLevel: 0 | 1 | 2;  // 0: Standard, 1: High-Torque, 2: Hadal Drive
  hullLevel: 0 | 1 | 2;      // 0: 6km Rating, 1: 9km Titanium, 2: 12km Abyssal Alloy
  sonarLevel: 0 | 1 | 2;     // 0: 180m Pulse, 1: 240m Wide, 2: 320m Deep-Scan
  hullColor: string;         // Hex paint color
  spotlightTint: string;     // Warm halogen / Cool LED / Deep-cyan
}

export interface SubControlInput {
  surge: number;       // -1 (reverse) .. +1 (forward)
  strafe: number;      // -1 (left) .. +1 (right)
  heave: number;       // -1 (dive down) .. +1 (ascend up)
  yaw: number;         // -1 (turn left) .. +1 (turn right)
  pitch: number;       // -1 (nose down) .. +1 (nose up)
  boost: boolean;
  sonarPing: boolean;  // edge-triggered
  toggleLights: boolean;
  toggleSilent: boolean;
  cameraCycle: boolean;
  reset: boolean;
}

export interface SonarPulseState {
  active: boolean;
  origin: THREE.Vector3;
  radius: number;
  maxRadius: number;
  intensity: number; // 0..1
  age: number;
}

export interface ThermalVentInfo {
  id: number;
  position: THREE.Vector3;
  plumeHeight: number;
  plumeRadius: number;
}

export interface BlackBoxInfo {
  id: number;
  name: string;
  position: THREE.Vector3;
  depthMeters: number;
  scanned: boolean;
  scanProgress: number; // 0..1
}

export interface ITrenchField {
  readonly extractionPoint: THREE.Vector3;
  readonly wreckPosition: THREE.Vector3;
  readonly vents: ReadonlyArray<ThermalVentInfo>;
  readonly initialBlackBoxes: ReadonlyArray<Omit<BlackBoxInfo, 'scanned' | 'scanProgress'>>;
  /** Depth in real ocean meters (1800..10900) for given world Y */
  worldYToDepth(y: number): number;
  /** Depth zone classification */
  getDepthZone(y: number): DepthZone;
  /** Signed distance (>0 open water, <=0 inside rock wall/floor) + outward normal */
  sampleWaterClearance(pos: THREE.Vector3, outNormal?: THREE.Vector3): {
    clearance: number;
    normal: THREE.Vector3;
    floorY: number;
    centerlineX: number;
    centerlineZ: number;
    canyonHalfWidth: number;
  };
}

export interface SubTelemetry {
  position: THREE.Vector3;
  quaternion: THREE.Quaternion;
  velocity: THREE.Vector3;
  speedMs: number;
  depthMeters: number;
  zone: DepthZone;
  headingDeg: number;      // 0..359
  pitchRad: number;
  rollRad: number;
  hullIntegrity: number;   // 0..100
  pressureStress: number;  // 0..1 (high when exceeding hull crush rating or near vent)
  battery: number;         // 0..100
  temperatureC: number;    // 1.5°C ambient, spikes to 80°C+ near black smokers
  noiseLevel: number;      // 0..1 (attracts Leviathan!)
  lightsOn: boolean;
  silentRunning: boolean;
  thrusterLoad: number;    // 0..1
  heaveLoad: number;       // -1..+1
  joystickX: number;       // -1..+1
  joystickY: number;       // -1..+1
  propSpinAngle: number;
  collisionImpulse: number; // 0..1
  hullCreakEvent: boolean;
  nearVentIntensity: number; // 0..1
  sonarCooldown: number;   // 0..1 (0 = ready)
  sonarPulse: SonarPulseState;
  scanningCoreId: number | null;
  scanProgress: number;    // 0..1
  coresRecovered: number;
  totalCores: number;
  missionStage: 'exploring' | 'extracting' | 'complete' | 'hull_breach';
  leviathanDistance: number;
  leviathanAlert: number;  // 0..1 (0 calm, >0.6 hunting!)
  nearestObjectiveDir: THREE.Vector3; // unit world vector to nearest unrecovered core or extraction
  nearestObjectiveDist: number;
  nearestObjectiveLabel: string;
}

export interface LoadedSubRig {
  root: THREE.Group;
  hullMaterials: THREE.MeshStandardMaterial[];
  floodlightMaterials: THREE.MeshStandardMaterial[];
  strobeMaterials: THREE.MeshStandardMaterial[];
  thrusters: THREE.Object3D[];
  propellers: THREE.Object3D[];
  arms: THREE.Object3D[];
  joystick?: THREE.Object3D;
  joystickRestQuat?: THREE.Quaternion;
  scanOrigin?: THREE.Object3D;
  floodSpotLights: THREE.SpotLight[];
  volumetricCones: THREE.Mesh[];
  cockpitEyeLocal: THREE.Vector3;
}

export interface LoadedLeviathanRig {
  root: THREE.Group;
  jawLower?: THREE.Object3D;
  tailMid?: THREE.Object3D;
  tailFin?: THREE.Object3D;
  lureBulb?: THREE.Object3D;
  lureLight?: THREE.PointLight;
  biolumMaterials: THREE.MeshStandardMaterial[];
}
