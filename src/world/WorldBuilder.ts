import * as THREE from 'three';
import type { GraphicsQuality, IRoadSystem, RoadSample, TimeOfDay } from '../contracts';
import { ATMOSPHERE, QUALITY } from '../graphics/GraphicsEngine';
import { loadModelGroup } from '../graphics/VehicleLoader';
import { ProceduralTextures, randomStream } from '../textures/ProceduralTextures';
import { passWeight, ramp, terrainAt } from './RoadSystem';

const PROPS = [
  'tree_pine', 'tree_birch', 'bush_alpine', 'traffic_cone', 'sign_narrow_right',
  'sign_narrow_left', 'sign_speed_120', 'sign_chevron', 'delineator_post',
] as const;
type Prop = typeof PROPS[number];
type Asset = Prop | 'beam_post' | 'fence' | 'tuft' | 'boulder' | 'chevron_left';
type Palette = Record<Asset, THREE.Group>;
const TAU = Math.PI * 2;
const WORLD_UP = new THREE.Vector3(0, 1, 0), FORWARD = new THREE.Vector3(0, 0, 1);
const SIDES = [-1, 1] as const;
const SEGMENT = 2;
const SECTOR = 140;
const VERGE = [0, .24, .83, 1.36, 1.91, 2.65, 3.7, 5.1, 6.7, 8.3, 10.5, 13, 16, 20, 25, 31, 39, 50, 65, 82, 104, 133, 171, 218, 266];
const W_BEAM = [[.455, .072], [.48, .062], [.522, -.016], [.558, -.016], [.608, .056],
  [.65, .056], [.70, -.018], [.739, -.018], [.779, .061], [.801, .073]];
const LOD = {
  low:    { detail: 36, trees: 300, bushes: 105, grass: 42, fitments: 235 },
  medium: { detail: 60, trees: 425, bushes: 156, grass: 62, fitments: 310 },
  high:   { detail: 83, trees: 630, bushes: 216, grass: 90, fitments: 430 },
  ultra:  { detail: 118, trees: 825, bushes: 276, grass: 123, fitments: 590 },
};

class Strip {
  private positions: number[] = [];
  private uvs: number[] = [];
  private tint: number[] = [];
  private mix: number[] = [];
  private faces: number[] = [];
  private normals: number[] = [];
  get length(): number { return this.positions.length / 3; }

  point(x: number, y: number, z: number, u: number, v: number, r = 1, g = 1, b = 1): number {
    this.positions.push(x, y, z);
    this.uvs.push(u, v);
    this.tint.push(r, g, b);
    return this.length - 1;
  }

  road(f: RoadSample, d: number, h: number, u: number, v: number, shade = 1, green = shade, blue = shade): number {
    const p = f.position, a = f.right, b = f.up;
    return this.point(p.x + d * a.x + h * b.x, p.y + d * a.y + h * b.y,
      p.z + d * a.z + h * b.z, u, v, shade, green, blue);
  }

  normal(n: THREE.Vector3): void { this.normals.push(n.x, n.y, n.z); }
  weights(gravel: number, rock: number, height: number): void { this.mix.push(gravel, rock, height); }
  triangle(i: number, j: number, k: number): void { this.faces.push(i, j, k); }
  connect(prev: number, current: number, columns: number, reverse = false): void {
    for (let i = 0; i < columns - 1; ++i) {
      const a = prev + i, b = current + i;
      if (reverse) this.faces.push(a, b, a + 1, a + 1, b, b + 1);
      else this.faces.push(a, a + 1, b, a + 1, b + 1, b);
    }
  }

  geometry(): THREE.BufferGeometry {
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(this.positions, 3));
    g.setAttribute('uv', new THREE.Float32BufferAttribute(this.uvs, 2));
    g.setAttribute('color', new THREE.Float32BufferAttribute(this.tint, 3));
    if (this.mix.length) g.setAttribute('surface', new THREE.Float32BufferAttribute(this.mix, 3));
    g.setIndex(this.faces);
    if (this.normals.length === this.positions.length) g.setAttribute('normal', new THREE.Float32BufferAttribute(this.normals, 3));
    else g.computeVertexNormals();
    g.computeBoundingSphere();
    return g;
  }
}

function terrainMaterial(maps: ProceduralTextures): THREE.MeshLambertMaterial {
  const m = new THREE.MeshLambertMaterial({ name: 'Verge · field · cliff', vertexColors: true,
    map: maps.grass.map, normalMap: maps.gravel.normalMap });
  m.onBeforeCompile = shader => {
    Object.assign(shader.uniforms, {
      gravel: { value: maps.gravel.map }, rock: { value: maps.rock.map }, stoneNormal: { value: maps.rock.normalMap },
    });
    shader.vertexShader = 'attribute vec3 surface; varying vec3 vSurface;\n'
      + shader.vertexShader.replace('#include <uv_vertex>', '#include <uv_vertex>\n vSurface = surface;');
    shader.fragmentShader = 'uniform sampler2D gravel, rock, stoneNormal; varying vec3 vSurface;\n'
      + shader.fragmentShader.replace('#include <map_fragment>', /* glsl */`
        vec2 stoneUV = vec2(vMapUv.y * .71, vSurface.z * .073 - vMapUv.x * .29);
        vec3 ground = texture2D(map, vMapUv).rgb;
        if(vSurface.x > .001) ground = mix(ground, texture2D(gravel, vMapUv * 2.1).rgb, vSurface.x);
        if(vSurface.y > .001) ground = mix(ground, texture2D(rock, stoneUV).rgb, vSurface.y);
        diffuseColor.rgb *= ground;
      `).replace('#include <normal_fragment_maps>', /* glsl */`
        #ifdef USE_NORMALMAP_TANGENTSPACE
          vec3 n = vec3(0., 0., 1.);
          if (vSurface.x > .001) n = mix(n, texture2D(normalMap, vMapUv * 2.1).xyz * 2. - 1., .68 * vSurface.x);
          if (vSurface.y > .001) n = mix(n, texture2D(stoneNormal, stoneUV).yxz * 2. - 1., .9 * vSurface.y);
          normal = normalize(tbn * n);
        #endif
      `);
  };
  return m;
}

function materials(maps: ProceduralTextures) {
  return {
    road: new THREE.MeshStandardMaterial({ name: 'Aggregate · pavement', ...maps.asphalt, vertexColors: true,
      roughness: .94, metalness: .035, normalScale: new THREE.Vector2(.58, .58) }),
    lines: new THREE.MeshStandardMaterial({ name: 'Retroreflective thermoplastic', vertexColors: true,
      roughness: .74, side: THREE.DoubleSide, polygonOffset: true, polygonOffsetFactor: -1.1, polygonOffsetUnits: -2 }),
    rail: new THREE.MeshStandardMaterial({ name: 'Zinc · W-beam', ...maps.guardrail, side: THREE.DoubleSide,
      vertexColors: true, metalness: .69, roughness: .55 }),
    terrain: terrainMaterial(maps),
  };
}

// The coloured inserts and the cone stripes share a material with their
// backing. Return the vertex colour towards the lamps, preserving both.
function retroreflectors(props: Palette, night: THREE.IUniform<number>): void {
  const gains: Record<string, number> = {
    Mat_Catadioptric: 4.2, Mat_ReflectivePVC: .72, Mat_RetroreflectiveSheet: .45,
  };
  for (const key of ['delineator_post', 'traffic_cone', 'sign_narrow_right', 'sign_narrow_left',
    'sign_speed_120', 'sign_chevron'] as const) {
    props[key].traverse(object => {
      if (!(object instanceof THREE.Mesh)) return;
      const m = object.material;
      if (!(m instanceof THREE.MeshStandardMaterial) || !gains[m.name]) return;
      m.onBeforeCompile = shader => {
        shader.uniforms.night = night;
        shader.uniforms.returnGain = { value: gains[m.name] };
        shader.fragmentShader = 'uniform float night, returnGain;\n' + shader.fragmentShader.replace(
          '#include <emissivemap_fragment>', /* glsl */`
          #include <emissivemap_fragment>
          #if NUM_SPOT_LIGHTS > 0
            if (night > .5) {
              float response = 0.;
              for (int i = 0; i < NUM_SPOT_LIGHTS; ++i) {
                vec3 toLamp = spotLights[i].position + vViewPosition;
                float reach = 1. - smoothstep(72., 185., length(toLamp));
                vec3 dir = normalize(toLamp);
                float cone = smoothstep(.86, .996, dot(dir, spotLights[i].direction));
                response = max(response, reach * cone * max(.0, dot(dir, normal)));
              }
              totalEmissiveRadiance += diffuseColor.rgb * returnGain * response;
            }
          #endif
        `);
      };
    });
  }
}

function openness(s: number): number {
  return ramp(s, 2010, 2470) * (1 - ramp(s, 3230, 3720))
    + ramp(s, 5190, 5690) * (1 - ramp(s, 6610, 7130));
}

function groundRow(strip: Strip, f: RoadSample, s: number, side: number): void {
  const pass = passWeight(f.s), field = openness(f.s);
  const valley = ramp(s, 5330, 5590) * (1 - ramp(s, 6760, 7060));
  const stripEdge = 1.31 + Math.sin(s * .79) * .19 + Math.sin(s * .187) * .24;
  const origin = f.position;
  for (const distance of VERGE) {
    const d = side * (distance + f.totalHalfWidth);
    const x = origin.x + f.right.x * d, z = origin.z + f.right.z * d;
    const y = distance === 0 ? origin.y + f.right.y * d : terrainAt(f, d);
    const gravel = 1 - ramp(distance, .47, stripEdge + .68);
    const rock = pass * (side < 0 ? ramp(distance, 1.22, 4.7) : .76 * ramp(distance, 3.6, 28));
    const shade = Math.sin(x * .115 + z * .051) * Math.cos(z * .085 - x * .019) * .105
      + Math.sin(x * .027 + z * .035) * .11 + Math.sin(s * .7 - distance * .49) * .038;
    const light = .52 + field * .48 + .25 * pass + shade + .21 * (1 - ramp(distance, 1.5, 6));
    const mineral = 1 - (1 - rock) * (1 - gravel);
    const tint = light + (1 - light) * mineral;
    strip.point(x, y, z, d / 9.3, s / 10.5,
      tint * (1 + .32 * valley * (1 - mineral)), tint * (1.04 - .075 * valley), tint * (.89 + .11 * mineral));
    strip.weights(gravel, rock, y);
  }
}

/** Draw a diagonal left-merge arrow in the driver's frame, following the local bank. */
function mergeArrow(lines: Strip, road: IRoadSystem, station: number, direction: number): void {
  const outline = [
    [0, .25], [2.2, .25], [4.4, -.36], [4.25, .07], [7.7, -1.48], [4.48, -1.67],
    [4.73, -1.09], [2.06, -.27], [0, -.27],
  ].map(([along, across]) => new THREE.Vector2(along, across));
  const start = lines.length;
  for (const p of outline) {
    const f = road.sample(station + direction * p.x);
    lines.road(f, direction * (5.81 + p.y), .017, p.y, p.x, .94, .93, .85);
    lines.normal(f.up);
  }
  for (const [a, b, c] of THREE.ShapeUtils.triangulateShape(outline, [])) {
    // ShapeUtils returns CCW in (along, across), but T × R points down.
    lines.triangle(start + a, start + c, start + b);
  }
}

function buildRoadSector(road: IRoadSystem, start: number, end: number, mats: ReturnType<typeof materials>,
  ground: THREE.BufferGeometry[]): THREE.Group {
  const group = new THREE.Group();
  group.name = 'Autobahn ' + start + '–' + end;
  const asphalt = new Strip(), lines = new Strip(), terrain = new Strip(), rail = new Strip();
  const f = road.sample(start);
  for (let s = start; s <= end; s += SEGMENT) {
    road.sample(s, f);
    const a = f.asphaltHalfWidth, t = f.totalHalfWidth;
    const lane = 3.75 + .55 * (2 - f.lanesForward);
    const stripe = .987 + Math.sin(s * Math.PI / 14) * .012;
    const section = asphalt.length;
    for (const d of [-t, -a - .14, -a, -.5 * a, 0, .5 * a, a, a + .14, t]) {
      const edge = Math.abs(d) > a;
      const shade = edge ? .708 + (t - Math.abs(d)) * .065 : stripe;
      asphalt.road(f, d, 0, d / lane, s / 8.4, shade, shade, shade * (edge ? .963 : 1));
      asphalt.normal(f.up);
    }
    if (s !== start) asphalt.connect(section - 9, section, 9);

    let dashScale = ramp(f.lanesForward, 1.86, 2);
    for (const zone of road.zones) {
      const distance = zone.type === 'narrow_4_to_2' ? zone.sStart - s : s - zone.sEnd;
      if (distance >= -160 && distance < 51) dashScale *= ramp(distance, 13, 51);
    }
    for (const side of SIDES) {
      const terrainStart = terrain.length;
      groundRow(terrain, f, s, side);
      if (s !== start) terrain.connect(terrainStart - VERGE.length * 2, terrainStart, VERGE.length, side < 0);
      const web = rail.length;
      for (const [y, inset] of W_BEAM) {
        rail.road(f, side * (t + inset), y, s / 3.5, (y - .455) / .346, y < .51 ? .78 : 1);
      }
      if (s !== start) rail.connect(web - W_BEAM.length * 2, web, W_BEAM.length, side < 0);

      // Both edge lines and the centre pair follow the same stations as the
      // pavement. Splitting dashes at station boundaries prevents z-fighting.
      const mark = (d: number, width: number, visible: boolean, center = false) => {
        const pair = lines.length;
        for (const off of SIDES) {
          lines.road(f, d * side + off * width * .5, .015, off, s, center ? .94 : .87,
            center ? .88 : .89, center ? .68 : .85);
          lines.normal(f.up);
        }
        if (s !== start && visible) lines.connect(pair - 12, pair, 2);
      };
      mark(.14, .135, true, true);
      mark(a - .113, .162, true);
      // Shorten the final dashes in full 2 m segments. Narrowing their
      // width instead makes the last few marks flicker at grazing angles.
      mark(lane, .162, (s - SEGMENT) % 18 < SEGMENT * Math.round(3 * dashScale));
    }
  }
  for (const zone of road.zones) {
    const forward = zone.type === 'narrow_4_to_2';
    const dir = forward ? 1 : -1, taper = forward ? zone.sStart : zone.sEnd;
    for (const distance of [173, 108, 45]) {
      const s = taper - dir * distance;
      if (s >= start && s < end) mergeArrow(lines, road, s, dir);
    }
  }
  for (const [name, data, material] of [
    ['Pavement', asphalt, mats.road], ['Markings', lines, mats.lines],
    ['Roadside', terrain, mats.terrain], ['Guardrails', rail, mats.rail],
  ] as const) {
    const mesh = new THREE.Mesh(data.geometry(), material);
    if (data === terrain) ground.push(mesh.geometry);
    mesh.name = name;
    mesh.receiveShadow = true;
    mesh.castShadow = name === 'Guardrails';
    mesh.matrixAutoUpdate = false;
    group.add(mesh);
  }
  group.matrixAutoUpdate = false;
  return group;
}

// Periodic value noise in cylindrical coordinates. The visible ridge and the
// lower spurs use the same field, so gullies flow down from the saddle above.
function rangeNoise(seed: number, u: number, frequency: number): number {
  const x = u * frequency, i = Math.floor(x), f = x - i;
  const random = (j: number) => {
    let n = Math.imul(((j % frequency) + frequency) % frequency + 1, 0x27d4eb2d) ^ seed;
    n = Math.imul(n ^ (n >>> 15), 0x85ebca6b);
    return ((n ^ (n >>> 13)) >>> 0) / 2147483648 - 1;
  };
  // Retain some angularity at the summit.
  return THREE.MathUtils.lerp(random(i), random(i + 1), f * (.58 + .42 * f * (3 - 2 * f)));
}

function mountainGeometry(layer: number, radius: number): THREE.BufferGeometry {
  const data = new Strip();
  const n = [1536, 832, 1024][layer], rows = [9, 16, 21][layer];
  const seed = [41626, 79851, 152009][layer];
  for (let j = 0; j <= rows; ++j) {
    const v = j / rows;
    for (let i = 0; i <= n; ++i) {
      const u = i / n;
      const theta = u * TAU;
      const w = u + (1 - v) * (.021 * Math.sin(theta * 7) + .007 * Math.cos(20 * theta + 4 * v));
      const mass = rangeNoise(seed, w, 8) * .47 + rangeNoise(seed + 1, w, 19) * .28
        + rangeNoise(seed + 2, w, 37) * .165 + rangeNoise(seed + 3, w, 76) * .11;
      const spire = 1 - Math.abs(rangeNoise(seed + 4, w, 21));
      const teeth = rangeNoise(seed + 5, w, 131) * .042 + rangeNoise(seed + 6, w, 311) * .024
        + rangeNoise(seed + 7, w, 624) * .013;
      const relief = .89 + mass * .88 + .52 * (spire - .5) + teeth;
      const crest = [ .139, .259, .397 ][layer] * Math.max(.31, relief);
      const drainage = .063 * rangeNoise(seed + 20, w, 68)
        + .032 * rangeNoise(seed + 21, w - .0013 * v, 152) + .016 * rangeNoise(seed + 25, w, 284);
      const ledge = Math.sin(31 * v + 41 * mass + 9 * Math.cos(12 * theta)) * .0067;
      const envelope = Math.sin(v * Math.PI);
      const crags = rangeNoise(seed + 11, w + .007 * v, 113) * .026
        + rangeNoise(seed + 12, u - .011 * v, 267) * .012;
      const altitude = v * v * crest - (1 - v) ** 3 * .39
        + (drainage + crags + ledge - .02) * envelope
        + (layer === 0 && j === rows ? rangeNoise(seed + 50, w, n) * .007 : 0);
      const reach = .45 + v * .55 + .072 * rangeNoise(seed + 9, w, 15) - drainage * .72;
      const r = radius * reach;
      // Fit the skyline under the top of the chase camera even on a descent.
      // Keep the original elevation in the material for snow and vegetation.
      const y = altitude * radius * [.63, .58, .56][layer];
      const index = data.point(Math.sin(theta) * r, y, Math.cos(theta) * r,
        u * (layer ? 49 : 80), altitude * 9, altitude, v, .56 + drainage * 4 + teeth * 3);
      if (i && j) data.connect(index - n - 2, index - 1, 2, true);
    }
  }
  return data.geometry();
}

class AlpineRange {
  readonly mesh: THREE.Mesh<THREE.BufferGeometry, THREE.ShaderMaterial>;
  private readonly parallax: number;
  private readonly lift: number;

  constructor(layer: number, maps: ProceduralTextures) {
    const radius = [785, 1660, 3460][layer];
    this.parallax = [ .142, .188, .238 ][layer];
    this.lift = [ .27, .46, .63 ][layer];
    const m = new THREE.ShaderMaterial({
      name: ['Spruce foothills', 'Folded limestone', 'Glacial cirque'][layer],
      defines: { RANGE: layer },
      vertexColors: true,
      side: THREE.DoubleSide,
      uniforms: {
        stone: { value: maps.rock.map }, snow: { value: maps.mountain.map },
        lightDir: { value: new THREE.Vector3() }, light: { value: new THREE.Color() },
        haze: { value: new THREE.Color() }, cloud: { value: 0 }, night: { value: 0 },
      },
      vertexShader: /* glsl */`
        varying vec3 vSlope, vTerrain, vPosition;
        varying vec2 vUv;
        void main(){
          vSlope = normal;
          vPosition = (modelMatrix * vec4(position, 1.)).xyz - cameraPosition;
          vTerrain = color;
          vUv = uv;
          gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.);
          // Reserve the final few depth values for the three distant ranges.
          // Near geometry keeps the full precision of the short camera frustum.
          gl_Position.z = gl_Position.w * (.999963 + float(RANGE) * .000012) - .004;
        }
      `,
      fragmentShader: /* glsl */`
        varying vec3 vSlope, vTerrain, vPosition;
        varying vec2 vUv;
        uniform sampler2D stone, snow;
        uniform vec3 lightDir, light, haze;
        uniform float cloud, night;
        void main() {
          float h = vTerrain.x, crest = vTerrain.y, fracture = vTerrain.z;
          vec3 face = normalize(cross(dFdx(vPosition), dFdy(vPosition)));
          vec3 n = normalize(mix(vSlope, face, .49));
          float dry = max(0., dot(n, lightDir));
          float sky = clamp(n.y * .52 + .45, .12, 1.);
          vec3 grit = texture2D(stone, vUv).rgb;
          vec3 base;
          float air;
          #if RANGE == 0
            base = mix(vec3(.023,.061,.052), vec3(.062,.121,.072), fracture);
            base *= (.53 + grit.g * 1.84) * (.83 + .45 * sky);
            air = .31 + .26 * (1. - smoothstep(-.06, .18, h));
          #else
            vec3 slab = vec3(.77,.81,.89) * grit * (.52 + fracture * .54);
            vec3 ice = texture2D(snow, vUv * 1.74).rgb;
            float frost = h + sky * .21 + ice.r * .092 - .075 * fracture;
            #if RANGE == 1
              float snowLine = smoothstep(.43, .54, frost) * smoothstep(.72,.91,crest);
              slab = mix(vec3(.046,.081,.066), slab, smoothstep(.026, .206, h));
              air = .32 + .31 * (1. - smoothstep(.01,.26,h));
            #else
              float snowLine = smoothstep(.34, .46, frost) * smoothstep(.39,.77,crest);
              air = .39 + .28 * (1. - smoothstep(.04,.35,h));
            #endif
            base = mix(slab, .65 * ice + vec3(.25,.30,.38), snowLine);
          #endif
          vec3 lit = base * (vec3(.26,.36,.53) * (.56 + .57 * sky) + light * dry * 1.23);
          if (night > .5) {
            vec3 bounce = vec3(.025,.055,.118) * (.45 + .74 * sky);
            // A grazing contribution on the broken crest separates the
            // backlit snow from the darker, forested folds in front of it.
            float rim = smoothstep(.88, 1., crest) * (.28 + .72 * sky);
            lit = base * (bounce + light * (dry * 1.24 + rim * .49));
            air *= .66;
          }
          air += cloud * (.84 - air);
          // Match the fogged ends of the real slopes at the local horizon.
          float elevation = normalize(vPosition).y;
          air = mix(.98, air, smoothstep(-.014, .134, elevation));
          gl_FragColor = vec4(mix(lit, haze, air), 1.);
          #include <tonemapping_fragment>
          #include <colorspace_fragment>
        }
      `,
    });
    this.mesh = new THREE.Mesh(mountainGeometry(layer, radius), m);
    this.mesh.name = m.name;
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = 80 + layer;
  }

  update(position: THREE.Vector3, tod: TimeOfDay): void {
    const p = this.mesh.position, settings = ATMOSPHERE[tod];
    p.set(position.x - (position.x + 1250) * this.parallax, position.y * this.lift,
      position.z * (1 - this.parallax));
    const u = this.mesh.material.uniforms;
    u.lightDir.value.setFromSphericalCoords(1, THREE.MathUtils.degToRad(90 - settings.elevation),
      THREE.MathUtils.degToRad(settings.azimuth));
    u.light.value.setHex(settings.sun).multiplyScalar(Math.min(1, settings.direct / 2.2));
    u.haze.value.setHex(settings.horizon);
    u.cloud.value = tod === 'overcast' ? .47 : tod === 'sunset' ? .09 : 0;
    u.night.value = tod === 'night' ? 1 : 0;
  }
}

/**
 * Orthographically bake an impostor from the decoded tree triangles and
 * embedded alpha atlas, once per species. It needs no second WebGL context,
 * downloaded sprites, extra GLB files or readback of the main framebuffer.
 */
function treeImpostor(source: THREE.Group): THREE.Group | undefined {
  // These atlases contain both bark and branches in one primitive. Never
  // substitute just the first part of a multi-primitive replacement model.
  const meshes = source.getObjectsByProperty('isMesh', true);
  if (meshes.length !== 1) return;
  const mesh = meshes[0] as THREE.Mesh;
  if (!mesh || !(mesh.material instanceof THREE.MeshLambertMaterial) || !mesh.material.map) return;
  const g = mesh.geometry, map = mesh.material.map;
  const p = g.getAttribute('position'), uv = g.getAttribute('uv'), color = g.getAttribute('color');
  if (!uv || !color || !g.index) return;
  g.computeBoundingBox();
  const box = g.boundingBox!;
  const height = box.max.y + .05, width = 2 * Math.max(-box.min.x, box.max.x) + .18;
  const w = 224, h = 384;
  const src = map.image as ImageBitmap;
  const canvas = typeof OffscreenCanvas !== 'undefined' ? new OffscreenCanvas(src.width, src.height) : document.createElement('canvas');
  canvas.width = src.width; canvas.height = src.height;
  const context = canvas.getContext('2d', { willReadFrequently: true });
  if (!context) return;
  context.drawImage(src, 0, 0);
  const atlas = context.getImageData(0, 0, src.width, src.height).data;
  const zBuffer = new Float32Array(w * h).fill(-Infinity);
  const out = new Uint8Array(4 * w * h);
  const vx = (i: number) => (p.getX(i) / width + .5) * w;
  const vy = (i: number) => p.getY(i) / height * h;
  const encode = (v: number) => Math.min(255, Math.round(255 * THREE.ColorManagement.fromWorkingColorSpace(
    scratchColor.setRGB(v, 0, 0), THREE.SRGBColorSpace).r));
  const scratchColor = new THREE.Color();
  for (let i = 0; i < g.index.count; i += 3) {
    const a = g.index.getX(i), b = g.index.getX(i + 1), c = g.index.getX(i + 2);
    const ax = vx(a), ay = vy(a), bx = vx(b), by = vy(b), cx = vx(c), cy = vy(c);
    const det = (by - cy) * (ax - cx) + (cx - bx) * (ay - cy);
    if (Math.abs(det) < .001) continue;
    const x0 = Math.max(0, Math.floor(Math.min(ax, bx, cx))), x1 = Math.min(w, Math.ceil(Math.max(ax, bx, cx)));
    const y0 = Math.max(0, Math.floor(Math.min(ay, by, cy))), y1 = Math.min(h, Math.ceil(Math.max(ay, by, cy)));
    for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) {
      const u = ((by - cy) * (x + .5 - cx) + (cx - bx) * (y + .5 - cy)) / det;
      const v = ((cy - ay) * (x + .5 - cx) + (ax - cx) * (y + .5 - cy)) / det;
      const k = 1 - u - v, pixel = y * w + x;
      if (Math.min(u, v, k) < 0) continue;
      const z = u * p.getZ(a) + v * p.getZ(b) + k * p.getZ(c);
      if (z < zBuffer[pixel]) continue;
      const tx = Math.floor((u * uv.getX(a) + v * uv.getX(b) + k * uv.getX(c)) * (src.width - 1));
      const ty = Math.floor((u * uv.getY(a) + v * uv.getY(b) + k * uv.getY(c)) * (src.height - 1));
      const texel = (ty * src.width + tx) * 4;
      if (atlas[texel + 3] < 91) continue;
      zBuffer[pixel] = z;
      for (let j = 0; j < 3; j++) {
        const shade = u * color.getComponent(a, j) + v * color.getComponent(b, j) + k * color.getComponent(c, j);
        out[pixel * 4 + j] = Math.round(encode(shade) * atlas[texel + j] / 255);
      }
      out[pixel * 4 + 3] = 255;
    }
  }
  // Bleed leaf colour into transparent pixels before mipmapping. Otherwise
  // transparent black slowly eats the crowns as they recede.
  for (let i = 0; i < w * h; i++) {
    const j = i * 4;
    if (out[j + 3]) continue;
    let sourcePixel = -1;
    for (const dx of [-1, 1, -w, w]) {
      if (out[j + dx * 4 + 3]) { sourcePixel = j + dx * 4; break; }
    }
    out[j] = sourcePixel < 0 ? 48 : out[sourcePixel];
    out[j + 1] = sourcePixel < 0 ? 77 : out[sourcePixel + 1];
    out[j + 2] = sourcePixel < 0 ? 38 : out[sourcePixel + 2];
  }
  const texture = new THREE.DataTexture(out, w, h);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.magFilter = THREE.LinearFilter;
  texture.minFilter = THREE.LinearMipmapLinearFilter;
  texture.generateMipmaps = true;
  texture.needsUpdate = true;
  const planes = new Strip();
  for (let j = 0; j < 3; j++) {
    const x = Math.cos(j * Math.PI / 3), z = Math.sin(j * Math.PI / 3);
    const start = planes.length;
    for (const y of [0, 1]) for (const sign of SIDES) {
      planes.point(sign * x * width / 2, y * height, sign * z * width / 2, sign < 0 ? 0 : 1, y);
      planes.normal(new THREE.Vector3(x * sign * .53, .82, z * sign * .53).normalize());
    }
    planes.connect(start, start + 2, 2);
  }
  const material = new THREE.MeshLambertMaterial({
    name: 'Distant crown', map: texture, alphaTest: .24, side: THREE.DoubleSide,
  });
  material.onBeforeCompile = shader => {
    shader.fragmentShader = shader.fragmentShader.replace('#include <normal_fragment_begin>',
      '#include <normal_fragment_begin>\n normal *= faceDirection;');
  };
  const group = new THREE.Group();
  group.userData.modelUrl = source.userData.modelUrl;
  group.add(new THREE.Mesh(planes.geometry(), material));
  return group;
}

function fallbackProp(name: Prop): THREE.Group {
  const group = new THREE.Group();
  group.userData.proceduralFallback = true;
  const add = (geo: THREE.BufferGeometry, color: number, y: number) => {
    const part = new THREE.Mesh(geo, new THREE.MeshLambertMaterial({ color }));
    part.position.y = y;
    group.add(part);
    return part;
  };
  if (name === 'tree_pine' || name === 'tree_birch') {
    add(new THREE.CylinderGeometry(.12, .25, 8, 7), 0x6e5544, 4);
    if (name === 'tree_pine') {
      for (let n = 0; n < 5; n++) add(new THREE.ConeGeometry(3.5 - n * .48, 5.5, 9), 0x325b3a + n * 0x020402, 4.7 + n * 1.92);
    } else {
      for (let n = 0; n < 7; n++) {
        const part = add(new THREE.IcosahedronGeometry(2.23, 1), 0x718d42 + n * 0x020401, 7.65 + n * .44);
        part.position.x = Math.cos(2.4 * n) * 1.86;
        part.position.z = Math.sin(2.4 * n) * 1.86;
      }
    }
  } else if (name === 'bush_alpine') add(new THREE.IcosahedronGeometry(.76, 1), 0x527333, .58).scale.x = 1.68;
  else if (name === 'traffic_cone') {
    add(new THREE.BoxGeometry(.44, .06, .44), 0x22252b, .03);
    add(new THREE.CylinderGeometry(.035, .18, .69, 16), 0xff5b0b, .405);
    add(new THREE.CylinderGeometry(.091, .115, .11, 16), 0xffffff, .45);
  } else if (name === 'delineator_post') {
    add(new THREE.BoxGeometry(.14, 1.05, .09), 0xe7ebe9, .525);
    add(new THREE.BoxGeometry(.146, .25, .093), 0x161819, .77);
    add(new THREE.BoxGeometry(.054, .13, .102), 0xffefc2, .77);
  } else {
    add(new THREE.CylinderGeometry(.036, .036, 2.17, 9), 0x969fa4, 1.085);
    const disc = name === 'sign_speed_120', chevron = name === 'sign_chevron';
    const panel = add(new THREE.CircleGeometry(.6, disc ? 40 : chevron ? 4 : 3, Math.PI / 2), 0xc7191e, 1.95);
    panel.rotation.y = Math.PI;
    const inner = add(new THREE.CircleGeometry(.48, disc ? 40 : chevron ? 4 : 3, Math.PI / 2), 0xfaf6ed, 1.95);
    inner.rotation.y = Math.PI; inner.position.z = -.014;
    if (typeof document !== 'undefined') {
      const canvas = document.createElement('canvas');
      canvas.width = canvas.height = 192;
      const ctx = canvas.getContext('2d');
      if (ctx) {
        ctx.fillStyle = '#faf6ed'; ctx.fillRect(0, 0, 192, 192);
        ctx.fillStyle = '#151c20'; ctx.textAlign = 'center'; ctx.font = 'bold 72px sans-serif';
        if (disc || chevron) ctx.fillText(disc ? '120' : '❯', 96, 121);
        else {
          ctx.strokeStyle = '#151c20'; ctx.lineWidth = 10;
          for (const side of SIDES) {
            const sx = name === 'sign_narrow_left' ? -side : side;
            ctx.beginPath(); ctx.moveTo(96 + sx * 22, 134);
            ctx.lineTo(96 + sx * 22, 113); ctx.lineTo(96 + sx * (side > 0 ? 7 : 22), 88);
            ctx.lineTo(96 + sx * (side > 0 ? 7 : 22), 65); ctx.stroke();
          }
        }
        inner.material.map = new THREE.CanvasTexture(canvas);
        inner.material.map.colorSpace = THREE.SRGBColorSpace;
      }
    }
  }
  return group;
}

function single(mesh: THREE.Mesh): THREE.Group {
  const group = new THREE.Group();
  group.add(mesh);
  return group;
}

function tuftGeometry(): THREE.BufferGeometry {
  const rand = randomStream(312724);
  const geo = new Strip();
  for (let j = 0; j < 12; ++j) {
    const a = j * 2.399964, x = Math.cos(a), z = Math.sin(a);
    const radius = rand() * .39, height = .13 + rand() * .38;
    const baseX = x * radius, baseZ = z * radius, width = .017 + rand() * .018;
    const start = geo.point(baseX + z * width, -.035, baseZ - x * width, 0, 0, .17, .26, .055);
    geo.point(baseX - z * width, -.035, baseZ + x * width, 1, 0, .21, .31, .065);
    geo.point(baseX + x * .17, height, baseZ + z * .17, .5, 1, .51, .58, .128);
    geo.triangle(start, start + 1, start + 2);
  }
  return geo.geometry();
}

function mirrorChevron(source: THREE.Group): THREE.Group {
  const group = source.clone(true);
  group.traverse(object => {
    if (!(object instanceof THREE.Mesh)) return;
    const geometry = object.geometry.clone().scale(-1, 1, 1);
    const ix = geometry.index;
    if (ix) for (let j = 0; j < ix.count; j += 3) {
      const a = ix.getX(j);
      ix.setX(j, ix.getX(j + 2));
      ix.setX(j + 2, a);
    }
    object.position.x *= -1;
    object.geometry = geometry;
  });
  return group;
}

async function loadProps(): Promise<Record<Prop, THREE.Group>> {
  const list = await Promise.all(PROPS.map(async key => {
    let source: THREE.Group;
    try {
      source = await loadModelGroup('./assets/models/props/' + key + '.glb');
    } catch (error) {
      console.warn('[Autobahn] Prop unavailable, using procedural reserve:', key, error);
      source = fallbackProp(key);
    }
    source.name = key;
    if (key.startsWith('tree_') || key === 'bush_alpine') {
      source.traverse(o => {
        if (!(o instanceof THREE.Mesh) || !(o.material instanceof THREE.MeshStandardMaterial)) return;
        const m = o.material;
        const leaf = new THREE.MeshLambertMaterial({
          name: m.name, color: m.color, map: m.map, vertexColors: m.vertexColors, side: THREE.DoubleSide,
          alphaTest: m.map ? Math.min(.35, m.alphaTest || .35) : 0, shadowSide: THREE.DoubleSide,
        });
        if (leaf.map) leaf.map.anisotropy = 2;
        o.material = leaf;
        m.dispose();
      });
    }
    return [key, source] as const;
  }));
  return Object.fromEntries(list) as Record<Prop, THREE.Group>;
}

function paletteFor(models: Record<Prop, THREE.Group>, maps: ProceduralTextures): Palette {
  const props = { ...models } as Palette;
  props.beam_post = single(new THREE.Mesh(new THREE.BoxGeometry(.137, .89, .103),
    new THREE.MeshStandardMaterial({ color: 0x9ba6ae, metalness: .55, roughness: .44 })));
  props.fence = single(new THREE.Mesh(new THREE.BoxGeometry(),
    new THREE.MeshLambertMaterial({ color: 0xa0835e })));
  props.tuft = single(new THREE.Mesh(tuftGeometry(),
    new THREE.MeshLambertMaterial({ side: THREE.DoubleSide, vertexColors: true })));
  const rock = new THREE.IcosahedronGeometry(1, 2);
  const vertices = rock.getAttribute('position');
  for (let i = 0; i < vertices.count; i++) {
    const x = vertices.getX(i), y = vertices.getY(i), z = vertices.getZ(i);
    const r = .89 + .1 * Math.sin(x * 5 + y * 4) * Math.cos(z * 7) + .065 * Math.sin(z * 3 - x * 6);
    vertices.setXYZ(i, r * x, r * y + .13 * x, r * z);
  }
  rock.computeVertexNormals();
  props.boulder = single(new THREE.Mesh(rock, new THREE.MeshLambertMaterial({ name: 'Scree', ...maps.rock })));
  props.chevron_left = mirrorChevron(props.sign_chevron);
  return props;
}

interface Placement {
  matrix: THREE.Matrix4;
  tint: THREE.Color;
}

interface Bin {
  key: Asset;
  center: number;
  radius: number;
  distant: boolean;
  instances: Placement[];
}

interface Batch {
  key: Asset;
  position: THREE.Vector3;
  radius: number;
  capacity: number;
  detailed: THREE.InstancedMesh[];
  distant: THREE.InstancedMesh[];
}

function isTree(key: Asset): boolean { return key === 'tree_pine' || key === 'tree_birch'; }
function vegetation(key: Asset): boolean { return isTree(key) || key === 'bush_alpine' || key === 'tuft'; }

function instancesFor(template: THREE.Group, bin: Bin, far: boolean, parent: THREE.Group): THREE.InstancedMesh[] {
  const items: THREE.InstancedMesh[] = [];
  template.updateMatrixWorld(true);
  const transform = new THREE.Matrix4();
  template.traverse(child => {
    if (!(child instanceof THREE.Mesh)) return;
    const mesh = new THREE.InstancedMesh(child.geometry, child.material, bin.instances.length);
    mesh.name = bin.key + (far ? ' · distance' : '');
    mesh.userData.source = template.userData.modelUrl;
    mesh.userData.capacity = bin.instances.length;
    mesh.userData.isImpostor = far;
    for (let i = 0; i < bin.instances.length; i++) {
      const p = bin.instances[i];
      mesh.setMatrixAt(i, transform.multiplyMatrices(p.matrix, child.matrixWorld));
      if (vegetation(bin.key) || bin.key === 'fence' || bin.key === 'boulder') mesh.setColorAt(i, p.tint);
    }
    mesh.computeBoundingSphere();
    mesh.matrixAutoUpdate = false;
    parent.add(mesh);
    items.push(mesh);
  });
  return items;
}

class Scatter {
  readonly bins = new Map<string, Bin>();
  private rand = randomStream(0x8431ad);
  private rotation = new THREE.Matrix4();
  private obj = new THREE.Object3D();
  private left = new THREE.Vector3();
  private color = new THREE.Color();
  private frame: RoadSample;

  constructor(private readonly road: IRoadSystem, private readonly groundSectors: THREE.BufferGeometry[]) {
    this.frame = road.sample(0);
  }

  private place(key: Asset, s: number, side = 0, distant = false): void {
    const interval = isTree(key) ? (distant ? SECTOR : 35) : vegetation(key) ? 70 : SECTOR;
    const index = Math.floor(this.road.wrapS(s) / interval);
    // Bound the two sides separately for camera, shadow and cube-face culling.
    const name = key + '/' + side + (distant ? 'd' : '') + '/' + index;
    let bin = this.bins.get(name);
    if (!bin) {
      bin = { key, center: interval * (index + .5), radius: interval / 2, distant, instances: [] };
      this.bins.set(name, bin);
    }
    this.obj.updateMatrix();
    bin.instances.push({ matrix: this.obj.matrix.clone(), tint: this.color.clone() });
  }

  private surface(f: RoadSample, d: number, h: number, reverse = false): void {
    this.obj.position.copy(f.position).addScaledVector(f.right, d).addScaledVector(f.up, h);
    this.rotation.makeBasis(this.left.copy(f.right).negate(), f.up, f.tangent);
    this.obj.quaternion.setFromRotationMatrix(this.rotation);
    if (reverse) this.obj.rotateY(Math.PI);
    this.obj.scale.setScalar(1);
    this.color.setScalar(1);
  }

  private ground(f: RoadSample, d: number, lift: number, yaw: number): void {
    // Interpolate the actual triangle under the root. On the far slopes the
    // mesh spacing reaches 48 m and the analytic field alone can miss by metres.
    const sector = Math.floor(f.s / SECTOR);
    const p = this.groundSectors[sector].getAttribute('position');
    const row = (f.s - sector * SECTOR) / SEGMENT;
    const edge = Math.abs(d) - f.totalHalfWidth;
    let col = 0;
    while (col < VERGE.length - 2 && VERGE[col + 1] < edge) ++col;
    const u = (edge - VERGE[col]) / (VERGE[col + 1] - VERGE[col]);
    const v = row - Math.floor(row);
    const a = (2 * Math.floor(row) + (d > 0 ? 1 : 0)) * VERGE.length + col;
    const b = a + 2 * VERGE.length;
    const high = u + v > 1;
    this.obj.position.fromBufferAttribute(p, high ? b + 1 : a).multiplyScalar(Math.abs(1 - u - v))
      .addScaledVector(this.left.fromBufferAttribute(p, a + 1), high ? 1 - v : u)
      .addScaledVector(this.left.fromBufferAttribute(p, b), high ? 1 - u : v);
    this.obj.position.y += lift;
    this.obj.quaternion.setFromAxisAngle(WORLD_UP, yaw);
    this.obj.scale.setScalar(1);
  }

  private sign(key: Asset, s: number, side: number, direction: number): void {
    const f = this.road.sample(s, this.frame), d = side * (f.totalHalfWidth + .79);
    this.ground(f, d, -.035, Math.atan2(f.tangent.x, f.tangent.z) + (direction < 0 ? Math.PI : 0));
    this.place(key, f.s);
  }

  hardware(): void {
    for (let s = 0; s < this.road.totalLength; s += 4) {
      const f = this.road.sample(s, this.frame);
      for (const side of SIDES) {
        this.surface(f, side * (f.totalHalfWidth + .135), .307);
        this.place('beam_post', s);
      }
    }
    for (let s = 0; s < this.road.totalLength; s += 50) {
      const f = this.road.sample(s, this.frame);
      for (const side of SIDES) {
        this.surface(f, side * (f.totalHalfWidth - .145), -.003, side < 0);
        this.place('delineator_post', s);
      }
    }
    for (const zone of this.road.zones) {
      // The same physical taper is a merge to drivers coming the other way.
      const dir = zone.type === 'narrow_4_to_2' ? 1 : -1;
      const s = dir > 0 ? zone.sStart : zone.sEnd;
      this.sign('sign_speed_120', s - dir * 301, dir, dir);
      for (const gap of [220, 90]) this.sign('sign_narrow_right', s - dir * gap, dir, dir);
      this.sign('sign_narrow_left', s - dir * 90, -dir, dir);
      for (const gap of [6, 83, 137]) this.sign('chevron_left', s + dir * gap, dir, dir);
      for (let j = 0; j <= 20; j++) {
        const offset = -47 + j * 10;
        const f = this.road.sample(s + dir * offset, this.frame);
        const d = Math.min(f.asphaltHalfWidth + .37, 7.91 - 3.61 * ramp(offset, -47, 139));
        this.surface(f, dir * d, .007, dir < 0);
        this.place('traffic_cone', f.s);
      }
    }
    for (const s of [498, 1464, 3470, 4250, 7370]) {
      for (let i = 0; i < 6; i++) this.sign('sign_chevron', s + i * 34, -1, 1);
    }
  }

  fences(): void {
    const a = new THREE.Vector3(), b = new THREE.Vector3(), along = new THREE.Vector3();
    for (const [start, end, side] of [
      [2370, 2810, 1], [2520, 3190, -1], [2890, 3400, 1],
      [5530, 5910, -1], [5680, 6330, 1], [6110, 6700, -1], [6490, 6870, 1],
    ]) {
      for (let s = start; s <= end; s += 3.6) {
        const f = this.road.sample(s, this.frame);
        const d = side * (f.totalHalfWidth + 4.48 + .27 * Math.sin(s * .073));
        this.ground(f, d, .56, Math.atan2(f.tangent.x, f.tangent.z));
        this.obj.scale.set(.127, 1.29 + this.rand() * .086, .123);
        this.color.setScalar(.57 + .38 * this.rand());
        this.place('fence', s);
        b.copy(this.obj.position);
        if (s > start) {
          const length = along.subVectors(b, a).length();
          this.obj.quaternion.setFromUnitVectors(FORWARD, along.normalize());
          this.obj.scale.set(.069, .126, length + .017);
          for (const lift of [-.047, .375]) {
            this.obj.position.lerpVectors(a, b, .5);
            this.obj.position.y += lift;
            this.place('fence', s);
          }
        }
        a.copy(b);
      }
    }
  }

  woodland(): void {
    const rand = this.rand;
    for (const side of SIDES) {
      // Jittered cells prevent clumps of coincident trunks. Wider cells on
      // the far slopes leave gaps between stands and break up the skyline.
      for (let row = 0; row < 23; row++) {
        const near = row < 6;
        const step = near ? 5.65 : row < 13 ? 8.4 : 11.8;
        const start = near ? 5.6 + row * 6.1 : row < 13 ? 42.2 + (row - 6) * 8.7 : 103 + (row - 13) * 13.7;
        for (let i = 0; i < this.road.totalLength; i += step) {
          const s = this.road.wrapS(i + (.1 + .8 * rand()) * step);
          const edge = start + (.08 + .84 * rand()) * step;
          const pass = passWeight(s), field = openness(s);
          const patch = .5 + .3 * Math.sin(s * .043 + side * edge * .072)
            + .2 * Math.cos(s * .021 - edge * .133 + side);
          // The meadow is treeless up to its undulating woodland boundary.
          // In the high valley, leave a few groves between the pastures.
          const valley = s > 5200 && s < 7100;
          const line = (valley ? 48 : 79) + 13 * Math.sin(s * .018 + side) + 17 * patch;
          const opening = field * (1 - ramp(edge, line - 12, line + 10))
            * (valley ? 1 - .83 * ramp(patch, .77, .98) * ramp(edge, 9, 23) : 1);
          const cliff = side < 0 ? 1 - ramp(edge, 29, 49) : 1 - .92 * ramp(edge, 11, 64);
          const density = near ? .69 + .29 * patch : .17 + .76 * ramp(patch, .11, .81);
          if (rand() >= density * (1 - opening) * (1 - pass * cliff)) continue;

          const pine = rand() < .67 + .25 * pass + .15 * (patch - .5) - .2 * field;
          const width = .74 + rand() * .46;
          const height = width * (.88 + rand() * .29) * (1 + .13 * (1 - field));
          // Half-diagonals of the model bounds include the outermost branch
          // at any yaw. Keep the entire crown clear of the paved shoulder.
          if (edge < (pine ? 5 : 5.65) * width + .75) continue;
          const f = this.road.sample(s, this.frame);
          this.ground(f, side * (f.totalHalfWidth + edge), -.18 - pass * .28, rand() * TAU);
          this.obj.scale.set(width, height, width);
          const light = (.77 + rand() * .37) * (near ? 1 : .87);
          const autumn = !pine && valley ? .29 * rand() : 0;
          this.color.setRGB(light * (.87 + rand() * .27 + autumn), light, light * (.81 + rand() * .24));
          // Beyond the three rows nearest the guardrail, the crossed baked
          // crowns never need to submit the full foliage to the shadow pass.
          this.place(pine ? 'tree_pine' : 'tree_birch', s, side, row >= 3);
        }
      }
    }
  }

  undergrowth(): void {
    const rand = this.rand;
    for (const side of SIDES) {
      for (let i = 0; i < this.road.totalLength; i += 2.65) {
        const s = this.road.wrapS(i + rand() * 2.65);
        const field = openness(s), pass = passWeight(s);
        const patch = .5 + .5 * Math.cos(s * .103 + 2.1 * side);
        if (rand() > (.44 + .51 * patch) * (1 - .82 * field) * (1 - .83 * pass)) continue;
        const f = this.road.sample(s, this.frame);
        const scale = .56 + rand() * .63;
        const edge = 2.2 + rand() * (field > .6 ? 1.1 : 6.9);
        if (edge < 1.97 * scale + .63) continue;
        this.ground(f, side * (f.totalHalfWidth + edge), -.09, rand() * TAU);
        this.obj.scale.set(scale, scale * (.82 + .36 * rand()), scale);
        const tint = .76 + .34 * rand();
        this.color.setRGB(tint * (1 + .19 * field), tint, tint * .9);
        this.place('bush_alpine', s);
      }
      for (let i = 0; i < this.road.totalLength; i += .86) {
        const f = this.road.sample(i + rand() * .86, this.frame);
        const field = openness(f.s);
        const edge = 1.63 + rand() ** 2 * (3.4 + field * 2.8);
        if (side < 0 && passWeight(f.s) > .48 && edge > 2.7) continue;
        this.ground(f, side * (f.totalHalfWidth + edge), 0, rand() * TAU);
        this.obj.scale.setScalar(.48 + rand() * (.61 + field * .42));
        const tint = .64 + rand() * .44;
        this.color.setRGB(tint * (1 + .28 * field), tint, tint);
        this.place('tuft', f.s);
      }
      // Broken rock deeply embedded at the foot of the cut, with smaller outcrops opposite.
      for (let i = 3300; i < 5630; i += 3.6) {
        const s = i + rand() * 3.6;
        if (rand() > passWeight(s) * (side < 0 ? .52 : .21)) continue;
        const f = this.road.sample(s, this.frame);
        const size = .35 + rand() ** 2 * (side < 0 ? 1.55 : 1.05);
        const sy = size * (.44 + rand() * .42);
        const edge = 1.15 + size * (side < 0 ? .88 : 1.15) + rand() ** 2 * .85;
        this.ground(f, side * (f.totalHalfWidth + edge), -.58 * sy, rand() * TAU);
        this.obj.scale.set(size * (1.05 + .25 * rand()), sy, size * (1 + .45 * rand()));
        this.color.setScalar(.65 + rand() * .39);
        this.place('boulder', s);
      }
    }
  }
}

function buildBatches(scatter: Scatter, palette: Palette, road: IRoadSystem, root: THREE.Group): Batch[] {
  const impostors = { tree_pine: treeImpostor(palette.tree_pine), tree_birch: treeImpostor(palette.tree_birch) };
  const shuffle = randomStream(0x4cf81);
  const batches: Batch[] = [];
  for (const bin of scatter.bins.values()) {
    const { key, instances } = bin;
    // All primitives and both LODs use the same shuffled prefix. Thinning
    // must not remove an entire side or leave a row visible without its trunk.
    if (vegetation(key)) {
      for (let i = instances.length - 1; i > 0; i--) {
        const j = Math.floor(shuffle() * (i + 1));
        [instances[i], instances[j]] = [instances[j], instances[i]];
      }
    }
    const impostor = key === 'tree_pine' || key === 'tree_birch' ? impostors[key] : undefined;
    const detailed = bin.distant && impostor ? [] : instancesFor(palette[key], bin, false, root);
    const distant = impostor ? instancesFor(impostor, bin, true, root) : [];
    const sphere = bin.distant ? (distant[0] ?? detailed[0]).boundingSphere : null;
    batches.push({
      key, capacity: instances.length, detailed, distant,
      position: sphere?.center ?? road.sample(bin.center).position,
      radius: sphere?.radius ?? bin.radius,
    });
  }
  return batches;
}

/** Owns the static world only. Vehicle rigs, lights and the camera belong to the host. */
export class WorldBuilder {
  readonly root = new THREE.Group();
  private readonly ranges: AlpineRange[] = [];
  private readonly rails: THREE.Mesh[] = [];
  private readonly player: THREE.Vector3;
  private readonly night = { value: 0 };
  private time: TimeOfDay;
  private quality: GraphicsQuality;
  private batches: Batch[] = [];
  private textures?: ProceduralTextures;
  private loading?: Promise<void>;
  private disposed = false;

  constructor(private readonly scene: THREE.Scene, private readonly road: IRoadSystem,
    quality: GraphicsQuality = scene.userData.graphicsQuality ?? 'high') {
    this.root.name = 'Alpine Autobahn';
    this.quality = quality;
    this.time = scene.userData.timeOfDay ?? 'day';
    this.player = road.sample(0).position;
  }

  /** Concurrent calls share one load. The scene receives the world only when complete. */
  build(): Promise<void> {
    if (this.disposed) return Promise.reject(new Error('WorldBuilder has been disposed'));
    return this.loading ??= this.assemble();
  }

  private async assemble(): Promise<void> {
    const props = await loadProps();
    if (this.disposed) {
      for (const source of Object.values(props)) this.root.add(source);
      this.releaseResources();
      return;
    }

    this.textures = new ProceduralTextures(QUALITY[this.quality].anisotropy);
    const palette = paletteFor(props, this.textures);
    retroreflectors(palette, this.night);
    const mats = materials(this.textures);
    const ground: THREE.BufferGeometry[] = [];
    for (let start = 0; start < this.road.totalLength; start += SECTOR) {
      const end = Math.min(start + SECTOR, this.road.totalLength);
      const sector = buildRoadSector(this.road, start, end, mats, ground);
      this.root.add(sector);
      this.rails.push(sector.getObjectByName('Guardrails') as THREE.Mesh);
    }
    for (let layer = 0; layer < 3; layer++) {
      const range = new AlpineRange(layer, this.textures);
      this.ranges.push(range);
      this.root.add(range.mesh);
    }
    const scatter = new Scatter(this.road, ground);
    scatter.hardware();
    scatter.fences();
    scatter.woodland();
    scatter.undergrowth();
    this.batches = buildBatches(scatter, palette, this.road, this.root);
    this.applyQuality(this.quality);
    this.scene.add(this.root);
  }

  applyQuality(quality: GraphicsQuality): void {
    if (this.disposed) return;
    this.quality = quality;
    const spec = QUALITY[quality];
    this.textures?.setAnisotropy(spec.anisotropy);
    for (const rail of this.rails) rail.castShadow = spec.shadow > 0;
    for (const batch of this.batches) {
      const { key, capacity } = batch;
      // Safety equipment and fence spans stay intact at every preset.
      const count = vegetation(key) ? Math.round(capacity * spec.foliage) : capacity;
      const shadows = spec.shadow > 0 && key !== 'tuft'
        && (quality !== 'medium' || (key !== 'bush_alpine' && key !== 'fence' && key !== 'beam_post'));
      for (const mesh of batch.detailed) {
        mesh.count = count;
        mesh.castShadow = shadows;
        mesh.receiveShadow = spec.shadow > 0;
      }
      for (const mesh of batch.distant) {
        mesh.count = count;
        mesh.castShadow = mesh.receiveShadow = false;
      }
    }
    this.update(this.player, this.time);
  }

  update(playerPos: THREE.Vector3, timeOfDay: TimeOfDay): void {
    if (this.disposed) return;
    this.player.copy(playerPos);
    this.time = timeOfDay;
    this.night.value = timeOfDay === 'night' ? 1 : 0;
    for (const range of this.ranges) range.update(this.player, this.time);
    const lod = LOD[this.quality];
    for (const batch of this.batches) {
      const { key, position, radius, detailed, distant } = batch;
      const range = isTree(key) ? lod.trees : key === 'bush_alpine' ? lod.bushes
        : key === 'tuft' ? lod.grass : lod.fitments;
      const distance2 = position.distanceToSquared(this.player);
      const visible = distance2 < (range + radius) ** 2;
      const near = detailed.length > 0 && (!distant.length || distance2 < (lod.detail + radius) ** 2);
      for (const mesh of detailed) mesh.visible = visible && near && mesh.count > 0;
      for (const mesh of distant) mesh.visible = visible && !near && mesh.count > 0;
    }
  }

  private releaseResources(): void {
    const materials = new Set<THREE.Material>();
    const geometries = new Set<THREE.BufferGeometry>();
    const textures = new Set<THREE.Texture>();
    this.root.traverse(object => {
      if (!(object instanceof THREE.Mesh)) return;
      if (object instanceof THREE.InstancedMesh) object.dispose();
      geometries.add(object.geometry);
      for (const material of Array.isArray(object.material) ? object.material : [object.material]) {
        if (materials.has(material)) continue;
        materials.add(material);
        // Road and mountain maps belong to ProceduralTextures. Prop atlases
        // and baked tree silhouettes are shared across many instance batches.
        if (object instanceof THREE.InstancedMesh || !this.textures) {
          for (const value of Object.values(material)) if (value instanceof THREE.Texture) textures.add(value);
        }
      }
    });
    for (const geometry of geometries) geometry.dispose();
    for (const material of materials) material.dispose();
    for (const texture of textures) {
      if (this.textures?.owns(texture)) continue;
      texture.dispose();
      texture.image?.close?.();
    }
    this.textures?.dispose();
    this.textures = undefined;
    this.root.clear();
    this.ranges.length = this.rails.length = this.batches.length = 0;
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.root.removeFromParent();
    this.releaseResources();
  }
}
