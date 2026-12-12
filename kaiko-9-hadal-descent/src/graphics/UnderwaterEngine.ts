import * as THREE from 'three';
import { EffectComposer } from 'three/addons/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/addons/postprocessing/RenderPass.js';
import { UnrealBloomPass } from 'three/addons/postprocessing/UnrealBloomPass.js';
import { OutputPass } from 'three/addons/postprocessing/OutputPass.js';
import type { GraphicsQuality, SonarPulseState, SubGraphicsSettings } from '../contracts';
import { MarineSnow } from '../world/MarineSnow';
import { sonarUniforms, updateSonarUniforms } from './SonarShader';

const qualityProfile = {
  low:    { dpr: 1,    shadow: 0,    detail: 0, bloom: 0,    radius: 0 },
  medium: { dpr: 1.35, shadow: 1024, detail: 1, bloom: 0.32, radius: 0.36 },
  high:   { dpr: 1.75, shadow: 2048, detail: 2, bloom: 0.47, radius: 0.31 },
  ultra:  { dpr: 2,    shadow: 2048, detail: 3, bloom: 0.54, radius: 0.37 },
} as const;

const twilight = new THREE.Color(0x10365b);
const midnight = new THREE.Color(0x06182e);
const hadal = new THREE.Color(0x030914);
const upperSky = new THREE.Color(0x90dafa);
const deepSky = new THREE.Color(0x41668d);
const coldBed = new THREE.Color(0x243761);
const hotBed = new THREE.Color(0xae4226);

/** Small, analytic HDR environment for reflections on acrylic, enamel and metal. */
function createEnvironment(): THREE.DataTexture {
  const w = 256, h = 128, pixels = new Uint16Array(w * h * 4);
  for (let j = 0; j < h; j++) {
    const v = j / (h - 1);
    for (let i = 0; i < w; i++) {
      const u = i / w;
      const sky = 0.05 + 1.5 * v ** 4;
      const streak = 3.9 * Math.exp(-((v - 0.7) ** 2) * 380)
        * (0.52 + 0.48 * Math.cos(2 * Math.PI * (u * 3 + 0.22)));
      const glow = 0.36 * Math.exp(-((v - 0.27) ** 2) * 110);
      const k = (j * w + i) * 4;
      pixels[k] = THREE.DataUtils.toHalfFloat(0.45 * sky + streak + glow);
      pixels[k + 1] = THREE.DataUtils.toHalfFloat(0.8 * sky + streak * 1.45 + glow * 0.44);
      pixels[k + 2] = THREE.DataUtils.toHalfFloat(sky + streak * 1.7 + glow * 0.19);
      pixels[k + 3] = THREE.DataUtils.toHalfFloat(1);
    }
  }
  const texture = new THREE.DataTexture(pixels, w, h, THREE.RGBAFormat, THREE.HalfFloatType);
  texture.mapping = THREE.EquirectangularReflectionMapping;
  texture.colorSpace = THREE.LinearSRGBColorSpace;
  texture.magFilter = texture.minFilter = THREE.LinearFilter;
  texture.needsUpdate = true;
  return texture;
}

function waterDome() {
  const material = new THREE.ShaderMaterial({
    name: 'Abyss · downwelling light',
    uniforms: {
      water: { value: twilight.clone() },
      daylight: { value: 1 },
      heat: { value: 0 },
      detail: { value: 0 },
      elapsed: sonarUniforms.uTime,
    },
    depthWrite: false,
    side: THREE.BackSide,
    vertexShader: /* glsl */ `
      varying vec3 direction;
      void main() {
        direction = position;
        gl_Position = projectionMatrix * vec4(mat3(viewMatrix) * position, 1.);
        gl_Position.z = gl_Position.w;
      }
    `,
    fragmentShader: /* glsl */ `
      varying vec3 direction;
      uniform vec3 water;
      uniform float daylight, heat, detail, elapsed;
      void main() {
        vec3 dir = normalize(direction);
        float upper = smoothstep(0.02, 1., dir.y);
        vec3 c = water * (1.0 + upper * 1.1);
        vec2 q = dir.xz / max(0.15, dir.y + 0.7);
        float ray = 0.0;
        if (detail > 0.0 && daylight > 0.01) {
          float t = elapsed * 0.048;
          vec2 p = q * 4.0;
          float s = sin(p.x * 1.3 + p.y * 1.8 + t) + cos(p.y * 1.3 - p.x * 0.9 - t * 1.6);
          ray = 0.13 * s + 0.20;
          if (detail > 2.5) ray += 0.10 * sin(p.x * 5.4 + s + t) * cos(p.y * 4.0 + t + s);
        }
        c += vec3(0.014, 0.102, 0.174) * (0.62 + ray) * upper * upper * daylight;
        c += vec3(0.018, 0.0045, 0.0013) * heat * max(0.0, -dir.y);
        gl_FragColor = vec4(c, 1.0);
        #include <tonemapping_fragment>
        #include <colorspace_fragment>
      }
    `,
  });
  const sky = new THREE.Mesh(new THREE.SphereGeometry(2, 24, 14), material);
  sky.name = 'Far water';
  sky.frustumCulled = false;
  sky.renderOrder = -1000;
  return sky;
}

export class UnderwaterEngine {
  readonly scene = new THREE.Scene();
  readonly camera = new THREE.PerspectiveCamera(66, 1, 0.035, 560);
  readonly renderer: THREE.WebGLRenderer;
  private readonly fog = new THREE.FogExp2(twilight, 0.012);
  private readonly dome = waterDome();
  private readonly hemisphere = new THREE.HemisphereLight(upperSky, coldBed, 1.14);
  private readonly downlight = new THREE.DirectionalLight(0xa7dfff, 1.5);
  private readonly rim = new THREE.DirectionalLight(0x458dff, 0.75);
  private readonly snow: MarineSnow;
  private readonly film = { value: 0 };
  private readonly clock = { value: 0 };
  private readonly floodlights: THREE.SpotLight[] = [];
  private composer?: EffectComposer;
  private bloom?: UnrealBloomPass;
  private quality: GraphicsQuality;
  private grain: boolean;
  private width = 1;
  private height = 1;
  private elapsed = 0;
  private dirtyLights = true;
  private readonly onSceneChange = () => { this.dirtyLights = true; };

  constructor(canvas: HTMLCanvasElement, settings: SubGraphicsSettings) {
    this.renderer = new THREE.WebGLRenderer({
      canvas, antialias: true, alpha: false, powerPreference: 'high-performance',
    });
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.16;
    this.scene.fog = this.fog;
    this.scene.background = this.fog.color;
    this.scene.environment = createEnvironment();
    this.scene.environmentIntensity = 0.46;
    this.downlight.position.set(25, 72, -33);
    this.rim.position.set(-26, 8, 42);
    this.scene.add(this.dome, this.hemisphere, this.downlight, this.rim);
    this.quality = settings.quality;
    this.grain = settings.filmGrain;
    this.snow = new MarineSnow(this.scene, this.quality);
    this.scene.addEventListener('childadded', this.onSceneChange);
    this.scene.addEventListener('childremoved', this.onSceneChange);
    this.width = canvas.clientWidth || canvas.width || 1;
    this.height = canvas.clientHeight || canvas.height || 1;
    this.setQuality(this.quality);
  }

  static detectDefaultQuality(): GraphicsQuality {
    if (typeof navigator === 'undefined') return 'medium';
    const threads = navigator.hardwareConcurrency || 4;
    const memory = (navigator as Navigator & { deviceMemory?: number }).deviceMemory;
    const handheld = /Android|iPhone|iPad|Mobile/i.test(navigator.userAgent)
      || (navigator.maxTouchPoints > 1 && /Mac/.test(navigator.platform));
    if (threads <= 3 || (memory != null && memory <= 2)) return 'low';
    if (handheld) return threads <= 4 || (memory != null && memory <= 4) ? 'low' : 'medium';
    if (threads <= 6 || (memory != null && memory <= 4)) return 'medium';
    return 'high';
  }

  private setupComposer(): void {
    const composer = new EffectComposer(this.renderer);
    const bloom = new UnrealBloomPass(new THREE.Vector2(this.width, this.height), 0.45, 0.3, 0.84);
    composer.addPass(new RenderPass(this.scene, this.camera));
    composer.addPass(bloom);
    // Fold the display-referred grain and vignette into OutputPass, avoiding a
    // second full-resolution postprocess, gamma transform and buffer swap.
    const output = new OutputPass();
    Object.assign(output.uniforms, { uGrain: this.film, uClock: this.clock });
    output.material.fragmentShader = output.material.fragmentShader
      .replace('uniform sampler2D tDiffuse;', 'uniform sampler2D tDiffuse; uniform float uGrain, uClock;')
      .replace(/}\s*$/, /* glsl */ `
        vec2 radial = vUv - 0.5;
        float vignette = smoothstep(0.052, 0.55, dot(radial, radial));
        gl_FragColor.rgb *= 1.0 - 0.28 * vignette;
        float n = fract(52.982 * fract(dot(gl_FragCoord.xy + mod(floor(uClock * 24.0), 103.0),
                                            vec2(0.06711056, 0.00583715))));
        gl_FragColor.rgb = max(vec3(0.0), gl_FragColor.rgb + (n - 0.5) * uGrain);
      }`);
    output.needsSwap = false;
    composer.addPass(output);
    this.bloom = bloom;
    this.composer = composer;
  }

  private releaseComposer(): void {
    if (!this.composer) return;
    for (const pass of this.composer.passes) pass.dispose();
    // Three r174 does not release its bright-pass material in UnrealBloomPass.dispose.
    this.bloom?.materialHighPassFilter.dispose();
    this.composer.dispose();
    this.composer = this.bloom = undefined;
  }

  private bindLights(): void {
    const { shadow, detail } = qualityProfile[this.quality];
    this.floodlights.length = 0;
    this.scene.traverse(node => {
      if (node instanceof THREE.SpotLight && node.userData.kaikoFlood) {
        const map = node.shadow;
        if (map.map && map.map.width !== shadow) {
          map.map.dispose();
          map.map = null;
        }
        node.castShadow = shadow > 0;
        if (shadow) map.mapSize.set(shadow, shadow);
        map.camera.near = detail === 3 ? 0.32 : 0.2;
        map.bias = detail === 3 ? -0.000035 : -0.0001;
        map.normalBias = detail === 3 ? 0.011 : 0.023;
        map.needsUpdate = shadow > 0;
        this.floodlights.push(node);
      }
      if (node instanceof THREE.Mesh && node.userData.kaikoRay) {
        node.material.uniforms.uDetail.value = detail;
      }
    });
    this.dirtyLights = false;
  }

  setQuality(quality: GraphicsQuality): void {
    this.quality = quality;
    const { shadow, detail, dpr, bloom, radius } = qualityProfile[quality];
    const renderer = this.renderer;
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, dpr));
    renderer.shadowMap.enabled = shadow > 0;
    renderer.shadowMap.type = detail >= 2 ? THREE.PCFSoftShadowMap : THREE.PCFShadowMap;
    this.bindLights();
    this.snow.applyQuality(quality);
    this.dome.material.uniforms.detail.value = detail;
    sonarUniforms.uShimmer.value = detail >= 2 ? (detail === 3 ? 1.0 : 0.68) : 0;

    // WebGL2 devices without renderable floating point targets stay on direct output.
    if (bloom && (renderer.extensions.has('EXT_color_buffer_float')
      || renderer.extensions.has('EXT_color_buffer_half_float'))) {
      if (!this.composer) this.setupComposer();
      if (this.bloom) {
        this.bloom.strength = bloom;
        this.bloom.radius = radius;
      }
    } else this.releaseComposer();
    this.setFilmGrain(this.grain);
    this.resize(this.width, this.height);
  }

  setFilmGrain(enabled: boolean): void {
    this.grain = enabled;
    this.film.value = enabled ? 0.016 : 0;
  }

  getQuality(): GraphicsQuality {
    return this.quality;
  }

  resize(w: number, h: number): void {
    this.width = Math.max(1, Math.round(w));
    this.height = Math.max(1, Math.round(h));
    this.camera.aspect = this.width / this.height;
    this.camera.updateProjectionMatrix();
    this.renderer.setSize(this.width, this.height, false);
    const ratio = this.renderer.getPixelRatio();
    this.snow.resize(this.height * ratio);
    this.composer?.setPixelRatio(ratio);
    this.composer?.setSize(this.width, this.height);
    if (this.composer) {
      // Only the scene buffer is multisampled. At retina resolutions the
      // display already downsamples, so avoid a large second set of attachments.
      const buffer = this.composer.readBuffer;
      const samples = this.quality !== 'medium' && ratio < 1.5 && buffer.width * buffer.height <= 2700000
        ? Math.min(4, this.renderer.capabilities.maxSamples) : 0;
      if (samples !== buffer.samples) {
        buffer.dispose();
        buffer.samples = samples;
      }
    }
    if (this.bloom) {
      const scale = this.quality === 'medium' ? 0.58 : this.quality === 'high' ? 0.8 : 1;
      this.bloom.setSize(Math.max(32, this.width * ratio * scale), Math.max(32, this.height * ratio * scale));
    }
  }

  update(dt: number, subPos: THREE.Vector3, depthMeters: number, sonarPulse: SonarPulseState): void {
    if (this.dirtyLights) this.bindLights();
    this.clock.value = this.elapsed += Math.max(0, dt);
    updateSonarUniforms(sonarPulse, this.elapsed);
    const depth = THREE.MathUtils.clamp((depthMeters - 1800) / 25, 0, 364);
    const night = THREE.MathUtils.smoothstep(depth, 0, 150);
    const abyss = THREE.MathUtils.smoothstep(depth, 150, 364);
    const heat = THREE.MathUtils.smoothstep(depth, 260, 364);
    this.fog.color.copy(twilight).lerp(midnight, night).lerp(hadal, abyss);
    this.fog.density = 0.0116 + 0.0058 * night + 0.005 * abyss;
    this.hemisphere.color.copy(upperSky).lerp(deepSky, 0.72 * night + 0.28 * abyss);
    this.hemisphere.groundColor.copy(coldBed).lerp(hotBed, heat);
    this.hemisphere.intensity = 1.21 - 0.56 * night - 0.27 * abyss;
    this.downlight.intensity = 1.72 - 1.24 * night - 0.35 * abyss;
    this.rim.intensity = 0.83 - 0.34 * night - 0.22 * abyss;
    this.scene.environmentIntensity = 0.44 - 0.21 * night - 0.11 * abyss;
    const sky = this.dome.material.uniforms;
    sky.water.value.copy(this.fog.color);
    sky.daylight.value = 1 - night;
    sky.heat.value = heat;
    this.snow.update(dt, subPos, this.floodlights[0]);
  }

  render(): void {
    if (this.dirtyLights) this.bindLights();
    if (this.composer) this.composer.render();
    else this.renderer.render(this.scene, this.camera);
  }

  dispose(): void {
    this.scene.removeEventListener('childadded', this.onSceneChange);
    this.scene.removeEventListener('childremoved', this.onSceneChange);
    this.releaseComposer();
    this.snow.dispose();
    this.scene.environment?.dispose();
    this.scene.environment = null;
    this.dome.geometry.dispose();
    this.dome.material.dispose();
    for (const lamp of this.floodlights) lamp.shadow.dispose();
    this.floodlights.length = 0;
    this.scene.remove(this.dome, this.hemisphere, this.downlight, this.rim);
    this.renderer.dispose();
  }
}
