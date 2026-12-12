import type { GraphicsQuality, SubCameraMode, SubTelemetry, TouchMode } from '../contracts';
import { CAMERA_MODES, HULL_PAINTS, QUALITY_PRESETS, SPOTLIGHT_TINTS, SubConfigStore, TOUCH_MODES } from './SubConfigStore';
import './styles.css';

export interface TerminalHudActions {
  onRelaunch?: () => void;
  onContinue?: () => void;
  onDrawerChange?: (open: boolean) => void;
}

type Contact = { x: number; z: number };
const zones = { twilight: 'Twilight Ridge', midnight: 'Midnight Wreckage', hadal: 'Hadal Rift' };
const colors = { cyan: '#66edf9', amber: '#ffc262', danger: '#ff725b' };
const depths = new Intl.NumberFormat('en-US', { maximumFractionDigits: 0 });
const headings = ['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW'];
const unit = (n: number) => Math.max(0, Math.min(1, n));
const tau = Math.PI * 2;
const toRadians = Math.PI / 180;
const bearing = (x: number, z: number, heading: number) => Math.atan2(-x, z) - heading * toRadians;

function icon(paths: string) {
  return `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="${paths}"/></svg>`;
}

const volume = icon('M3 9h4l5-4v14l-5-4H3zM16 8q4 4 0 8m3-11q7 7 0 14');
const mute = icon('M3 9h4l5-4v14l-5-4H3zM16 9l6 6m0-6-6 6');
const camera = icon('M3 7h4l2-3h6l2 3h4v13H3zM16 13a4 4 0 1 1-8 0 4 4 0 0 1 8 0');
const gears = icon('M9 4l1-2h4l1 2 2 1 2-.3 2 3-1 2v4l1 2-2 3-2-.3-2 1-1 2h-4l-1-2-2-1-2 .3-2-3 1-2v-4L3 8l2-3 2 .3zM16 12a4 4 0 1 1-8 0 4 4 0 0 1 8 0');
const arrow = icon('M4 16 12 6l8 10-8-4z');
const close = icon('M5 5l14 14M19 5 5 19');
const hull = icon('M4 5 12 2l8 3v7q0 6-8 10-8-4-8-10z');
const cell = icon('M3 6h16v12H3zM22 10v4M7 10v4m4-4v4m4-4v4');
const warning = icon('M12 3 2 21h20zM12 9v5m0 3v.3');
const compass = icon('M12 2 4 21l8-5 8 5zM12 2v14');

function group(name: string, label: string, values: readonly string[], labels = values) {
  return `<div class="ka-field"><span>${label}</span>
    <div role="group" aria-label="${label}" class="ka-segments">
      ${values.map((v, i) => `<button data-field="${name}" data-value="${v}">${labels[i]}</button>`).join('')}
    </div>
  </div>`;
}

function palette(name: string, label: string, swatches: readonly { name: string; color: string }[]) {
  return `<div class="ka-field">
    <span>${label}<output data-id="${name}"></output></span>
    <div role="group" aria-label="${label}" class="ka-palette">
      ${swatches.map(s => `<button title="${s.name}" aria-label="${s.name}" style="--paint:${s.color}"
        data-field="${name}" data-value="${s.color}"><i></i></button>`).join('')}
    </div>
  </div>`;
}

function drawer() {
  return `<dialog class="ka-drawer" aria-labelledby="ka-drawer-title">
    <header><div><small>KAIKO-9 &nbsp; / &nbsp; DIVE CONTROL</small>
      <h2 id="ka-drawer-title">Systems &amp; Upgrades</h2></div>
      <button data-action="close" aria-label="Close systems" autofocus>${close}</button>
    </header>
    <div class="ka-scroll">
      <h3>01<span>Display &amp; input</span></h3>
      ${group('quality', 'Graphics', ['auto', ...QUALITY_PRESETS])}
      <div class="ka-switch"><span>Film grain</span><button role="switch" aria-label="Film grain"
        data-field="filmGrain"><i></i></button></div>
      ${group('cameraMode', 'Camera', CAMERA_MODES)}
      ${group('touchMode', 'Touch controls', TOUCH_MODES)}
      <h3>02<span>Submersible</span></h3>
      ${group('thrusterLevel', 'Thrusters', ['0', '1', '2'], ['0 · Stock', '1 · Torque', '2 · Hadal'])}
      ${group('hullLevel', 'Pressure hull rating', ['0', '1', '2'], ['6 km', '9 km', '12 km'])}
      ${group('sonarLevel', 'Sonar range', ['0', '1', '2'], ['180 m', '240 m', '320 m'])}
      ${palette('hullColor', 'Hull paint', HULL_PAINTS)}
      ${palette('spotlightTint', 'Floodlight tint', SPOTLIGHT_TINTS)}
      <details class="ka-guide">
        <summary>Flight controls</summary>
        <dl>
          <dt>Surge / turn</dt><dd>W S &nbsp; / &nbsp; A D</dd>
          <dt>Strafe / pitch</dt><dd>Z X or ← → &nbsp; / &nbsp; ↑ ↓</dd>
          <dt>Dive / ascend</dt><dd>Q E or Ctrl Shift</dd>
          <dt>Ping / boost</dt><dd>Space / B</dd>
          <dt>Lights / silent running</dt><dd>L / F</dd>
          <dt>Camera / reset</dt><dd>C / R</dd>
        </dl>
        <p>Gamepad · Steer with the left stick, strafe and pitch with the right. Use the triggers to dive and ascend. A / B / X / Y control ping, lights, silent running and camera. Bumpers boost. Back resets.</p>
      </details>
    </div>
  </dialog>`;
}

function markup() {
  return `<div class="ka-top">
    <div class="ka-navigation">
      <div class="ka-metrics">
        <div class="ka-depth"><small>Depth</small><strong><span data-id="depth">—</span><em> m</em></strong></div>
        <div><small>Zone</small><strong data-id="zone">—</strong></div>
        <div><small>Cores</small><strong data-id="cores">0 / 5</strong></div>
        <div><small>Temp</small><strong data-id="temp">—</strong></div>
      </div>
      <div class="ka-route">
        <span class="ka-heading"><i data-id="needle">${compass}</i><b data-id="heading">000° N</b></span>
        <span class="ka-objective"><i data-id="arrow">${arrow}</i><b data-id="label"></b><em data-id="range"></em></span>
      </div>
      <div class="ka-vitals">
        <div class="ka-stat">${hull}<span>Hull<span class="ka-long"> integrity</span></span><i><b data-id="hullBar"></b></i><strong data-id="hull"></strong></div>
        <div class="ka-stat">${cell}<span>Battery</span><i><b data-id="batteryBar"></b></i><strong data-id="battery"></strong></div>
        <div class="ka-status">
          <span data-id="silent">Silent</span><span data-id="lights">Lights</span>
          <span>Noise<i data-id="noise">${'<b></b>'.repeat(6)}</i></span>
        </div>
      </div>
    </div>
    <div class="ka-tools">
      <div class="ka-performance"><b data-id="fps">—</b>FPS<i></i><span data-id="preset"></span></div>
      <button data-action="mute" data-id="mute" aria-label="Mute sound"></button>
      <button data-action="camera" aria-label="Cycle camera" title="Cycle camera (C)">${camera}<span data-id="camera"></span></button>
      <button data-action="systems" data-id="systems" aria-label="Systems and upgrades" aria-haspopup="dialog">${gears}<span>Systems</span></button>
    </div>
  </div>
  <div class="ka-hint" data-id="hint">
    <span><b>WASD</b> Move</span> · <span><b>Q/E</b> Dive/Ascend</span> · <span><b>SPACE</b> Sonar Ping</span>
    · <span><b>F</b> Silent</span> · <span><b>L</b> Lights</span> · <span><b>C</b> Camera</span>
  </div>
  <div class="ka-scope">
    <canvas width="216" height="216" aria-label="Sonar scope" role="img"></canvas>
    <span data-id="sonar"></span>
  </div>
  <div class="ka-alert" data-id="warning" role="alert" hidden>${warning}<b data-id="warningText"></b></div>
  <div class="ka-scan" data-id="scan" role="progressbar" aria-label="Scanning data core" hidden>
    <svg viewBox="0 0 80 80"><circle r="36" cx="40" cy="40"/><circle data-id="scanArc" pathLength="100" r="36" cx="40" cy="40"/></svg>
    <strong data-id="progress"></strong><small>Scanning</small>
  </div>
  ${drawer()}
  <dialog class="ka-result" aria-labelledby="ka-result-title">
    <small>KAIKO-9 &nbsp; / &nbsp; HADAL DESCENT</small>
    <h2 id="ka-result-title" data-id="outcome"></h2>
    <p data-id="report"></p>
    <button data-action="finish" data-id="finish" autofocus></button>
  </dialog>`;
}

export class TerminalHud {
  private readonly ui = document.createElement('div');
  private readonly ids: Record<string, HTMLElement> = {};
  private readonly drawer: HTMLDialogElement;
  private readonly result: HTMLDialogElement;
  private readonly radar: CanvasRenderingContext2D;
  private readonly life = new AbortController();
  private readonly unsubscribe: () => void;
  private lastWarning = '';
  private warningUntil = 0;
  private lastRender = -Infinity;
  private lastDraw = -Infinity;
  private nextFps = 0;
  private lastStage?: SubTelemetry['missionStage'];

  constructor(
    private readonly root: HTMLElement,
    private readonly config: SubConfigStore,
    private readonly actions: TerminalHudActions = {},
  ) {
    this.ui.className = 'ka-hud';
    this.ui.innerHTML = markup();
    this.root.append(this.ui);
    for (const element of this.ui.querySelectorAll<HTMLElement>('[data-id]')) {
      this.ids[element.dataset.id!] = element;
    }
    this.drawer = this.ui.querySelector('.ka-drawer')!;
    this.result = this.ui.querySelector('.ka-result')!;
    this.radar = this.ui.querySelector('canvas')!.getContext('2d')!;
    this.radar.setTransform(2, 0, 0, 2, 108, 108);
    const options = { signal: this.life.signal };
    this.ui.addEventListener('click', this.click, options);
    this.drawer.addEventListener('cancel', e => { e.preventDefault(); this.setDrawerOpen(false); }, options);
    this.result.addEventListener('cancel', e => e.preventDefault(), options);
    this.result.addEventListener('keydown', e => {
      if (e.code === 'KeyR' && !e.repeat && this.lastStage === 'hull_breach') {
        e.preventDefault(); // Do not also send a reset to the newly launched dive.
        this.finish();
      }
    }, options);
    this.unsubscribe = config.subscribe(() => this.syncSettings());
    this.syncSettings();
  }

  private text(id: string, value: string): void {
    const target = this.ids[id];
    if (target.textContent !== value) target.textContent = value;
  }

  private syncSettings(): void {
    const { muted, graphics, cameraMode, touchMode, upgrades } = this.config;
    this.ui.classList.toggle('k9-cam-cockpit', cameraMode === 'cockpit');
    const sound = this.ids.mute;
    sound.innerHTML = muted ? mute : volume;
    sound.title = muted ? 'Enable sound' : 'Mute sound';
    sound.setAttribute('aria-label', sound.title);
    sound.setAttribute('aria-pressed', String(muted));
    this.text('camera', cameraMode);
    this.text('preset', graphics.autoQuality ? 'Auto' : graphics.quality);
    this.text('hullColor', HULL_PAINTS.find(p => p.color === upgrades.hullColor)!.name);
    this.text('spotlightTint', SPOTLIGHT_TINTS.find(p => p.color === upgrades.spotlightTint)!.name);
    const selected: Record<string, string | number> = {
      ...upgrades, quality: graphics.autoQuality ? 'auto' : graphics.quality, cameraMode, touchMode,
    };
    for (const item of this.drawer.querySelectorAll<HTMLButtonElement>('[data-field]')) {
      const { field, value } = item.dataset;
      if (field === 'filmGrain') item.setAttribute('aria-checked', String(graphics.filmGrain));
      else item.setAttribute('aria-pressed', String(String(selected[field!]) === value));
    }
  }

  private readonly click = (e: MouseEvent) => {
    if (e.target === this.drawer) {
      if (e.clientX < this.drawer.getBoundingClientRect().left) this.setDrawerOpen(false);
      return;
    }
    const button = (e.target as Element).closest('button');
    if (!button) return;
    if (e.detail > 0) button.blur();
    const { action, field, value } = button.dataset;
    const s = this.config;
    switch (action) {
      case 'mute': s.setMuted(!s.muted); break;
      case 'camera': s.cycleCamera(); break;
      case 'systems': this.setDrawerOpen(true); break;
      case 'close': this.setDrawerOpen(false); break;
      case 'finish': this.finish(); break;
    }
    switch (field) {
      case 'quality':
        s.setGraphics(value === 'auto' ? { autoQuality: true } : { autoQuality: false, quality: value as GraphicsQuality });
        break;
      case 'filmGrain': s.setGraphics({ filmGrain: !s.graphics.filmGrain }); break;
      case 'cameraMode': s.setCameraMode(value as SubCameraMode); break;
      case 'touchMode': s.setTouchMode(value as TouchMode); break;
      case 'thrusterLevel':
      case 'hullLevel':
      case 'sonarLevel': s.setUpgrades({ [field]: Number(value) }); break;
      case 'hullColor':
      case 'spotlightTint': s.setUpgrades({ [field]: value }); break;
    }
  };

  private closeModal(dialog: HTMLDialogElement): void {
    dialog.close();
    // Native dialogs restore focus to the opener, which would consume Space.
    const restored = document.activeElement;
    if (restored instanceof HTMLButtonElement && this.root.contains(restored)) restored.blur();
    this.root.removeAttribute('data-ka-modal');
    this.lastRender = this.lastDraw = -Infinity;
  }

  get drawerOpen(): boolean { return this.drawer.open; }

  setDrawerOpen(open: boolean): void {
    if (this.drawer.open === open || this.result.open) return;
    if (open) {
      this.root.setAttribute('data-ka-modal', '');
      this.drawer.showModal();
    } else this.closeModal(this.drawer);
    this.actions.onDrawerChange?.(open);
  }

  private finish(): void {
    if (!this.result.open) return;
    this.closeModal(this.result);
    if (this.lastStage === 'complete') {
      this.actions.onContinue?.();
    } else if (this.actions.onRelaunch) this.actions.onRelaunch();
    else window.location.reload();
  }

  private mission(t: SubTelemetry): void {
    const stage = this.lastStage = t.missionStage;
    if (stage !== 'complete' && stage !== 'hull_breach') {
      if (this.result.open) this.closeModal(this.result);
      return;
    }
    this.setDrawerOpen(false);
    const failed = stage === 'hull_breach';
    this.result.classList.toggle('ka-failed', failed);
    this.text('outcome', failed ? 'Hull breach' : 'Mission complete');
    this.text('report', `${t.coresRecovered} / ${t.totalCores} data cores recovered · ${depths.format(t.depthMeters)} m`);
    this.text('finish', failed ? 'Relaunch' : 'Continue free dive');
    this.root.setAttribute('data-ka-modal', '');
    if (!this.result.open) this.result.showModal();
  }

  private status(t: SubTelemetry, quality: GraphicsQuality, angle: number): void {
    const ids = this.ids;
    this.text('depth', depths.format(t.depthMeters));
    this.text('zone', zones[t.zone]);
    this.text('cores', `${t.coresRecovered} / ${t.totalCores}`);
    this.text('temp', t.temperatureC.toFixed(1) + ' °C');
    ids.temp.classList.toggle('is-hot', t.temperatureC > 24);
    const course = Math.round(t.headingDeg) % 360;
    this.text('heading', `${String(course).padStart(3, '0')}° ${headings[Math.round(course / 45) % 8]}`);
    ids.needle.style.transform = `rotate(${course}deg)`;
    ids.arrow.style.transform = `rotate(${angle}rad)`;
    ids.arrow.hidden = !Number.isFinite(t.nearestObjectiveDist);
    this.text('label', t.nearestObjectiveLabel);
    const vertical = t.nearestObjectiveDir.y;
    const height = Math.abs(vertical) < .14 ? '' : vertical > 0 ? ' ↑' : ' ↓';
    this.text('range', !Number.isFinite(t.nearestObjectiveDist)
      ? '' : `· ${Math.round(t.nearestObjectiveDist)} m${height}`);
    this.text('preset', quality);
    ids.preset.title = this.config.graphics.autoQuality ? 'Auto · ' + quality : quality;

    for (const key of ['hull', 'battery'] as const) {
      const value = key === 'hull' ? t.hullIntegrity : t.battery;
      this.text(key, Math.round(value) + '%');
      ids[key + 'Bar'].style.transform = `scaleX(${unit(value / 100)})`;
      ids[key + 'Bar'].classList.toggle('is-low', value < 25);
      ids[key].classList.toggle('is-low', value < 25);
    }
    ids.silent.classList.toggle('is-on', t.silentRunning);
    ids.lights.classList.toggle('is-on', t.lightsOn);
    const segments = ids.noise.children;
    for (let i = 0; i < segments.length; i++) {
      segments[i].classList.toggle('is-on', i < t.noiseLevel * segments.length);
    }
    this.text('sonar', t.sonarCooldown > 0 ? `PING ${Math.floor(100 * (1 - t.sonarCooldown))}%` :
      `PING · ${[180, 240, 320][this.config.upgrades.sonarLevel]} M`);
    if (this.root.classList.contains('ka-touch-enabled')) {
      const setToggle = (name: string, active: boolean) => {
        const button = this.root.querySelector<HTMLElement>(`[data-control="${name}"]`);
        if (button && button.ariaPressed !== String(active)) button.setAttribute('aria-pressed', String(active));
      };
      setToggle('toggleSilent', t.silentRunning);
      setToggle('toggleLights', t.lightsOn);
      this.root.classList.toggle('ka-cooldown', t.sonarCooldown > 0);
    }
  }

  private center(t: SubTelemetry, now: number): void {
    const ids = this.ids;
    const active = t.scanningCoreId !== null && t.scanProgress < 1;
    if (ids.scan.hidden === active) ids.scan.hidden = !active;
    if (active) {
      const amount = unit(t.scanProgress) * 100;
      this.text('progress', Math.floor(amount) + '%');
      ids.scan.setAttribute('aria-valuenow', String(Math.floor(amount)));
      ids.scanArc.setAttribute('stroke-dasharray', amount + ' 100');
    }

    const threat = t.leviathanAlert > .6 && t.leviathanDistance < 150;
    const message = threat ? 'Leviathan proximity' : t.pressureStress > .47 ? 'Pressure warning' : '';
    if (this.lastWarning !== message) {
      this.lastWarning = message;
      this.warningUntil = message ? now + 3200 : 0;
      this.text('warningText', message);
      ids.warning.classList.toggle('is-danger', threat);
    }
    // Keep the warning visible while the hull is under excess pressure.
    const show = !!message && (!threat || now < this.warningUntil);
    if (ids.warning.hidden === show) ids.warning.hidden = !show;
  }

  /** Heading-up scope. +Z is forward and -X is starboard in the game world. */
  private drawScope(t: SubTelemetry, now: number, angle: number, leviathan?: Contact): void {
    const ctx = this.radar;
    const ring = (radius: number, color: string, width = 1, part = 1) => {
      ctx.beginPath();
      ctx.arc(0, 0, radius, -Math.PI / 2, -Math.PI / 2 + tau * part);
      ctx.lineWidth = width;
      ctx.strokeStyle = color;
      ctx.stroke();
    };
    ctx.clearRect(-54, -54, 108, 108);
    ctx.beginPath();
    ctx.arc(0, 0, 48, 0, tau);
    ctx.fillStyle = 'rgba(1,18,27,.79)';
    ctx.fill();
    ring(15, '#4bb6ca40', .75);
    ring(30, '#4bb6ca50', .75);
    ring(45, '#6ac9d576', .8);
    ctx.beginPath();
    ctx.moveTo(0, -45); ctx.lineTo(0, 45);
    ctx.moveTo(-45, 0); ctx.lineTo(45, 0);
    ctx.strokeStyle = '#75d0dd57';
    ctx.lineWidth = .7;
    ctx.stroke();
    ctx.save();
    for (let i = 0; i < 60; i++) {
      ctx.fillStyle = i % 5 ? '#61c1d477' : '#baeff6c9';
      ctx.fillRect(-.45, -48, .9, i % 5 ? 1.5 : 4.5);
      ctx.rotate(tau / 60);
    }
    ctx.restore();
    ring(51, '#64b3cc54', 1.8);
    ring(51, t.sonarCooldown ? colors.cyan : '#6fe6eeaa', 1.8, 1 - unit(t.sonarCooldown));
    const sweep = now * .0017;
    ctx.save();
    ctx.rotate(sweep);
    const sweepFill = ctx.createConicGradient(-1.25, 0, 0);
    sweepFill.addColorStop(0, '#22d3ee00');
    sweepFill.addColorStop(1.25 / tau, '#22d3ee4d');
    ctx.beginPath();
    ctx.moveTo(0, 0);
    ctx.arc(0, 0, 44.5, -1.25, 0);
    ctx.closePath();
    ctx.fillStyle = sweepFill;
    ctx.fill();
    ctx.fillStyle = '#7df7ffcc';
    ctx.fillRect(0, -.5, 44.5, 1);
    ctx.restore();

    const pulse = t.sonarPulse;
    const range = pulse.maxRadius;
    if (pulse.active && pulse.maxRadius > 0) {
      const fraction = unit(pulse.radius / pulse.maxRadius);
      ctx.save();
      ctx.globalAlpha = unit(pulse.intensity) * (1 - fraction);
      ring(45 * fraction, colors.cyan, 1.5);
      ctx.restore();
    }
    if (t.nearestObjectiveLabel && Number.isFinite(t.nearestObjectiveDist)) {
      const r = 10 + unit(t.nearestObjectiveDist / range) * 30;
      ctx.save();
      ctx.translate(Math.sin(angle) * r, -Math.cos(angle) * r);
      ctx.rotate(Math.PI / 4);
      ctx.fillStyle = colors.amber;
      ctx.strokeStyle = '#ffbb5d99';
      ctx.lineWidth = 1;
      ctx.strokeRect(-4.5, -4.5, 9, 9);
      ctx.fillRect(-2.3, -2.3, 4.6, 4.6);
      ctx.restore();
    }
    if (t.leviathanAlert > .6 && t.leviathanDistance < 150) {
      const r = 10 + unit(t.leviathanDistance / range) * 30;
      if (leviathan) {
        const direction = bearing(leviathan.x - t.position.x, leviathan.z - t.position.z, t.headingDeg);
        ctx.save();
        ctx.translate(Math.sin(direction) * r, -Math.cos(direction) * r);
        ring(5 + Math.sin(now * .008), '#ff6d51b5');
        ctx.beginPath();
        ctx.arc(0, 0, 2.8, 0, tau);
        ctx.fillStyle = colors.danger;
        ctx.fill();
        ctx.restore();
      } else {
        // Range-only telemetry has no bearing. Never invent an escape direction.
        ring(r, '#ff704ed6', 1.25 + .6 * Math.sin(now * .008));
      }
    }
    ctx.fillStyle = '#edfaff';
    ctx.beginPath();
    ctx.moveTo(0, -5); ctx.lineTo(3.7, 4); ctx.lineTo(0, 2); ctx.lineTo(-3.7, 4);
    ctx.closePath(); ctx.fill();
  }

  update(t: SubTelemetry, fps: number, effectiveQuality = this.config.graphics.quality, leviathanPosition?: Contact): void {
    // Refresh the gauges on the exact result frame, before freezing the backdrop.
    if (t.missionStage !== this.lastStage) {
      this.mission(t);
      this.lastRender = this.lastDraw = -Infinity;
    } else if (this.result.open) return;
    const now = performance.now();
    const angle = bearing(t.nearestObjectiveDir.x, t.nearestObjectiveDir.z, t.headingDeg);
    if (t.speedMs > 1.2 && !this.ids.hint.classList.contains('is-faded')) {
      this.ids.hint.classList.add('is-faded');
    }
    this.center(t, now);
    if (now >= this.nextFps) {
      this.text('fps', String(Math.max(0, Math.round(fps))));
      this.nextFps = now + 400;
    }
    if (now - this.lastRender >= 70) {
      this.lastRender = now;
      this.status(t, effectiveQuality, angle);
    }
    if (now - this.lastDraw >= 1000 / 60 - .75) {
      this.lastDraw = now;
      this.drawScope(t, now, angle, leviathanPosition);
    }
  }

  dispose(): void {
    this.life.abort();
    this.unsubscribe();
    this.drawer.close();
    this.result.close();
    this.root.removeAttribute('data-ka-modal');
    this.root.classList.remove('ka-cooldown');
    this.ui.remove();
  }
}
