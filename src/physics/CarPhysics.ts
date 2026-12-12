import { MathUtils, Matrix4, Quaternion, Vector3 } from 'three';
import type { ControlInput, IRoadSystem, PlayerTelemetry, RoadSample, TrafficCarState, TuningConfig } from '../contracts';

const { clamp, smoothstep } = MathUtils;
const ease = (current: number, goal: number, hz: number, dt: number) =>
  current + (goal - current) * (1 - Math.exp(-hz * dt));
const RATIOS = [0, 4.71, 3.14, 2.11, 1.67, 1.285, 1, .839, .667];
const FINAL_DRIVE = 3.73;
const MASS = 2045;
const RADIUS = .355;
const RPM_PER_MS = 60 * FINAL_DRIVE / (2 * Math.PI * RADIUS);
const REDLINE = 7100;
const IDLE = 850;
const TOP = [295, 315, 335, 355];
const POWER = [1, 720/639, 800/639, 900/639];
const RIDE_DROP = [0, .015, .028];
const UP = new Vector3(0, 1, 0);

function torque(rpm: number): number {
  // 900 N m plateau, ~470 kW at 6250 rpm, falling power near the cut.
  if (rpm < 2450) return 468 + 432 * smoothstep(rpm, 700, 2450);
  if (rpm < 4450) return 900;
  if (rpm < 6250) return 900 - .101*(rpm-4450);
  return 718 - .14*(rpm-6250);
}

function telemetry(): PlayerTelemetry {
  return {
    speedKmh: 0, speedMs: 0, rpm: IDLE, maxRpm: REDLINE, gear: 1,
    throttle: 0, brake: 0, steerAngle: 0, wheelSpinAngle: 0, slipAngle: 0, driftIntensity: 0,
    isBraking: false, isReversing: false, isAirborne: false, bodyPitch: 0, bodyRoll: 0,
    suspensionOffset: 0, turboBoost: 0, justShifted: null, exhaustPop: false, collisionImpulse: 0,
    worldPosition: new Vector3(), worldQuaternion: new Quaternion(), worldVelocity: new Vector3(),
    roadS: 0, roadD: 0, distanceDrivenKm: 0, headlightsOn: true, activeSpoilerLift: 0,
    leftRearWheelWorld: new Vector3(), rightRearWheelWorld: new Vector3(),
  };
}

/**
 * Road-space bicycle model. Travel heading and body sideslip are separate:
 * releasing the wheel recovers the velocity vector before the rear axle settles.
 * The root pose follows the contact plane. Apply roll, pitch and ride height
 * to the sprung body only, keeping the wheel contact patches on the asphalt.
 */
export class CarPhysics {
  private readonly state = telemetry();
  private road: IRoadSystem;
  private frame: RoadSample;
  private tuning: TuningConfig;
  private readonly basis = new Matrix4();
  private readonly left = new Vector3();
  private readonly yaw = new Quaternion();
  private readonly otherForward = new Vector3();
  private travel = 0;
  private steer = 0;
  private slide = 0;
  private reverseHold = 0;
  private manualTime = 0;
  private shiftTime = 0;
  private shiftLock = 0;
  private blip = 0;
  private limiter = 0;
  private crackles = 0;
  private popTime = 0;
  private lastGas = 0;
  private brakeLight = 0;
  private railCooldown = 0;
  private collisionCooldown = 0;
  private railSide = 0;
  private bounce = 0;
  private springVelocity = 0;
  private rollVelocity = 0;
  private pitchVelocity = 0;
  private elapsed = 0;
  private traffic: ReadonlyArray<TrafficCarState> = [];

  constructor(road: IRoadSystem, tuning: TuningConfig) {
    this.road = road;
    this.tuning = { ...tuning };
    this.frame = road.sample(0);
    this.resetToRoad();
  }

  setTuning(tuning: TuningConfig) { this.tuning = { ...tuning }; }
  getTelemetry(): PlayerTelemetry { return this.state; }

  resetToRoad(s = this.state.roadS): PlayerTelemetry {
    const t = this.state;
    const distance = t.distanceDrivenKm, headlights = t.headlightsOn;
    Object.assign(t, telemetry());
    t.distanceDrivenKm = distance;
    t.headlightsOn = headlights;
    // Keep the player's progress. If the nearest lane is occupied, choose
    // the next open forward position instead of spawning inside a vehicle.
    let found = false;
    for (let advance = 0; !found && advance < 240; advance += 12) {
      t.roadS = this.road.wrapS(s + advance);
      const centers = this.road.getForwardLaneCenters(t.roadS);
      for (const d of centers) {
        if (d > 3.5 && this.road.sample(t.roadS, this.frame).lanesForward < 1.99) continue;
        if (this.traffic.some(c => Math.abs(c.d - d) < 2.4 && Math.abs(this.delta(c.s, t.roadS)) < 14)) continue;
        t.roadD = d;
        found = true;
        break;
      }
    }
    this.frame = this.road.sample(t.roadS, this.frame);
    if (!found) t.roadD = this.road.getForwardLaneCenters(t.roadS)[0] ?? 1.875;
    this.travel = this.steer = this.slide = this.reverseHold = this.manualTime = 0;
    this.shiftLock = this.shiftTime = this.blip = this.limiter = this.lastGas = 0;
    this.crackles = this.popTime = this.brakeLight = this.railCooldown = this.collisionCooldown = 0;
    this.railSide = this.bounce = this.springVelocity = this.pitchVelocity = this.rollVelocity = 0;
    t.suspensionOffset = -RIDE_DROP[this.tuning.handlingStage];
    this.pose();
    return t;
  }

  private delta(a: number, b: number) {
    const length = this.road.totalLength;
    const diff = a-b;
    return diff > length/2 ? diff-length : diff < -length/2 ? diff+length : diff;
  }

  private changeGear(next: number, manual = false) {
    const t = this.state;
    if (next < 1 || next > 8 || t.gear === next || t.gear <= 0 || this.shiftTime > 0) return;
    if (next < t.gear && t.speedMs * RPM_PER_MS * RATIOS[next] > REDLINE - 85) return;
    t.justShifted = next > t.gear ? 'up' : 'down';
    const up = next > t.gear;
    t.gear = next;
    this.shiftTime = up ? .098 : .13;
    this.shiftLock = up ? .44 : .32;
    this.blip = up ? 0 : .19;
    if (manual) this.manualTime = 4.2;
  }

  private gearbox(dt: number, speed: number, gas: number) {
    const t = this.state;
    this.shiftTime = Math.max(0, this.shiftTime-dt);
    this.shiftLock = Math.max(0, this.shiftLock-dt);
    this.manualTime = Math.max(0, this.manualTime-dt);
    this.blip = Math.max(0, this.blip-dt);
    this.limiter = Math.max(0, this.limiter-dt);
    if (t.gear > 0 && this.shiftLock <= 0 && !this.manualTime) {
      const shaft = speed*RPM_PER_MS;
      const rpm = shaft*RATIOS[t.gear];
      const upAt = 2820 + 3950*gas;
      const nextDown = t.gear > 1 ? shaft*RATIOS[t.gear-1] : Infinity;
      if (rpm > upAt && t.gear < 8 && gas > .045) this.changeGear(t.gear+1);
      else if (t.gear > 1 && (rpm < 1320 + 1470*gas || (gas > .8 && nextDown < 4850))) {
        this.changeGear(t.gear-1);
      }
    }
    const ratio = t.gear < 0 ? 3.31 : RATIOS[t.gear];
    const coupled = speed * RPM_PER_MS * ratio;
    const idle = IDLE + Math.sin(this.elapsed*13.1)*14 + Math.sin(this.elapsed*6.7)*8;
    const launch = idle + gas * (t.gear === 1 || t.gear === -1 ? 1850 : 860);
    let target = Math.max(coupled, launch);
    if (this.blip) target += 480 * Math.sin(Math.PI*this.blip/.19);
    if (target >= REDLINE && !this.limiter) this.limiter = .094;
    if (this.limiter > .035) target = REDLINE - 380;
    t.rpm = ease(t.rpm, Math.min(REDLINE, target), this.shiftTime ? 33 : 19, dt);
    return ratio;
  }

  private drivetrain(dt: number, input: ControlInput) {
    const t = this.state;
    const config = this.tuning;
    const stage = config.engineStage;
    const forward = clamp(input.throttle, 0, 1);
    const reverse = clamp(input.brake, 0, 1);
    const speed = Math.abs(t.speedMs);
    if (t.gear > 0 && speed < .18 && reverse > .25 && forward < .05 && !input.handbrake) {
      this.reverseHold += dt;
      if (this.reverseHold > .34) {
        t.gear = -1;
        this.manualTime = this.shiftTime = this.shiftLock = 0;
      }
    } else this.reverseHold = 0;
    if (t.gear < 0 && forward > .05 && speed < .22) {
      t.gear = 1;
      t.speedMs = 0;
    }
    const sign = t.gear < 0 ? -1 : 1;
    const gas = sign > 0 ? forward : reverse;
    const brake = sign > 0 ? reverse : forward;
    t.isReversing = sign < 0;
    t.throttle = gas;
    t.brake = brake;
    if (brake > .045 || input.handbrake) this.brakeLight = .11;
    else this.brakeLight = Math.max(0, this.brakeLight-dt);
    t.isBraking = this.brakeLight > 0;
    const ratio = this.gearbox(dt, speed, gas);
    const boostTarget = gas * (.25 + .75*smoothstep(t.rpm, 1000, 3800));
    t.turboBoost = ease(t.turboBoost, boostTarget, boostTarget > t.turboBoost ? 5.3 : 11, dt);

    const limit = sign < 0 ? 47/3.6 : TOP[stage]/3.6;
    const grip = 9.65 + .24 * stage + .16 * config.handlingStage;
    const engine = torque(t.rpm)*POWER[stage]*ratio*FINAL_DRIVE*.92/(MASS*RADIUS);
    const traction = Math.min(grip, engine*(.9 + .1*t.turboBoost));
    const cut = this.shiftTime > 0 ? .09 : this.limiter > .035 ? 0 : 1;
    const push = traction * gas * cut * (sign < 0 ? .59 : 1);
    const drag = .153 + .435 * speed*speed/MASS;
    const compression = (1-gas)*(.28 + 1.02 * t.rpm/REDLINE);
    const braking = brake*(10.35 + config.brakeStage*1.26);
    const shoulder = smoothstep(Math.abs(t.roadD), this.frame.asphaltHalfWidth-.7, this.frame.asphaltHalfWidth+.5);
    const slideLoss = t.driftIntensity*(.55 + speed*.032);
    const losses = drag + compression + braking + (input.handbrake ? 5.95 : 0)
                 + shoulder*(.75 + .043*speed) + slideLoss;
    const grade = -9.81 * this.frame.slope * sign;
    let net = push - losses + grade;
    // Static friction holds a stopped car. The electronic speed governor
    // trims torque near vMax, including on a steep downhill.
    if (gas < .01 && speed < .1) net = Math.min(net, -.8);
    if (speed > limit) net = Math.min(net, -Math.min(4.4, 1.7*(speed-limit)));
    const next = Math.max(0, Math.min(speed > limit ? speed : limit, speed + net*dt));
    const accel = (next - speed)/dt * sign;
    t.speedMs = sign * next;
    t.speedKmh = next*3.6;
    t.distanceDrivenKm += next*dt*.001;
    t.wheelSpinAngle += (t.speedMs + sign * gas * this.slide * 7) * dt/RADIUS;
    return accel;
  }

  private steerAndMove(dt: number, input: ControlInput) {
    const t = this.state;
    const speed = Math.abs(t.speedMs);
    const handle = this.tuning.handlingStage;
    const amount = clamp(input.steer, -1, 1);
    this.steer = ease(this.steer, amount, 14 + handle*3, dt);
    const lock = .52 / (1 + .038*speed) + .018;
    const absSteer = Math.abs(this.steer);
    const powerSlide = smoothstep(absSteer, .70, 1) * smoothstep(t.throttle, .73, 1)
                     * (1-smoothstep(speed, 33, 60)) * (.63 + .045*this.tuning.engineStage);
    const request = (input.handbrake ? 1 : powerSlide) * smoothstep(speed, 3.4, 12);
    this.slide = ease(this.slide, request, request > this.slide ? 5.1 : 3.7+handle*.44, dt);
    const reverse = t.isReversing ? -1 : 1;
    const driftSign = Math.sign(this.steer) || Math.sign(t.slipAngle) || 1;
    const initiating = this.slide * (.17 + absSteer*.39);
    const countering = Math.sign(t.slipAngle) !== driftSign && Math.abs(t.slipAngle) > .075;
    const slipTarget = reverse*driftSign*initiating*(countering ? .28 : 1);
    t.slipAngle = ease(t.slipAngle, slipTarget, countering ? 6.2 : 4.7 + handle*.38, dt);
    // Positive d is driver right. Front wheel pivots rotate around local +Y,
    // hence a right turn is a negative rotation for a +Z-facing mesh.
    t.steerAngle = -lock*this.steer + .48*t.slipAngle;
    t.driftIntensity = clamp(Math.max(Math.abs(t.slipAngle)/.51, this.slide*(input.handbrake ? .83 : .46)), 0, 1);

    const grip = (11.85 + 1.15*handle) * (1 - .29*this.slide);
    const bicycle = speed * Math.tan(lock) / 2.95;
    const yawRate = Math.min(bicycle, grip/Math.max(speed, 1)) * this.steer * reverse;
    // Small road-follow assist takes up most steady-state bend input.
    // Lateral travel still requires steering, and excess corner speed pushes
    // the car wide. Damping catches the tail smoothly on counter-steer.
    const roadRate = this.frame.curvature * t.speedMs;
    const excess = Math.max(0, Math.abs(roadRate)*speed - grip - Math.abs(this.frame.bankAngle)*9.81);
    const understeer = Math.sign(roadRate)*excess/Math.max(1, speed);
    const damping = (absSteer > .05 ? 1.42 : 3.95) + .24*handle
                  + t.brake*(.45 + .49*this.tuning.brakeStage) + (countering ? 1.8 : 0);
    const rate = yawRate - .072*roadRate - .42*understeer;
    this.travel = ease(this.travel, rate/damping, damping, dt);
    this.travel = clamp(this.travel, -.49, .49);
    const ds = t.speedMs * Math.cos(this.travel) * dt / Math.max(.82, 1-this.frame.curvature*t.roadD);
    t.roadS = this.road.wrapS(t.roadS + ds);
    t.roadD += t.speedMs * Math.sin(this.travel)*dt;
    const oldSlope = this.frame.slope;
    this.frame = this.road.sample(t.roadS, this.frame);
    const vertical = (this.frame.slope-oldSlope)*t.speedMs/dt;
    this.springVelocity += (-vertical*.51 - this.bounce*168 - this.springVelocity*14.8)*dt;
    this.bounce = clamp(this.bounce+this.springVelocity*dt, -.036, .042);
    return clamp((yawRate+roadRate)*t.speedMs, -15, 15);
  }

  private suspension(dt: number, accel: number, lateral: number) {
    const t = this.state;
    const handling = this.tuning.handlingStage;
    const roll = -lateral*.0052/(1 + .28*handling);
    const pitch = -clamp(accel, -13, 11)*.00355;
    const k = 108+28*handling;
    this.rollVelocity += ((roll - t.bodyRoll)*k - 15*this.rollVelocity)*dt;
    this.pitchVelocity += ((pitch - t.bodyPitch)*149 - 17.1*this.pitchVelocity)*dt;
    t.bodyRoll += dt*this.rollVelocity;
    t.bodyPitch += dt*this.pitchVelocity;
    const edge = smoothstep(Math.abs(t.roadD), this.frame.asphaltHalfWidth-.84, this.frame.asphaltHalfWidth+.1);
    const rumble = Math.sin(t.roadS*4.87)*.006 + Math.sin(t.roadS*2.29)*.009;
    const height = this.bounce - RIDE_DROP[handling] + rumble*edge*smoothstep(t.speedKmh, 1, 22);
    t.suspensionOffset = ease(t.suspensionOffset, height, 36, dt);
    const lift = .68*smoothstep(t.speedKmh, 110, 132);
    const airbrake = smoothstep(t.brake, .45, .9) * smoothstep(t.speedKmh, 50, 96);
    t.activeSpoilerLift = ease(t.activeSpoilerLift, Math.max(lift, airbrake), airbrake > .3 ? 8.6 : 3.4, dt);
  }

  private rails() {
    const t = this.state;
    const yaw = Math.abs(this.travel + t.slipAngle);
    const margin = Math.max(1.15, .975*Math.cos(yaw)+2.525*Math.sin(yaw)+.08);
    const limit = this.frame.totalHalfWidth - margin;
    if (Math.abs(t.roadD) <= limit) return;
    const side = Math.sign(t.roadD);
    const outward = Math.max(0, side*t.speedMs*Math.sin(this.travel));
    t.roadD = side*limit;
    if (outward > 0 || side*t.slipAngle > 0) {
      const sign = t.isReversing ? -1 : 1;
      this.travel = -side*sign*clamp(.013 + Math.abs(this.travel)*.33, .013, .12);
      t.slipAngle *= .52;
      this.slide *= .66;
    }
    if (this.railCooldown <= 0 && Math.abs(t.speedMs) > 1) {
      const impact = clamp(.046 + outward/16, 0, 1);
      t.collisionImpulse = Math.max(t.collisionImpulse, impact);
      t.speedMs *= 1 - .035 - .21*impact;
      this.railCooldown = .46;
      this.springVelocity += .31*impact;
    }
    this.railSide = side;
  }

  private pose() {
    const t = this.state, f = this.frame;
    t.worldPosition.copy(f.position).addScaledVector(f.right, t.roadD);
    this.left.copy(f.right).negate();
    this.basis.makeBasis(this.left, f.up, f.tangent);
    this.yaw.setFromAxisAngle(UP, -this.travel - t.slipAngle);
    t.worldQuaternion.setFromRotationMatrix(this.basis).multiply(this.yaw).normalize();
    t.worldVelocity.copy(f.tangent).multiplyScalar(Math.cos(this.travel)*t.speedMs)
      .addScaledVector(f.right, Math.sin(this.travel)*t.speedMs);
    // Exact contracted wheel hub centres. TireEffects projects their contact
    // patches onto the local road normal, including over crests and banking.
    t.leftRearWheelWorld.set(.855, RADIUS, -1.475).applyQuaternion(t.worldQuaternion).add(t.worldPosition);
    t.rightRearWheelWorld.set(-.855, RADIUS, -1.475).applyQuaternion(t.worldQuaternion).add(t.worldPosition);
    t.speedKmh = Math.abs(t.speedMs)*3.6;
  }

  private contact(car: TrafficCarState, dt: number) {
    const t = this.state;
    const ds = this.delta(t.roadS, car.s);
    const dd = t.roadD - car.d;
    if (Math.abs(ds) > 6.4 || Math.abs(dd) > 4.7) return;
    // Separating-axis test of both 2D oriented footprints in the local
    // tangent plane. The broad phase above also covers the s=0 seam.
    const yaw = this.travel + t.slipAngle;
    const ps = Math.cos(yaw), pd = Math.sin(yaw);
    this.otherForward.set(0, 0, 1).applyQuaternion(car.quaternion);
    const cs = this.otherForward.dot(this.frame.tangent);
    const cd = this.otherForward.dot(this.frame.right);
    let depth = Infinity, ns = 0, nd = 0;
    for (let i = 0; i < 4; i++) {
      const s = i === 0 ? ps : i === 1 ? -pd : i === 2 ? cs : -cd;
      const d = i === 0 ? pd : i === 1 ? ps : i === 2 ? cd : cs;
      const extent = 2.525*Math.abs(s*ps + d*pd) + .975*Math.abs(d*ps - s*pd)
                   + car.halfLength*Math.abs(s*cs + d*cd) + car.halfWidth*Math.abs(d*cs - s*cd);
      const projected = s*ds + d*dd;
      const overlap = extent - Math.abs(projected);
      if (overlap <= 0) return;
      if (overlap < depth) {
        depth = overlap;
        const dir = projected < 0 ? -1 : 1;
        ns = s*dir;
        nd = d*dir;
      }
    }

    const velocityS = t.speedMs*Math.cos(this.travel) - car.speedMs*cs;
    const velocityD = t.speedMs*Math.sin(this.travel) - car.speedMs*cd;
    const closing = Math.max(0, -velocityS*ns - velocityD*nd);
    const impact = clamp((closing + .06*Math.abs(velocityS))/44, .036, 1);
    const headOn = car.direction < 0 && t.gear > 0;
    const blocked = Math.abs(car.d) + car.halfWidth + 2.15 > this.frame.totalHalfWidth;
    const escape = blocked ? -Math.sign(car.d) : Math.abs(dd) > .09 ? Math.sign(dd) : -Math.sign(car.d);
    const lateral = Math.abs(nd) > .65;
    if (lateral && Math.abs(t.roadD+nd*depth) < this.frame.totalHalfWidth - 1.15) {
      t.roadD += nd*(depth+.015);
      if (t.speedMs*nd*this.travel < 0) this.travel *= -.35;
    } else {
      t.roadS = this.road.wrapS(t.roadS + (Math.abs(ns) < .25 ? 0 : ns*(depth+.014)));
      // Separate sideways as well as longitudinally on a closing impact.
      // This lets an oncoming car finish passing without towing the player.
      if (headOn || ds > 0 || depth > .18) {
        t.roadD += (escape || 1)*Math.min(.55, dt*(3.9+Math.abs(velocityS)*.55));
      }
      this.frame = this.road.sample(t.roadS, this.frame);
    }
    if (this.collisionCooldown > 0) return;
    t.collisionImpulse = Math.max(t.collisionImpulse, impact);
    if (lateral) {
      t.speedMs *= 1 - .07 - .19*impact;
      this.travel += nd*(t.isReversing ? -1 : 1)*(.018 + .081*impact);
    } else if (headOn) {
      t.speedMs *= .24;
      this.travel = (escape || 1) * .19;
    } else if (ds < 0 && car.direction === 1) {
      t.speedMs = Math.max(0, Math.min(t.speedMs, car.speedMs) - .18*closing);
      this.travel += (escape || 1) * .047;
    } else {
      t.speedMs *= .64;
    }
    t.slipAngle *= .45;
    this.springVelocity += .39*impact;
    this.pitchVelocity += (ds < 0 ? 1 : -1)*.52*impact;
    this.collisionCooldown = .21;
  }

  private exhaust(dt: number, gas: number) {
    const t = this.state;
    if (this.lastGas > .38 && gas < .22 && t.rpm > 4200 && t.gear > 0) {
      this.crackles = 2 + this.tuning.engineStage;
      this.popTime = 0;
    }
    this.lastGas = gas;
    if (gas > .36 || t.rpm < 2650) this.crackles = 0;
    if (this.crackles && (this.popTime -= dt) <= 0) {
      t.exhaustPop = true;
      this.crackles--;
      this.popTime = .082 + .022 * ((3*this.crackles+1) % 4);
    }
  }

  update(dt: number, input: ControlInput, trafficStates: ReadonlyArray<TrafficCarState>): PlayerTelemetry {
    const t = this.state;
    this.traffic = trafficStates;
    if (input.reset) return this.resetToRoad();
    t.justShifted = null;
    t.exhaustPop = false;
    t.collisionImpulse = 0;
    if (input.headlightsToggle) t.headlightsOn = !t.headlightsOn;
    if (input.shiftUp) this.changeGear(t.gear+1, true);
    else if (input.shiftDown) this.changeGear(t.gear-1, true);
    if (!(dt > 0) || !Number.isFinite(dt)) return t;
    // A fast oncoming pair advances less than 1.5 metres per collision step.
    const span = Math.min(dt, .25);
    const steps = Math.ceil(span * 100);
    const h = span/steps;
    for (let step = 0; step < steps; step++) {
      this.elapsed += h;
      this.collisionCooldown -= h;
      this.railCooldown -= h;
      const accel = this.drivetrain(h, input);
      const lateral = this.steerAndMove(h, input);
      this.exhaust(h, t.throttle);
      for (const car of trafficStates) this.contact(car, h);
      this.rails();
      this.suspension(h, accel, lateral);
    }
    this.pose();
    return t;
  }
}
