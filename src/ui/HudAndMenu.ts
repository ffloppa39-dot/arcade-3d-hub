import {
  TIMES_OF_DAY, type CameraMode, type GraphicsQuality, type GraphicsSettings,
  type PlayerTelemetry, type TimeOfDay, type TuningConfig,
} from '../contracts';
import {
  BODY_COLORS, RIM_COLORS, CALIPER_COLORS, DEFAULT_GRAPHICS, DEFAULT_TUNING,
} from '../tuning/TuningStore';
import type { Swatch, TouchMode } from '../tuning/TuningStore';
import './styles.css';

export interface HudOptions {
  graphics?: GraphicsSettings;
  tuning?: TuningConfig;
  cameraMode?: CameraMode;
  touchMode?: TouchMode;
  muted?: boolean;
  onGraphicsChange?: (graphics: GraphicsSettings) => void;
  onTuningChange?: (tuning: TuningConfig) => void;
  onCameraChange?: (mode: CameraMode) => void;
  onTouchModeChange?: (mode: TouchMode) => void;
  onMuteChange?: (muted: boolean) => void;
  onMenuChange?: (open: boolean) => void;
}

const CAMERAS: readonly CameraMode[] = ['chase', 'close', 'cockpit', 'hood', 'bumper', 'orbit'];
const PAINTS = { bodyColor: BODY_COLORS, rimColor: RIM_COLORS, caliperColor: CALIPER_COLORS };
type PaintKey = keyof typeof PAINTS;
const upper = (name: string) => name.charAt(0).toUpperCase() + name.slice(1);
const icon = (body: string) =>
  `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round"
    stroke-linejoin="round" aria-hidden="true">${body}</svg>`;
const volume = '<path d="M3 9h4l5-4v14l-5-4H3z"/>';
const ICON = {
  sound: icon(volume + '<path d="M16 8.5a5 5 0 0 1 0 7M19 5a10 10 0 0 1 0 14"/>'),
  mute: icon(volume + '<path d="m16 9 6 6m-6 0 6-6"/>'),
  camera: icon('<path d="M4 7h3l2-3h6l2 3h3a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V9a2 2 0 0 1 2-2Z"/><circle cx="12" cy="12.5" r="3.75"/>'),
  settings: icon('<path d="m9 4 1-2h4l1 2 1.6.95L19 5l2 3.5-1.3 2v3l1.3 2L19 19l-2.4-.05L15 20l-1 2h-4l-1-2-1.6-1.05L5 19l-2-3.5 1.3-2v-3L3 8.5 5 5l2.4-.05Z"/><circle cx="12" cy="12" r="3.4"/>'),
  close: icon('<path d="M5 5l14 14M5 19 19 5"/>'),
  chevron: icon('<path d="m6 9 6 6 6-6"/>'),
  merge: icon('<path d="M7 21V4m-4 4 4-4 4 4m6 13v-5l-6-6"/>'),
  turbo: icon('<path d="M19.5 11A7.5 7.5 0 1 1 12 3.5H22V8h-6a5 5 0 1 0 1 6h-5v-3Z"/>'),
};

function arc() {
  const point = (ratio: number, radius: number) => {
    const a = (165 + 197*ratio)*Math.PI/180;
    return (112+radius*Math.cos(a)).toFixed(2) + ' ' + (111+radius*Math.sin(a)).toFixed(2);
  };
  const line = (start: number, end: number, r: number) =>
    `M${point(start, r)} A${r} ${r} 0 ${197*(end-start)>180 ? 1 : 0} 1 ${point(end, r)}`;
  let ticks = '';
  for (let i = 0; i <= 35; i++) {
    const n = i/35;
    ticks += `<path d="M${point(n, 87)} L${point(n, i%5 ? 84 : 79)}" stroke="${i >= 31 ? '#ff644c' : 'white'}"
      opacity="${i%5 ? .45 : .95}" stroke-width="${i%5 ? 1 : 1.7}"/>`;
  }
  return `<svg class="aa-arc" viewBox="0 0 224 156" aria-hidden="true" fill="none">
    <path d="${line(0, 1, 95)}" stroke="#ffffff45" stroke-width="5"/>
    <path d="${line(.873, 1, 95)}" stroke="#fe493b" stroke-width="5"/>
    <path class="aa-revs" d="${line(0, 1, 95)}" pathLength="100" stroke="currentColor" stroke-width="5" stroke-dasharray="100" stroke-dashoffset="88"/>
    ${ticks}</svg>`;
}

function select(key: string, title: string, values: readonly string[], labels?: readonly string[]) {
  return `<label class="aa-option"><span>${title}</span><span class="aa-select">
    <select aria-label="${title}" data-setting="${key}">${values.map((v, i) =>
      `<option value="${v}">${labels?.[i] ?? upper(v)}</option>`).join('')}</select>${ICON.chevron}</span></label>`;
}

function palette(key: PaintKey, title: string, swatches: readonly Swatch[]) {
  return `<div class="aa-palette" role="group" aria-label="${title}">
      <div><span>${title}</span><span data-caption="${key}"></span></div>
      <div class="aa-swatches">${swatches.map(s =>
        `<button type="button" data-paint="${key}" data-color="${s.color}" title="${s.name}"
          aria-label="${s.name}" aria-pressed="false" style="--paint:${s.color}"></button>`).join('')}</div>
    </div>`;
}

function markup() {
  return `<div class="aa-tools">
    <div class="aa-performance"><b class="aa-fps">—</b><span>FPS</span><i></i><b class="aa-quality"></b></div>
    <button type="button" class="aa-audio"></button>
    <button type="button" class="aa-camera" title="Change camera (C)">${ICON.camera}<span></span></button>
    <button type="button" class="aa-settings" aria-label="Settings and tuning" title="Settings and tuning" aria-expanded="false">${ICON.settings}</button>
  </div>
  <div class="aa-warning" role="status">${ICON.merge} Merge left <b></b></div>
  <div class="aa-cluster" aria-label="Instruments">
    ${arc()}<div class="aa-speed">0</div>
    <div class="aa-readout"><strong class="aa-gear">1</strong><span>KM/H</span></div>
    <div class="aa-boost" aria-label="Turbo boost">${ICON.turbo}<i><b></b></i></div>
  </div>
  <div class="aa-hint">
    <span><kbd>WASD</kbd> Drive</span><span><kbd>Space</kbd> Drift</span>
    <span><kbd>C</kbd> Camera</span><span><kbd>R</kbd> Reset</span>
  </div>
  <div class="aa-shade"></div>
  <section class="aa-drawer" role="dialog" aria-label="Settings and tuning" aria-modal="true" inert>
    <header><h2><i></i>Garage</h2><button type="button" class="aa-close" aria-label="Close garage">${ICON.close}</button></header>
    <div class="aa-scroll">
      <h3>Drive</h3>
      ${select('quality', 'Graphics', ['auto', 'low', 'medium', 'high', 'ultra'])}
      ${select('timeOfDay', 'Time of day', TIMES_OF_DAY)}
      ${select('camera', 'Camera', CAMERAS)}
      ${select('touch', 'Touch controls', ['auto', 'on', 'off'])}
      <h3>Performance</h3>
      ${select('engineStage', 'Engine', ['0', '1', '2', '3'], ['Stock · 639 hp', 'Stage 1 · 720 hp', 'Stage 2 · 800 hp', 'Apex 900'])}
      ${select('brakeStage', 'Brakes', ['0', '1', '2'], ['Stock', 'Sport', 'Ceramic'])}
      ${select('handlingStage', 'Suspension', ['0', '1', '2'], ['Comfort', 'Sport+', 'Track'])}
      <h3>Finish</h3>
      ${palette('bodyColor', 'Body paint', BODY_COLORS)}
      ${palette('rimColor', 'Rims', RIM_COLORS)}
      ${palette('caliperColor', 'Calipers', CALIPER_COLORS)}
    </div>
  </section>`;
}

/** The host supplies initial settings and callbacks. The set* methods only
 * reflect external changes (e.g. keyboard camera cycling), never echo them. */
export class HudAndMenu {
  private host = document.createElement('div');
  private events = new AbortController();
  private options: HudOptions;
  private graphics = { ...DEFAULT_GRAPHICS };
  private tuning = { ...DEFAULT_TUNING };
  private cameraMode: CameraMode = 'chase';
  private muted = false;
  private open = false;
  private moved = false;
  private speed: HTMLElement;
  private gear: HTMLElement;
  private rpm: SVGPathElement;
  private boost: HTMLElement;
  private fps: HTMLElement;
  private quality: HTMLElement;
  private warning: HTMLElement;
  private meters: HTMLElement;
  private drawer: HTMLElement;
  private lastSpeed = -1;
  private lastGear = -5;
  private lastRPM = -1;
  private lastBoost = -1;
  private lastFPS = -1;
  private lastDistance = Infinity;

  constructor(root: HTMLElement, options: HudOptions = {}) {
    this.options = options;
    this.host.className = 'aa-hud';
    this.host.innerHTML = markup();
    root.appendChild(this.host);
    this.speed = this.el('.aa-speed');
    this.gear = this.el('.aa-gear');
    this.rpm = this.el<SVGPathElement>('.aa-revs');
    this.boost = this.el('.aa-boost b');
    this.fps = this.el('.aa-fps');
    this.quality = this.el('.aa-quality');
    this.warning = this.el('.aa-warning');
    this.meters = this.el('.aa-warning b');
    this.drawer = this.el('.aa-drawer');
    this.setGraphics(options.graphics ?? DEFAULT_GRAPHICS);
    this.setTuning(options.tuning ?? DEFAULT_TUNING);
    this.setTouchMode(options.touchMode ?? 'auto');
    this.setCameraMode(options.cameraMode ?? 'chase');
    this.setMuted(options.muted ?? false);
    const { signal } = this.events;
    this.host.addEventListener('click', e => {
      const target = (e.target as Element).closest<HTMLElement>('button, .aa-shade');
      if (!target) return;
      if (target.matches('.aa-shade, .aa-close')) this.setOpen(false, e.detail === 0);
      else if (target.matches('.aa-settings')) this.setOpen(true);
      else if (target.matches('.aa-audio')) {
        this.setMuted(!this.muted);
        options.onMuteChange?.(this.muted);
      } else if (target.matches('.aa-camera')) {
        this.setCameraMode(CAMERAS[(CAMERAS.indexOf(this.cameraMode)+1)%CAMERAS.length]);
        options.onCameraChange?.(this.cameraMode);
      } else if (target.dataset.paint) {
        this.setTuning({ ...this.tuning, [target.dataset.paint]: target.dataset.color });
        options.onTuningChange?.({ ...this.tuning });
      }
      if (e.detail && !this.open) target.blur();
    }, { signal });
    this.drawer.addEventListener('change', e => {
      if (!(e.target instanceof HTMLSelectElement)) return;
      const key = e.target.dataset.setting, value = e.target.value;
      if (key === 'quality' || key === 'timeOfDay') {
        if (key === 'quality') {
          this.graphics.autoQuality = value === 'auto';
          if (!this.graphics.autoQuality) this.graphics.quality = value as GraphicsQuality;
        } else this.graphics.timeOfDay = value as TimeOfDay;
        this.setGraphics(this.graphics);
        options.onGraphicsChange?.({ ...this.graphics });
      } else if (key === 'camera') {
        this.setCameraMode(value as CameraMode);
        options.onCameraChange?.(this.cameraMode);
      } else if (key === 'touch') {
        this.setTouchMode(value as TouchMode);
        options.onTouchModeChange?.(value as TouchMode);
      } else if (key === 'engineStage' || key === 'brakeStage' || key === 'handlingStage') {
        this.setTuning({ ...this.tuning, [key]: Number(value) });
        options.onTuningChange?.({ ...this.tuning });
      }
    }, { signal });
    window.addEventListener('keydown', e => {
      if (!this.open) return;
      if (e.key === 'Escape') this.setOpen(false);
      if (e.key !== 'Tab') return;
      const controls = this.drawer.querySelectorAll<HTMLElement>('button, select');
      const first = controls[0], last = controls[controls.length-1];
      if (document.activeElement === (e.shiftKey ? first : last)) {
        e.preventDefault();
        (e.shiftKey ? last : first).focus();
      }
    }, { signal });
  }

  private el<T extends Element = HTMLElement>(selector: string): T {
    return this.host.querySelector<T>(selector)!;
  }

  private value(name: string, value: string) {
    this.el<HTMLSelectElement>(`[data-setting="${name}"]`).value = value;
  }

  setGraphics(settings: GraphicsSettings) {
    this.graphics = { ...settings };
    this.value('quality', settings.autoQuality ? 'auto' : settings.quality);
    this.value('timeOfDay', settings.timeOfDay);
    this.quality.textContent = settings.quality;
  }

  setTuning(tuning: TuningConfig) {
    this.tuning = { ...tuning };
    this.value('engineStage', String(tuning.engineStage));
    this.value('brakeStage', String(tuning.brakeStage));
    this.value('handlingStage', String(tuning.handlingStage));
    for (const key of Object.keys(PAINTS) as PaintKey[]) {
      const color = tuning[key].toLowerCase();
      const active = PAINTS[key].find(p => p.color === color);
      this.el(`[data-caption="${key}"]`).textContent = active?.name ?? color.toUpperCase();
      for (const button of this.host.querySelectorAll<HTMLElement>(`[data-paint="${key}"]`)) {
        button.setAttribute('aria-pressed', String(button.dataset.color === color));
      }
    }
  }

  setTouchMode(mode: TouchMode) { this.value('touch', mode); }

  setCameraMode(mode: CameraMode) {
    this.cameraMode = mode;
    this.host.dataset.camera = mode;
    this.value('camera', mode);
    this.el('.aa-camera span').textContent = upper(mode);
    this.el('.aa-camera').setAttribute('aria-label', 'Change camera. Current view ' + upper(mode));
  }

  setMuted(muted: boolean) {
    this.muted = muted;
    const button = this.el('.aa-audio');
    button.innerHTML = muted ? ICON.mute : ICON.sound;
    button.setAttribute('aria-label', muted ? 'Unmute audio' : 'Mute audio');
    button.title = muted ? 'Unmute audio' : 'Mute audio';
  }

  isOpen() { return this.open; }

  setOpen(open: boolean, restoreFocus = true) {
    if (open === this.open) return;
    this.open = open;
    this.host.classList.toggle('is-open', open);
    this.drawer.inert = !open;
    this.el('.aa-settings').setAttribute('aria-expanded', String(open));
    if (open) this.el('.aa-close').focus({ preventScroll: true });
    else if (restoreFocus) this.el('.aa-settings').focus({ preventScroll: true });
    this.options.onMenuChange?.(open);
  }

  update(t: PlayerTelemetry, fps: number, quality: GraphicsQuality = this.graphics.quality, narrowingDistanceAhead = Infinity) {
    const speed = Math.round(Math.abs(t.speedKmh));
    if (speed !== this.lastSpeed) {
      this.speed.textContent = String(speed);
      this.lastSpeed = speed;
    }
    if (t.gear !== this.lastGear) {
      this.gear.textContent = t.gear < 0 ? 'R' : t.gear === 0 ? 'N' : String(t.gear);
      this.lastGear = t.gear;
    }
    const revs = Math.round(Math.min(1, t.rpm/t.maxRpm)*1000);
    if (revs !== this.lastRPM) {
      this.rpm.setAttribute('stroke-dashoffset', String(100-revs/10));
      this.rpm.classList.toggle('is-hot', revs > 870);
      this.lastRPM = revs;
    }
    const boost = Math.round(t.turboBoost*100);
    if (boost !== this.lastBoost) {
      this.boost.style.transform = `scaleX(${boost/100})`;
      this.lastBoost = boost;
    }
    if (fps > 0 && Math.round(fps) !== this.lastFPS) {
      this.fps.textContent = String(Math.round(fps));
      this.lastFPS = Math.round(fps);
    }
    if (quality !== this.quality.textContent) this.quality.textContent = quality;
    if (!this.moved && (speed > 7 || t.distanceDrivenKm > .006)) {
      this.host.classList.add('is-driving');
      this.moved = true;
    }
    const meters = narrowingDistanceAhead >= 0 && narrowingDistanceAhead < 220
      ? Math.ceil(narrowingDistanceAhead/5)*5 : Infinity;
    if (meters !== this.lastDistance) {
      this.warning.classList.toggle('is-near', meters < Infinity);
      this.meters.textContent = meters < Infinity ? `${meters} m` : '';
      this.lastDistance = meters;
    }
  }

  dispose() {
    this.events.abort();
    this.host.remove();
  }
}
