import { neutralInput, type FlightInput } from '../physics/ZeroGPhysics';
import type { SpaceCameraRig } from '../physics/SpaceCameraRig';

export type Action = 'camera' | 'sas' | 'vhs' | 'systems' | 'mute' | 'track' | 'hud' | 'escape';
export type TouchMode = 'auto' | 'on' | 'off';
const hotkeys: Record<string, Action> = {
  KeyC: 'camera', KeyZ: 'sas', KeyV: 'vhs', KeyM: 'mute', KeyF: 'track', KeyH: 'hud',
  KeyP: 'systems', Escape: 'escape',
};
const flightKeys = new Set(['KeyW', 'KeyS', 'KeyA', 'KeyD', 'KeyQ', 'KeyE', 'ShiftLeft',
  'ShiftRight', 'ControlLeft', 'ControlRight', 'Space', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight']);

export class SpaceInput {
  private keys = new Set<string>();
  private touchKeys = new Map<number, string>();
  private pointers = new Map<number, { x: number; y: number }>();
  private stick?: number;
  private horizontal = 0;
  private vertical = 0;
  private dx = 0;
  private dy = 0;
  private knob: HTMLElement;
  private state = neutralInput();
  private abort = new AbortController();
  suspended = false;

  constructor(private canvas: HTMLCanvasElement, private rig: SpaceCameraRig,
    private action: (action: Action) => void, private unlock: () => void) {
    const signal = this.abort.signal;
    const area = document.getElementById('flight-pad')!;
    this.knob = area.querySelector('.knob')!;
    window.addEventListener('pointerdown', ev => { if (ev.isTrusted) unlock(); }, { capture: true, signal });
    window.addEventListener('keydown', this.keyDown, { signal });
    window.addEventListener('keyup', ev => this.keys.delete(ev.code), { signal });
    window.addEventListener('blur', () => this.reset(), { signal });
    canvas.addEventListener('contextmenu', ev => ev.preventDefault(), { signal });
    canvas.addEventListener('pointerdown', ev => {
      if (this.suspended || ev.button !== 0) return;
      this.pointers.set(ev.pointerId, { x: ev.clientX, y: ev.clientY });
      canvas.setPointerCapture(ev.pointerId);
      canvas.classList.add('dragging');
    }, { signal });
    canvas.addEventListener('pointermove', this.drag, { signal });
    canvas.addEventListener('wheel', ev => {
      if (this.suspended || rig.mode !== 'orbit') return;
      ev.preventDefault();
      rig.zoom(ev.deltaY);
    }, { passive: false, signal });

    const pad = (e: PointerEvent) => {
      if (this.stick !== e.pointerId) return;
      const bounds = area.getBoundingClientRect();
      const radius = bounds.width * .32;
      const x = (e.clientX - bounds.left - bounds.width / 2) / radius;
      const y = (e.clientY - bounds.top - bounds.height / 2) / radius;
      const length = Math.max(1, Math.hypot(x, y));
      this.horizontal = Math.abs(x / length) < .1 ? 0 : x / length;
      this.vertical = Math.abs(y / length) < .1 ? 0 : -y / length;
      this.knob.style.transform = 'translate(' + (this.horizontal * radius) + 'px,' + (-this.vertical * radius) + 'px)';
    };
    area.addEventListener('pointerdown', e => {
      if (this.suspended || this.stick !== undefined) return;
      e.preventDefault();
      this.stick = e.pointerId;
      area.setPointerCapture(e.pointerId);
      pad(e);
    }, { signal });
    area.addEventListener('pointermove', pad, { signal });
    for (const button of document.querySelectorAll<HTMLElement>('[data-hold]')) {
      button.addEventListener('pointerdown', event => {
        if (this.suspended) return;
        event.preventDefault();
        button.setPointerCapture(event.pointerId);
        button.classList.add('pressed');
        this.touchKeys.set(event.pointerId, button.dataset.hold!);
      }, { signal });
      button.addEventListener('contextmenu', ev => ev.preventDefault(), { signal });
    }
    for (const name of ['pointerup', 'pointercancel', 'lostpointercapture'] as const) {
      window.addEventListener(name, this.release, { capture: true, signal });
    }
  }

  private keyDown = (ev: KeyboardEvent) => {
    if (ev.isTrusted && !ev.repeat) this.unlock();
    if (ev.metaKey || ev.altKey || (ev.ctrlKey && !this.keys.has('ControlLeft') &&
      !this.keys.has('ControlRight') && !ev.code.startsWith('Control'))) return;
    const key = ev.code;
    if (ev.target instanceof HTMLSelectElement && key !== 'Escape') return;
    if (this.suspended && !['Escape', 'KeyP', 'KeyM'].includes(key)) return;
    if (flightKeys.has(key)) {
      ev.preventDefault();
      this.keys.add(key);
    }
    if (hotkeys[key] && !ev.repeat) { ev.preventDefault(); this.action(hotkeys[key]); }
  };

  private drag = (event: PointerEvent) => {
    const point = this.pointers.get(event.pointerId);
    if (!point || this.suspended) return;
    const x = event.clientX, y = event.clientY;
    const dx = x - point.x, dy = y - point.y;
    const scale = 2.9 / Math.max(390, Math.min(innerHeight, innerWidth));
    if (this.rig.mode === 'orbit') {
      const other = [...this.pointers.values()].find(p => p !== point);
      if (other) this.rig.zoom((Math.hypot(point.x - other.x, point.y - other.y) -
        Math.hypot(x - other.x, y - other.y)) * 5);
      else this.rig.orbit(dx * scale * 1.4, dy * scale * 1.4);
    } else {
      this.dx += dx * scale;
      this.dy -= dy * scale;
    }
    point.x = x;
    point.y = y;
  };

  private release = (event: PointerEvent) => {
    this.pointers.delete(event.pointerId);
    if (!this.pointers.size) this.canvas.classList.remove('dragging');
    if (event.pointerId === this.stick) this.center();
    const key = this.touchKeys.get(event.pointerId);
    this.touchKeys.delete(event.pointerId);
    if (key && ![...this.touchKeys.values()].includes(key)) {
      document.querySelector('[data-hold="' + key + '"]')?.classList.remove('pressed');
    }
  };

  private center() {
    this.stick = undefined;
    this.vertical = this.horizontal = 0;
    this.knob.style.transform = '';
  }

  private down(name: string) {
    if (this.keys.has(name)) return 1;
    for (const value of this.touchKeys.values()) if (value === name) return 1;
    return 0;
  }

  sample(): FlightInput {
    const s = this.state;
    const axis = (a: string, b: string) => this.down(a) - this.down(b);
    const limit = (v: number) => Math.max(-1, Math.min(1, v));
    s.thrust = limit(axis('KeyW', 'KeyS') + this.vertical);
    s.yaw = limit(axis('ArrowRight', 'ArrowLeft') + this.horizontal);
    s.pitch = axis('ArrowUp', 'ArrowDown');
    s.strafe = axis('KeyD', 'KeyA');
    s.roll = axis('KeyE', 'KeyQ');
    s.lift = Math.max(this.down('ShiftLeft'), this.down('ShiftRight')) -
      Math.max(this.down('ControlLeft'), this.down('ControlRight'));
    s.lock = Boolean(this.down('Space'));
    s.lookX = this.dx;
    s.lookY = this.dy;
    this.dx = this.dy = 0;
    return s;
  }

  reset() {
    this.keys.clear();
    this.pointers.clear();
    this.touchKeys.clear();
    this.canvas.classList.remove('dragging');
    for (const button of document.querySelectorAll('.pressed')) button.classList.remove('pressed');
    this.dx = this.dy = 0;
    this.center();
  }

  dispose() { this.abort.abort(); }
}
