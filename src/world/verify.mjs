// Run from the repository root with `node src/world/verify.mjs`.
// Optional PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH selects an installed Chromium.
// The virtual origin serves only the in-memory bundle and local GLBs/decoder.
import { existsSync, readdirSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { build } from 'esbuild';
import { chromium } from 'playwright';

const cache = join(homedir(), 'Library/Caches/ms-playwright');
const installed = existsSync(cache) && readdirSync(cache).sort().reverse()
  .filter(name => name.startsWith('chromium_headless_shell-'))
  .map(name => join(cache, name, `chrome-headless-shell-mac-${process.arch}`, 'chrome-headless-shell'))
  .find(existsSync);
const executablePath = process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH
  || (!existsSync(chromium.executablePath()) && installed) || undefined;

const bundle = await build({
  stdin: {
    resolveDir: process.cwd(),
    contents: `
      import * as THREE from 'three';
      import { RoadSystem } from './src/world/RoadSystem';
      import { WorldBuilder } from './src/world/WorldBuilder';
      import { GraphicsEngine } from './src/graphics/GraphicsEngine';
      import { TIMES_OF_DAY } from './src/contracts';
      import { TrafficManager } from './src/traffic/TrafficManager';
      import { loadHeroMercedes, loadTrafficTemplates, instantiateTrafficRig } from './src/graphics/VehicleLoader';
      Object.assign(window, { THREE, RoadSystem, WorldBuilder, GraphicsEngine, TIMES_OF_DAY, TrafficManager,
        loadHeroMercedes, loadTrafficTemplates, instantiateTrafficRig });
    `,
  },
  bundle: true, write: false, format: 'iife', platform: 'browser',
});

const browser = await chromium.launch({ executablePath, args: process.platform === 'darwin'
  ? ['--use-gl=angle', '--use-angle=metal', '--ignore-gpu-blocklist', '--enable-webgl']
  : ['--use-gl=angle', '--enable-unsafe-swiftshader'] });
try {
  const page = await browser.newPage({ viewport: { width: 800, height: 450 } });
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  page.on('console', msg => {
    if (msg.type() === 'error' || /GL_INVALID|procedural reserve|Shader Error/.test(msg.text())) errors.push(msg.text());
  });
  await page.route('**/*', route => {
    const path = new URL(route.request().url()).pathname;
    if (path === '/') return route.fulfill({ contentType: 'text/html', body:
      '<!doctype html><canvas width="800" height="450"></canvas><script src="test.js"></script>' });
    if (path === '/test.js') return route.fulfill({ contentType: 'application/javascript', body: bundle.outputFiles[0].text });
    if (/^\/(draco|assets\/models)\//.test(path)) return route.fulfill({ path: 'public' + path });
    return route.abort();
  });
  await page.goto('http://apex.test/');
  const files = readdirSync('public/assets/models/props').filter(name => name.endsWith('.glb'));
  const report = await page.evaluate(async files => {
    function check(ok, message) { if (!ok) throw new Error(message); }
    const engine = new GraphicsEngine(document.querySelector('canvas'),
      { quality: 'high', autoQuality: false, timeOfDay: 'day' });
    const { scene, renderer, camera } = engine;
    const gl = renderer.getContext();
    const road = new RoadSystem();
    const world = new WorldBuilder(scene, road);
    const first = world.build();
    check(first === world.build(), 'Duplicate build');
    const [hero, traffic] = await Promise.all([loadHeroMercedes(), loadTrafficTemplates(), first]);
    scene.add(hero.root);
    check(hero.root.userData.modelUrl && hero.wheelSpins.length === 4 && hero.wheelPivotsFront.length === 2
      && hero.activeSpoiler && hero.bodyMaterials[0].clearcoat === 1, 'Hero rig');
    for (const template of Object.values(traffic)) {
      const a = instantiateTrafficRig(template, '#ff0000'), b = instantiateTrafficRig(template, '#00ff00');
      check(template.userData.modelUrl && a.wheelSpins.length === 4
        && a.bodyMaterials[0] !== b.bodyMaterials[0] && a.brakeMaterials[0] !== b.brakeMaterials[0]
        && a.blinkerLeftMaterials[0] !== b.blinkerLeftMaterials[0], 'Shared traffic controls');
    }
    const point = new THREE.Vector3(), matrix = new THREE.Matrix4();
    let minRadius = Infinity, minClearance = Infinity;
    for (let s = 0; s < road.totalLength; s += .5) {
      const f = road.sample(s);
      minRadius = Math.min(minRadius, 1 / Math.abs(f.curvature));
      const d = f.totalHalfWidth * Math.sin(s);
      point.copy(f.position).addScaledVector(f.right, d);
      check(road.getTerrainHeight(point.x, point.z) < point.y - .08, 'Terrain above road at ' + s);
      const p = road.projectWorldPoint(point, s + 73);
      check(Math.abs(p.d - d) < .001 && Math.abs(p.heightAboveRoad) < .001, 'Road projection at ' + s);
    }
    check(minRadius > 180, 'Curve too tight');
    const sources = new Set(), materials = new Set(), signs = [], cones = [], plants = [];
    let trees = 0, bushes = 0;
    world.root.traverse(mesh => {
      if (!mesh.isInstancedMesh || mesh.userData.isImpostor) return;
      if (mesh.userData.source) sources.add(mesh.userData.source.split('/').pop());
      materials.add(mesh.material.name);
    });
    check(files.every(file => sources.has(file)), 'Missing GLB');
    for (const name of ['Mat_GalvanisedSteel', 'Mat_RetroreflectiveSheet', 'Mat_VulcanisedRubber',
      'Mat_ReflectivePVC', 'Mat_Leitpfosten', 'Mat_Catadioptric']) check(materials.has(name), 'Missing ' + name);
    // One representative per batch, independent of primitive count and LOD.
    for (const { key, detailed, distant } of world.batches) {
      const mesh = detailed[0] ?? distant[0];
      const tree = key.startsWith('tree_'), bush = key === 'bush_alpine';
      if (tree || bush || key === 'tuft') plants.push(mesh);
      if (!tree && !bush && key !== 'traffic_cone' && key !== 'sign_narrow_right') continue;
      for (let i = 0; i < mesh.count; i++) {
        mesh.getMatrixAt(i, matrix);
        point.setFromMatrixPosition(matrix);
        const p = road.projectWorldPoint(point);
        if (tree || bush) {
          if (tree) trees++;
          else bushes++;
          const width = new THREE.Vector3().setFromMatrixScale(matrix).x;
          const r = bush ? 1.97 : key === 'tree_pine' ? 5 : 5.65;
          minClearance = Math.min(minClearance, Math.abs(p.d) - p.sample.totalHalfWidth - width * r);
          if (tree && p.s > 2480 && p.s < 3220) check(Math.abs(p.d) > 55, 'Obstructed meadow');
        } else if (key === 'traffic_cone') {
          check(Math.abs(p.heightAboveRoad - .007) < .001 && Math.abs(p.d) > 4.29, 'Displaced cone');
          cones.push(p);
        } else signs.push(p);
      }
    }
    check(minClearance > .3 && trees > 10000 && bushes > 1000, 'Foliage bounds or density');
    for (const zone of road.zones) {
      const dir = zone.type === 'narrow_4_to_2' ? 1 : -1;
      const start = dir > 0 ? zone.sStart : zone.sEnd;
      for (const gap of [220, 90]) check(signs.some(p => p.d * dir > 0 && Math.abs(p.s - start + dir * gap) < .1),
        'Warning sign at ' + start);
      for (let i = 0; i < 21; i++) check(cones.some(p => p.d * dir > 0 && Math.abs(p.s - start - dir * (i * 10 - 47)) < .001),
        'Cone ' + i + ' at ' + start);
    }
    const density = {}, skies = new Map();
    const cars = new TrafficManager(road, traffic);
    cars.addToScene(scene);
    const cabin = hero.root.getObjectByName('AMG interior courtesy light');
    const lamps = hero.headlightSpotLights;
    const draw = renderer.render.bind(renderer);
    let faces = 0, frames = 0;
    renderer.render = (target, cam) => {
      if (target === scene && renderer.getRenderTarget()?.isWebGLCubeRenderTarget) {
        check(!hero.root.visible, 'Car visible in its own probe');
        faces++;
      }
      draw(target, cam);
    };
    const capacity = plants.reduce((n, m) => n + m.userData.capacity, 0);
    for (const [q, tod, s, n] of [['high', 'day', 0, 1], ['ultra', 'day', 2200, 7], ['ultra', 'sunset', 4560, 1],
      ['ultra', 'overcast', 5840, 1], ['ultra', 'night', 2180, 4], ['medium', 'day', 2750, 1],
      ['ultra', 'day', 100, 4], ['low', 'day', 8300, 1], ['low', 'night', 2780, 1]]) {
      engine.setQuality(q);
      world.applyQuality(q);
      engine.setTimeOfDay(tod);
      if (q === 'low') engine.resize(390, 844);
      const ratio = plants.reduce((sum, m) => sum + m.count, 0) / capacity;
      density[q] = +(ratio * 100).toFixed(2);
      check(Math.abs(ratio - ({ low: .35, medium: .65, high: 1, ultra: 1 })[q]) < .005, 'Density ' + q);
      check(plants.some(mesh => mesh.castShadow) === (q !== 'low'), 'Shadow toggle ' + q);
      for (let j = 0; j < n; j++) {
        const f = road.sample(s + j), before = faces;
        hero.root.position.copy(f.position).addScaledVector(f.right, road.getForwardLaneCenters(f.s)[0]);
        hero.root.quaternion.setFromRotationMatrix(matrix.makeBasis(f.right.clone().negate(), f.up, f.tangent));
        camera.position.copy(hero.root.position).addScaledVector(f.tangent, -7).addScaledVector(f.up, 2.3);
        camera.lookAt(point.copy(hero.root.position).addScaledVector(f.tangent, 10).addScaledVector(f.up, .8));
        world.update(hero.root.position, tod);
        cars.update(1 / 60, f.s);
        engine.update(1 / 60, hero.root.position, hero.root);
        engine.render();
        frames++;
        check(faces - before === (q === 'ultra' && j % 3 === 0 ? 6 : 0), 'Probe cadence ' + q);
        check(scene.environment && scene.environment === hero.bodyMaterials[0].envMap, 'PMREM ' + tod);
        const night = tod === 'night';
        check(lamps.length === 2 && lamps.every(l => l.visible === (tod !== 'day')
          && (l.intensity > 1000) === night && !!l.map === night), 'Auto low beams ' + tod);
        check(cabin.visible === night && (hero.drlMaterials[0].emissiveIntensity > 5) === night
          && (hero.taillightMaterials[0].emissiveIntensity > 4) === night, 'Mercedes lights ' + tod);
        check(cars.glow.visible === night && cars.fleet.every(({ rig }) =>
          (rig.taillightMaterials[0].emissiveIntensity > 2) === night
          && (rig.headlightMaterials[0].emissiveIntensity > 4) === night), 'Traffic lamps ' + tod);
        if (q === 'ultra') skies.set(tod, scene.environment);
        check(hero.root.visible && scene.matrixWorldAutoUpdate && renderer.shadowMap.autoUpdate
          && renderer.getRenderTarget() === null && gl.getError() === gl.NO_ERROR, 'WebGL state ' + q);
      }
    }
    check(new Set(skies.values()).size === TIMES_OF_DAY.length, 'Time-of-day environments');
    cars.dispose();
    world.dispose();
    world.dispose();
    check(!world.root.parent && !world.root.children.length && hero.root.parent === scene, 'World disposal');
    engine.dispose();
    return { models: sources.size, trees, bushes, minClearance, minRadius, cones: cones.length, density, frames, faces };
  }, files);
  if (errors.length) throw new Error(errors.join('\n'));
  console.log(report);
} finally {
  await browser.close();
}
