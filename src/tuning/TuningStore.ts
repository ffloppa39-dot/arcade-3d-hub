import { TIMES_OF_DAY, type GraphicsSettings, type TuningConfig } from '../contracts';

export type TouchMode = 'auto' | 'on' | 'off';
export type Swatch = { name: string; color: string };

export const BODY_COLORS: readonly Swatch[] = [
  { name: 'Obsidian Black', color: '#121417' },
  { name: 'Selenite Grey Magno', color: '#4f565e' },
  { name: 'AMG Green Hell Magno', color: '#1e5f34' },
  { name: 'Hyacinth Red', color: '#8c141c' },
  { name: 'Polar White', color: '#e8ecef' },
  { name: 'Spectral Blue', color: '#163a6e' },
  { name: 'Solarbeam Gold', color: '#c8941e' },
  { name: 'Matte Silver', color: '#9aa3ad' },
];

export const RIM_COLORS: readonly Swatch[] = [
  { name: 'Forged Silver', color: '#c1c5c9' },
  { name: 'Satin Black', color: '#1b1c20' },
  { name: 'Matte Bronze', color: '#866448' },
  { name: 'Champagne Gold', color: '#cbb485' },
];

export const CALIPER_COLORS: readonly Swatch[] = [
  { name: 'AMG Red', color: '#db222b' },
  { name: 'Ceramic Yellow', color: '#edb611' },
  { name: 'Silver', color: '#b6bbc1' },
  { name: 'Acid Green', color: '#a5d827' },
];

export const DEFAULT_GRAPHICS: Readonly<GraphicsSettings> = {
  quality: 'high', autoQuality: true, timeOfDay: 'day',
};

export const DEFAULT_TUNING: Readonly<TuningConfig> = {
  engineStage: 0, brakeStage: 0, handlingStage: 0,
  bodyColor: BODY_COLORS[1].color,
  rimColor: RIM_COLORS[0].color,
  caliperColor: CALIPER_COLORS[0].color,
};

const KEY = 'autobahn-apex:garage:v1';

function oneOf<T>(value: T, choices: readonly T[], fallback: T): T {
  return choices.includes(value) ? value : fallback;
}

function hex(value: string | undefined, fallback: string) {
  return typeof value === 'string' && /^#[a-f0-9]{6}$/i.test(value) ? value.toLowerCase() : fallback;
}

/** All reads return copies. A bad save or disabled localStorage leaves a usable, in-memory garage. */
export class TuningStore {
  private graphics = { ...DEFAULT_GRAPHICS };
  private tuning = { ...DEFAULT_TUNING };
  private touch: TouchMode = 'auto';
  private muted = false;

  constructor() {
    try {
      const data = JSON.parse(localStorage.getItem(KEY) ?? 'null');
      if (!data || typeof data !== 'object') return;
      this.applyGraphics(data.graphics ?? {});
      this.applyTuning(data.tuning ?? {});
      this.touch = oneOf<TouchMode>(data.touch, ['auto', 'on', 'off'], 'auto');
      this.muted = data.muted === true;
    } catch { /* A private window can disable storage entirely. */ }
  }

  getGraphics(): GraphicsSettings { return { ...this.graphics }; }
  getTuning(): TuningConfig { return { ...this.tuning }; }
  getTouchMode(): TouchMode { return this.touch; }
  isMuted(): boolean { return this.muted; }

  setGraphics(patch: Partial<GraphicsSettings>): GraphicsSettings {
    this.applyGraphics(patch);
    this.save();
    return this.getGraphics();
  }

  setTuning(patch: Partial<TuningConfig>): TuningConfig {
    this.applyTuning(patch);
    this.save();
    return this.getTuning();
  }

  setTouchMode(mode: TouchMode) {
    this.touch = oneOf(mode, ['auto', 'on', 'off'], this.touch);
    this.save();
  }

  setMuted(muted: boolean) {
    this.muted = muted;
    this.save();
  }

  private applyGraphics(patch: Partial<GraphicsSettings>) {
    const g = this.graphics;
    if (typeof patch.autoQuality === 'boolean') g.autoQuality = patch.autoQuality;
    if (patch.quality) g.quality = oneOf(patch.quality, ['low', 'medium', 'high', 'ultra'], g.quality);
    if (patch.timeOfDay) g.timeOfDay = oneOf(patch.timeOfDay, TIMES_OF_DAY, g.timeOfDay);
  }

  private applyTuning(patch: Partial<TuningConfig>) {
    const t = this.tuning;
    t.engineStage = oneOf(patch.engineStage ?? t.engineStage, [0, 1, 2, 3], t.engineStage);
    t.brakeStage = oneOf(patch.brakeStage ?? t.brakeStage, [0, 1, 2], t.brakeStage);
    t.handlingStage = oneOf(patch.handlingStage ?? t.handlingStage, [0, 1, 2], t.handlingStage);
    t.bodyColor = hex(patch.bodyColor, t.bodyColor);
    t.rimColor = hex(patch.rimColor, t.rimColor);
    t.caliperColor = hex(patch.caliperColor, t.caliperColor);
  }

  private save() {
    try {
      localStorage.setItem(KEY, JSON.stringify({
        graphics: this.graphics, tuning: this.tuning, touch: this.touch, muted: this.muted,
      }));
    } catch { /* Keep changes live even when quota is exhausted. */ }
  }
}
