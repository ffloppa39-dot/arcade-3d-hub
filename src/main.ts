import * as THREE from 'three';
import type {
  CameraMode,
  GraphicsQuality,
  GraphicsSettings,
  PlayerTelemetry,
  TimeOfDay,
  TuningConfig,
} from './contracts';
import { GraphicsEngine } from './graphics/GraphicsEngine';
import {
  applyTuningAppearance,
  loadHeroMercedes,
  loadTrafficTemplates,
  updateHeroVehicleVisuals,
} from './graphics/VehicleLoader';
import { RoadSystem } from './world/RoadSystem';
import { WorldBuilder } from './world/WorldBuilder';
import { CarPhysics } from './physics/CarPhysics';
import { CameraRig } from './physics/CameraRig';
import { TireEffects } from './physics/TireEffects';
import { TrafficManager } from './traffic/TrafficManager';
import { AudioEngine } from './audio/AudioEngine';
import { InputManager } from './input/InputManager';
import { TuningStore } from './tuning/TuningStore';
import { HudAndMenu } from './ui/HudAndMenu';

declare global {
  interface Window {
    __AUTOBAHN__?: {
      setCamera: (mode: CameraMode) => void;
      getCamera: () => CameraMode;
      setQuality: (q: GraphicsQuality) => void;
      getQuality: () => GraphicsQuality;
      setTimeOfDay: (tod: TimeOfDay) => void;
      getTimeOfDay: () => TimeOfDay;
      setTuning: (patch: Partial<TuningConfig>) => void;
      teleportToS: (s: number, speedKmh?: number, d?: number) => void;
      setCockpitEye: (x: number, y: number, z: number) => void;
      openMenu: (open: boolean) => void;
      getTelemetry: () => PlayerTelemetry;
      getTraffic: () => Array<{ id: number; s: number; d: number; direction: number }>;
      getStats: () => {
        fps: number;
        quality: GraphicsQuality;
        timeOfDay: TimeOfDay;
        cameraMode: CameraMode;
        heroFallback: boolean;
        trafficCount: number;
        hasSteeringWheel: boolean;
        spoilerAngle: number | undefined;
        brakeIntensity: number | undefined;
      };
    };
  }
}

function createLoaderOverlay(root: HTMLElement): {
  setStatus: (text: string, pct: number) => void;
  dismiss: () => void;
} {
  const el = document.createElement('div');
  el.className = 'aa-loader';
  el.style.cssText = [
    'position:fixed',
    'inset:0',
    'z-index:50',
    'display:flex',
    'flex-direction:column',
    'align-items:center',
    'justify-content:center',
    'gap:14px',
    'background:radial-gradient(circle at 50% 35%, #16202e 0%, #090d14 78%)',
    'color:#edf2f7',
    'font-family:system-ui,-apple-system,Segoe UI,Roboto,sans-serif',
    'transition:opacity 420ms ease',
  ].join(';');
  el.innerHTML = `
    <div style="letter-spacing:0.28em;font-size:13px;font-weight:700;opacity:0.65;">MERCEDES-AMG GT 63 S</div>
    <div style="letter-spacing:0.16em;font-size:32px;font-weight:800;">AUTOBAHN APEX</div>
    <div style="width:240px;height:3px;border-radius:99px;background:rgba(255,255,255,0.12);overflow:hidden;">
      <div class="aa-loader-bar" style="width:12%;height:100%;background:linear-gradient(90deg,#38bdf8,#f97316);transition:width 240ms ease;"></div>
    </div>
    <div class="aa-loader-msg" style="font-size:12px;letter-spacing:0.08em;opacity:0.7;">Initializing Alpine Highway…</div>
  `;
  root.appendChild(el);
  const bar = el.querySelector<HTMLElement>('.aa-loader-bar')!;
  const msg = el.querySelector<HTMLElement>('.aa-loader-msg')!;
  return {
    setStatus(text: string, pct: number) {
      msg.textContent = text;
      bar.style.width = `${Math.max(5, Math.min(100, pct))}%`;
    },
    dismiss() {
      el.style.opacity = '0';
      el.style.pointerEvents = 'none';
      window.setTimeout(() => el.remove(), 460);
    },
  };
}

async function bootstrap(): Promise<void> {
  const canvas = document.getElementById('game-canvas') as HTMLCanvasElement | null;
  const uiRoot = document.getElementById('ui-root') as HTMLElement | null;
  if (!canvas || !uiRoot) {
    throw new Error('Missing #game-canvas or #ui-root in index.html');
  }

  const loader = createLoaderOverlay(uiRoot);
  const store = new TuningStore();

  const storedGraphics = store.getGraphics();
  const effectiveQuality: GraphicsQuality = storedGraphics.autoQuality
    ? GraphicsEngine.detectDefaultQuality()
    : storedGraphics.quality;
  const initialGraphics: GraphicsSettings = {
    ...storedGraphics,
    quality: effectiveQuality,
  };
  let currentTuning: TuningConfig = store.getTuning();

  loader.setStatus('Creating WebGL2 renderer & sky…', 18);
  const graphics = new GraphicsEngine(canvas, initialGraphics);
  const road = new RoadSystem();
  const world = new WorldBuilder(graphics.scene, road, graphics.getQuality());

  loader.setStatus('Loading Mercedes-AMG, traffic & Alpine world…', 42);
  const [hero, trafficTemplates] = await Promise.all([
    loadHeroMercedes(),
    loadTrafficTemplates(),
    world.build(),
  ]);

  loader.setStatus('Initializing physics, traffic AI & V8 BiTurbo audio…', 82);
  graphics.scene.add(hero.root);
  applyTuningAppearance(hero, currentTuning);

  const carRootVisual = hero.root.getObjectByName('CarRoot') ?? null;
  const carRootBaseY = carRootVisual ? carRootVisual.position.y : 0;

  const physics = new CarPhysics(road, currentTuning);
  const cameraRig = new CameraRig('chase');
  cameraRig.attachOrbitEvents(canvas);

  const tires = new TireEffects(graphics.getQuality());
  tires.addToScene(graphics.scene);

  const traffic = new TrafficManager(road, trafficTemplates, graphics.getQuality());
  traffic.addToScene(graphics.scene);

  const audio = new AudioEngine(store.isMuted());
  const input = new InputManager(uiRoot, store.getTouchMode());

  const applyQualityAll = (q: GraphicsQuality) => {
    graphics.setQuality(q);
    world.applyQuality(q);
    tires.setQuality(q);
    traffic.setQuality(q);
  };

  let hud: HudAndMenu;
  hud = new HudAndMenu(uiRoot, {
    graphics: initialGraphics,
    tuning: currentTuning,
    cameraMode: cameraRig.getMode(),
    touchMode: store.getTouchMode(),
    muted: store.isMuted(),
    onGraphicsChange: (next) => {
      const resolvedQuality = next.autoQuality
        ? GraphicsEngine.detectDefaultQuality()
        : next.quality;
      const saved = store.setGraphics({ ...next, quality: resolvedQuality });
      applyQualityAll(resolvedQuality);
      graphics.setTimeOfDay(saved.timeOfDay);
      hud.setGraphics(saved);
    },
    onTuningChange: (next) => {
      currentTuning = store.setTuning(next);
      physics.setTuning(currentTuning);
      applyTuningAppearance(hero, currentTuning);
    },
    onCameraChange: (mode) => {
      cameraRig.setMode(mode);
    },
    onTouchModeChange: (mode) => {
      store.setTouchMode(mode);
      input.setTouchMode(mode);
    },
    onMuteChange: (muted) => {
      store.setMuted(muted);
      audio.setMuted(muted);
    },
    onMenuChange: (open) => {
      input.setEnabled(!open);
    },
  });

  // Prime first frame pose before dismissing loader so frame 1 is already crisp
  let telemetry = physics.getTelemetry();
  const bodyEuler = new THREE.Euler(0, 0, 0, 'YXZ');
  const syncHeroTransform = (t: PlayerTelemetry) => {
    hero.root.position.copy(t.worldPosition);
    hero.root.quaternion.copy(t.worldQuaternion);
    if (carRootVisual) {
      carRootVisual.position.y = carRootBaseY + t.suspensionOffset;
      bodyEuler.set(t.bodyPitch, 0, t.bodyRoll, 'YXZ');
      carRootVisual.quaternion.setFromEuler(bodyEuler);
    }
  };

  traffic.update(0.016, telemetry);
  syncHeroTransform(telemetry);
  updateHeroVehicleVisuals(hero, telemetry, 0.016);
  cameraRig.update(0.016, telemetry, graphics.camera);
  world.update(telemetry.worldPosition, graphics.getTimeOfDay());
  graphics.update(0.016, telemetry.worldPosition, hero.root);
  graphics.render();

  loader.setStatus('Ready to drive', 100);
  loader.dismiss();

  let fps = 0;
  let fpsFrames = 0;
  let fpsElapsed = 0;
  let lastTime = 0;
  let rafId = 0;

  const onResize = () => {
    graphics.resize(window.innerWidth, window.innerHeight);
  };
  window.addEventListener('resize', onResize);

  const onVisibility = () => {
    if (!document.hidden) {
      lastTime = 0;
      fpsFrames = fpsElapsed = 0;
    }
  };
  document.addEventListener('visibilitychange', onVisibility);

  // Clean diagnostic / QA handle
  window.__AUTOBAHN__ = {
    setCamera(mode: CameraMode) {
      cameraRig.setMode(mode);
      hud.setCameraMode(mode);
    },
    getCamera() {
      return cameraRig.getMode();
    },
    setQuality(q: GraphicsQuality) {
      store.setGraphics({ quality: q, autoQuality: false });
      applyQualityAll(q);
      hud.setGraphics({ quality: q, autoQuality: false, timeOfDay: graphics.getTimeOfDay() });
    },
    getQuality() {
      return graphics.getQuality();
    },
    setTimeOfDay(tod: TimeOfDay) {
      store.setGraphics({ timeOfDay: tod });
      graphics.setTimeOfDay(tod);
      hud.setGraphics({
        quality: graphics.getQuality(),
        autoQuality: store.getGraphics().autoQuality,
        timeOfDay: tod,
      });
    },
    getTimeOfDay() {
      return graphics.getTimeOfDay();
    },
    setTuning(patch: Partial<TuningConfig>) {
      currentTuning = store.setTuning(patch);
      physics.setTuning(currentTuning);
      applyTuningAppearance(hero, currentTuning);
      hud.setTuning(currentTuning);
    },
    teleportToS(s: number, speedKmh = 0, d?: number) {
      const wrapped = road.wrapS(s);
      telemetry = physics.resetToRoad(wrapped);
      if (typeof d === 'number') {
        telemetry.roadD = d;
      }
      if (speedKmh > 0) {
        telemetry.speedMs = speedKmh / 3.6;
        telemetry.speedKmh = speedKmh;
        telemetry.gear = speedKmh > 220 ? 6 : speedKmh > 170 ? 5 : speedKmh > 125 ? 4 : speedKmh > 80 ? 3 : 2;
        telemetry.rpm = Math.min(telemetry.maxRpm - 600, 2600 + (speedKmh % 60) * 62);
      }
      traffic.update(0.05, telemetry);
      syncHeroTransform(telemetry);
      updateHeroVehicleVisuals(hero, telemetry, 0.05);
      cameraRig.update(0.05, telemetry, graphics.camera);
      world.update(telemetry.worldPosition, graphics.getTimeOfDay());
      graphics.update(0.05, telemetry.worldPosition, hero.root);
      graphics.render();
    },
    setCockpitEye(x: number, y: number, z: number) {
      cameraRig.setCockpitEye(new THREE.Vector3(x, y, z));
    },
    openMenu(open: boolean) {
      hud.setOpen(open);
    },
    getTelemetry() {
      return telemetry;
    },
    getTraffic() {
      return traffic.getStates().map(({ id, s, d, direction }) => ({ id, s, d, direction }));
    },
    getStats() {
      return {
        fps: Math.round(fps),
        quality: graphics.getQuality(),
        timeOfDay: graphics.getTimeOfDay(),
        cameraMode: cameraRig.getMode(),
        heroFallback: Boolean(hero.root.userData.proceduralFallback),
        trafficCount: traffic.getStates().length,
        hasSteeringWheel: Boolean(hero.steeringWheel),
        spoilerAngle: hero.activeSpoiler?.rotation.x,
        brakeIntensity: hero.brakeMaterials[0]?.emissiveIntensity,
      };
    },
  };

  const frame = (now: number) => {
    rafId = requestAnimationFrame(frame);
    const elapsed = lastTime ? Math.max(0, (now - lastTime) / 1000) : 0;
    const dt = Math.min(0.05, Math.max(0.001, elapsed));
    lastTime = now;

    if (elapsed > 0) fpsFrames++;
    fpsElapsed += elapsed; // Only physics needs the 50 ms cap.
    if (fpsElapsed >= 0.45) {
      fps = fpsFrames / fpsElapsed;
      fpsFrames = 0;
      fpsElapsed = 0;
    }

    const controls = input.update(dt, telemetry.speedKmh);
    if (controls.cameraCycle) {
      hud.setCameraMode(cameraRig.cycleMode());
    }

    telemetry = physics.update(dt, controls, traffic.getStates());
    traffic.update(dt, telemetry);

    syncHeroTransform(telemetry);
    updateHeroVehicleVisuals(hero, telemetry, dt);

    cameraRig.update(dt, telemetry, graphics.camera);
    tires.update(dt, telemetry, road);
    world.update(telemetry.worldPosition, graphics.getTimeOfDay());
    graphics.update(dt, telemetry.worldPosition, hero.root);
    graphics.render();

    audio.update(
      dt,
      telemetry,
      traffic.getNearbyForAudio(telemetry.worldPosition, telemetry.worldVelocity, 3),
    );

    const roadSample = road.sample(telemetry.roadS);
    hud.update(telemetry, fps, graphics.getQuality(), roadSample.narrowingDistanceAhead);
  };

  rafId = requestAnimationFrame(frame);

  window.addEventListener('beforeunload', () => {
    cancelAnimationFrame(rafId);
    window.removeEventListener('resize', onResize);
    document.removeEventListener('visibilitychange', onVisibility);
    audio.dispose();
    input.dispose();
    cameraRig.dispose();
    tires.dispose();
    traffic.dispose();
    hud.dispose();
    world.dispose();
    graphics.dispose();
  });
}

bootstrap().catch((err) => {
  console.error('[AUTOBAHN APEX] Fatal initialization error:', err);
  const uiRoot = document.getElementById('ui-root');
  if (uiRoot) {
    uiRoot.innerHTML = `<div style="position:fixed;inset:0;display:grid;place-items:center;background:#0a0d14;color:#f87171;font-family:monospace;padding:24px;text-align:center;">
      <div>Failed to start AUTOBAHN APEX:<br/>${String(err)}</div>
    </div>`;
  }
});
