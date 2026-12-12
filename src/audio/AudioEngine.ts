import { Vector3 } from 'three';
import type { NearbyTrafficAudio, PlayerTelemetry } from '../contracts';

const DRIVE = [
  ['engine_idle_on', 850], ['engine_low_on', 1800], ['engine_mid_on', 3300],
  ['engine_high_on', 5200], ['engine_redline_on', 7000],
] as const;
const COAST = [['engine_low_off', 1800], ['engine_mid_off', 3500], ['engine_high_off', 5500]] as const;
const LAYERS = [...DRIVE, ...COAST] as const;
const ASSETS = [
  ...LAYERS.map(layer => layer[0]), 'exhaust_pop_1', 'exhaust_pop_2', 'exhaust_pop_3',
  'shift_upshift', 'tire_screech', 'wind_loop', 'traffic_whoosh', 'collision_thud',
] as const;
type Clip = typeof ASSETS[number];
type Loop = { source: AudioBufferSourceNode; gain: GainNode };
type Voice = Loop & { pan: StereoPannerNode; car?: NearbyTrafficAudio };

const clamp = (v: number, lo = 0, hi = 1) => Math.min(hi, Math.max(lo, v));
const halfPi = Math.PI / 2;
const gestureEvents = ['pointerdown', 'pointerup', 'touchend', 'keydown', 'click'] as const;

/** Only used when a network/codec failure removed an individual asset. */
function backupBuffer(ctx: AudioContext, name: Clip) {
  const layer = LAYERS.find(([key]) => key === name);
  const looping = layer || ['wind_loop', 'tire_screech', 'traffic_whoosh'].includes(name);
  const rate = ctx.sampleRate;
  const buffer = ctx.createBuffer(1, Math.round(rate * (looping ? 2 : .4)), rate);
  const data = buffer.getChannelData(0);
  let pink = 0;
  let seed = 63;
  for (let i = 0; i < data.length; i++) {
    const t = i / rate;
    seed = (Math.imul(1664525, seed) + 1013904223) >>> 0;
    const noise = seed / 2147483648 - 1;
    pink = pink * .92 + noise * .08;
    if (layer) {
      const rev = t * layer[1] / 120;
      const pulse = (rev * 8) % 1;
      const bank = [1, .72, .91, .97, .68, 1, .79, .64][Math.floor(rev*8) % 8];
      data[i] = .32 * bank * Math.exp(-pulse*4) + .13 * Math.sin(rev*4*Math.PI)
              + .12 * Math.sin(rev*8*Math.PI) + .085*pink - .068;
    } else if (looping) {
      data[i] = pink + (name === 'tire_screech' ? .11 : .03)*noise;
    } else {
      data[i] = Math.exp(-t*18) * (pink + .25*noise + .4*Math.sin(380*t));
    }
  }
  return buffer;
}

function softenSeam(buffer: AudioBuffer) {
  // A decoder can add a small boundary offset even to a phase-matched loop.
  // Distribute only that offset across ~1 ms on either side. No volume dip.
  const n = Math.min(Math.round(buffer.sampleRate * .001), buffer.length >> 1);
  for (let ch = 0; ch < buffer.numberOfChannels; ch++) {
    const data = buffer.getChannelData(ch);
    const end = data.length - 1;
    const gap = .5 * (data[end] - data[0]);
    for (let i = 0; i < n; i++) {
      const correction = gap * (.5 + .5 * Math.cos(Math.PI*i/n));
      data[i] += correction;
      data[end-i] -= correction;
    }
  }
}

export class AudioEngine {
  private ctx?: AudioContext;
  private master?: GainNode;
  private mix?: AudioNode;
  private filter?: BiquadFilterNode;
  private spool?: BiquadFilterNode;
  private turbo?: Loop;
  private wind?: Loop;
  private tires?: Loop;
  private buffers = new Map<Clip, AudioBuffer>();
  private layers: Loop[] = [];
  private traffic: Voice[] = [];
  private loops: Loop[] = [];
  private right = new Vector3();
  private muted: boolean;
  private ready = false;
  private disposed = false;
  private loading?: Promise<void>;
  private previousGas = 0;
  private previousBoost = 0;
  private load = 0;
  private lastPop = -1;
  private lastHit = -1;
  private lastValve = -1;
  private popIndex = 0;
  private readonly controller = new AbortController();

  constructor(muted = false) {
    this.muted = muted;
    // Constructing an AudioContext at page load produces autoplay warnings.
    // iOS may need touchend as well as pointerdown to resume an existing one.
    for (const event of gestureEvents) {
      window.addEventListener(event, this.onGesture, { passive: true, capture: true, signal: this.controller.signal });
    }
  }

  private onGesture = (event: Event) => {
    // Touch and pen grant user activation on release in Chromium.
    if (!event.isTrusted || this.muted || this.ctx?.state === 'running') return;
    if (event instanceof PointerEvent && event.type === 'pointerdown' && event.pointerType !== 'mouse') return;
    void this.unlock();
  };

  async unlock() {
    if (this.disposed || this.muted) return;
    if (!this.ctx && navigator.userActivation?.hasBeenActive === false) return;
    const Audio = window.AudioContext ?? (window as Window & { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!Audio) return;
    try {
      const ctx = this.ctx ??= new Audio({ latencyHint: 'interactive' });
      if (ctx.state !== 'running') await ctx.resume();
      if (this.disposed) return;
      this.loading ??= this.init(ctx);
      await this.loading;
    } catch {
      // A suspended tab can reject resume(). Keep the next gesture eligible.
    }
  }

  private async init(ctx: AudioContext) {
    const signal = this.controller.signal;
    await Promise.all(ASSETS.map(async name => {
      let buffer: AudioBuffer;
      try {
        const response = await fetch(`./assets/audio/${name}.mp3`, { signal });
        if (!response.ok) throw new Error(String(response.status));
        buffer = await ctx.decodeAudioData(await response.arrayBuffer());
      } catch {
        if (this.disposed) return;
        buffer = backupBuffer(ctx, name);
      }
      if (this.disposed) return;
      if (name.startsWith('engine_') || name === 'wind_loop' || name === 'tire_screech' || name === 'traffic_whoosh') {
        softenSeam(buffer);
      }
      this.buffers.set(name, buffer);
    }));
    if (this.disposed) return;
    this.master = ctx.createGain();
    this.master.gain.value = 0;
    this.master.connect(ctx.destination);
    const limiter = ctx.createDynamicsCompressor();
    limiter.threshold.value = -8;
    limiter.knee.value = 6;
    limiter.ratio.value = 10;
    limiter.attack.value = .003;
    limiter.release.value = .14;
    limiter.connect(this.master);
    this.mix = limiter;

    const saturation = ctx.createWaveShaper();
    const curve = new Float32Array(2049);
    for (let i = 0; i < curve.length; i++) {
      const x = 2*i/(curve.length - 1) - 1;
      curve[i] = (Math.tanh(1.38*x + .065) - Math.tanh(.065)) * .94;
    }
    saturation.curve = curve;
    saturation.oversample = '2x';
    saturation.connect(limiter);
    this.filter = ctx.createBiquadFilter();
    this.filter.type = 'lowpass';
    this.filter.frequency.value = 1850;
    this.filter.Q.value = .52;
    this.filter.connect(saturation);
    this.layers = LAYERS.map(([key]) => this.loop(key, this.filter!));
    this.wind = this.loop('wind_loop', limiter);
    this.tires = this.loop('tire_screech', limiter);

    // Resonant turbulence gives the compressor a moving blade tone with
    // natural phase and amplitude variation, even at a steady accelerator.
    this.spool = ctx.createBiquadFilter();
    this.spool.type = 'bandpass';
    this.spool.frequency.value = 850;
    this.spool.Q.value = 19;
    this.spool.connect(limiter);
    this.turbo = this.loop('traffic_whoosh', this.spool);
    for (let i = 0; i < 3; i++) {
      const pan = ctx.createStereoPanner();
      pan.connect(limiter);
      this.traffic.push({ ...this.loop('traffic_whoosh', pan, .79*i), pan });
    }
    this.ready = true;
    this.setMuted(this.muted);
  }

  private loop(name: Clip, target: AudioNode, offset = 0): Loop {
    const ctx = this.ctx!;
    const source = ctx.createBufferSource();
    source.buffer = this.buffers.get(name)!;
    source.loop = true;
    const gain = ctx.createGain();
    gain.gain.value = 0;
    source.connect(gain).connect(target);
    source.start(0, offset % source.buffer.duration);
    const loop = { source, gain };
    this.loops.push(loop);
    return loop;
  }

  private shot(name: Clip, level: number, pitch = 1) {
    const ctx = this.ctx!;
    const source = ctx.createBufferSource();
    source.buffer = this.buffers.get(name)!;
    source.playbackRate.value = pitch;
    const gain = ctx.createGain();
    gain.gain.value = level;
    source.connect(gain).connect(this.mix!);
    source.onended = () => { source.disconnect(); gain.disconnect(); };
    source.start();
  }

  private blowOff(boost: number, now: number) {
    const ctx = this.ctx!;
    const source = ctx.createBufferSource();
    source.buffer = this.buffers.get('wind_loop')!;
    const filter = ctx.createBiquadFilter();
    filter.type = 'bandpass';
    filter.Q.value = 1.3;
    filter.frequency.setValueAtTime(4400, now);
    filter.frequency.exponentialRampToValueAtTime(770, now + .34);
    const gain = ctx.createGain();
    gain.gain.setValueAtTime(0, now);
    gain.gain.linearRampToValueAtTime(.92 * boost, now + .024);
    gain.gain.exponentialRampToValueAtTime(.001, now + .42);
    source.connect(filter).connect(gain).connect(this.mix!);
    source.onended = () => { source.disconnect(); filter.disconnect(); gain.disconnect(); };
    source.start(now, .46, .44);
  }

  setMuted(muted: boolean) {
    const unmuting = this.muted && !muted;
    this.muted = muted;
    if (unmuting && navigator.userActivation?.isActive) void this.unlock();
    if (this.master && this.ctx) this.master.gain.setTargetAtTime(muted ? 0 : .84, this.ctx.currentTime, .018);
  }

  isMuted() { return this.muted; }

  private drive(loop: Loop, level: number, rate: number, now: number, smoothing = .036) {
    loop.gain.gain.setTargetAtTime(level, now, smoothing);
    loop.source.playbackRate.setTargetAtTime(rate, now, .026);
  }

  private blend(bank: ReadonlyArray<readonly [Clip, number]>, first: number, rpm: number, gain: number, now: number) {
    // Equal-power crossfade in pitch space. All layers follow the same crank
    // RPM, including the quiet ones, so no startup chirp at an anchor.
    let lo = 0;
    while (lo < bank.length - 2 && rpm > bank[lo+1][1]) lo++;
    const ratio = clamp(Math.log(rpm/bank[lo][1]) / Math.log(bank[lo+1][1]/bank[lo][1]));
    for (let i = 0; i < bank.length; i++) {
      const weight = i === lo ? Math.cos(ratio*halfPi) : i === lo+1 ? Math.sin(ratio*halfPi) : 0;
      this.drive(this.layers[first+i], gain*weight, clamp(rpm/bank[i][1], .44, 2.18), now);
    }
  }

  update(dt: number, telemetry: PlayerTelemetry, nearbyTraffic: readonly NearbyTrafficAudio[] = []) {
    if (this.muted || !this.ready || this.ctx?.state !== 'running') return;
    const t = telemetry;
    const now = this.ctx.currentTime;
    const rpm = Math.max(710, t.rpm);
    const rev = clamp((rpm - 850)/(t.maxRpm - 850));
    const speed = clamp(Math.abs(t.speedMs)/93);
    this.load += (t.throttle - this.load) * (1 - Math.exp(-Math.min(.2, dt)*16));
    const mix = Math.max(1 - clamp((rpm - 1000)/760), this.load);
    const level = .42 + .24*rev + .2*this.load;
    this.blend(DRIVE, 0, rpm, level*Math.sin(halfPi*mix), now);
    this.blend(COAST, DRIVE.length, rpm, (.39+.22*rev)*Math.cos(halfPi*mix), now);
    this.filter!.frequency.setTargetAtTime(1580 + 2320*rev + (3820+1540*rev)*this.load, now, .06);
    this.spool!.frequency.setTargetAtTime(740 + 1630*t.turboBoost + 870*rev, now, .11);
    this.drive(this.turbo!, .74*t.turboBoost**1.6, 1 + .34*rev, now, .12);
    this.drive(this.wind!, .46*speed**1.47, .68 + .55*speed, now, .15);
    const lock = t.brake > .8 ? .34 * clamp(Math.abs(t.speedMs)/16) : 0;
    this.drive(this.tires!, .64*Math.max(lock, t.driftIntensity**1.28), .79 + .26*speed + .09*t.driftIntensity, now);

    if (this.previousGas - t.throttle > .32 && this.previousBoost > .38 && now-this.lastValve > .42) {
      this.blowOff(this.previousBoost, now);
      this.lastValve = now;
    }
    if (t.justShifted === 'up') this.shot('shift_upshift', .34+.42*this.load, .91+.12*rev);
    if (t.exhaustPop && now-this.lastPop > .056) {
      const name = (['exhaust_pop_1', 'exhaust_pop_2', 'exhaust_pop_3'] as const)[this.popIndex++ % 3];
      this.shot(name, .38 + .30*rev, .93 + Math.random()*.14);
      this.lastPop = now;
    }
    if (t.collisionImpulse > .025 && now-this.lastHit > .135) {
      this.shot('collision_thud', .23 + .95*Math.sqrt(t.collisionImpulse), .89 + Math.random()*.17);
      this.lastHit = now;
    }
    this.previousGas = t.throttle;
    this.previousBoost = t.turboBoost;

    this.right.set(-1, 0, 0).applyQuaternion(t.worldQuaternion);
    // Keep an individual vehicle on the same source when distance order
    // changes during a pass. NearbyTrafficAudio instances are pooled.
    for (const voice of this.traffic) {
      if (voice.car && nearbyTraffic.indexOf(voice.car) < 0) voice.car = undefined;
    }
    for (let i = 0; i < Math.min(3, nearbyTraffic.length); i++) {
      const car = nearbyTraffic[i];
      let voice = this.traffic.find(v => v.car === car);
      if (!voice) voice = this.traffic.find(v => !v.car);
      if (!voice) continue;
      voice.car = car;
      const distance = Math.max(1, car.distance);
      const attenuation = clamp(1-distance/95) / (1+(distance/9)**1.55);
      const pitch = 343 / (343-clamp(car.relativeSpeedMs, -152, 152));
      const pan = clamp(1.65*car.relativePos.dot(this.right)/distance, -.98, .98);
      const volume = attenuation * (.27 + .32*clamp(car.speedMs/45) + .32*speed);
      voice.pan.pan.setTargetAtTime(pan, now, .028);
      this.drive(voice, volume, pitch*(.8 + .25*clamp(car.speedMs/43)), now, .021);
    }
    for (const voice of this.traffic) {
      if (!voice.car) voice.gain.gain.setTargetAtTime(0, now, .055);
    }
  }

  dispose() {
    this.disposed = true;
    this.ready = false;
    this.controller.abort();
    for (const { source, gain } of this.loops) {
      source.stop();
      source.disconnect();
      gain.disconnect();
    }
    this.loops.length = 0;
    this.layers.length = 0;
    this.traffic.length = 0;
    this.buffers.clear();
    if (this.ctx && this.ctx.state !== 'closed') void this.ctx.close();
  }
}
