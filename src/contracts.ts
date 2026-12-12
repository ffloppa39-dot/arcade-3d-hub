import * as THREE from 'three';

export type GraphicsQuality = 'low' | 'medium' | 'high' | 'ultra';
export const TIMES_OF_DAY = ['day', 'sunset', 'overcast', 'night'] as const;
export type TimeOfDay = typeof TIMES_OF_DAY[number];
export type CameraMode = 'chase' | 'close' | 'cockpit' | 'hood' | 'bumper' | 'orbit';
export type BiomeType = 'forest' | 'meadow' | 'mountain' | 'valley';

export interface GraphicsSettings {
  quality: GraphicsQuality;
  autoQuality: boolean;
  timeOfDay: TimeOfDay;
}

export interface TuningConfig {
  engineStage: 0 | 1 | 2 | 3; // 0: Stock (639hp), 1: Stage 1 (720hp), 2: Stage 2 (800hp), 3: Apex 900hp
  brakeStage: 0 | 1 | 2;      // 0: Stock, 1: Sport, 2: Carbon-Ceramic
  handlingStage: 0 | 1 | 2;   // 0: Comfort, 1: Sport+, 2: Track
  bodyColor: string;          // Hex color
  rimColor: string;           // Hex color
  caliperColor: string;       // Hex color
}

export interface ControlInput {
  throttle: number;    // 0..1
  brake: number;       // 0..1
  steer: number;       // -1 (left) .. +1 (right)
  handbrake: boolean;
  shiftUp: boolean;
  shiftDown: boolean;
  headlightsToggle: boolean;
  cameraCycle: boolean;
  reset: boolean;
  horn: boolean;
}

export interface RoadSample {
  s: number;
  position: THREE.Vector3;
  tangent: THREE.Vector3;     // unit forward (+s)
  up: THREE.Vector3;          // unit road normal (includes banking)
  right: THREE.Vector3;       // unit right (T x U); d > 0 is right (forward lanes)
  bankAngle: number;          // radians
  curvature: number;          // 1/m signed curvature
  slope: number;              // dy/ds
  lanesForward: number;       // continuous 1.0 .. 2.0 (1 = 2-lane road, 2 = 4-lane road)
  asphaltHalfWidth: number;   // meters from centerline to asphalt edge (4.3 .. 7.5)
  shoulderWidth: number;      // meters beyond asphalt
  totalHalfWidth: number;     // asphaltHalfWidth + shoulderWidth (guardrail line)
  biome: BiomeType;
  isNarrowingZone: boolean;
  narrowingDistanceAhead: number; // meters to next 4->2 merge taper end, Infinity if far
}

export interface RoadZoneInfo {
  sStart: number;
  sEnd: number;
  type: 'narrow_4_to_2' | 'widen_2_to_4';
}

export interface IRoadSystem {
  readonly totalLength: number;
  readonly zones: ReadonlyArray<RoadZoneInfo>;
  wrapS(s: number): number;
  sample(s: number, target?: RoadSample): RoadSample;
  /** Project arbitrary 3D world point onto nearest road (s, d, heightAboveRoad). Optional hintS speeds up lookup. */
  projectWorldPoint(worldPos: THREE.Vector3, hintS?: number): {
    s: number;
    d: number;
    heightAboveRoad: number;
    sample: RoadSample;
  };
  /** Returns lane center lateral offsets d (>0 forward, <0 oncoming) for given s */
  getForwardLaneCenters(s: number): number[];
  getOncomingLaneCenters(s: number): number[];
  getTerrainHeight(x: number, z: number): number;
}

export interface PlayerTelemetry {
  speedKmh: number;
  speedMs: number;
  rpm: number;
  maxRpm: number;
  gear: number; // -1 = R, 0 = N, 1..8 = forward
  throttle: number;
  brake: number;
  steerAngle: number;       // front wheel visual steer angle (rad)
  wheelSpinAngle: number;   // cumulative wheel rotation (rad)
  slipAngle: number;        // rad
  driftIntensity: number;   // 0..1 (for tire squeal, smoke, skidmarks)
  isBraking: boolean;
  isReversing: boolean;
  isAirborne: boolean;
  bodyPitch: number;        // rad (squat/dive)
  bodyRoll: number;         // rad (corner lean)
  suspensionOffset: number; // m vertical bounce
  turboBoost: number;       // 0..1
  justShifted: 'up' | 'down' | null;
  exhaustPop: boolean;      // trigger crackle/pop on lift-off
  collisionImpulse: number; // 0..1 impulse this frame
  worldPosition: THREE.Vector3;
  worldQuaternion: THREE.Quaternion;
  worldVelocity: THREE.Vector3;
  roadS: number;
  roadD: number;
  distanceDrivenKm: number;
  headlightsOn: boolean;
  activeSpoilerLift: number; // 0..1
  leftRearWheelWorld: THREE.Vector3;
  rightRearWheelWorld: THREE.Vector3;
}

export type TrafficVehicleClass = 'sedan' | 'suv' | 'hatchback' | 'coupe' | 'van';

export interface TrafficCarState {
  id: number;
  vehicleClass: TrafficVehicleClass;
  direction: 1 | -1; // +1 forward, -1 oncoming
  s: number;
  d: number;
  speedMs: number;
  position: THREE.Vector3;
  quaternion: THREE.Quaternion;
  halfLength: number;
  halfWidth: number;
  height: number;
  braking: boolean;
  blinker: 'none' | 'left' | 'right';
  wheelSpin: number;
}

export interface NearbyTrafficAudio {
  relativePos: THREE.Vector3;
  relativeSpeedMs: number;
  distance: number;
  speedMs: number;
}

export interface LoadedVehicleRig {
  root: THREE.Group;
  bodyMaterials: THREE.MeshStandardMaterial[];
  rimMaterials: THREE.MeshStandardMaterial[];
  caliperMaterials: THREE.MeshStandardMaterial[];
  wheelPivotsFront: THREE.Object3D[];
  wheelSpins: THREE.Object3D[];
  activeSpoiler?: THREE.Object3D;
  steeringWheel?: THREE.Object3D;
  headlightMaterials: THREE.MeshStandardMaterial[];
  drlMaterials: THREE.MeshStandardMaterial[];
  taillightMaterials: THREE.MeshStandardMaterial[];
  brakeMaterials: THREE.MeshStandardMaterial[];
  reverseMaterials: THREE.MeshStandardMaterial[];
  blinkerLeftMaterials: THREE.MeshStandardMaterial[];
  blinkerRightMaterials: THREE.MeshStandardMaterial[];
  headlightSpotLights?: THREE.SpotLight[];
}
