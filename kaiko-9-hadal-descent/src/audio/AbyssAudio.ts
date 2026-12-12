import type { SubTelemetry } from '../contracts';

const loops = ['abyss_ambience', 'thruster_loop', 'ballast_bubbles', 'vent_roar', 'scan_loop'] as const;
const shots = ['sonar_ping', 'hull_creak_1', 'hull_creak_2', 'leviathan_call', 'scan_complete', 'impact_thud'] as const;
type Loop = typeof loops[number];
type Shot = typeof shots[number];
type Clip = Loop | Shot;
type Voice = { source: AudioBufferSourceNode; gain: GainNode; filter: BiquadFilterNode };
type Cue = { at: number; gain: number; pitch: number };

const unit = (n: number) => Math.min(1, Math.max(0, n));

/** Gesture-gated stereo mix. Gameplay owns event timing via SubTelemetry. */
export class AbyssAudio {
  private readonly life = new AbortController();
  private context?: AudioContext;
  private bus?: GainNode;
  private loading?: Promise<void>;
  private readonly buffers = new Map<Clip, AudioBuffer>();
  private readonly layers = new Map<Loop, Voice>();
  private readonly pending = new Map<Shot, Cue>();
  private readonly targets = new WeakMap<AudioParam, number>();
  private lastMix = -1;
  private lastPingAge = -1;
  private lastImpact = 0;
  private nextImpact = 0;
  private lastRecovered = -1;
  private lastCreak = false;
  private highCreak = false;
  private nextCall = 0;
  private resumeOnShow = false;

  constructor(private muted = false) {
    const options = { signal: this.life.signal, capture: true };
    const activate = (e: Event) => {
      if (!e.isTrusted || (e instanceof PointerEvent && e.pointerType === 'touch' && e.type === 'pointerdown')) return;
      if (!this.muted && this.context?.state !== 'running') void this.unlock();
    };
    // iOS grants user activation on touchend, desktop on pointerdown.
    for (const event of ['pointerdown', 'touchend', 'click', 'keydown']) {
      window.addEventListener(event, activate, options);
    }
    document.addEventListener('visibilitychange', () => {
      const ctx = this.context;
      if (!ctx) return;
      if (document.hidden) {
        this.resumeOnShow = ctx.state === 'running';
        if (this.resumeOnShow) void ctx.suspend().catch(() => {});
      } else if (this.resumeOnShow) {
        this.resumeOnShow = false;
        void ctx.resume().catch(() => {});
      }
    }, options);
  }

  /** Safe to call from an existing launch button. No audio context on page load. */
  async unlock(): Promise<void> {
    if (this.muted || this.life.signal.aborted || document.hidden) return;
    if (!this.context && navigator.userActivation && !navigator.userActivation.isActive) return;
    if (!this.context) {
      const Context = window.AudioContext ?? (window as Window & { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
      if (!Context) return;
      try {
        const ctx = this.context = new Context({ latencyHint: 'interactive' });
        this.bus = ctx.createGain();
        this.bus.gain.value = .85;
        const limiter = ctx.createDynamicsCompressor();
        limiter.threshold.value = -10;
        limiter.knee.value = 12;
        limiter.ratio.value = 5;
        limiter.attack.value = .004;
        limiter.release.value = .26;
        this.bus.connect(limiter).connect(ctx.destination);
      } catch {
        return; // Audio hardware or a privacy setting can leave the game silent.
      }
    }
    const ctx = this.context;
    if (ctx.state !== 'running') {
      try { await ctx.resume(); } catch { return; }
    }
    if (this.life.signal.aborted) return;
    this.loading ??= this.load(ctx);
    return this.loading;
  }

  private async load(ctx: AudioContext): Promise<void> {
    // Prioritize the first ping and engine. Bound concurrent MP3 decodes on phones.
    const queue: Clip[] = ['sonar_ping', ...loops, ...shots.slice(1)];
    const loadNext = async () => {
      while (queue.length && !this.life.signal.aborted) {
        const clip = queue.shift()!;
        try {
          const url = new URL('./assets/audio/' + clip + '.mp3', document.baseURI);
          const response = await fetch(url, { signal: this.life.signal });
          if (!response.ok) continue;
          const buffer = await ctx.decodeAudioData(await response.arrayBuffer());
          if (this.life.signal.aborted) return;
          this.buffers.set(clip, buffer);
          if ((loops as readonly string[]).includes(clip)) {
            this.startLayer(ctx, clip as Loop, buffer);
          } else {
            const event = this.pending.get(clip as Shot);
            this.pending.delete(clip as Shot);
            if (event && ctx.currentTime - event.at < 1.2) this.play(clip as Shot, event.gain, event.pitch);
          }
        } catch {
          // A missing asset must not prevent the other channels from starting.
        }
      }
    };
    await Promise.all([loadNext(), loadNext(), loadNext()]);
  }

  private startLayer(ctx: AudioContext, clip: Loop, buffer: AudioBuffer): void {
    // Remove the last few quantization residuals at the MP3 join on every decoder.
    for (let channel = 0; channel < buffer.numberOfChannels; channel++) {
      const samples = buffer.getChannelData(channel);
      for (let i = 0; i < 32; i++) {
        samples[i] *= i / 32;
        samples[samples.length - 1 - i] *= i / 32;
      }
    }
    const source = ctx.createBufferSource();
    const gain = ctx.createGain();
    const filter = ctx.createBiquadFilter();
    source.buffer = buffer;
    source.loop = true;
    filter.type = 'lowpass';
    filter.Q.value = -.5;
    filter.frequency.value = 1500;
    gain.gain.value = 0;
    source.connect(filter).connect(gain).connect(this.bus!);
    this.layers.set(clip, { source, gain, filter });
    source.start();
    this.lastMix = -1;
  }

  private smooth(param: AudioParam, target: number, tau: number): void {
    if (this.targets.get(param) === target) return;
    this.targets.set(param, target);
    param.setTargetAtTime(target, this.context!.currentTime, tau);
  }

  private layer(name: Loop, gain: number, pitch: number, cutoff: number, tau = .13): void {
    const layer = this.layers.get(name);
    if (!layer) return;
    this.smooth(layer.gain.gain, gain, tau);
    this.smooth(layer.source.playbackRate, pitch, tau);
    this.smooth(layer.filter.frequency, cutoff, tau);
  }

  private play(name: Shot, volume: number, pitch = 1): void {
    const ctx = this.context;
    if (!ctx || this.muted || document.hidden || !this.bus) return;
    const buffer = this.buffers.get(name);
    if (!buffer) {
      this.pending.set(name, { at: ctx.currentTime, gain: volume, pitch });
      return;
    }
    const source = ctx.createBufferSource();
    const gain = ctx.createGain();
    source.buffer = buffer;
    source.playbackRate.value = pitch;
    gain.gain.value = volume;
    source.connect(gain).connect(this.bus);
    source.onended = () => { source.disconnect(); gain.disconnect(); };
    source.start();
  }

  setMuted(muted: boolean): void {
    if (this.muted === muted) return;
    this.muted = muted;
    this.pending.clear();
    if (this.bus) this.smooth(this.bus.gain, muted ? 0 : .85, .022);
    if (!muted) void this.unlock();
  }

  update(t: SubTelemetry): void {
    const now = this.context?.currentTime ?? 0;
    const ping = t.sonarPulse;
    if (ping.active && (this.lastPingAge < 0 || ping.age < this.lastPingAge)) {
      this.play('sonar_ping', .48);
    }
    this.lastPingAge = ping.active ? ping.age : -1;
    if (t.coresRecovered > this.lastRecovered && this.lastRecovered >= 0) this.play('scan_complete', .57);
    this.lastRecovered = t.coresRecovered;
    if (t.hullCreakEvent && !this.lastCreak) {
      this.highCreak = !this.highCreak;
      this.play(this.highCreak ? 'hull_creak_1' : 'hull_creak_2', .27 + .37 * t.pressureStress,
        .94 + .12 * Math.random());
    }
    this.lastCreak = t.hullCreakEvent;
    if (t.collisionImpulse > this.lastImpact + .057 && now >= this.nextImpact) {
      this.play('impact_thud', .22 + .68 * t.collisionImpulse, 1.08 - .23 * t.collisionImpulse);
      this.nextImpact = now + .35;
    }
    this.lastImpact = t.collisionImpulse;
    if (!this.context || this.muted || document.hidden) return;

    const near = unit(1 - t.leviathanDistance / 150);
    if ((t.leviathanAlert > .6 || near > .56) && now >= this.nextCall) {
      this.play('leviathan_call', .18 + .48 * near, .91 + Math.random() * .15);
      this.nextCall = now + 11 + Math.random() * 9;
    }
    // Envelopes run on the audio thread. No need to reschedule at display rate.
    if (now - this.lastMix < 1 / 30) return;
    this.lastMix = now;
    const load = unit(t.thrusterLoad);
    const depth = unit((t.depthMeters - 1800) / 9100);
    const heave = unit(Math.abs(t.heaveLoad));
    const vent = unit(t.nearVentIntensity);
    const silent = t.silentRunning;
    const scan = t.scanningCoreId !== null;
    this.layer('abyss_ambience', .31 + depth * .19, 1.04 - .18 * depth, 1550 - 810 * depth, .6);
    this.layer('thruster_loop', (.064 + .54 * load) * (silent ? .23 : 1),
      (.64 + load * .76) * (silent ? .83 : 1), silent ? 205 : 420 + load * 1320);
    this.layer('ballast_bubbles', .45 * heave * (silent ? .36 : 1),
      1 + .14 * t.heaveLoad, silent ? 520 : 1800 + 900 * heave, .17);
    this.layer('vent_roar', .7 * vent, .84 + .21 * vent, 370 + 2290 * vent, .25);
    this.layer('scan_loop', scan ? .28 : 0, 1 + t.scanProgress * .23, 3500, .028);
  }

  dispose(): void {
    this.life.abort();
    for (const voice of this.layers.values()) voice.source.stop();
    this.layers.clear();
    this.buffers.clear();
    this.pending.clear();
    this.bus?.disconnect();
    if (this.context) void this.context.close().catch(() => {});
    this.context = undefined;
    this.bus = undefined;
  }
}
