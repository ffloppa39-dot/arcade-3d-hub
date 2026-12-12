import * as THREE from 'three';
import type { GraphicsQuality, IRoadSystem, PlayerTelemetry } from '../contracts';

const SEGMENTS = 3072;
const BUDGET = { low: 32, medium: 64, high: 108, ultra: 160 };
const MAX = BUDGET.ultra;
const SIDES = [0, 1] as const;

function texture(smoke: boolean) {
  const n = 64, data = new Uint8Array(n*n*4);
  for (let j = 0; j < n; j++) {
    for (let i = 0; i < n; i++) {
      const x = (i+.5)/n*2-1, y = (j+.5)/n*2-1;
      let alpha: number;
      if (smoke) {
        const cloud = .83 + .11*Math.sin(12*x+3*y)*Math.sin(9*y-2*x)
                    + .065*Math.sin(17*y+14*x) + .025*Math.sin(31*x+20*y);
        const r = Math.hypot(x, y) / cloud;
        alpha = Math.max(0, 1-r*r)**2 * (.87+.13*Math.random());
      } else {
        const groove = Math.abs(Math.abs(x)-.48) < .048 || Math.abs(x) < .039;
        alpha = (1-THREE.MathUtils.smoothstep(Math.abs(x), .78, 1))
              * (groove ? .58 : .97) * (.78 + .22*Math.random());
      }
      const k = (j*n+i)*4;
      data[k] = data[k+1] = data[k+2] = 255;
      data[k+3] = Math.round(255*alpha);
    }
  }
  const map = new THREE.DataTexture(data, n, n);
  map.minFilter = map.magFilter = THREE.LinearFilter;
  map.needsUpdate = true;
  return map;
}

function dynamic(size: number, stride: number) {
  return new THREE.BufferAttribute(new Float32Array(size*stride), stride).setUsage(THREE.DynamicDrawUsage);
}

function ribbon() {
  const geometry = new THREE.BufferGeometry();
  const uv = new THREE.BufferAttribute(new Float32Array(SEGMENTS*8), 2);
  const index = new Uint16Array(SEGMENTS*6);
  for (let i = 0; i < SEGMENTS; i++) {
    const a = i*4;
    uv.set([0,0, 1,0, 0,1, 1,1], i*8);
    index.set([a,a+1,a+2, a+2,a+1,a+3], i*6);
  }
  geometry.setIndex(new THREE.BufferAttribute(index, 1));
  geometry.setAttribute('position', dynamic(SEGMENTS*4, 3));
  geometry.setAttribute('uv', uv);
  geometry.setAttribute('color', dynamic(SEGMENTS*4, 4));
  geometry.setDrawRange(0, 0);
  const mesh = new THREE.Mesh(geometry, new THREE.MeshBasicMaterial({
    map: texture(false), color: 0x141316, vertexColors: true,
    transparent: true, side: THREE.DoubleSide, depthWrite: false,
    polygonOffset: true, polygonOffsetFactor: -1, polygonOffsetUnits: -2,
  }));
  mesh.material.forceSinglePass = true;
  mesh.name = 'TireMarks';
  mesh.frustumCulled = false;
  mesh.renderOrder = 1;
  return mesh;
}

function particles() {
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', dynamic(MAX, 3));
  g.setAttribute('puff', dynamic(MAX, 3));
  g.setDrawRange(0, 0);
  const material = new THREE.ShaderMaterial({
    uniforms: { smoke: { value: texture(true) }, height: { value: 900 } },
    transparent: true, depthWrite: false,
    vertexShader: `
      uniform float height;
      attribute vec3 puff;
      varying vec2 vCloud;
      void main() {
        vec4 pos = modelViewMatrix * vec4(position, 1.0);
        gl_Position = projectionMatrix * pos;
        gl_PointSize = clamp(puff.x * height * .5 * projectionMatrix[1][1] /
                            max(.3, -pos.z), 1., 220.);
        vCloud = vec2(puff.y * smoothstep(.45, 1.5, -pos.z), puff.z);
      }`,
    fragmentShader: `
      uniform sampler2D smoke;
      varying vec2 vCloud;
      void main() {
        float c = cos(vCloud.y), s = sin(vCloud.y);
        vec2 uv = mat2(c,-s,s,c) * (gl_PointCoord - .5) + .5;
        float a = texture2D(smoke, uv).a * vCloud.x;
        gl_FragColor = vec4(.58, .59, .61, a);
        #include <tonemapping_fragment>
        #include <colorspace_fragment>
      }`,
  });
  const points = new THREE.Points(g, material);
  const size = new THREE.Vector2();
  points.onBeforeRender = renderer => {
    material.uniforms.height.value = renderer.getDrawingBufferSize(size).y;
  };
  points.name = 'TireSmoke';
  points.renderOrder = 2;
  points.frustumCulled = false;
  return points;
}

export class TireEffects {
  private marks = ribbon();
  private smoke = particles();
  private previous = SIDES.map(() => ({ center: new THREE.Vector3(), width: new THREE.Vector3(), valid: false }));
  private clouds = Array.from({ length: MAX }, () => ({
    pos: new THREE.Vector3(), velocity: new THREE.Vector3(), age: 0, lifetime: 0,
    strength: 0, spin: 0, angle: 0,
  }));
  private width = new THREE.Vector3();
  private patch = new THREE.Vector3();
  private cursor = 0;
  private count = 0;
  private budget = BUDGET.high;
  private next = 0;
  private accumulator = 0;

  constructor(q: GraphicsQuality = 'high') { this.setQuality(q); }

  addToScene(scene: THREE.Scene) { scene.add(this.marks, this.smoke); }

  setQuality(q: GraphicsQuality) {
    this.budget = BUDGET[q];
    this.next %= this.budget;
    for (let i = this.budget; i < MAX; i++) this.clouds[i].lifetime = 0;
    this.smoke.geometry.setDrawRange(0, Math.min(this.budget, this.smoke.geometry.drawRange.count));
  }

  private segment(side: number, strength: number) {
    const prev = this.previous[side];
    const lengthSq = prev.center.distanceToSquared(this.patch);
    if (prev.valid && lengthSq < .17**2) return;
    if (prev.valid && lengthSq < 8**2) {
      const g = this.marks.geometry;
      const p = g.getAttribute('position') as THREE.BufferAttribute;
      const c = g.getAttribute('color') as THREE.BufferAttribute;
      const base = this.cursor*4;
      for (let j = 0; j < 4; j++) {
        const v = j < 2 ? prev.center : this.patch;
        const w = j < 2 ? prev.width : this.width;
        const sign = j % 2 ? 1 : -1;
        p.setXYZ(base+j, v.x + sign*w.x, v.y + sign*w.y, v.z + sign*w.z);
        c.setXYZW(base+j, 1, 1, 1, .24 + .5*strength);
      }
      p.addUpdateRange(base*3, 12);
      c.addUpdateRange(base*4, 16);
      p.needsUpdate = c.needsUpdate = true;
      this.cursor = (this.cursor + 1) % SEGMENTS;
      this.count = Math.min(SEGMENTS, this.count+1);
      g.setDrawRange(0, this.count*6);
    }
    prev.valid = true;
    prev.center.copy(this.patch);
    prev.width.copy(this.width);
  }

  private emit(t: PlayerTelemetry, strength: number, up: THREE.Vector3, side: number) {
    const p = this.clouds[this.next];
    this.next = (this.next+1) % this.budget;
    p.lifetime = .77 + Math.random()*.63;
    p.age = 0;
    p.strength = strength;
    p.angle = Math.random()*Math.PI*2;
    p.spin = (Math.random()-.5)*2.8;
    p.pos.copy(this.patch).addScaledVector(up, .12).addScaledVector(t.worldVelocity, -Math.random()*.014);
    p.velocity.copy(t.worldVelocity).multiplyScalar(.095 + .045*Math.random())
      .addScaledVector(this.width, (side ? -1 : 1)*(2.2+Math.random()*3.2))
      .addScaledVector(up, .53+Math.random()*.66);
  }

  update(dt: number, t: PlayerTelemetry, road: IRoadSystem) {
    dt = Math.min(.15, Math.max(0, dt));
    const brake = THREE.MathUtils.smoothstep(t.brake, .77, 1) * THREE.MathUtils.smoothstep(t.speedKmh, 9, 44);
    const strength = Math.max(t.driftIntensity, brake*.74);
    const active = !t.isAirborne && t.speedKmh > 4 && (t.driftIntensity > .2 || brake > .14);
    if (active) {
      this.accumulator += dt * Math.min(48, this.budget*.34) * (.48+.52*strength);
      const emit = Math.floor(this.accumulator);
      this.accumulator -= emit;
      for (const side of SIDES) {
        const wheel = side ? t.rightRearWheelWorld : t.leftRearWheelWorld;
        const { sample, d } = road.projectWorldPoint(wheel, t.roadS);
        this.patch.copy(sample.position).addScaledVector(sample.right, d).addScaledVector(sample.up, .025);
        this.width.set(1, 0, 0).applyQuaternion(t.worldQuaternion).projectOnPlane(sample.up).setLength(.151);
        this.segment(side, strength);
        for (let i = 0; i < emit; i++) this.emit(t, strength, sample.up, side);
      }
    } else {
      for (const p of this.previous) p.valid = false;
      this.accumulator = 0;
    }
    const g = this.smoke.geometry;
    const pos = g.getAttribute('position') as THREE.BufferAttribute;
    const puff = g.getAttribute('puff') as THREE.BufferAttribute;
    let visible = 0;
    for (let i = 0; i < this.budget; i++) {
      const p = this.clouds[i];
      if (p.age >= p.lifetime) continue;
      p.age += dt;
      const age = Math.min(1, p.age/p.lifetime);
      p.pos.addScaledVector(p.velocity, dt);
      p.velocity.multiplyScalar(Math.exp(-1.65*dt));
      p.velocity.y += .69*dt;
      p.angle += p.spin*dt;
      pos.setXYZ(visible, p.pos.x, p.pos.y, p.pos.z);
      puff.setXYZ(visible++, .68+age*2.7, p.strength*.51*(1-age)**1.55, p.angle);
    }
    g.setDrawRange(0, visible);
    this.smoke.visible = visible > 0;
    if (visible) pos.needsUpdate = puff.needsUpdate = true;
  }

  dispose() {
    this.marks.removeFromParent();
    this.smoke.removeFromParent();
    this.marks.geometry.dispose();
    this.marks.material.map?.dispose();
    this.marks.material.dispose();
    this.smoke.geometry.dispose();
    this.smoke.material.uniforms.smoke.value.dispose();
    this.smoke.material.dispose();
  }
}
