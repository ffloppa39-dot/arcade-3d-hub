const loops = ['space_drone', 'main_thruster', 'rcs_hiss', 'tractor_lock'] as const;
const effects = ['radio_beacon', 'capture_chime', 'hull_clang', 'dock_complete'] as const;
type Loop = typeof loops[number];
type Effect = typeof effects[number];
type Clip = Loop | Effect;

interface Channel {
  gain: GainNode;
  source: AudioBufferSourceNode;
  level: number;
}

/** No AudioContext or media element exists before a trusted gesture. */
export class SpaceAudio {
  private context?: AudioContext;
  private master?: GainNode;
  private buffers = new Map<Clip, AudioBuffer>();
  private channels = new Map<Loop, Channel>();
  private nextPing = 0;
  private faded = false;
  private errors: Clip[] = [];
  muted = false;

  get stats() {
    return {
      state: this.context?.state ?? 'locked', muted: this.muted,
      loaded: this.buffers.size, failed: [...this.errors],
      loops: [...this.channels.keys()],
    };
  }

  unlock() {
    if (this.muted || document.hidden || !window.AudioContext) return;
    if (!this.context) {
      const context = new AudioContext({ latencyHint: 'interactive' });
      this.context = context;
      this.master = context.createGain();
      this.master.gain.value = this.faded ? .12 : .72;
      const limiter = context.createDynamicsCompressor();
      limiter.threshold.value = -9;
      limiter.ratio.value = 5;
      limiter.knee.value = 6;
      this.master.connect(limiter).connect(context.destination);
      for (const name of [...loops, ...effects]) void this.load(name, context);
      this.nextPing = context.currentTime + 1.3;
    }
    if (this.context.state !== 'running') void this.context.resume().catch(() => {});
  }

  private async load(name: Clip, context: AudioContext) {
    try {
      const response = await fetch('./assets/audio/' + name + '.mp3');
      if (!response.ok) throw new Error(String(response.status));
      const buffer = await context.decodeAudioData(await response.arrayBuffer());
      this.buffers.set(name, buffer);
      if (!(loops as readonly string[]).includes(name)) return;
      const source = context.createBufferSource();
      source.buffer = buffer;
      source.loop = true;
      const gain = context.createGain();
      gain.gain.value = 0;
      source.connect(gain).connect(this.master!);
      source.start();
      this.channels.set(name as Loop, { source, gain, level: 0 });
    } catch {
      this.errors.push(name);
    }
  }

  setMuted(muted: boolean) {
    this.muted = muted;
    if (!muted) this.unlock();
    this.fade(this.faded);
  }

  visibility(hidden: boolean) {
    if (!this.context) return;
    if (hidden) void this.context.suspend().catch(() => {});
    else if (!this.muted) this.unlock();
  }

  fade(paused: boolean) {
    this.faded = paused;
    if (!this.context || !this.master) return;
    this.master.gain.setTargetAtTime(this.muted ? 0 : paused ? .12 : .72, this.context.currentTime, .055);
  }

  private mix(name: Loop, level: number, response: number) {
    const ch = this.channels.get(name);
    if (!ch || Math.abs(ch.level - level) < .001) return;
    ch.level = level;
    ch.gain.gain.setTargetAtTime(level, this.context!.currentTime, response);
  }

  play(name: Effect, gain = .65, pan = 0) {
    const context = this.context;
    const buffer = this.buffers.get(name);
    if (this.muted || !context || !buffer || context.state !== 'running') return;
    const source = context.createBufferSource();
    const volume = context.createGain();
    const stereo = context.createStereoPanner();
    source.buffer = buffer;
    volume.gain.value = gain;
    stereo.pan.value = Math.max(-.88, Math.min(.88, pan));
    if (name === 'hull_clang') source.playbackRate.value = .84 + Math.random() * .35;
    source.connect(volume).connect(stereo).connect(this.master!);
    source.onended = () => { source.disconnect(); volume.disconnect(); stereo.disconnect(); };
    source.start();
  }

  update(thrust: number, jets: number, lock: number, range: number, pan: number, active: boolean) {
    const context = this.context;
    if (!context || context.state !== 'running') return;
    this.mix('space_drone', lock > 0 ? .13 : .22, .5);
    this.mix('main_thruster', active ? .37 * thrust : 0, .12);
    this.mix('rcs_hiss', active ? .22 * jets : 0, .048);
    this.mix('tractor_lock', active && lock > 0 ? .19 + .16 * lock : 0, .06);
    const rocket = this.channels.get('main_thruster');
    if (rocket) rocket.source.playbackRate.setTargetAtTime(.8 + .24 * thrust, context.currentTime, .17);
    const field = this.channels.get('tractor_lock');
    if (field) field.source.playbackRate.setTargetAtTime(.85 + .61 * lock, context.currentTime, .08);
    if (!active || this.faded || this.muted || lock > 0 || context.currentTime < this.nextPing) return;
    if (Number.isFinite(range)) {
      const far = Math.min(1, range / 160);
      this.play('radio_beacon', .065 + .112 * (1 - far), pan);
      this.nextPing = context.currentTime + 3.2 + 8.6 * far;
    }
  }
}
