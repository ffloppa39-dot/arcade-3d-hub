import type { GraphicsQuality, SubCameraMode, SubGraphicsSettings, SubUpgradeConfig, TouchMode } from '../contracts';

export const HULL_PAINTS = [
  { name: 'Hadal Safety Yellow', color: '#e5a910' },
  { name: 'Nereus Titanium', color: '#6b7a8c' },
  { name: 'Abyssal Stealth Black', color: '#1a2028' },
  { name: 'Deep Rescue Orange', color: '#d94e1f' },
  { name: 'Research White', color: '#dce3ea' },
  { name: 'Bio-Teal', color: '#16888a' },
] as const;
export const SPOTLIGHT_TINTS = [
  { name: 'Halogen Warm', color: '#ffe5b8' },
  { name: 'Cold LED White', color: '#e2f2ff' },
  { name: 'Deep Cyan', color: '#8cecff' },
] as const;
export const CAMERA_MODES = ['cockpit', 'chase', 'close', 'orbit'] as const;
export const QUALITY_PRESETS = ['low', 'medium', 'high', 'ultra'] as const;
export const TOUCH_MODES = ['auto', 'on', 'off'] as const;

export interface SubConfig {
  graphics: SubGraphicsSettings;
  upgrades: SubUpgradeConfig;
  touchMode: TouchMode;
  cameraMode: SubCameraMode;
  muted: boolean;
}

const KEY = 'kaiko-9:config:v1';
const defaults: SubConfig = {
  graphics: { autoQuality: true, quality: 'high', filmGrain: true },
  upgrades: {
    thrusterLevel: 0, hullLevel: 2, sonarLevel: 1,
    hullColor: HULL_PAINTS[0].color, spotlightTint: SPOTLIGHT_TINTS[1].color,
  },
  touchMode: 'auto', cameraMode: 'chase', muted: false,
};

function choice<T extends string | number>(value: unknown, options: readonly T[], fallback: T): T {
  return options.includes(value as T) ? value as T : fallback;
}

function parse(data: Partial<SubConfig> | null): SubConfig {
  const g = data?.graphics;
  const u = data?.upgrades;
  const d = defaults.upgrades;
  const levels = [0, 1, 2] as const;
  return {
    graphics: {
      quality: choice<GraphicsQuality>(g?.quality, QUALITY_PRESETS, defaults.graphics.quality),
      autoQuality: typeof g?.autoQuality === 'boolean' ? g.autoQuality : defaults.graphics.autoQuality,
      filmGrain: typeof g?.filmGrain === 'boolean' ? g.filmGrain : defaults.graphics.filmGrain,
    },
    upgrades: {
      thrusterLevel: choice(u?.thrusterLevel, levels, d.thrusterLevel),
      hullLevel: choice(u?.hullLevel, levels, d.hullLevel),
      sonarLevel: choice(u?.sonarLevel, levels, d.sonarLevel),
      hullColor: choice(u?.hullColor, HULL_PAINTS.map(p => p.color), d.hullColor),
      spotlightTint: choice(u?.spotlightTint, SPOTLIGHT_TINTS.map(p => p.color), d.spotlightTint),
    },
    touchMode: choice(data?.touchMode, TOUCH_MODES, defaults.touchMode),
    cameraMode: choice(data?.cameraMode, CAMERA_MODES, defaults.cameraMode),
    muted: typeof data?.muted === 'boolean' ? data.muted : defaults.muted,
  };
}

type Listener = (settings: SubConfig, changed: keyof SubConfig) => void;

/** One live settings source for the drawer, physical controls and runtime. */
export class SubConfigStore {
  private state: SubConfig;
  private readonly listeners = new Set<Listener>();

  constructor() {
    try {
      this.state = parse(JSON.parse(localStorage.getItem(KEY) ?? 'null'));
    } catch {
      this.state = parse(null);
    }
  }

  get graphics(): SubGraphicsSettings { return this.state.graphics; }
  get upgrades(): SubUpgradeConfig { return this.state.upgrades; }
  get touchMode(): TouchMode { return this.state.touchMode; }
  get cameraMode(): SubCameraMode { return this.state.cameraMode; }
  get muted(): boolean { return this.state.muted; }

  setGraphics(patch: Partial<SubGraphicsSettings>): void {
    this.commit('graphics', { ...this.graphics, ...patch });
  }

  setUpgrades(patch: Partial<SubUpgradeConfig>): void {
    this.commit('upgrades', { ...this.upgrades, ...patch });
  }

  setTouchMode(mode: TouchMode): void { this.commit('touchMode', mode); }
  setCameraMode(mode: SubCameraMode): void { this.commit('cameraMode', mode); }
  setMuted(muted: boolean): void { this.commit('muted', muted); }

  cycleCamera(): SubCameraMode {
    this.setCameraMode(CAMERA_MODES[(CAMERA_MODES.indexOf(this.cameraMode) + 1) % CAMERA_MODES.length]);
    return this.cameraMode;
  }

  subscribe(listener: Listener): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  private commit<K extends keyof SubConfig>(key: K, value: SubConfig[K]): void {
    const valid = parse({ ...this.state, [key]: value });
    if (JSON.stringify(this.state[key]) === JSON.stringify(valid[key])) return;
    this.state = { ...this.state, [key]: valid[key] };
    try {
      localStorage.setItem(KEY, JSON.stringify(this.state));
    } catch {
      // Private browsing and origin storage quotas must not block live controls.
    }
    for (const listener of this.listeners) listener(this.state, key);
  }
}
