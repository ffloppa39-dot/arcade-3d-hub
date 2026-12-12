import type { ControlInput } from '../contracts';
import type { TouchMode } from '../tuning/TuningStore';

const BINDINGS = [
  'KeyW', 'ArrowUp', 'KeyS', 'ArrowDown', 'KeyA', 'ArrowLeft', 'KeyD', 'ArrowRight',
  'Space', 'KeyE', 'KeyQ', 'KeyC', 'KeyL', 'KeyR', 'KeyH',
];
type Pad = 'left' | 'right' | 'gas' | 'brake' | 'handbrake';
const padNames: Pad[] = ['left', 'right', 'gas', 'brake', 'handbrake'];
const icon = (body: string) =>
  `<svg viewBox="0 0 32 32" fill="none" stroke="currentColor" stroke-linecap="round"
    stroke-linejoin="round" stroke-width="2.25" aria-hidden="true">${body}</svg>`;
const pads: Record<Pad, string> = {
  left: icon('<path d="M19 6 9 16l10 10M10 16h14"/>'),
  right: icon('<path d="m13 6 10 10-10 10M22 16H8"/>'),
  gas: icon('<path d="M13 26V7m6 19V7M8 26l1-20a2 2 0 0 1 2-2h10a2 2 0 0 1 2 2l1 20a2 2 0 0 1-2 2H10a2 2 0 0 1-2-2Z"/>') + 'Gas',
  brake: icon('<rect x="4" y="8" width="24" height="16" rx="3"/><path d="M10 13v6m6-6v6m6-6v6"/>') + 'Brake',
  handbrake: icon('<circle cx="16" cy="16" r="9"/><path d="M6 7a14 14 0 0 0 0 18M26 7a14 14 0 0 1 0 18M16 11v6m0 4v.1"/>'),
};

export class InputManager {
  private keys = new Set<string>();
  private edges = new Set<string>();
  private touches = new Map<number, Pad>();
  private buttons = new Map<Pad, HTMLButtonElement>();
  private overlay = document.createElement('div');
  private media = window.matchMedia('(pointer: coarse), (max-width: 820px)');
  private events = new AbortController();
  private touchMode: TouchMode;
  private steering = 0;
  private gamepadMask = 0;
  private enabled = true;
  private root: HTMLElement;

  constructor(root: HTMLElement = document.getElementById('ui-root') ?? document.body, mode: TouchMode = 'auto') {
    this.root = root;
    this.touchMode = mode;
    const { signal } = this.events;
    window.addEventListener('keydown', e => {
      if (!this.enabled || e.ctrlKey || e.metaKey || e.altKey || !BINDINGS.includes(e.code)) return;
      if (e.target instanceof Element && e.target.closest('select, input, textarea, [contenteditable=true], .aa-drawer')) return;
      if (e.code === 'Space' && e.target instanceof HTMLButtonElement && e.target.matches(':focus-visible')) return;
      // Once driving resumes, Space must not reactivate the last focused HUD button.
      if (e.target instanceof HTMLButtonElement && e.target.closest('.aa-tools')) e.target.blur();
      e.preventDefault();
      if (!this.keys.has(e.code) && !e.repeat) this.edges.add(e.code);
      this.keys.add(e.code);
    }, { signal });
    window.addEventListener('keyup', e => { this.keys.delete(e.code); }, { signal });
    window.addEventListener('blur', this.clear, { signal });
    document.addEventListener('visibilitychange', this.clear, { signal });
    this.media.addEventListener('change', this.refreshTouch, { signal });
    this.overlay.className = 'aa-touch';
    this.overlay.setAttribute('aria-label', 'Driving controls');
    for (const name of padNames) {
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'aa-pad aa-' + name;
      button.dataset.pad = name;
      button.setAttribute('aria-label', ({ left: 'Steer left', right: 'Steer right', gas: 'Accelerate', brake: 'Brake or reverse', handbrake: 'Handbrake' })[name]);
      button.innerHTML = pads[name];
      this.buttons.set(name, button);
      this.overlay.appendChild(button);
      button.addEventListener('pointerdown', e => {
        if (!this.enabled || e.button !== 0) return;
        e.preventDefault();
        button.setPointerCapture?.(e.pointerId);
        this.touches.set(e.pointerId, name);
        this.paintButtons();
      }, { signal });
      button.addEventListener('pointermove', e => {
        const current = this.touches.get(e.pointerId);
        if (!current || (current !== 'left' && current !== 'right')) return;
        const other = document.elementFromPoint(e.clientX, e.clientY)?.closest<HTMLElement>('[data-pad]')?.dataset.pad;
        if (other === 'left' || other === 'right') {
          this.touches.set(e.pointerId, other);
          this.paintButtons();
        }
      }, { signal });
      for (const event of ['pointerup', 'pointercancel', 'lostpointercapture'] as const) {
        button.addEventListener(event, e => {
          this.touches.delete(e.pointerId);
          this.paintButtons();
        }, { signal });
      }
      button.addEventListener('contextmenu', e => e.preventDefault(), { signal });
    }
    this.root.appendChild(this.overlay);
    this.refreshTouch();
  }

  private refreshTouch = () => {
    const auto = this.media.matches || navigator.maxTouchPoints > 0;
    const visible = this.touchMode === 'on' || (this.touchMode === 'auto' && auto);
    this.root.classList.toggle('aa-touch-active', visible);
    this.overlay.hidden = !visible;
    this.touches.clear();
    this.paintButtons();
  };

  getTouchMode(): TouchMode { return this.touchMode; }
  setTouchMode(mode: TouchMode) { this.touchMode = mode; this.refreshTouch(); }
  setEnabled(value: boolean) {
    this.enabled = value;
    this.overlay.inert = !value;
    if (!value) this.clear();
  }

  private held(name: Pad) {
    for (const pad of this.touches.values()) if (pad === name) return true;
    return false;
  }

  private paintButtons() {
    for (const [key, button] of this.buttons) button.classList.toggle('is-pressed', this.held(key));
  }

  private clear = () => {
    this.keys.clear();
    this.edges.clear();
    this.touches.clear();
    this.steering = this.gamepadMask = 0;
    this.paintButtons();
  };

  private gamepad(): Gamepad | null {
    if (!this.enabled || !navigator.getGamepads) return null;
    try {
      for (const pad of navigator.getGamepads()) if (pad?.connected) return pad;
    } catch { /* Some embedded pages restrict the Gamepad API. */ }
    return null;
  }

  /** Poll once per rendered frame. The physics integrator consumes edges once,
   * even when it runs several substeps. speedKmh controls digital slew only. */
  update(dt: number, speedKmh = 0): ControlInput {
    const gp = this.gamepad();
    let mask = 0;
    if (gp) for (let i = 0; i < gp.buttons.length; i++) if (gp.buttons[i].pressed) mask |= 1 << i;
    const pressed = mask & ~this.gamepadMask;
    this.gamepadMask = mask;
    const edge = (button: number) => (pressed & 1 << button) !== 0;
    const held = (button: number) => (mask & 1 << button) !== 0;
    const key = (a: string, b: string) => this.keys.has(a) || this.keys.has(b);
    const right = key('KeyD', 'ArrowRight') || this.held('right') || held(15);
    const left = key('KeyA', 'ArrowLeft') || this.held('left') || held(14);
    const digital = Number(right) - Number(left);
    const axis = gp?.axes[0] ?? 0;
    const analogue = Math.sign(axis) * Math.min(1, Math.max(0, (Math.abs(axis)-.116)/.884))**1.25;
    const target = digital || analogue;
    const speed = Math.min(1, Math.abs(speedKmh)/310);
    const rate = !target ? 9.4 : !digital ? 18 : Math.sign(target) !== Math.sign(this.steering) ? 8.4 : 6.8-3.2*speed;
    const step = Math.max(0, Math.min(.12, dt))*rate;
    this.steering += Math.max(-step, Math.min(step, target-this.steering));
    const result: ControlInput = {
      steer: this.steering,
      throttle: key('KeyW', 'ArrowUp') || this.held('gas') ? 1 : gp?.buttons[7]?.value ?? 0,
      brake: key('KeyS', 'ArrowDown') || this.held('brake') ? 1 : gp?.buttons[6]?.value ?? 0,
      handbrake: this.keys.has('Space') || this.held('handbrake') || held(0),
      shiftUp: this.edges.has('KeyE') || edge(3) || edge(5),
      shiftDown: this.edges.has('KeyQ') || edge(2) || edge(4),
      cameraCycle: this.edges.has('KeyC') || edge(1),
      headlightsToggle: this.edges.has('KeyL') || edge(8),
      reset: this.edges.has('KeyR') || edge(9),
      horn: this.keys.has('KeyH') || held(10),
    };
    this.edges.clear();
    return result;
  }

  dispose() {
    this.clear();
    this.events.abort();
    this.overlay.remove();
    this.root.classList.remove('aa-touch-active');
  }
}
