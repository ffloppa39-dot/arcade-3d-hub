import { Group, MathUtils, Matrix4, Quaternion, Vector3 } from 'three';
import type { Scene } from 'three';
import type {
  GraphicsQuality, IRoadSystem, LoadedVehicleRig, NearbyTrafficAudio, PlayerTelemetry,
  RoadSample, TrafficCarState, TrafficVehicleClass,
} from '../contracts';
import { instantiateTrafficRig } from '../graphics/VehicleLoader';
import { TrafficGlow } from './TrafficGlow';

const { clamp, smoothstep } = MathUtils;
const COUNTS = { low: 26, medium: 30, high: 34, ultra: 36 };
const FORWARD = 850;
const BEHIND = 260;
const COLORS = [
  '#e4e6e2', '#31373d', '#8a959e', '#16181a', '#455469', '#627381',
  '#d2ccc0', '#70202a', '#313838', '#aeb4bd', '#d9dce0', '#1c385c', '#43483b',
];
const CLASSES = ['sedan', 'suv', 'hatchback', 'coupe', 'van'] as const;
const SPECS: Record<TrafficVehicleClass, [number, number, number, number, number, number]> = {
  // Length, width, height, rolling radius, cruising range (km/h).
  sedan: [4.8, 1.86, 1.44, .34, 125, 149],
  suv: [4.85, 1.98, 1.72, .39, 105, 125],
  hatchback: [4.3, 1.8, 1.46, .32, 105, 124],
  coupe: [4.65, 1.88, 1.35, .34, 132, 155],
  van: [5.15, 1.96, 1.98, .36, 85, 100],
};
type Templates = Record<TrafficVehicleClass, Group>;
type Lane = 0 | 1;
type Gap = { ahead: number; aheadSpeed: number; behind: number; behindSpeed: number };
type Agent = {
  state: TrafficCarState;
  rig?: LoadedVehicleRig;
  sample: RoadSample;
  laneIdx: Lane;
  target: Lane;
  lanePosition: number;
  signal: number;
  progress: number;
  duration: number;
  cooldown: number;
  taper: number;
  preferred: number;
  acceleration: number;
  safeSpeed: number;
  yaw: number;
  wheelRadius: number;
  blinkOffset: number;
  audio: NearbyTrafficAudio;
};
const emptyGap = (): Gap => ({ ahead: Infinity, aheadSpeed: 0, behind: Infinity, behindSpeed: 0 });
const UP = new Vector3(0, 1, 0);

export class TrafficManager {
  private road: IRoadSystem;
  private templates?: Templates;
  private fleet: Agent[] = [];
  private states: TrafficCarState[] = [];
  private group = new Group();
  private readonly glow?: TrafficGlow;
  private frame = new Matrix4();
  private tangent = new Vector3();
  private left = new Vector3();
  private turn = new Quaternion();
  private relative = new Vector3();
  private audio: NearbyTrafficAudio[] = [];
  private openings = [emptyGap(), emptyGap()];
  private time = 0;
  private playerS = 0;
  private playerD = 1.875;
  private playerSpeed = 0;
  private seed = 0x63aee18;

  constructor(road: IRoadSystem, templates?: Templates, quality: GraphicsQuality = 'high') {
    this.road = road;
    this.templates = templates;
    this.group.name = 'AutobahnTraffic';
    if (templates) {
      this.glow = new TrafficGlow(COUNTS.ultra);
      this.group.add(this.glow);
    }
    this.setQuality(quality);
  }

  private random() {
    this.seed = (Math.imul(1664525, this.seed) + 1013904223) >>> 0;
    return this.seed/4294967296;
  }

  private delta(a: number, b: number) {
    const d = a-b, length = this.road.totalLength;
    return d > length/2 ? d-length : d < -length/2 ? d+length : d;
  }

  private distanceToTaper(s: number, direction: number) {
    let nearest = Infinity;
    for (const zone of this.road.zones) {
      // A widening is a closing right lane when approached in reverse.
      const edge = direction > 0
        ? zone.type === 'narrow_4_to_2' ? zone.sStart : null
        : zone.type === 'widen_2_to_4' ? zone.sEnd : null;
      if (edge === null) continue;
      nearest = Math.min(nearest, this.road.wrapS((edge-s)*direction));
    }
    return nearest;
  }

  private create(id: number): Agent {
    const direction = id % 2 === 0 ? 1 : -1;
    const kind = CLASSES[(id*3 + Math.floor(id/10)) % CLASSES.length];
    const [length, width, height, radius, minSpeed, maxSpeed] = SPECS[kind];
    const paint = COLORS[Math.floor(this.random()*COLORS.length)];
    const rig = this.templates ? instantiateTrafficRig(this.templates[kind], paint) : undefined;
    if (rig) this.group.add(rig.root);
    const preferred = MathUtils.lerp(minSpeed, maxSpeed, this.random()) / 3.6;
    const state: TrafficCarState = {
      id, vehicleClass: kind, direction, s: 0, d: 0, speedMs: preferred,
      position: new Vector3(), quaternion: new Quaternion(), halfLength: length/2,
      halfWidth: width/2, height, braking: false, blinker: 'none', wheelSpin: 0,
    };
    return {
      state, rig, preferred, wheelRadius: radius, sample: this.road.sample(0),
      laneIdx: 0, target: 0, lanePosition: 0, signal: 0, progress: 0, duration: 0,
      cooldown: 0, taper: Infinity, acceleration: 0, safeSpeed: Infinity, yaw: 0, blinkOffset: this.random(),
      audio: { relativePos: new Vector3(), relativeSpeedMs: 0, distance: 0, speedMs: 0 },
    };
  }

  addToScene(scene: Scene) { scene.add(this.group); }

  setQuality(quality: GraphicsQuality) {
    const count = COUNTS[quality];
    while (this.fleet.length < count) this.fleet.push(this.create(this.fleet.length));
    this.states.length = Math.min(this.states.length, count);
    for (let id = 0; id < this.fleet.length; id++) {
      const car = this.fleet[id];
      if (car.rig) car.rig.root.visible = id < count;
      if (id >= count || id < this.states.length) continue;
      // Low discrepancy order spreads both directions over the entire window
      // even when a quality change adds only a single pair of cars.
      const rank = (Math.floor(id/2)*7 + 5) % 18;
      let offset = -BEHIND + (rank+.5)*(BEHIND+FORWARD)/18 + (this.random()-.5)*17;
      if (Math.abs(offset) < 44) offset = offset < 0 ? -47 : 46;
      this.place(car, offset, false);
      this.states.push(car.state);
      this.sync(car);
    }
  }

  private place(car: Agent, offset: number, recycle: boolean) {
    const c = car.state;
    if (recycle && c.direction === 1 && offset < 0 && this.playerSpeed < 23) {
      // Meter inflow on a slow approach. There is room for roughly seven
      // normal following intervals behind the player before the rear edge.
      let following = 0;
      for (const other of this.states) {
        if (other !== c && other.direction === 1 && this.delta(other.s, this.playerS) < 0) following++;
      }
      if (following >= 7) offset = 565;
    }
    const preference = car.preferred > 35 && this.random() > .34 ? 0 : 1;
    let best = -Infinity, chosen = 0, lane: Lane = 0, speed = car.preferred, clearance = 0;
    // Search only the far edge when recycling. Avoid spawning in a vehicle's
    // braking zone, on a taper, or mid-way through a required merge.
    for (let j = 0; j < (recycle ? offset > 0 ? 44 : 24 : 9); j++) {
      const step = recycle ? j*7 : (j%2 ? -1 : 1)*Math.ceil(j/2)*8;
      const relative = clamp(offset-Math.sign(offset)*step, -BEHIND+4, FORWARD-4);
      if (Math.abs(relative) < (recycle ? 88 : 37)) continue;
      const s = this.road.wrapS(this.playerS+relative);
      const sample = this.road.sample(s, car.sample);
      const both = sample.lanesForward === 2 && this.distanceToTaper(s, c.direction) > 307;
      for (let l: Lane = 0; l <= (both ? 1 : 0); l++) {
        let gap = 96, frontSpeed = car.preferred, front = Infinity, rearSpeed = 0, rear = Infinity;
        for (const other of this.states) {
          if (other === c || other.direction !== c.direction) continue;
          const a = this.fleet[other.id];
          if (a.laneIdx !== l && !(a.progress > 0 && a.target === l)) continue;
          const diff = c.direction * this.delta(other.s, s);
          gap = Math.min(gap, Math.abs(diff));
          if (diff > 0 && diff < front) { frontSpeed = other.speedMs; front = diff; }
          if (diff < 0 && -diff < rear) { rearSpeed = other.speedMs; rear = -diff; }
        }
        const behindPlayer = relative < 0 && c.direction > 0 && Math.abs(this.playerD-(l ? 5.625 : 1.875)) < 2.02;
        if (behindPlayer && -relative < front) {
          front = -relative;
          frontSpeed = Math.max(0, this.playerSpeed);
        }
        const minSpeed = rearSpeed - Math.max(0, rear-12)*.13;
        const maxSpeed = frontSpeed + Math.max(0, front-15)*.11;
        const score = Math.min(gap, 63) + (l === preference ? 12 : 0) - j*(recycle ? .79 : 2.8)
          - Math.max(0, minSpeed - car.preferred) - Math.max(0, car.preferred - maxSpeed)
          - (gap < 15 ? 100 * (15-gap) : 0)
          - (behindPlayer && both && this.playerSpeed < 10 ? 84 : 0);
        if (score <= best) continue;
        best = score;
        clearance = gap;
        chosen = s;
        lane = l as Lane;
        speed = Math.min(maxSpeed, Math.max(car.preferred, minSpeed));
      }
    }
    // A slow player on a single-lane stretch can fill the entire rear
    // window. Replenish the distant open road instead of squeezing a new
    // bumper into that queue. Positive offsets never recurse.
    if (recycle && offset < 0 && clearance < 30) {
      this.place(car, 595, true);
      return;
    }
    c.s = chosen;
    c.speedMs = speed;
    c.braking = false;
    c.blinker = 'none';
    car.laneIdx = car.target = car.lanePosition = lane;
    car.sample = this.road.sample(c.s, car.sample);
    car.signal = car.progress = car.yaw = car.acceleration = 0;
    car.safeSpeed = Infinity;
    car.cooldown = 1 + this.random()*2.5;
    car.taper = this.distanceToTaper(c.s, c.direction);
    c.d = this.center(car);
  }

  private center(car: Agent) {
    // Match the continuous inner lane centre, including the 27.5 cm crossfall
    // shift from the motorway to the two-lane section.
    const outer = car.sample.lanesForward - 1;
    return car.state.direction * (2.15 - .275*outer + car.lanePosition*(2.15+1.6*outer));
  }

  private record(g: Gap, distance: number, length: number, speed: number) {
    if (distance >= 0) {
      if (distance-length < g.ahead) {
        g.ahead = distance-length;
        g.aheadSpeed = speed;
      }
    } else if (-distance-length < g.behind) {
      g.behind = -distance-length;
      g.behindSpeed = speed;
    }
  }

  private scan(car: Agent) {
    const c = car.state;
    for (const g of this.openings) {
      g.ahead = g.behind = Infinity;
      g.aheadSpeed = g.behindSpeed = 0;
    }
    for (let i = c.direction > 0 ? 0 : 1; i < this.states.length; i += 2) {
      const other = this.states[i];
      if (other === c) continue;
      const delta = c.direction*this.delta(other.s, c.s);
      if (Math.abs(delta) > 198) continue;
      const a = this.fleet[i];
      const length = c.halfLength+other.halfLength;
      if (a.progress < .59) this.record(this.openings[a.laneIdx], delta, length, other.speedMs);
      if (a.progress > 0) this.record(this.openings[a.target], delta, length, other.speedMs);
      // Inner-lane drivers open a slot behind a signalling merger before it
      // starts moving laterally. No mutual yielding when two cars are level.
      else if (a.target === 0 && a.laneIdx === 1 && a.taper < 280 && delta > 0 && delta < 78) {
        this.record(this.openings[0], delta, length, other.speedMs);
      }
    }
    if (c.direction > 0 && this.playerD > -.2) {
      const ds = this.delta(this.playerS, c.s);
      for (let lane = 0; lane < 2; lane++) {
        if (Math.abs(this.playerD - (lane ? 5.625 : 1.875)) < 2.02) {
          this.record(this.openings[lane], ds, c.halfLength+2.525, Math.max(0, this.playerSpeed));
        }
      }
    }
  }

  private idm(speed: number, cruise: number, g: Gap, time = 1.02) {
    const a = 2.05, b = 3.25;
    const dynamic = Math.max(0, speed*time + speed*(speed-g.aheadSpeed)/(2*Math.sqrt(a*b)));
    const desired = 2.3 + dynamic;
    return a * (1 - (speed/cruise)**4 - (desired/Math.max(.25, g.ahead))**2);
  }

  private plan(car: Agent, dt: number) {
    const c = car.state;
    this.scan(car);
    const current = this.openings[car.laneIdx];
    const taper = car.taper;
    const mandatory = car.laneIdx === 1 && taper <= 280;
    const dual = car.sample.lanesForward === 2;
    const clearRight = dual && taper > 445;
    const ahead = this.delta(this.playerS, c.s);
    const parked = c.direction > 0 && this.playerSpeed < 10 && ahead > -8 && ahead < 265 && dual;
    const avoidLane = this.playerD < 3.75 ? 0 : 1;
    car.cooldown = Math.max(0, car.cooldown-dt);
    if (car.progress === 0) {
      if (mandatory) car.target = 0;
      else if (parked && (avoidLane === 1 || clearRight)) car.target = avoidLane === 1 ? 0 : 1;
      else if (car.target === 1 && car.laneIdx === 0 && !clearRight) car.target = 0;
      const obstacle = current.aheadSpeed < 9 && current.ahead < 186;
      if (!mandatory && !parked && (car.cooldown === 0 || obstacle) && car.target === car.laneIdx && dual) {
        if (car.laneIdx === 1 && (current.ahead < 94 || obstacle) && current.aheadSpeed < car.preferred-1.2
            && this.openings[0].ahead > Math.min(75, current.ahead+9)) {
          car.target = 0;
        } else if (car.laneIdx === 0 && clearRight) {
          const right = this.openings[1];
          const clear = right.ahead > 110 || (right.ahead > 49 && right.aheadSpeed >= car.preferred-1.4);
          if (clear || (obstacle && right.ahead > 36)) car.target = 1;
        }
      }
      if (car.target !== car.laneIdx) {
        car.signal += dt;
        c.blinker = car.target === 0 ? 'left' : 'right';
        const dest = this.openings[car.target];
        const urgency = mandatory ? 1-smoothstep(taper, 88, 251) : 0;
        const front = Math.max(6, (.74 - .51*urgency)*c.speedMs + Math.max(0, c.speedMs-dest.aheadSpeed)*1.47);
        const rear = Math.max(6, (.68 - .44*urgency)*dest.behindSpeed + Math.max(0, dest.behindSpeed-c.speedMs)*1.58);
        if (car.signal > (mandatory ? .45 : .77) && dest.ahead > front && dest.behind > rear) {
          car.duration = mandatory
            ? clamp((taper-30)/Math.max(15, c.speedMs+2), 1.15, 2.65)
            : 2.7 + this.random()*.55;
          car.progress = .0001;
        } else if (!mandatory && car.signal > 4.1) {
          car.target = car.laneIdx;
          car.cooldown = 2.1;
        }
      }
      if (car.target === car.laneIdx) {
        c.blinker = 'none';
        car.signal = 0;
      }
    }

    let accel = car.progress < .59 ? this.idm(c.speedMs, car.preferred, current) : 2.05;
    if (car.progress > 0 || mandatory) {
      const gap = this.openings[car.target];
      // Match the car at the front of the selected slot while the car at
      // the back yields. Shorten the gap during zippering, then restore it.
      accel = Math.min(accel, this.idm(c.speedMs, car.preferred, gap, mandatory ? .57 : .86));
    }
    if (mandatory && !car.progress) {
      // Reserve a safe stopping distance to the *start* of the taper. Gap
      // acceptance is independent of this speed limit, so a slot can open.
      const safeSpeed = Math.sqrt(2*4.2*Math.max(0, taper-26));
      if (safeSpeed < c.speedMs) accel = Math.min(accel, (safeSpeed-c.speedMs)*2.7);
    }
    const emergency = current.ahead < 9 || (mandatory && taper < 97);
    accel = clamp(accel, emergency ? -9.6 : -5.1, 2.05);
    const jerk = dt*(emergency ? 38 : 9);
    car.acceleration += clamp(accel-car.acceleration, -jerk, jerk);
    // Last-resort spacing for a sudden cut-in. With a normal headway IDM
    // acts long before this bound. Only physical, occupied lanes count here.
    car.safeSpeed = Infinity;
    for (let i = c.direction > 0 ? 0 : 1; i < this.states.length; i += 2) {
      const other = this.states[i];
      if (other === c || Math.abs(other.d-c.d) > 2.22) continue;
      const ds = this.delta(other.s, c.s)*c.direction;
      if (ds <= 0 || ds > 90) continue;
      const reserve = ds - c.halfLength - other.halfLength - 1.35;
      car.safeSpeed = Math.min(car.safeSpeed, other.speedMs + Math.max(0, reserve)*1.5);
    }
    if (c.direction > 0 && Math.abs(c.d-this.playerD) < 2.12) {
      const dist = this.delta(this.playerS, c.s);
      if (dist > 0) car.safeSpeed = Math.min(car.safeSpeed, Math.max(0, this.playerSpeed) + Math.max(0, dist-6.6)*1.5);
    }
    c.braking = car.acceleration < (c.braking ? -.36 : -.85) || car.safeSpeed < c.speedMs-.02;
  }

  private move(car: Agent, dt: number) {
    const c = car.state;
    c.speedMs = Math.min(car.safeSpeed, Math.max(0, c.speedMs+dt*car.acceleration));
    const distance = c.speedMs*dt;
    c.s = this.road.wrapS(c.s + c.direction*distance/(1-car.sample.curvature*c.d));
    c.wheelSpin += distance/car.wheelRadius;
    car.sample = this.road.sample(c.s, car.sample);
    car.taper = this.distanceToTaper(c.s, c.direction);
    if (car.progress > 0) {
      car.progress = Math.min(1, car.progress+dt/car.duration);
      if (car.laneIdx === 1 && car.taper < 115) {
        car.progress = Math.max(car.progress, 1-clamp((car.taper-19)/96, 0, 1));
      }
      car.lanePosition = MathUtils.lerp(car.laneIdx, car.target, smoothstep(car.progress, 0, 1));
      if (car.progress >= 1) {
        car.laneIdx = car.target;
        car.progress = car.signal = 0;
        car.cooldown = 3.5+this.random()*3.5;
        c.blinker = 'none';
      }
    }
    const oldD = c.d;
    c.d = this.center(car);
    const steering = Math.atan2((c.d-oldD)*c.direction, Math.max(.01, distance));
    car.yaw = MathUtils.damp(car.yaw, clamp(steering, -.177, .177), 13, dt);
    const relative = this.delta(c.s, this.playerS);
    if (relative > FORWARD || relative < -BEHIND) {
      const congested = c.direction > 0 && this.playerSpeed < car.preferred && this.playerSpeed > 0;
      this.place(car, relative > FORWARD ? -BEHIND+5 : congested ? 595 : FORWARD-5, true);
    }
  }

  private sync(car: Agent) {
    const c = car.state, f = car.sample;
    c.position.copy(f.position).addScaledVector(f.right, c.d);
    this.left.copy(f.right).multiplyScalar(-c.direction);
    this.tangent.copy(f.tangent).multiplyScalar(c.direction);
    this.frame.makeBasis(this.left, f.up, this.tangent);
    c.quaternion.setFromRotationMatrix(this.frame).multiply(this.turn.setFromAxisAngle(UP, -car.yaw));
    const rig = car.rig;
    if (!rig) return;
    rig.root.position.copy(c.position);
    rig.root.quaternion.copy(c.quaternion);
    for (const spin of rig.wheelSpins) spin.rotation.x = c.wheelSpin;
    const blink = (this.time*1.6 + car.blinkOffset)%1 < .51;
    const night = this.glow?.visible;
    for (const lamp of rig.headlightMaterials) lamp.emissiveIntensity = night ? 18 : 3.1;
    for (const lamp of rig.taillightMaterials) lamp.emissiveIntensity = night ? 7.1 : 1.72;
    for (const lamp of rig.brakeMaterials) lamp.emissiveIntensity = c.braking ? (night ? 14 : 7.85) : .045;
    for (const lamp of rig.blinkerLeftMaterials) lamp.emissiveIntensity = c.blinker === 'left' && blink ? 6.8 : .01;
    for (const lamp of rig.blinkerRightMaterials) lamp.emissiveIntensity = c.blinker === 'right' && blink ? 6.8 : .01;
  }

  update(dt: number, player: PlayerTelemetry | number, playerD = 1.875, speedMs = 0) {
    if (this.glow) this.glow.visible = this.group.parent?.userData.timeOfDay === 'night';
    this.playerS = this.road.wrapS(typeof player === 'number' ? player : player.roadS);
    this.playerD = typeof player === 'number' ? playerD : player.roadD;
    this.playerSpeed = typeof player === 'number' ? speedMs : player.speedMs;
    const span = clamp(dt, 0, .25);
    this.time += span;
    const steps = Math.max(1, Math.ceil(span*30));
    for (let step = 0; step < steps; step++) {
      for (let i = 0; i < this.states.length; i++) this.plan(this.fleet[i], span/steps);
      for (let i = 0; i < this.states.length; i++) this.move(this.fleet[i], span/steps);
    }
    for (let i = 0; i < this.states.length; i++) this.sync(this.fleet[i]);
    if (this.glow?.visible) this.glow.update(this.states, player);
  }

  getStates(): ReadonlyArray<TrafficCarState> { return this.states; }

  getNearbyForAudio(playerPos: Vector3, playerVel: Vector3, maxCount = 3): NearbyTrafficAudio[] {
    const result = this.audio;
    result.length = 0;
    if (maxCount <= 0) return result;
    for (let i = 0; i < this.states.length; i++) {
      const car = this.fleet[i], c = car.state, sound = car.audio;
      sound.relativePos.subVectors(c.position, playerPos);
      const distance = sound.relativePos.length();
      if (result.length >= maxCount && distance >= result[result.length-1].distance) continue;
      sound.distance = distance;
      sound.speedMs = c.speedMs;
      this.relative.set(0, 0, c.speedMs).applyQuaternion(c.quaternion).sub(playerVel);
      // Positive when approaching. Projection makes Doppler continuous as a
      // vehicle crosses the player's perpendicular plane at closest approach.
      sound.relativeSpeedMs = -this.relative.dot(sound.relativePos)/Math.max(.1, distance);
      let j = result.length;
      while (j > 0 && result[j-1].distance > distance) {
        result[j] = result[j-1];
        j--;
      }
      result[j] = sound;
      if (result.length > maxCount) result.pop();
    }
    return result;
  }

  dispose() {
    this.group.removeFromParent();
    this.glow?.dispose();
    for (const car of this.fleet) {
      const rig = car.rig;
      if (!rig) continue;
      // The template owns shared geometry and trim. Only instance-specific
      // paint, glass and light materials can be released here.
      const materials = new Set([
        ...rig.bodyMaterials, ...rig.rimMaterials, ...rig.caliperMaterials,
        ...rig.headlightMaterials, ...rig.taillightMaterials, ...rig.drlMaterials,
        ...rig.brakeMaterials, ...rig.reverseMaterials, ...rig.blinkerLeftMaterials, ...rig.blinkerRightMaterials,
      ]);
      for (const material of materials) material.dispose();
      rig.root.traverse(node => {
        if ('material' in node) {
          const m = node.material as { name?: string; dispose?: () => void };
          if (m.name?.startsWith('Mat_Glass')) m.dispose?.();
        }
      });
    }
    this.group.clear();
    this.fleet.length = this.states.length = this.audio.length = 0;
  }
}
