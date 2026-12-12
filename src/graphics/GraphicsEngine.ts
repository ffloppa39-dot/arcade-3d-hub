import * as THREE from 'three';
import { Sky } from 'three/addons/objects/Sky.js';
import { EffectComposer } from 'three/addons/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/addons/postprocessing/RenderPass.js';
import { UnrealBloomPass } from 'three/addons/postprocessing/UnrealBloomPass.js';
import { OutputPass } from 'three/addons/postprocessing/OutputPass.js';
import type { GraphicsQuality, GraphicsSettings, TimeOfDay } from '../contracts';
import { createCloudTexture } from '../textures/ProceduralTextures';
import { setHeroTimeOfDay } from './VehicleLoader';

export const QUALITY = {
  low:    { dpr: 1,    shadow: 0,    extent: 32, fog: .0047, far: 510,  anisotropy: 2,  foliage: .35, probe: 64,  bloom: 0,   bloomScale: 0 },
  medium: { dpr: 1.35, shadow: 1024, extent: 39, fog: .0034, far: 720,  anisotropy: 4,  foliage: .65, probe: 128, bloom: .13, bloomScale: .42 },
  high:   { dpr: 1.75, shadow: 2048, extent: 53, fog: .0025, far: 980,  anisotropy: 8,  foliage: 1,   probe: 256, bloom: .19, bloomScale: .67 },
  ultra:  { dpr: 2,    shadow: 4096, extent: 68, fog: .0019, far: 1290, anisotropy: 16, foliage: 1,   probe: 256, bloom: .22, bloomScale: .87 },
} as const;

// Angles are measured in degrees, azimuth from +Z.
export const ATMOSPHERE = {
  day: {
    elevation: 43, azimuth: -48, sun: 0xffefd3, direct: 3.18,
    ambient: 0xc7e1ff, ground: 0x988260, fill: 1.1, environment: .82,
    horizon: 0xb4d2eb, zenith: 0x2266af, rayleigh: 2.32, turbidity: 4.5, mie: .0038, g: .78,
    clouds: .36, silver: 0xfff7e5, shade: 0x879fb9, haze: 1, exposure: 1.05,
  },
  sunset: {
    elevation: 9.8, azimuth: -19, sun: 0xffad65, direct: 4.15,
    ambient: 0xc4c9f2, ground: 0x98614a, fill: .85, environment: .83,
    horizon: 0xffbd91, zenith: 0x415989, rayleigh: 2.85, turbidity: 7, mie: .0083, g: .84,
    clouds: .49, silver: 0xffb267, shade: 0x826586, haze: 1.09, exposure: 1.01,
  },
  overcast: {
    elevation: 27, azimuth: 61, sun: 0xd4def0, direct: .84,
    ambient: 0xc6d7e8, ground: 0x82786b, fill: 1.61, environment: .9,
    horizon: 0xb8c4cd, zenith: 0x667c93, rayleigh: 1.25, turbidity: 12, mie: .012, g: .64,
    clouds: .91, silver: 0xc2cbd0, shade: 0x617387, haze: 1.51, exposure: 1.07,
  },
  night: {
    elevation: 13.3, azimuth: -126, sun: 0xa7ccff, direct: .74,
    ambient: 0x739ad5, ground: 0x634f63, fill: .42, environment: .47,
    horizon: 0x314b70, zenith: 0x08132d, rayleigh: 1, turbidity: 2, mie: .001, g: .72,
    clouds: .31, silver: 0xb5dcff, shade: 0x182039, haze: 1.08, exposure: 1.12,
  },
} as const;

// Equal-area projection of the upper hemisphere. A star stays fixed in world
// space through camera cuts, across cube faces and as the clouds drift past.
const NIGHT_SKY = /* glsl */`
  vec3 stars(vec3 ray) {
    vec2 cell = ray.xz * (96. * inversesqrt(1. + max(0., ray.y)));
    vec3 p = fract(floor(cell).xyx * vec3(.1031, .1030, .0973));
    p += dot(p, p.yzx + 33.33);
    vec3 seed = fract((p.xxy + p.yzz) * p.zyx);
    vec2 d = fract(cell) - (.15 + .7 * seed.xy);
    float mag = max(0., (seed.z - .91) / .09);
    float width = max(.046, .58 * max(length(dFdx(cell)), length(dFdy(cell))));
    float core = exp(-dot(d, d) / (width * width));
    return mix(vec3(.54,.7,1.), vec3(1.,.89,.74), seed.x)
      * core * (.11 * mag + .68 * mag * mag * mag) * smoothstep(.06,.32,ray.y);
  }

  vec3 nightSky(vec3 ray, vec3 moon, float mask, float rim, float detail) {
    float h = max(0., ray.y);
    float radius = .023;
    float separation = length(ray - moon);
    float r = separation / radius;
    float halo = 1. / (1. + 1.8 * r * r);
    float scatter = exp(-5.7 * separation);
    vec3 color = mix(zenith, horizon, exp(-6.6 * h));
    color += silver * (.128 * scatter + .42 * halo);
    if (baking < .5) color += stars(ray);
    // A fixed tangent frame keeps the lunar maria independent of cloud wind.
    vec3 east = normalize(cross(vec3(0., 1., 0.), moon));
    vec2 disc = vec2(dot(ray, east), dot(ray, cross(moon, east))) / radius;
    vec2 rock = texture2D(cloudNoise, disc * .245 + .43).rg;
    float maria = smoothstep(.27, .71, .68 * rock.r + .32 * rock.g);
    float edge = max(.018, fwidth(r) * .53);
    float phase = smoothstep(-.18,.52, sqrt(max(0., 1. - r * r)) + .24 * disc.x);
    float lunar = (.51 + 1.28 * maria) * (.44 + .56 * phase);
    color = mix(color, vec3(.83,.94,1.) * lunar, 1. - smoothstep(1. - edge, 1. + edge, r));
    vec3 cirrus = shade + silver * (.017 + .14 * scatter) * (.41 + rim) * (.66 + detail);
    return mix(color, cirrus, mask * .74);
  }
`;

/**
 * The Preetham sky contributes the scattering and solar aureole. The cloud
 * layer uses an intersection with a high plane on the dome, so its perspective
 * and wind direction agree in all six cube faces and in the driving camera.
 */
function createSky(cloudTexture: THREE.Texture): Sky {
  const sky = new Sky();
  sky.name = 'Alpine atmosphere';
  sky.frustumCulled = false;
  sky.scale.setScalar(32000);
  sky.renderOrder = 1000;
  const m = sky.material;
  Object.assign(m.uniforms, {
    cloudNoise: { value: cloudTexture }, wind: { value: new THREE.Vector2() },
    zenith: { value: new THREE.Color() }, horizon: { value: new THREE.Color() },
    silver: { value: new THREE.Color() }, shade: { value: new THREE.Color() },
    cover: { value: .4 }, baking: { value: 0 }, night: { value: 0 },
  });
  m.fragmentShader = /* glsl */`
    uniform sampler2D cloudNoise;
    uniform vec2 wind;
    uniform vec3 zenith, horizon, silver, shade;
    uniform float cover, baking, night;
    ${NIGHT_SKY}
  ` + m.fragmentShader.replace('gl_FragColor = vec4( retColor, 1.0 );', /* glsl */`
    float h = clamp(direction.y, 0., 1.);
    float overcast = smoothstep(.56, .88, cover);
    float facing = clamp(cosTheta, 0., 1.);
    vec3 gradient = mix(horizon, zenith, pow(smoothstep(0., .61, h), .42));
    vec3 atmosphere = mix(gradient, min(retColor, vec3(1.3)), .44 * (1. - overcast) * smoothstep(.01,.32,h));
    vec2 plane = .103 * direction.xz / (h + .052);
    vec3 cloud = texture2D(cloudNoise, plane + wind).rgb;
    vec3 filaments = texture2D(cloudNoise, plane * 2.67 - wind * .38).rgb;
    float density = .76 * cloud.r + .22 * cloud.g + .14 * (filaments.r - .45) + .07 * (filaments.g - .5);
    float threshold = .87 - .7 * cover;
    float mask = smoothstep(threshold - .06, threshold + .095, density) * smoothstep(.02, .21, h);
    float sunward = pow(facing, 9.);
    float rim = 1. - smoothstep(threshold + .015, threshold + .29, density);
    float bright = clamp(.23 + .49 * rim + .51 * (cloud.b - .5) + .45 * sunward + .26 * filaments.b, 0., 1.);
    vec3 droplets = mix(shade * .82, silver * 1.23, bright);
    vec3 skyColor;
    if (night > .5) {
      skyColor = nightSky(direction, vSunDirection, mask, rim, filaments.g);
    } else {
      skyColor = mix(atmosphere, droplets, mask * .93);
      float transmission = (1. - overcast * .97) * (1. - .83 * mask);
      skyColor += silver * transmission * (.18 * pow(facing, 17.) + .36 * pow(facing, 145.));
      // Only the solar disc itself exceeds the bloom threshold.
      skyColor *= min(1., .985 / max(.001, dot(skyColor, vec3(.2126,.7152,.0722))));
      skyColor += silver * transmission * (sundisk * 12. + pow(facing, 3200.) * .91);
    }
    skyColor = mix(horizon, skyColor, smoothstep(-.015, .06, direction.y));
    if (baking > .5) {
      // A dark lower hemisphere and a broken treeline give metal meaningful
      // contrast even before the world assets have finished streaming.
      float angle = atan(direction.z, direction.x);
      float ridge = .062 + .035 * sin(11. * angle) + .019 * sin(28. * angle)
        + .032 * abs(sin(98. * angle)) + .014 * sin(314. * angle);
      vec3 land = mix(vec3(.058,.067,.074), vec3(.047,.085,.061), smoothstep(-.45,.02,direction.y));
      if (night > .5) {
        // Snowfields above a dark treeline form a broken silver reflection
        // across the clearcoat. Only the PMREM sees this high dynamic range.
        land = vec3(.006,.011,.023);
        float ridgeLight = exp(-18. * abs(direction.y - ridge - .052));
        skyColor += silver * (.14 + .86 * ridgeLight) * (.44 + .56 * bright);
        skyColor += silver * 4.5 * pow(facing, 200.);
      }
      skyColor = mix(land, skyColor, smoothstep(ridge - .012, ridge, direction.y));
    }
    gl_FragColor = vec4(skyColor, 1.);
  `);
  return sky;
}

type Standard = THREE.MeshStandardMaterial;
interface ReflectionSurface {
  material: Standard;
  envMap: THREE.Texture | null;
  compile: Standard['onBeforeCompile'];
  cacheKey: Standard['customProgramCacheKey'];
}

// Diffuse irradiance stays on the static PMREM. The two live cubemaps supply
// only the glossy lobes. Interpolating consecutive captures over three frames
// avoids stepping and avoids re-convolving an entire PMREM each capture.
const LIVE_IBL = /* glsl */`
  uniform samplerCube previousProbe;
  uniform samplerCube currentProbe;
  uniform float probeMix;
` + THREE.ShaderChunk.envmap_physical_pars_fragment.replace(
  'return envMapColor.rgb * envMapIntensity;', /* glsl */`
    if (probeMix < 0.) return envMapColor.rgb * envMapIntensity;
    float mip = clamp(roughness * 6.8 - .26, 0., 5.);
    vec3 previous = textureLod(previousProbe, reflectVec, mip).rgb;
    vec3 current = textureLod(currentProbe, reflectVec, mip).rgb;
    vec3 localLight = mix(previous, current, probeMix);
    float gloss = .91 * (1. - smoothstep(.055, .45, roughness));
    return mix(envMapColor.rgb, localLight, gloss) * envMapIntensity;
  `);

class LiveReflections {
  private targets: THREE.WebGLCubeRenderTarget[];
  private camera: THREE.CubeCamera;
  private frame = 0;
  private index = 0;
  private readonly uniforms = {
    previousProbe: { value: null as THREE.CubeTexture | null },
    currentProbe: { value: null as THREE.CubeTexture | null },
    probeMix: { value: -1 },
  };

  constructor(hdr: boolean) {
    this.targets = [0, 1].map(i => {
      const target = new THREE.WebGLCubeRenderTarget(128, {
        generateMipmaps: true, minFilter: THREE.LinearMipmapLinearFilter,
        type: hdr ? THREE.HalfFloatType : THREE.UnsignedByteType,
      });
      target.texture.name = 'AMG local reflection ' + i;
      return target;
    });
    this.camera = new THREE.CubeCamera(.32, 132, this.targets[0]);
  }

  bind(surface: ReflectionSurface, renderer: THREE.WebGLRenderer): void {
    const { material, compile, cacheKey } = surface;
    const key = cacheKey.call(material);
    // r174 caches programs per material but keeps only the last uniform
    // table. Re-entering Ultra or re-attaching the car can reuse a compiled
    // program without calling onBeforeCompile, so refresh that table too.
    const cached = renderer.properties.get(material) as { uniforms?: Record<string, THREE.IUniform> };
    if (cached.uniforms) Object.assign(cached.uniforms, this.uniforms);
    material.onBeforeCompile = (shader, context) => {
      compile.call(material, shader, context);
      Object.assign(shader.uniforms, this.uniforms);
      shader.fragmentShader = shader.fragmentShader.replace('#include <envmap_physical_pars_fragment>', LIVE_IBL);
    };
    material.customProgramCacheKey = () => key + ':apex-live-ibl';
  }

  reset(): void {
    this.frame = 0;
    this.uniforms.probeMix.value = -1;
  }

  update(renderer: THREE.WebGLRenderer, scene: THREE.Scene, position: THREE.Vector3, car: THREE.Object3D): void {
    if (this.frame % 3 === 0) {
      const target = this.targets[this.index ^= 1];
      this.camera.renderTarget = target;
      this.camera.position.copy(position);
      this.camera.position.y += 1.04;
      const shadows = renderer.shadowMap, visible = car.visible;
      const auto = shadows.autoUpdate, needs = shadows.needsUpdate, matrices = scene.matrixWorldAutoUpdate;
      const oldTarget = renderer.getRenderTarget();
      const face = renderer.getActiveCubeFace(), mip = renderer.getActiveMipmapLevel(), xr = renderer.xr.enabled;
      try {
        car.visible = false;
        shadows.autoUpdate = shadows.needsUpdate = false;
        if (matrices) scene.updateMatrixWorld();
        scene.matrixWorldAutoUpdate = false;
        this.camera.update(renderer, scene);
      } finally {
        scene.matrixWorldAutoUpdate = matrices;
        shadows.autoUpdate = auto;
        shadows.needsUpdate = needs;
        car.visible = visible;
        target.texture.generateMipmaps = true;
        renderer.xr.enabled = xr;
        renderer.setRenderTarget(oldTarget, face, mip);
      }
      this.uniforms.previousProbe.value = this.frame ? this.uniforms.currentProbe.value : target.texture;
      this.uniforms.currentProbe.value = target.texture;
    }
    this.uniforms.probeMix.value = (1 + this.frame % 3) / 3;
    this.frame++;
  }

  dispose(): void {
    this.reset();
    this.uniforms.currentProbe.value = this.uniforms.previousProbe.value = null;
    for (const target of this.targets) target.dispose();
  }
}

export class GraphicsEngine {
  readonly scene = new THREE.Scene();
  readonly renderer: THREE.WebGLRenderer;
  camera = new THREE.PerspectiveCamera(56, 1, .09, 1000);
  private readonly sun = new THREE.DirectionalLight();
  private readonly hemisphere = new THREE.HemisphereLight();
  private readonly fog = new THREE.FogExp2(0xbcd8ef);
  private readonly vapor = createCloudTexture();
  private readonly sky = createSky(this.vapor);
  private readonly skyScene = new THREE.Scene();
  private readonly sunDir = new THREE.Vector3();
  private readonly lightX = new THREE.Vector3();
  private readonly lightY = new THREE.Vector3();
  private readonly view = new THREE.Vector3();
  private readonly hdr: boolean;
  private readonly pmrem?: THREE.PMREMGenerator;
  private readonly skies = new Map<string, THREE.WebGLRenderTarget>();
  private composer?: EffectComposer;
  private bloom?: UnrealBloomPass;
  private basePass?: RenderPass;
  private live?: LiveReflections;
  private hero?: THREE.Object3D;
  private surfaces: ReflectionSurface[] = [];
  private width: number;
  private height: number;
  private quality!: GraphicsQuality;
  private time: TimeOfDay;
  private disposed = false;

  static detectDefaultQuality(): GraphicsQuality {
    if (typeof document === 'undefined' || typeof navigator === 'undefined') return 'low';
    const cores = navigator.hardwareConcurrency || 4;
    const memory = (navigator as Navigator & { deviceMemory?: number }).deviceMemory ?? 8;
    const mobile = /Android|iPhone|iPad|iPod|Mobile/i.test(navigator.userAgent)
      || (navigator.maxTouchPoints > 1 && Math.min(window.innerWidth, window.innerHeight) < 1025);
    let gpu = '';
    try {
      const gl = document.createElement('canvas').getContext('webgl2');
      if (!gl) return 'low';
      const debug = gl.getExtension('WEBGL_debug_renderer_info');
      gpu = String(gl.getParameter(debug ? debug.UNMASKED_RENDERER_WEBGL : gl.RENDERER));
      gl.getExtension('WEBGL_lose_context')?.loseContext();
    } catch { return 'low'; }
    if (memory <= 2 || cores <= 2 || /llvmpipe|swiftshader|software rasterizer|Mali-4/i.test(gpu)) return 'low';
    if (mobile) {
      if (memory < 6 || cores < 6 || /adreno.*[45]\d\d|mali-g[35]\d|powervr/i.test(gpu)) return 'low';
      return 'medium';
    }
    if (cores >= 8 && memory >= 8 && /RTX\s*(?:30[89]|[45][789])\d0|RX\s*(?:69|7[89]|9[01])\d\d|Apple M\d (Max|Ultra)/i.test(gpu)) return 'ultra';
    if (memory <= 4 || cores <= 4 || /UHD|Intel.*HD Graphics|Iris Plus|GeForce (?:GT |MX)|Vega [38]/i.test(gpu)) return 'medium';
    return 'high';
  }

  constructor(canvas: HTMLCanvasElement, initialSettings: GraphicsSettings) {
    const quality = initialSettings.autoQuality ? GraphicsEngine.detectDefaultQuality() : initialSettings.quality;
    this.width = canvas.clientWidth || canvas.width || 1;
    this.height = canvas.clientHeight || canvas.height || 1;
    this.time = initialSettings.timeOfDay;
    this.renderer = new THREE.WebGLRenderer({
      canvas, powerPreference: 'high-performance', antialias: true, alpha: false, stencil: false,
    });
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    this.hdr = this.renderer.extensions.has('EXT_color_buffer_float') || this.renderer.extensions.has('EXT_color_buffer_half_float');
    if (this.hdr) this.pmrem = new THREE.PMREMGenerator(this.renderer);
    this.scene.fog = this.fog;
    this.sun.name = 'Alpine sun';
    this.hemisphere.name = 'Sky and ground bounce';
    this.scene.add(this.sky, this.sun, this.sun.target, this.hemisphere);
    const skyProbe = new THREE.Mesh(this.sky.geometry, this.sky.material);
    skyProbe.scale.setScalar(32);
    this.skyScene.add(skyProbe);
    this.setQuality(quality);
  }

  getFoliageScale(): number { return QUALITY[this.quality].foliage; }
  getQuality(): GraphicsQuality { return this.quality; }
  getTimeOfDay(): TimeOfDay { return this.time; }

  setCamera(camera: THREE.PerspectiveCamera): void {
    this.camera = camera;
    camera.aspect = this.width / this.height;
    camera.far = QUALITY[this.quality].far;
    camera.updateProjectionMatrix();
    if (this.basePass) this.basePass.camera = camera;
  }

  setQuality(quality: GraphicsQuality): void {
    if (this.disposed || quality === this.quality) return;
    this.quality = quality;
    this.scene.userData.graphicsQuality = quality;
    const spec = QUALITY[quality];
    const renderer = this.renderer;
    const shadow = this.sun.shadow;
    renderer.shadowMap.enabled = this.sun.castShadow = !!spec.shadow;
    if (shadow.map) {
      shadow.map.dispose();
      shadow.map = null;
    }
    const size = Math.min(spec.shadow, renderer.capabilities.maxTextureSize);
    shadow.mapSize.set(size, size);
    const r = spec.extent;
    Object.assign(shadow.camera, { left: -r, right: r, top: r, bottom: -r, near: 2, far: 408 });
    shadow.camera.updateProjectionMatrix();
    shadow.bias = -.00007;
    shadow.normalBias = quality === 'medium' ? .045 : .022;
    this.releaseComposer();
    this.unbindSurfaces();
    this.live?.dispose();
    this.live = quality === 'ultra' && this.hdr ? new LiveReflections(this.hdr) : undefined;
    this.resize(this.width, this.height);
    if (spec.bloom && this.hdr) {
      const composer = this.composer = new EffectComposer(renderer);
      const samples = quality === 'ultra' ? 4 : quality === 'high' ? 2 : 0;
      if (samples && renderer.getPixelRatio() <= 1.45) {
        composer.renderTarget1.samples = composer.renderTarget2.samples = Math.min(samples, renderer.capabilities.maxSamples);
      }
      const bloom = this.bloom = new UnrealBloomPass(new THREE.Vector2(256, 128), spec.bloom, .26, 1.05);
      this.basePass = new RenderPass(this.scene, this.camera);
      composer.addPass(this.basePass);
      composer.addPass(bloom);
      composer.addPass(new OutputPass());
      this.sizeBloom();
    }
    this.setTimeOfDay(this.time);
    this.bindSurfaces();
  }

  private sizeBloom(): void {
    if (!this.bloom) return;
    const scale = this.renderer.getPixelRatio() * QUALITY[this.quality].bloomScale;
    this.bloom.setSize(Math.max(32, Math.round(this.width * scale)), Math.max(32, Math.round(this.height * scale)));
  }

  resize(w: number, h: number): void {
    this.width = Math.max(1, Math.floor(w || 1));
    this.height = Math.max(1, Math.floor(h || 1));
    const dpr = Math.min(QUALITY[this.quality].dpr, window.devicePixelRatio || 1);
    if (this.renderer.getPixelRatio() !== dpr) {
      this.renderer.setPixelRatio(dpr);
      this.composer?.setPixelRatio(dpr);
    }
    this.renderer.setSize(this.width, this.height, false);
    this.composer?.setSize(this.width, this.height);
    this.sizeBloom();
    this.setCamera(this.camera);
  }

  setTimeOfDay(tod: TimeOfDay): void {
    if (this.disposed) return;
    const changed = this.time !== tod;
    this.time = tod;
    this.scene.userData.timeOfDay = tod;
    const settings = ATMOSPHERE[tod], spec = QUALITY[this.quality];
    const night = tod === 'night';
    this.sun.name = night ? 'Alpine moon' : 'Alpine sun';
    if (this.bloom) {
      this.bloom.threshold = night ? .67 : 1.05;
      this.bloom.strength = spec.bloom * (night ? 1.72 : 1);
      this.bloom.radius = night ? .37 : .26;
    }
    this.sunDir.setFromSphericalCoords(1, THREE.MathUtils.degToRad(90 - settings.elevation),
      THREE.MathUtils.degToRad(settings.azimuth));
    this.lightX.set(this.sunDir.z, 0, -this.sunDir.x).normalize();
    this.lightY.crossVectors(this.sunDir, this.lightX);
    this.sun.color.setHex(settings.sun);
    this.sun.intensity = settings.direct;
    this.sun.shadow.intensity = tod === 'overcast' ? .48 : .89;
    this.sun.position.copy(this.sun.target.position).addScaledVector(this.sunDir, 200);
    this.hemisphere.color.setHex(settings.ambient);
    this.hemisphere.groundColor.setHex(settings.ground);
    this.hemisphere.intensity = settings.fill;
    this.fog.color.setHex(settings.horizon);
    // Foreground mist stays in shadow beneath the moonlit distant ranges.
    if (night) this.fog.color.multiplyScalar(.51);
    this.fog.density = spec.fog * settings.haze;
    this.renderer.setClearColor(this.fog.color);
    this.renderer.toneMappingExposure = settings.exposure;
    const u = this.sky.material.uniforms;
    u.night.value = night ? 1 : 0;
    u.sunPosition.value.copy(this.sunDir);
    u.turbidity.value = settings.turbidity;
    u.rayleigh.value = settings.rayleigh;
    u.mieCoefficient.value = settings.mie;
    u.mieDirectionalG.value = settings.g;
    u.zenith.value.setHex(settings.zenith);
    u.horizon.value.setHex(settings.horizon);
    u.cover.value = settings.clouds;
    u.shade.value.setHex(settings.shade);
    u.silver.value.setHex(settings.silver);
    const key = tod + '/' + spec.probe;
    let environment = this.skies.get(key);
    if (!environment && this.pmrem) {
      u.baking.value = 1;
      try {
        environment = this.pmrem.fromScene(this.skyScene, 0, .1, 80, { size: spec.probe });
        environment.texture.name = 'Alpine sky · ' + key;
        this.skies.set(key, environment);
      } finally { u.baking.value = 0; }
    }
    this.scene.environment = environment?.texture ?? null;
    this.scene.environmentIntensity = settings.environment;
    for (const { material } of this.surfaces) material.envMap = this.scene.environment;
    if (this.hero) setHeroTimeOfDay(this.hero, tod);
    if (changed) this.live?.reset();
    // Drop superseded resolutions on a quality switch, retain the other times of day.
    for (const [name, target] of this.skies) {
      if (!name.endsWith('/' + spec.probe)) { target.dispose(); this.skies.delete(name); }
    }
  }

  private bindSurfaces(): void {
    if (!this.hero) return;
    const seen = new Set<Standard>();
    this.hero.traverse(o => {
      if (!(o instanceof THREE.Mesh)) return;
      for (const material of Array.isArray(o.material) ? o.material : [o.material]) {
        if (!(material instanceof THREE.MeshStandardMaterial) || seen.has(material)) continue;
        if (!/^Mat_(BodyPaint|Chrome|Glass|Panorama|Mirror(?:Glass)?|Obsidian|Rim)\b/.test(material.name)) continue;
        seen.add(material);
        const surface = { material, envMap: material.envMap, compile: material.onBeforeCompile, cacheKey: material.customProgramCacheKey };
        this.surfaces.push(surface);
        material.envMap = this.scene.environment;
        this.live?.bind(surface, this.renderer);
        material.needsUpdate = true;
      }
    });
    setHeroTimeOfDay(this.hero, this.time);
  }

  private unbindSurfaces(): void {
    for (const { material, envMap, compile, cacheKey } of this.surfaces) {
      material.envMap = envMap;
      material.onBeforeCompile = compile;
      material.customProgramCacheKey = cacheKey;
      material.needsUpdate = true;
    }
    this.surfaces.length = 0;
  }

  update(dt: number, playerPos: THREE.Vector3, playerCarRoot?: THREE.Object3D): void {
    if (this.disposed) return;
    const wind = this.sky.material.uniforms.wind.value as THREE.Vector2;
    const seconds = THREE.MathUtils.clamp(dt || 0, 0, .25);
    wind.x += seconds * .00064;
    wind.y += seconds * .00016;
    if (this.hero !== playerCarRoot) {
      this.unbindSurfaces();
      this.hero = playerCarRoot;
      this.bindSurfaces();
      this.live?.reset();
    }
    if (this.sun.castShadow) {
      const center = this.sun.target.position;
      const extent = QUALITY[this.quality].extent;
      const texel = 2 * extent / this.sun.shadow.mapSize.x;
      this.camera.getWorldDirection(this.view);
      center.copy(playerPos).addScaledVector(this.view, extent * .41);
      // Snap in light-space, independent of world position or camera yaw.
      const u = center.dot(this.lightX), v = center.dot(this.lightY);
      center.addScaledVector(this.lightX, Math.round(u / texel) * texel - u);
      center.addScaledVector(this.lightY, Math.round(v / texel) * texel - v);
      this.sun.position.copy(center).addScaledVector(this.sunDir, 200);
    }
    if (this.live && this.hero?.visible) this.live.update(this.renderer, this.scene, playerPos, this.hero);
  }

  render(): void {
    if (this.disposed) return;
    if (this.composer) this.composer.render();
    else this.renderer.render(this.scene, this.camera);
  }

  private releaseComposer(): void {
    if (this.composer) {
      for (const pass of this.composer.passes) pass.dispose();
      // r174's UnrealBloomPass.dispose omits its high-pass filter.
      this.bloom?.materialHighPassFilter.dispose();
      this.composer.dispose();
    }
    this.composer = this.bloom = this.basePass = undefined;
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.unbindSurfaces();
    this.hero = undefined;
    this.live?.dispose();
    this.releaseComposer();
    this.scene.environment = null;
    this.scene.fog = null;
    this.scene.remove(this.sky, this.sun, this.sun.target, this.hemisphere);
    for (const target of this.skies.values()) target.dispose();
    this.skies.clear();
    this.sky.geometry.dispose();
    this.sky.material.dispose();
    this.vapor.dispose();
    this.sun.shadow.dispose();
    this.pmrem?.dispose();
    this.renderer.dispose();
  }
}
