import type { SubControlInput, TouchMode } from '../contracts';

const actions = {
  Space: 'sonarPing', KeyL: 'toggleLights', KeyF: 'toggleSilent', KeyC: 'cameraCycle', KeyR: 'reset',
} as const;
type Action = typeof actions[keyof typeof actions];
const directions = new Set([
  'KeyW', 'KeyS', 'KeyA', 'KeyD', 'KeyZ', 'KeyX', 'KeyQ', 'KeyE', 'KeyB',
  'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'ControlLeft', 'ControlRight', 'ShiftLeft', 'ShiftRight',
]);
const buttonActions: readonly [number, Action][] = [
  [0, 'sonarPing'], [1, 'toggleLights'], [2, 'toggleSilent'], [3, 'cameraCycle'], [8, 'reset'],
];
const clamp = (value: number) => Math.max(-1, Math.min(1, value));
const down = (pad: Gamepad | undefined, index: number) => !!pad?.buttons[index]?.pressed;

function axis(value = 0): number {
  const magnitude = Math.max(0, Math.abs(value) - .13) / .87;
  return Math.sign(value) * Math.min(magnitude, 1);
}

/** Keyboard, independent captured pointers, and a standard dual-stick gamepad. */
export class SubInput {
  private readonly life = new AbortController();
  private readonly held = new Set<string>();
  private readonly edges = new Set<Action>();
  private readonly gamepadHeld = new Set<Action>();
  private readonly pointers = new Map<number, HTMLElement>();
  private readonly touch = document.createElement('div');
  private readonly stick: HTMLElement;
  private readonly knob: HTMLElement;
  private readonly auto = matchMedia('(any-pointer: coarse), (max-width: 800px), (max-height: 500px)');
  private stickPointer: number | null = null;
  private horizontal = 0;
  private vertical = 0;
  private enabled = true;
  private blurred = false;
  private gamepadIndex = -1;

  constructor(private readonly root: HTMLElement, private touchMode: TouchMode = 'auto') {
    this.touch.className = 'ka-touch';
    this.touch.innerHTML = `
      <div class="ka-stick" data-control="stick" role="group" aria-label="Steer and move">
        <i class="ka-stick-cross"></i><i class="ka-stick-knob"></i>
      </div>
      <div class="ka-heave">
        <button type="button" data-control="up" aria-label="Ascend">
          <svg viewBox="0 0 24 16"><path d="M3 13 12 4 21 13"/></svg>ASCEND
        </button>
        <button type="button" data-control="down" aria-label="Dive">
          DIVE<svg viewBox="0 0 24 16"><path d="m3 3 9 9 9-9"/></svg>
        </button>
      </div>
      <div class="ka-actions">
        <button type="button" data-control="sonarPing" aria-label="Sonar ping">
          <svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="2"/><path d="M8 7a6.4 6.4 0 0 0 0 10M16 7a6.4 6.4 0 0 1 0 10M5 4a10.6 10.6 0 0 0 0 16M19 4a10.6 10.6 0 0 1 0 16"/></svg>PING
        </button>
        <button type="button" data-control="toggleLights" aria-label="Floodlights" aria-pressed="true">
          <svg viewBox="0 0 24 24"><path d="M10 5v14C0 17 0 7 10 5Zm4 2 7-2m-7 7h7m-7 5 7 2"/></svg>LIGHT
        </button>
        <button type="button" data-control="toggleSilent" aria-label="Silent running" aria-pressed="false">
          <svg viewBox="0 0 24 24"><path d="M4 9v6m4-9v12m4-15v18m4-15v12m4-9v6M2 22 22 2"/></svg>SILENT
        </button>
      </div>`;
    this.root.append(this.touch);
    this.stick = this.touch.querySelector('.ka-stick')!;
    this.knob = this.touch.querySelector('.ka-stick-knob')!;
    const options = { signal: this.life.signal };
    window.addEventListener('keydown', this.onKeyDown, options);
    window.addEventListener('keyup', e => this.held.delete(e.code), options);
    window.addEventListener('blur', () => { this.blurred = true; this.clear(); }, options);
    window.addEventListener('focus', () => { this.blurred = false; }, options);
    document.addEventListener('visibilitychange', () => this.clear(), options);
    this.auto.addEventListener('change', this.refreshTouch, options);
    window.addEventListener('resize', this.clearPointers, options);
    this.touch.addEventListener('pointerdown', this.onPointerDown, options);
    this.touch.addEventListener('pointermove', this.move, options);
    for (const type of ['pointerup', 'pointercancel', 'lostpointercapture'] as const) {
      this.touch.addEventListener(type, e => this.release(e.pointerId), options);
    }
    this.touch.addEventListener('contextmenu', e => e.preventDefault(), options);
    this.touch.addEventListener('click', e => {
      // Keyboard and assistive-technology activation has no pointerdown.
      const target = (e.target as Element).closest<HTMLElement>('[data-control]');
      const key = target?.dataset.control;
      if (e.detail === 0 && !this.blocked() && key && Object.values(actions).includes(key as Action)) {
        this.edges.add(key as Action);
      }
      if (e.detail > 0) target?.blur();
    }, options);
    this.refreshTouch();
  }

  private blocked(): boolean {
    return !this.enabled || this.blurred || document.hidden || this.root.hasAttribute('data-ka-modal');
  }

  private readonly onKeyDown = (e: KeyboardEvent) => {
    if (e.metaKey || e.altKey || e.defaultPrevented || this.blocked()) return;
    const target = e.target as HTMLElement | null;
    if (target?.isContentEditable || target?.closest?.('input, textarea, select, [role="textbox"]')) return;
    if (e.code === 'Space' && target?.closest?.('button, a')) return;
    const action = actions[e.code as keyof typeof actions];
    if (!action && !directions.has(e.code)) return;
    e.preventDefault();
    if (e.repeat || this.held.has(e.code)) return;
    this.held.add(e.code);
    if (action) this.edges.add(action);
  };

  private readonly onPointerDown = (e: PointerEvent) => {
    if (e.button !== 0 || this.blocked() || this.touch.hidden) return;
    const target = (e.target as Element).closest<HTMLElement>('[data-control]');
    if (!target || (target === this.stick && this.stickPointer !== null)) return;
    e.preventDefault();
    target.setPointerCapture(e.pointerId);
    this.pointers.set(e.pointerId, target);
    target.classList.add('is-held');
    const key = target.dataset.control;
    if (target === this.stick) {
      this.stickPointer = e.pointerId;
      this.move(e);
    } else if (key !== 'up' && key !== 'down') {
      this.edges.add(key as Action);
    }
  };

  private readonly move = (e: PointerEvent) => {
    if (e.pointerId !== this.stickPointer) return;
    const rect = this.stick.getBoundingClientRect();
    const radius = rect.width * .34;
    const x = e.clientX - rect.x - rect.width / 2;
    const y = e.clientY - rect.y - rect.height / 2;
    const scale = Math.max(radius, Math.hypot(x, y), 1);
    this.horizontal = axis(x / scale);
    this.vertical = axis(-y / scale);
    this.knob.style.transform = 'translate(' + x * radius / scale + 'px,' + y * radius / scale + 'px)';
  };

  private release(id: number): void {
    const target = this.pointers.get(id);
    if (!target) return;
    this.pointers.delete(id);
    if (target.hasPointerCapture(id)) target.releasePointerCapture(id);
    if (![...this.pointers.values()].includes(target)) target.classList.remove('is-held');
    if (id === this.stickPointer) {
      this.stickPointer = null;
      this.horizontal = this.vertical = 0;
      this.knob.style.transform = '';
    }
  }

  private readonly clearPointers = () => {
    for (const id of this.pointers.keys()) this.release(id);
  };

  clear(): void {
    this.held.clear();
    this.edges.clear();
    this.clearPointers();
  }

  setEnabled(enabled: boolean): void {
    this.enabled = enabled;
    if (!enabled) this.clear();
    this.refreshTouch();
  }

  setTouchMode(mode: TouchMode): void {
    this.touchMode = mode;
    this.refreshTouch();
  }

  private readonly refreshTouch = () => {
    const auto = this.auto.matches || navigator.maxTouchPoints > 0;
    const show = this.enabled && (this.touchMode === 'on' || (this.touchMode === 'auto' && auto));
    if (!show) this.clearPointers();
    this.touch.hidden = !show;
    this.root.classList.toggle('ka-touch-enabled', show);
  };

  private pollPad(blocked: boolean): Gamepad | undefined {
    let pad: Gamepad | undefined;
    try {
      const pads = navigator.getGamepads?.();
      if (pads) {
        for (const candidate of pads) {
          if (candidate?.connected) { pad = candidate; break; }
        }
      }
    } catch {
      // Embedded views may deny the gamepad permission.
    }
    const index = pad?.index ?? -1;
    if (index !== this.gamepadIndex) {
      this.gamepadIndex = index;
      this.gamepadHeld.clear();
    }
    for (const [button, action] of buttonActions) {
      if (down(pad, button)) {
        if (!blocked && !this.gamepadHeld.has(action)) this.edges.add(action);
        this.gamepadHeld.add(action);
      } else {
        this.gamepadHeld.delete(action);
      }
    }
    return blocked ? undefined : pad;
  }

  /** Call once per simulation frame. Discrete commands are consumed exactly once. */
  read(): SubControlInput {
    const blocked = this.blocked();
    if (blocked) this.clear();
    const pad = this.pollPad(blocked);
    const keys = this.held;
    let up = keys.has('KeyE') || keys.has('ShiftLeft') || keys.has('ShiftRight');
    let dive = keys.has('KeyQ') || keys.has('ControlLeft') || keys.has('ControlRight');
    for (const target of this.pointers.values()) {
      up ||= target.dataset.control === 'up';
      dive ||= target.dataset.control === 'down';
    }
    const axes = pad?.axes;
    const input: SubControlInput = {
      surge: clamp(+keys.has('KeyW') - +keys.has('KeyS') + this.vertical - axis(axes?.[1])),
      yaw: clamp(+keys.has('KeyD') - +keys.has('KeyA') + this.horizontal + axis(axes?.[0])),
      strafe: clamp(+(keys.has('KeyX') || keys.has('ArrowRight')) -
        +(keys.has('KeyZ') || keys.has('ArrowLeft')) + axis(axes?.[2])),
      pitch: clamp(+keys.has('ArrowUp') - +keys.has('ArrowDown') - axis(axes?.[3])),
      heave: clamp(+up - +dive + (pad?.buttons[7]?.value ?? 0) - (pad?.buttons[6]?.value ?? 0)),
      boost: keys.has('KeyB') || down(pad, 4) || down(pad, 5),
      sonarPing: this.edges.has('sonarPing'), toggleLights: this.edges.has('toggleLights'),
      toggleSilent: this.edges.has('toggleSilent'), cameraCycle: this.edges.has('cameraCycle'),
      reset: this.edges.has('reset'),
    };
    this.edges.clear();
    return input;
  }

  dispose(): void {
    this.life.abort();
    this.clear();
    this.touch.remove();
    this.root.classList.remove('ka-touch-enabled');
  }
}
