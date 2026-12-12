import * as THREE from 'three';
import type {
  GraphicsQuality,
  SubCameraMode,
  SubTelemetry,
  SubUpgradeConfig,
} from './contracts';
import { UnderwaterEngine } from './graphics/UnderwaterEngine';
import {
  applySubUpgradesVisual,
  disposeAssetLoader,
  loadHeroSubmersible,
  loadLeviathanRig,
  loadPropModel,
  setSubEffectsQuality,
  updateSubVisuals,
} from './graphics/AssetLoader';
import { TrenchField } from './world/TrenchField';
import { AbyssWorld } from './world/AbyssWorld';
import { SubPhysics } from './physics/SubPhysics';
import { SubCameraRig } from './physics/SubCameraRig';
import { LeviathanAI } from './entities/LeviathanAI';
import { FaunaManager } from './entities/FaunaManager';
import { MissionSystem } from './entities/MissionSystem';
import { AbyssAudio } from './audio/AbyssAudio';
import { SubInput } from './input/SubInput';
import { SubConfigStore } from './ui/SubConfigStore';
import { TerminalHud } from './ui/TerminalHud';

declare global {
  interface Window {
    __KAIKO__?: {
      setCamera: (mode: SubCameraMode) => void;
      getCamera: () => SubCameraMode;
      setQuality: (q: GraphicsQuality) => void;
      getQuality: () => GraphicsQuality;
      setUpgrades: (patch: Partial<SubUpgradeConfig>) => void;
      triggerSonar: () => void;
      toggleSilent: () => void;
      toggleLights: () => void;
      teleportTo: (x: number, y: number, z: number, headingRad?: number) => void;
      openDrawer: (open: boolean) => void;
      getTelemetry: () => SubTelemetry;
      getLeviathanPos: () => { x: number; y: number; z: number; state: string };
      getStats: () => {
        fps: number;
        quality: GraphicsQuality;
        cameraMode: SubCameraMode;
        subFallback: boolean;
        leviathanFallback: boolean;
        joystickTilt: number;
        lampIntensity: number;
        scanBeamVisible: boolean;
        hasJoystick: boolean;
        coresTotal: number;
      };
    };
  }
}

function createBootOverlay(root: HTMLElement): {
  setStatus: (text: string, pct: number) => void;
  dismiss: () => void;
} {
  const el = document.createElement('div');
  el.className = 'k9-boot';
  el.style.cssText = [
    'position:fixed',
    'inset:0',
    'z-index:60',
    'display:flex',
    'flex-direction:column',
    'align-items:center',
    'justify-content:center',
    'gap:14px',
    'background:radial-gradient(circle at 50% 40%, #071b2d 0%, #02070e 80%)',
    'color:#dff4ff',
    'font-family:ui-monospace,SFMono-Regular,Menlo,Monaco,Consolas,monospace',
    'transition:opacity 440ms ease',
  ].join(';');
  el.innerHTML = `
    <div style="letter-spacing:0.32em;font-size:11px;color:#22d3ee;opacity:0.85;">MARIANA TRENCH · 10,900M EXPEDITION</div>
    <div style="letter-spacing:0.18em;font-size:30px;font-weight:800;text-shadow:0 0 24px rgba(34,211,238,0.35);">KAIKO-9</div>
    <div style="letter-spacing:0.26em;font-size:12px;color:#f59e0b;margin-top:-8px;">HADAL DESCENT</div>
    <div style="width:240px;height:3px;border-radius:99px;background:rgba(34,211,238,0.16);overflow:hidden;margin-top:4px;">
      <div class="k9-boot-bar" style="width:12%;height:100%;background:linear-gradient(90deg,#22d3ee,#f59e0b);transition:width 240ms ease;"></div>
    </div>
    <div class="k9-boot-msg" style="font-size:11px;letter-spacing:0.1em;opacity:0.7;">Pressurizing titanium sphere…</div>
  `;
  root.appendChild(el);
  const bar = el.querySelector<HTMLElement>('.k9-boot-bar')!;
  const msg = el.querySelector<HTMLElement>('.k9-boot-msg')!;
  return {
    setStatus(text: string, pct: number) {
      msg.textContent = text;
      bar.style.width = `${Math.max(5, Math.min(100, pct))}%`;
    },
    dismiss() {
      el.style.opacity = '0';
      el.style.pointerEvents = 'none';
      window.setTimeout(() => el.remove(), 480);
    },
  };
}

async function bootstrap(): Promise<void> {
  const canvas = document.getElementById('game-canvas') as HTMLCanvasElement | null;
  const uiRoot = document.getElementById('ui-root') as HTMLElement | null;
  if (!canvas || !uiRoot) {
    throw new Error('Missing #game-canvas or #ui-root in index.html');
  }

  const boot = createBootOverlay(uiRoot);
  const config = new SubConfigStore();

  const resolveQuality = (): GraphicsQuality =>
    config.graphics.autoQuality
      ? UnderwaterEngine.detectDefaultQuality()
      : config.graphics.quality;

  let effectiveQuality: GraphicsQuality = resolveQuality();

  boot.setStatus('Initializing underwater WebGL2 & 3D sonar…', 20);
  const engine = new UnderwaterEngine(canvas, {
    ...config.graphics,
    quality: effectiveQuality,
  });
  const trench = new TrenchField();
  const world = new AbyssWorld(engine.scene, trench, effectiveQuality);

  boot.setStatus('Loading KAIKO-9, Leviathan, Nereus-4 & trench…', 45);
  const [subRig, leviathanRig, jellyModel, fishModel] = await Promise.all([
    loadHeroSubmersible(),
    loadLeviathanRig(),
    loadPropModel('jellyfish_giant'),
    loadPropModel('abyss_fish'),
    world.build(),
  ]);

  boot.setStatus('Calibrating 6-DOF thrusters & abyssal acoustics…', 84);
  engine.scene.add(subRig.root);
  engine.scene.add(leviathanRig.root);
  applySubUpgradesVisual(subRig, config.upgrades);
  setSubEffectsQuality(subRig, effectiveQuality);

  const physics = new SubPhysics(trench, config.upgrades);
  const cameraRig = new SubCameraRig(trench);
  cameraRig.setCockpitEye(subRig.cockpitEyeLocal, THREE.MathUtils.degToRad(-9));
  cameraRig.setMode(config.cameraMode);
  cameraRig.attachOrbitEvents(canvas);

  const leviathanAI = new LeviathanAI(leviathanRig);
  const fauna = new FaunaManager(trench);
  fauna.init(jellyModel, fishModel);
  fauna.addToScene(engine.scene);
  fauna.setQuality(effectiveQuality);

  const mission = new MissionSystem(trench);
  const audio = new AbyssAudio(config.muted);
  const input = new SubInput(uiRoot, config.touchMode);

  let freeDiveOverride = false;

  const hud = new TerminalHud(uiRoot, config, {
    onRelaunch: () => {
      freeDiveOverride = false;
      mission.reset();
      physics.resetToStart();
      leviathanAI.reset();
      input.clear();
    },
    onContinue: () => {
      freeDiveOverride = true;
      physics.repairHull();
      input.clear();
    },
    onDrawerChange: (open) => {
      input.setEnabled(!open);
    },
  });

  const applyQualityAll = (q: GraphicsQuality) => {
    effectiveQuality = q;
    engine.setQuality(q);
    world.applyQuality(q);
    fauna.setQuality(q);
    setSubEffectsQuality(subRig, q);
  };

  const unsubscribe = config.subscribe((settings, changed) => {
    if (changed === 'graphics') {
      const nextQuality = resolveQuality();
      if (nextQuality !== effectiveQuality) applyQualityAll(nextQuality);
      engine.setFilmGrain(settings.graphics.filmGrain);
    } else if (changed === 'upgrades') {
      physics.setUpgrades(settings.upgrades);
      applySubUpgradesVisual(subRig, settings.upgrades);
    } else if (changed === 'cameraMode') {
      cameraRig.setMode(settings.cameraMode);
    } else if (changed === 'touchMode') {
      input.setTouchMode(settings.touchMode);
    } else if (changed === 'muted') {
      audio.setMuted(settings.muted);
    }
  });

  const scanOriginWorld = new THREE.Vector3();
  const getScanOrigin = (t: SubTelemetry): THREE.Vector3 => {
    if (subRig.scanOrigin) {
      subRig.scanOrigin.getWorldPosition(scanOriginWorld);
      return scanOriginWorld;
    }
    return scanOriginWorld.set(0, -0.2, 2.55).applyQuaternion(t.quaternion).add(t.position);
  };

  // Pending synthetic triggers for QA / external hooks
  let pendingPing = false;
  let pendingSilent = false;
  let pendingLights = false;

  // Prime frame 1 cleanly
  let telemetry = physics.getTelemetry();
  subRig.root.position.copy(telemetry.position);
  subRig.root.quaternion.copy(telemetry.quaternion);
  subRig.root.updateMatrixWorld(true);
  updateSubVisuals(subRig, telemetry, 0.016);
  cameraRig.update(0.016, telemetry, engine.camera);
  world.update(0.016, telemetry.position, telemetry, mission.getBlackBoxes());
  fauna.update(0.016, telemetry.position);
  engine.update(0.016, telemetry.position, telemetry.depthMeters, telemetry.sonarPulse);
  engine.render();

  boot.setStatus('Dive ready', 100);
  boot.dismiss();

  let fps = 60;
  let fpsFrames = 0;
  let fpsElapsed = 0;
  let warmupFrames = 4;
  let lastTime = performance.now();
  let rafId = 0;

  const onResize = () => {
    engine.resize(window.innerWidth, window.innerHeight);
  };
  window.addEventListener('resize', onResize);

  const onVisibility = () => {
    if (!document.hidden) lastTime = performance.now();
  };
  document.addEventListener('visibilitychange', onVisibility);

  window.__KAIKO__ = {
    setCamera(mode: SubCameraMode) {
      config.setCameraMode(mode);
      cameraRig.setMode(mode);
    },
    getCamera() {
      return cameraRig.getMode();
    },
    setQuality(q: GraphicsQuality) {
      config.setGraphics({ quality: q, autoQuality: false });
    },
    getQuality() {
      return effectiveQuality;
    },
    setUpgrades(patch: Partial<SubUpgradeConfig>) {
      config.setUpgrades(patch);
    },
    triggerSonar() {
      pendingPing = true;
    },
    toggleSilent() {
      pendingSilent = true;
    },
    toggleLights() {
      pendingLights = true;
    },
    teleportTo(x: number, y: number, z: number, headingRad?: number) {
      physics.teleportTo(new THREE.Vector3(x, y, z), headingRad);
      telemetry = physics.getTelemetry();
      subRig.root.position.copy(telemetry.position);
      subRig.root.quaternion.copy(telemetry.quaternion);
      subRig.root.updateMatrixWorld(true);
      cameraRig.update(0.05, telemetry, engine.camera);
      world.update(0.05, telemetry.position, telemetry, mission.getBlackBoxes());
      engine.update(0.05, telemetry.position, telemetry.depthMeters, telemetry.sonarPulse);
      engine.render();
    },
    openDrawer(open: boolean) {
      hud.setDrawerOpen(open);
    },
    getTelemetry() {
      return telemetry;
    },
    getLeviathanPos() {
      return {
        x: leviathanRig.root.position.x,
        y: leviathanRig.root.position.y,
        z: leviathanRig.root.position.z,
        state: leviathanAI.state,
      };
    },
    getStats() {
      return {
        fps: Math.round(fps),
        quality: effectiveQuality,
        cameraMode: cameraRig.getMode(),
        subFallback: Boolean(subRig.root.userData.proceduralFallback),
        leviathanFallback: Boolean(leviathanRig.root.userData.proceduralFallback),
        joystickTilt: subRig.joystick && subRig.joystickRestQuat
          ? subRig.joystick.quaternion.angleTo(subRig.joystickRestQuat) : 0,
        lampIntensity: subRig.floodSpotLights[0]?.intensity ?? 0,
        scanBeamVisible: !!engine.scene.getObjectByName('Kaiko_ScanBeam')?.visible,
        hasJoystick: Boolean(subRig.joystick),
        coresTotal: mission.getBlackBoxes().length,
      };
    },
  };

  const frame = (now: number) => {
    rafId = requestAnimationFrame(frame);
    const rawDt = Math.max(0.001, (now - lastTime) / 1000);
    lastTime = now;
    const dt = Math.min(0.05, rawDt);

    if (warmupFrames > 0) {
      warmupFrames--;
    } else {
      fpsFrames++;
      fpsElapsed += rawDt;
      if (fpsElapsed >= 0.45) {
        fps = fpsFrames / fpsElapsed;
        fpsFrames = 0;
        fpsElapsed = 0;
      }
    }

    const ctrl = input.read();
    if (pendingPing) {
      ctrl.sonarPing = true;
      pendingPing = false;
    }
    if (pendingSilent) {
      ctrl.toggleSilent = true;
      pendingSilent = false;
    }
    if (pendingLights) {
      ctrl.toggleLights = true;
      pendingLights = false;
    }

    if (ctrl.cameraCycle) {
      const nextMode = config.cycleCamera();
      cameraRig.setMode(nextMode);
    }
    if (ctrl.reset) {
      freeDiveOverride = false;
      mission.reset();
      physics.resetToStart();
      leviathanAI.reset();
    }

    const lev = leviathanAI.update(dt, telemetry, trench);
    if (lev.strikeDamage > 0) {
      physics.applyDamage(lev.strikeDamage);
    }

    const mState = mission.update(
      dt,
      telemetry.position,
      getScanOrigin(telemetry),
      engine.scene,
      telemetry.hullIntegrity,
    );

    if (freeDiveOverride && mState.missionStage !== 'hull_breach') {
      // The extraction beacon is no longer an objective, even after leaving its radius.
      mState.nearestObjectiveDir.set(0, 0, 0);
      mState.nearestObjectiveDist = Infinity;
      mState.nearestObjectiveLabel = 'Free dive';
      mState.missionStage = 'exploring';
    }

    telemetry = physics.update(dt, ctrl, mState, lev.distance, lev.alert);

    subRig.root.position.copy(telemetry.position);
    subRig.root.quaternion.copy(telemetry.quaternion);
    subRig.root.updateMatrixWorld(true);

    updateSubVisuals(subRig, telemetry, dt);
    cameraRig.update(dt, telemetry, engine.camera);
    fauna.update(dt, telemetry.position);
    world.update(dt, telemetry.position, telemetry, mission.getBlackBoxes());
    engine.update(dt, telemetry.position, telemetry.depthMeters, telemetry.sonarPulse);
    engine.render();

    audio.update(telemetry);
    hud.update(telemetry, fps, effectiveQuality, {
      x: leviathanRig.root.position.x,
      z: leviathanRig.root.position.z,
    });
  };

  rafId = requestAnimationFrame(frame);

  window.addEventListener('beforeunload', () => {
    cancelAnimationFrame(rafId);
    unsubscribe();
    window.removeEventListener('resize', onResize);
    document.removeEventListener('visibilitychange', onVisibility);
    audio.dispose();
    input.dispose();
    hud.dispose();
    cameraRig.dispose();
    mission.dispose();
    fauna.dispose();
    world.dispose();
    engine.dispose();
    disposeAssetLoader();
  });
}

bootstrap().catch((err) => {
  console.error('[KAIKO-9] Fatal initialization error:', err);
  const uiRoot = document.getElementById('ui-root');
  if (uiRoot) {
    uiRoot.innerHTML = `<div style="position:fixed;inset:0;display:grid;place-items:center;background:#030912;color:#f87171;font-family:monospace;padding:24px;text-align:center;">
      <div>Failed to start KAIKO-9: HADAL DESCENT:<br/>${String(err)}</div>
    </div>`;
  }
});
