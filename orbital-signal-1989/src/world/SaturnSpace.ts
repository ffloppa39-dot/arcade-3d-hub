import {
  AdditiveBlending, BackSide, BufferAttribute, BufferGeometry, CanvasTexture, Color, DataTexture,
  DoubleSide, Group, LinearFilter, LinearMipmapLinearFilter, Mesh, PerspectiveCamera,
  Points, RedFormat, RepeatWrapping, RingGeometry, Scene, ShaderMaterial, SphereGeometry,
  SRGBColorSpace, Vector3, WebGLRenderer, MathUtils,
} from 'three';
import { randomSequence } from '../physics/ZeroGPhysics';

export const SUN = new Vector3(.86, .475, .21).normalize();
const DISTANCE = 9800;
const RADIUS = 2530;
const RING_AXIS = new Vector3(-.25, .818, .52).normalize();
const { clamp } = MathUtils;
const TAU = Math.PI * 2;

function canvasTexture(width: number, height: number) {
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d', { alpha: true })!;
  const image = ctx.createImageData(width, height);
  const texture = new CanvasTexture(canvas);
  texture.colorSpace = SRGBColorSpace;
  return { ctx, image, texture };
}

/** A periodic, multi-octave field. The same small tile drives atmospheric shear and sky dust. */
function noiseTile() {
  const n = 512;
  const random = randomSequence(121989);
  const data = new Float32Array(n * n);
  for (let cell = 4; cell <= 256; cell *= 2) {
    const field = Float32Array.from({ length: cell * cell }, () => random() - .5);
    const amplitude = .62 * Math.pow(4 / cell, .7);
    for (let y = 0; y < n; y++) {
      const py = y * cell / n, iy = Math.floor(py), j = ((iy + 1) % cell) * cell;
      const b = py - iy, fy = b * b * (3 - 2 * b);
      for (let x = 0; x < n; x++) {
        const px = x * cell / n, ix = Math.floor(px), i = (ix + 1) % cell;
        const a = px - ix, fx = a * a * (3 - 2 * a);
        data[y * n + x] += amplitude * ((1 - fy) * (field[iy * cell + ix] * (1 - fx) + field[iy * cell + i] * fx)
          + fy * (field[j + ix] * (1 - fx) + field[j + i] * fx));
      }
    }
  }
  const pixels = Uint8Array.from(data, v => clamp(127 + v * 224, 0, 255));
  const texture = new DataTexture(pixels, n, n, RedFormat);
  texture.wrapS = texture.wrapT = RepeatWrapping;
  texture.generateMipmaps = true;
  texture.minFilter = LinearMipmapLinearFilter;
  texture.magFilter = LinearFilter;
  texture.needsUpdate = true;
  return { pixels, texture };
}

function atmosphereTexture(noise: Uint8Array) {
  const width = 3072, height = 1536;
  const { ctx, image, texture } = canvasTexture(width, height);
  const line = new Float32Array(height * 3);
  const random = randomSequence(98741);
  const palette = [
    [0, 82, 104, 112], [.16, 154, 145, 132], [.23, 197, 166, 131],
    [.31, 189, 142, 102], [.375, 229, 190, 141], [.413, 199, 145, 102],
    [.441, 216, 171, 122], [.48, 245, 220, 176], [.508, 254, 230, 187],
    [.56, 233, 192, 138], [.61, 190, 141, 100], [.632, 218, 176, 130],
    [.69, 173, 137, 111], [.76, 193, 169, 144], [.83, 137, 150, 154], [1, 74, 99, 108],
  ];
  let k = 0;
  for (let y = 0; y < height; y++) {
    const t = y / height;
    if (t >= palette[k + 1][0]) k++;
    const u = (t - palette[k][0]) / (palette[k + 1][0] - palette[k][0]);
    const slope = u * u * (3 - 2 * u);
    const haze = 5.6 * Math.sin(247 * t + 1.7 * Math.sin(81 * t)) + 3.5 * Math.sin(549 * t) +
      2.1 * Math.sin(1398 * t) + (random() - .5) * 5 + 1.8 * Math.cos(2400 * t);
    for (let c = 0; c < 3; c++) {
      line[y * 3 + c] = MathUtils.lerp(palette[k][c + 1], palette[k + 1][c + 1], slope) + haze;
    }
  }
  for (let y = 0; y < height; y++) {
    const t = y / height;
    const shear = Math.round(9 * Math.sin(y * .043) + 5 * Math.sin(y * .021));
    for (let x = 0; x < width; x++) {
      const grain = noise[(y * 3 & 511) * 512 + (Math.floor(x / 3) + shear & 511)] - 127;
      const gust = noise[(y & 511) * 512 + (Math.floor(x / 6) & 511)] - 127;
      const stripe = clamp(y + Math.round((grain * .018 + gust * .041) * Math.sin(Math.PI * t)), 0, height - 1);
      const index = (y * width + x) * 4;
      const cloud = grain * .048 + gust * .082;
      for (let c = 0; c < 3; c++) image.data[index + c] = line[stripe * 3 + c] + cloud;
      image.data[index + 3] = 255;
    }
  }
  ctx.putImageData(image, 0, 0);
  texture.wrapS = RepeatWrapping;
  return texture;
}

function ringTexture() {
  const width = 4096;
  const { ctx, image, texture } = canvasTexture(width, 2);
  const random = randomSequence(799);
  for (let x = 0; x < width; x++) {
    const u = x / width;
    const r = 1.12 + 1.25 * u;
    const fine = .062 * Math.sin(2170 * u + 5 * Math.sin(47 * u)) +
      .045 * Math.sin(3800 * u) + .21 * (random() - .5);
    let density = r < 1.24 ? .06 : r < 1.52 ? .21 : r < 1.945 ? .89 :
      r < 2.025 ? .072 : r < 2.27 ? .67 : r < 2.32 ? .033 : .13;
    density *= .98 + .093 * Math.sin(u * 140) + .11 * Math.cos(u * 374) + fine;
    if (Math.abs(r - 2.218) < .007 || Math.abs(r - 2.248) < .003 ||
        Math.abs(r - 1.455) < .006 || Math.abs(r - 1.62) < .005) density *= .067;
    const value = (r < 1.52 ? 166 : r < 1.94 ? 229 : 196) + 50 * fine +
      Math.sin(u * 87) * 11 + Math.cos(u * 117) * 10;
    const icy = r > 1.94;
    for (let row = 0; row < 2; row++) {
      const p = (row * width + x) * 4;
      image.data[p] = value;
      image.data[p + 1] = value * (icy ? .978 : .922);
      image.data[p + 2] = value * (icy ? .94 : .799);
      image.data[p + 3] = 255 * clamp(density, 0, .965) * clamp((1 - u) * 70, 0, 1);
    }
  }
  ctx.putImageData(image, 0, 0);
  texture.anisotropy = 4;
  return texture;
}

const vertex = /* glsl */`
  varying vec3 p, n;
  varying vec2 tex;
  void main(){
    p = (modelMatrix * vec4(position, 1.)).xyz;
    n = normalize(mat3(modelMatrix) * normal);
    tex = uv;
    gl_Position = projectionMatrix * viewMatrix * vec4(p, 1.);
  }
`;
const shared = /* glsl */`
  varying vec3 p, n;
  varying vec2 tex;
  uniform vec3 centre, sun, pole;
  uniform float radius;
  uniform sampler2D bands, rings;
  vec4 ringAt(float r) {
    return texture2D(rings,vec2((r-1.12)/1.25,.5)) * step(1.12,r) * step(r,2.37);
  }
`;

const planetShader = shared + /* glsl */`
  void main() {
    vec3 normalDir = normalize(n);
    vec3 eye = normalize(-p);
    vec3 local = (p - centre) / radius;
    float mu = dot(sun, normalDir);
    float incidence = pow(max(0., mu*.94+.095),.57);
    float intersection = -dot(local, pole) / dot(sun, pole);
    float shadowRadius = length(local + sun*intersection);
    float occulted = ringAt(shadowRadius).a * step(0.,intersection);
    float rim = pow(1.-max(0.,dot(eye,normalDir)),3.7);
    vec3 tint = texture2D(bands, tex).rgb;
    vec3 dusk = vec3(.004, .0065, .013) + .013*tint*vec3(.46,.63,1.);
    vec3 atmosphere = vec3(1.,.83,.61) * rim * (.013+.51*smoothstep(-.18,.82,mu));
    vec3 light = tint * (.018 + incidence * 1.46) * (1.-.79*occulted);
    gl_FragColor=vec4(light + dusk + atmosphere, 1.);
  }
`;
const ringShader = shared + /* glsl */`
  void main() {
    vec3 local = (p - centre) / radius;
    float r = length(local);
    vec4 ice = ringAt(r);
    float crossing = dot(local,sun);
    float distanceToSunRay = length(local - sun * crossing);
    float shade = (1.-smoothstep(.948,1.028,distanceToSunRay))*step(crossing,0.);
    float backlight = pow(max(0.,dot(normalize(p),sun)),4.);
    vec3 color = ice.rgb * mix(vec3(.98,.94,.90),vec3(.039,.044,.066),shade);
    color += (1.-shade)*backlight*.27;
    gl_FragColor=vec4(color,ice.a);
  }
`;

const dustShader = /* glsl */`
  varying vec3 p;
  uniform sampler2D clouds;
  void main() {
    vec3 dir = normalize(p);
    vec2 q = vec2(dir.x*.84+dir.z*.38, dir.y*1.42+dir.z*.22-dir.x*.6);
    float cloud = texture2D(clouds,q*.48).r;
    float whorl = texture2D(clouds,q*1.27+cloud*.34).r;
    float grain = texture2D(clouds,q*4.7+whorl*.19).r;
    float equator = exp(-6.*abs(dir.y+dir.x*.14+dir.z*.08+cloud*.23-.17));
    float galactic = smoothstep(.46,.93,whorl*.65+cloud*.29+grain*.32);
    vec3 blue = mix(vec3(.013,.027,.052),vec3(.072,.035,.017),smoothstep(.54,.79,cloud));
    vec3 haze = blue * (galactic*galactic*equator+.043*whorl);
    gl_FragColor = vec4(vec3(.00048,.0013,.0034)+haze,1.);
  }
`;

function starLayer(count: number, size: number, seed: number) {
  const random = randomSequence(seed);
  const positions = new Float32Array(count * 3), colors = new Float32Array(count * 3);
  const sizes = new Float32Array(count);
  const shades = [0xabbfd2, 0xe3f3ff, 0xffe1bd, 0xb7daf8, 0x99c2ff, 0xfff7ed];
  for (let i = 0; i < count; ++i) {
    const cos = random() * 2 - 1, sin = Math.sqrt(1 - cos * cos), a = TAU * random();
    positions.set([sin * Math.cos(a) * 24500, cos * 24500, sin * Math.sin(a) * 24500], i * 3);
    new Color(shades[Math.floor(random() * shades.length)])
      .multiplyScalar(.32 + random() * .99).toArray(colors, i * 3);
    sizes[i] = size * (.58 + random() * .85);
  }
  const geometry = new BufferGeometry();
  geometry.setAttribute('position', new BufferAttribute(positions, 3));
  geometry.setAttribute('color', new BufferAttribute(colors, 3));
  geometry.setAttribute('diameter', new BufferAttribute(sizes, 1));
  const material = new ShaderMaterial({
    uniforms: { dpr: { value: 1 } },
    vertexShader: /* glsl */`
      attribute float diameter;
      attribute vec3 color;
      varying vec3 tint;
      varying float size;
      uniform float dpr;
      void main(){
        gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.);
        gl_PointSize=max(1.,diameter*dpr);
        tint=color*min(1.,diameter*.54);
        size=diameter;
      }
    `,
    fragmentShader: /* glsl */`
      varying vec3 tint;
      varying float size;
      void main() {
        vec2 q=gl_PointCoord-.5;
        float l = dot(q,q);
        float a = exp(-l*mix(14.,48.,smoothstep(1.,6.,size)));
        if(size>5.) a+=.10*exp(-l*9.)+.14*exp(-abs(q.x*q.y)*340.-l*13.);
        gl_FragColor=vec4(tint*a,1.);
      }
    `, blending: AdditiveBlending, transparent: true, depthWrite: false,
  });
  const points = new Points(geometry, material);
  points.renderOrder = -3;
  return points;
}

/** Separate infinite sky pass keeps Saturn stable and the near cockpit depth buffer precise. */
export class SaturnSpace {
  private scene = new Scene();
  private skyCamera = new PerspectiveCamera(56, 1, 10, 34000);
  private saturn = new Group();
  private stars = [starLayer(22000, 1.05, 1989), starLayer(3400, 2.28, 89), starLayer(420, 7.2, 451)];

  constructor() {
    const noise = noiseTile();
    const sky = new Mesh(new SphereGeometry(29000, 48, 32), new ShaderMaterial({
      vertexShader: vertex, fragmentShader: dustShader, uniforms: { clouds: { value: noise.texture } },
      depthWrite: false, side: BackSide,
    }));
    sky.renderOrder = -4;
    const uniforms = { centre: { value: this.saturn.position }, sun: { value: SUN }, pole: { value: RING_AXIS },
      radius: { value: RADIUS }, rings: { value: ringTexture() }, bands: { value: atmosphereTexture(noise.pixels) } };
    const globe = new Mesh(new SphereGeometry(RADIUS, 160, 96).scale(1, .91, 1),
      new ShaderMaterial({ vertexShader: vertex, fragmentShader: planetShader, uniforms }));
    globe.quaternion.setFromUnitVectors(new Vector3(0, 1, 0), RING_AXIS);
    const halo = new Mesh(new SphereGeometry(RADIUS * 1.034, 144, 80).scale(1, .91, 1),
      new ShaderMaterial({ vertexShader: vertex, uniforms, transparent: true, blending: AdditiveBlending,
        side: BackSide, depthWrite: false, fragmentShader: shared + /* glsl */`
          void main(){
            float k = abs(dot(normalize(n),normalize(-p)));
            float light = smoothstep(-.35,.85,dot(normalize(n),sun));
            gl_FragColor = vec4(.94,.66,.39,light*.34*smoothstep(.0,.28,k)*smoothstep(.0,.23,k));
          }
        ` }));
    halo.quaternion.copy(globe.quaternion);
    halo.renderOrder = -2;
    const ring = new Mesh(new RingGeometry(1.12 * RADIUS, 2.37 * RADIUS, 384),
      new ShaderMaterial({ vertexShader: vertex, fragmentShader: ringShader, uniforms,
        transparent: true, side: DoubleSide, depthWrite: false }));
    ring.quaternion.setFromUnitVectors(new Vector3(0, 0, 1), RING_AXIS);
    ring.material.forceSinglePass = true;
    ring.renderOrder = -1;
    this.saturn.add(globe, halo, ring);
    this.scene.add(sky, ...this.stars, this.saturn);
  }

  resize(aspect: number, ratio: number, density: number) {
    const narrow = clamp((1.28 - aspect) / .82, 0, 1);
    this.saturn.position.set(-.407 + .277 * narrow, .035 + .105 * narrow, -1).setLength(DISTANCE);
    for (const layer of this.stars) {
      layer.material.uniforms.dpr.value = ratio;
      layer.geometry.setDrawRange(0, Math.floor(layer.geometry.attributes.position.count * density));
    }
  }

  render(renderer: WebGLRenderer, camera: PerspectiveCamera) {
    const sky = this.skyCamera;
    if (sky.fov !== camera.fov || sky.aspect !== camera.aspect) {
      sky.fov = camera.fov;
      sky.aspect = camera.aspect;
      sky.updateProjectionMatrix();
    }
    sky.quaternion.copy(camera.quaternion);
    renderer.render(this.scene, sky);
    renderer.clearDepth();
  }
}
