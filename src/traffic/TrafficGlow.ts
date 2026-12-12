import {
  AdditiveBlending, BufferGeometry, DoubleSide, DynamicDrawUsage, Float32BufferAttribute,
  InstancedBufferAttribute, InstancedMesh, Matrix4, ShaderMaterial, Vector3,
} from 'three';
import type { PlayerTelemetry, TrafficCarState } from '../contracts';

// One draw for the whole fleet. The four lamp halos face the camera, the two
// patches of spill light follow the car's road plane. Depth testing keeps the
// light behind intervening traffic, crests and the driver’s A-pillars.
function lampGeometry() {
  const vertices: number[] = [], uvs: number[] = [], indices: number[] = [];
  for (const end of [-1, 1]) {
    for (const side of [-1, 0, 1]) {
      const start = vertices.length / 3;
      for (let i = 0; i < 4; ++i) {
        vertices.push(side, 0, end);
        uvs.push(i % 2, Math.floor(i / 2));
      }
      indices.push(start, start + 1, start + 2, start + 2, start + 1, start + 3);
    }
  }
  const geo = new BufferGeometry();
  geo.setAttribute('position', new Float32BufferAttribute(vertices, 3));
  geo.setAttribute('uv', new Float32BufferAttribute(uvs, 2));
  geo.setIndex(indices);
  return geo;
}

function lampMaterial() {
  const mat = new ShaderMaterial({
    name: 'Night traffic · optical glow and road spill',
    transparent: true, depthWrite: false, blending: AdditiveBlending, side: DoubleSide,
    vertexShader: /* glsl */`
      attribute vec2 lampState; // braking, player
      varying vec2 vLocal;
      varying float vHalo, vFront, vPower;
      void main() {
        mat4 car = modelViewMatrix * instanceMatrix;
        vHalo = abs(position.x);
        vFront = max(0., position.z);
        // The Mercedes has its own projectors and full-size emissive lenses.
        if (lampState.y > .5 && (vFront > .5 || vHalo > .5)) {
          gl_Position = vec4(2., 2., 2., 1.);
          return;
        }
        float dist = length(car[3].xyz);
        vPower = (1. - smoothstep(55., 320., dist)) * (1. + (1. - vFront) * lampState.x);
        vec4 p = car * vec4(.65 * position.x, mix(.53, .42, vFront) * vHalo, position.z, 1.);
        if (vHalo > .5) {
          float facing = dot(normalize(car[2].xyz) * position.z, normalize(-p.xyz));
          vPower *= smoothstep(.42, .91, facing);
          vLocal = uv * 2. - 1.;
          p.xy += vLocal * (.45 + .013 * dist);
        } else {
          vLocal = vec2((uv.x * 2. - 1.) * 2.85, uv.y);
          p.xyz += normalize(car[0].xyz) * vLocal.x + normalize(car[1].xyz) * .027;
          p.xyz += normalize(car[2].xyz) * position.z * uv.y * mix(3.15, 9., vFront);
        }
        gl_Position = projectionMatrix * p;
      }
    `,
    fragmentShader: /* glsl */`
      varying vec2 vLocal;
      varying float vHalo, vFront, vPower;
      void main() {
        vec3 tint = mix(vec3(1., .009, .012), vec3(.62, .79, 1.), vFront);
        float light;
        if (vHalo > .5) {
          float r2 = dot(vLocal, vLocal);
          float streak = exp(-7. * r2 - 275. * vLocal.y * vLocal.y);
          light = .066 * exp(-5. * r2) + .29 * exp(-95. * r2) + .105 * streak;
        } else {
          float t = vLocal.y;
          float dx = (abs(vLocal.x) - .68) / (.31 + t * mix(.55, 1.04, vFront));
          light = mix(.054, .09, vFront) * exp(-dx * dx) * smoothstep(0., .17, t) * (1. - t) * (1. - t);
        }
        gl_FragColor = vec4(tint * light * vPower, 1.);
        #include <tonemapping_fragment>
        #include <colorspace_fragment>
      }
    `,
  });
  mat.forceSinglePass = true;
  return mat;
}

export class TrafficGlow extends InstancedMesh<BufferGeometry, ShaderMaterial> {
  private readonly transform = new Matrix4();
  private readonly size = new Vector3();
  private readonly lamps: InstancedBufferAttribute;

  constructor(capacity: number) {
    super(lampGeometry(), lampMaterial(), capacity + 1);
    this.lamps = new InstancedBufferAttribute(new Float32Array((capacity + 1) * 2), 2);
    this.geometry.setAttribute('lampState', this.lamps.setUsage(DynamicDrawUsage));
    this.instanceMatrix.setUsage(DynamicDrawUsage);
    this.frustumCulled = this.visible = false;
  }

  update(cars: readonly TrafficCarState[], player: PlayerTelemetry | number) {
    this.count = 0;
    for (const car of cars) {
      this.size.set(car.halfWidth, car.height, car.halfLength);
      this.setMatrixAt(this.count, this.transform.compose(car.position, car.quaternion, this.size));
      this.lamps.setXY(this.count++, car.braking ? 1 : 0, 0);
    }
    if (typeof player !== 'number') {
      this.size.set(.975, 1.44, 2.525);
      this.setMatrixAt(this.count, this.transform.compose(player.worldPosition, player.worldQuaternion, this.size));
      this.lamps.setXY(this.count++, player.isBraking ? 1 : 0, 1);
    }
    this.instanceMatrix.needsUpdate = this.lamps.needsUpdate = true;
  }

  override dispose() {
    this.geometry.dispose();
    this.material.dispose();
    return super.dispose();
  }
}
