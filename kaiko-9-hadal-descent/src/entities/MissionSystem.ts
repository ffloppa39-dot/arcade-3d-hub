import * as THREE from 'three';
import type { BlackBoxInfo, ITrenchField, SubTelemetry } from '../contracts';

export type MissionState = Pick<SubTelemetry,
  'scanningCoreId' | 'scanProgress' | 'coresRecovered' | 'totalCores' |
  'missionStage' | 'nearestObjectiveDir' | 'nearestObjectiveDist' | 'nearestObjectiveLabel'
>;

const SCAN_RANGE = 15;
const SCAN_TIME = 2.4;
const EXTRACTION_RANGE = 15;
const BEAM_AXIS = new THREE.Vector3(0, 1, 0);

/** A unit-height cone. Its base sits on the vehicle emitter, even at very short range. */
function makeScanner() {
  const geometry = new THREE.CylinderGeometry(0.82, 0.036, 1, 40, 1, true);
  geometry.translate(0, 0.5, 0);
  const material = new THREE.ShaderMaterial({
    uniforms: { elapsed: { value: 0 }, progress: { value: 0 } },
    transparent: true,
    depthWrite: false,
    side: THREE.DoubleSide,
    blending: THREE.AdditiveBlending,
    toneMapped: false,
    vertexShader: `
      varying vec2 vUv;
      varying vec3 vNormal;
      varying vec3 vToEye;
      void main() {
        vUv = uv;
        vec4 mv = modelViewMatrix * vec4(position, 1.0);
        vToEye = -mv.xyz;
        vNormal = normalMatrix * normal;
        gl_Position = projectionMatrix * mv;
      }
    `,
    fragmentShader: `
      uniform float elapsed;
      uniform float progress;
      varying vec2 vUv;
      varying vec3 vNormal;
      varying vec3 vToEye;
      void main() {
        float facing = abs(dot(normalize(vNormal), normalize(vToEye)));
        float rim = pow(1.0 - clamp(facing, 0.0, 1.0), 3.0);
        float wave = fract(vUv.y * 2.6 - elapsed * 1.7);
        float rings = exp(-130.0 * (wave - 0.5) * (wave - 0.5));
        float ribs = pow(0.5 + 0.5 * cos(75.39822 * vUv.x - elapsed * 2.8), 14.0);
        float flash = smoothstep(0.90, 1.0, progress);
        float light = 0.041 + 0.13 * rim + 0.10 * rings + 0.055 * ribs;
        light += 0.36 * smoothstep(0.95, 1.0, vUv.y);
        vec3 tint = mix(vec3(0.018,0.74,1.0), vec3(0.52,1.0,1.0), flash);
        gl_FragColor = vec4(tint, light * (0.75 + 0.45 * progress));
        #include <colorspace_fragment>
      }
    `,
  });
  const beam = new THREE.Mesh(geometry, material);
  beam.name = 'Kaiko_ScanBeam';
  beam.renderOrder = 4;

  // The small, bright axial ray stays readable when the cone is almost edge-on.
  const ray = new THREE.Mesh(
    new THREE.CylinderGeometry(0.018, 0.009, 1, 8, 1, true).translate(0, 0.5, 0),
    new THREE.MeshBasicMaterial({
      color: 0x88faff, transparent: true, opacity: 0.85, toneMapped: false,
      depthWrite: false, blending: THREE.AdditiveBlending,
    }),
  );
  ray.renderOrder = 5;
  beam.add(ray);
  return beam;
}

export class MissionSystem {
  readonly state: MissionState;
  private readonly cores: BlackBoxInfo[];
  private readonly beam = makeScanner();
  private readonly axis = new THREE.Vector3();
  private activeCore: BlackBoxInfo | null = null;
  private scanSeconds = 0;

  constructor(private readonly trench: ITrenchField) {
    this.cores = trench.initialBlackBoxes.map(core => ({
      ...core, position: core.position.clone(), scanned: false, scanProgress: 0,
    }));
    this.state = {
      scanningCoreId: null, scanProgress: 0, coresRecovered: 0, totalCores: this.cores.length,
      missionStage: 'exploring', nearestObjectiveDir: new THREE.Vector3(),
      nearestObjectiveDist: 0, nearestObjectiveLabel: '',
    };
    this.reset();
  }

  getBlackBoxes(): ReadonlyArray<BlackBoxInfo> {
    return this.cores;
  }

  /** Live state shared with SubPhysics. The core objects also keep their identity on reset. */
  getState(): MissionState {
    return this.state;
  }

  reset(): void {
    this.stopScan();
    for (const core of this.cores) {
      core.scanned = false;
      core.scanProgress = 0;
    }
    this.state.coresRecovered = 0;
    this.state.missionStage = this.cores.length ? 'exploring' : 'extracting';
    this.updateObjective(this.trench.extractionPoint);
  }

  setHullBreached(): void {
    this.stopScan();
    this.state.missionStage = 'hull_breach';
  }

  private stopScan(): void {
    if (this.activeCore && !this.activeCore.scanned) this.activeCore.scanProgress = 0;
    this.activeCore = null;
    this.scanSeconds = 0;
    this.state.scanningCoreId = null;
    this.state.scanProgress = 0;
    this.beam.removeFromParent();
  }

  private updateObjective(subPos: THREE.Vector3): BlackBoxInfo | null {
    let nearest: BlackBoxInfo | null = null;
    let bestSq = Infinity;
    for (const core of this.cores) {
      if (core.scanned) continue;
      const sq = subPos.distanceToSquared(core.position);
      if (sq < bestSq) {
        nearest = core;
        bestSq = sq;
      }
    }
    const s = this.state;
    s.nearestObjectiveDir.subVectors(nearest?.position ?? this.trench.extractionPoint, subPos);
    s.nearestObjectiveDist = s.nearestObjectiveDir.length();
    s.nearestObjectiveDir.normalize();
    s.nearestObjectiveLabel = nearest?.name ?? 'EXTRACTION BEACON';
    return nearest;
  }

  private aimScanner(origin: THREE.Vector3, target: THREE.Vector3, scene: THREE.Scene): void {
    const beam = this.beam;
    if (beam.parent !== scene) scene.add(beam);
    this.axis.subVectors(target, origin);
    const length = this.axis.length();
    beam.visible = length > 0.001;
    if (!beam.visible) return;
    beam.position.copy(origin);
    beam.scale.set(1, length, 1);
    beam.quaternion.setFromUnitVectors(BEAM_AXIS, this.axis.divideScalar(length));
    beam.material.uniforms.elapsed.value = this.scanSeconds;
    beam.material.uniforms.progress.value = this.state.scanProgress;
  }

  update(
    dt: number, subPos: THREE.Vector3, scanOriginWorld: THREE.Vector3,
    scene: THREE.Scene, hullIntegrity = 100,
  ): MissionState {
    const s = this.state;
    const core = this.updateObjective(subPos);
    if (hullIntegrity <= 0 || s.missionStage === 'hull_breach') {
      this.setHullBreached();
      return s;
    }
    if (s.missionStage === 'complete') return s;
    if (!core) {
      s.missionStage = s.nearestObjectiveDist <= EXTRACTION_RANGE ? 'complete' : 'extracting';
      return s;
    }
    if (s.nearestObjectiveDist > SCAN_RANGE) {
      if (this.activeCore) this.stopScan();
      return s;
    }
    if (this.activeCore !== core) {
      this.stopScan();
      this.activeCore = core;
      s.scanningCoreId = core.id;
    }
    this.scanSeconds += Number.isFinite(dt) ? Math.max(0, dt) : 0;
    s.scanProgress = core.scanProgress = Math.min(1, this.scanSeconds / SCAN_TIME);
    if (this.scanSeconds + 1e-8 < SCAN_TIME) {
      this.aimScanner(scanOriginWorld, core.position, scene);
      return s;
    }

    core.scanned = true;
    core.scanProgress = 1;
    s.coresRecovered++;
    this.stopScan();
    if (!this.updateObjective(subPos)) s.missionStage = 'extracting';
    return s;
  }

  dispose(): void {
    this.stopScan();
    this.beam.traverse(child => {
      if (child instanceof THREE.Mesh) {
        child.geometry.dispose();
        child.material.dispose();
      }
    });
  }
}
