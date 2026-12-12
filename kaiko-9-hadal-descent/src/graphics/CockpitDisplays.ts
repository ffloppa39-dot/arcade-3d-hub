import * as THREE from 'three';
import type { SubTelemetry } from '../contracts';

const cyan = '#52e7fc', sea = '#2c9bb0', dim = '#125064', white = '#cdf9fc';
const amber = '#ffa732', red = '#ff2448', tau = 2 * Math.PI;
const depthFormat = new Intl.NumberFormat('en-US', { maximumFractionDigits: 0 });
type Context = CanvasRenderingContext2D;

function label(c: Context, text: string, x: number, y: number, size: number, color = cyan,
  align: CanvasTextAlign = 'left') {
  c.fillStyle = color;
  c.font = 'bold ' + size + 'px Menlo, Consolas, monospace';
  c.textAlign = align;
  c.fillText(text, x, y);
}

function ring(c: Context, x: number, y: number, radius: number, color: string, width = 3) {
  c.beginPath();
  c.arc(x, y, radius, 0, tau);
  c.strokeStyle = color;
  c.lineWidth = width;
  c.stroke();
}

function bar(c: Context, x: number, y: number, width: number, value: number, color: string) {
  for (let i = 0; i < 20; i++) {
    c.fillStyle = i < value * 20 ? color : dim;
    c.fillRect(x + i * width / 20, y, width / 20 - 3, 15);
  }
}

// Pixel rectangles from build_submersible.py. Keep the four auxiliary instruments
// below row 472 intact. Logical width matches the physical panel aspect ratio.
function panel(c: Context, x: number, width: number, logicalWidth: number,
  title: string, status: string, header = dim, background = '#03131d') {
  c.save();
  c.translate(x, 4);
  c.scale(width / logicalWidth, 1);
  c.fillStyle = background;
  c.fillRect(0, 0, logicalWidth, 468);
  c.fillStyle = header;
  c.fillRect(0, 0, logicalWidth, 46);
  label(c, title, 17, 34, 31, white);
  label(c, status, logicalWidth - 17, 34, 29, white, 'right');
}

function bathymetry(c: Context, t: SubTelemetry, time: number) {
  const alarm = t.pressureStress > 0.35;
  const flash = alarm && time % 0.8 < 0.4;
  const ink = flash ? red : amber;
  panel(c, 775, 596, 600, '02 / BATHYMETRY', alarm ? 'STRESS' : 'SYS',
    flash ? '#b51028' : '#663812', flash ? '#420612' : '#180e06');
  label(c, 'DEPTH', 22, 92, 33, ink);
  label(c, depthFormat.format(t.depthMeters), 16, 207, 131, flash ? red : '#ffb347');
  label(c, 'M', 571, 206, 48, ink, 'right');
  for (let i = 0; i < 44; i++) {
    c.fillStyle = i < t.depthMeters / 250 ? ink : '#82481b';
    c.fillRect(24 + i * 12.7, 225, 6, i % 5 ? 13 : 24);
  }
  label(c, 'PRESSURE', 22, 289, 32, ink);
  label(c, (t.depthMeters * 0.0101).toFixed(1) + ' MPa', 20, 362, 76, '#ffcf8c');
  c.fillStyle = ink;
  c.fillRect(22, 385, 550, 3);
  label(c, 'T ' + t.temperatureC.toFixed(1) + '°C', 22, 438, 39, ink);
  label(c, t.zone.toUpperCase(), 574, 438, 39, cyan, 'right');
  c.restore();
}

function sonar(c: Context, t: SubTelemetry, time: number) {
  const pulse = t.sonarPulse;
  const range = Math.max(1, pulse.maxRadius);
  panel(c, 5, 756, 758, '01 / ACTIVE SONAR', Math.round(range) + ' M');
  c.save();
  c.translate(365, 255);
  for (const r of [44, 88, 132, 180, 189]) ring(c, 0, 0, r, r < 180 ? dim : sea);
  for (let i = 0; i < 60; i++) {
    c.fillStyle = i % 5 ? sea : cyan;
    c.fillRect(-1.5, -180, 3, i % 5 ? 6 : 14);
    if (!(i % 5)) {
      c.fillStyle = dim;
      c.fillRect(-1, -160, 2, 152);
    }
    c.rotate(tau / 60);
  }
  c.save();
  c.rotate(time * 1.55);
  const sweep = c.createConicGradient(0, 0, 0);
  sweep.addColorStop(0, '#00eaff00');
  sweep.addColorStop(0.72, '#00eaff00');
  sweep.addColorStop(1, '#00eaffaa');
  c.fillStyle = sweep;
  c.beginPath();
  c.arc(0, 0, 180, 0, tau);
  c.fill();
  c.fillStyle = white;
  c.fillRect(0, -2, 180, 4);
  c.restore();
  if (pulse.active) ring(c, 0, 0, Math.min(1, pulse.radius / range) * 180, white, 5);
  label(c, '▲', 0, 10, 32, cyan, 'center');
  // +Z forward, -X starboard. Clamp distant contacts to the scope rim.
  const dir = t.nearestObjectiveDir;
  const angle = Math.atan2(-dir.x, dir.z) - THREE.MathUtils.degToRad(t.headingDeg);
  if (Number.isFinite(t.nearestObjectiveDist) && dir.lengthSq() > 0) {
    const r = THREE.MathUtils.clamp(t.nearestObjectiveDist / range * 180, 20, 168);
    const x = Math.sin(angle) * r, y = -Math.cos(angle) * r;
    ring(c, x, y, 15, amber);
    ring(c, x, y, 5, amber, 9);
  }
  c.restore();
  label(c, 'HDG', 18, 104, 28, sea);
  label(c, String(Math.round(t.headingDeg) % 360).padStart(3, '0') + '°', 18, 149, 42);
  const objective = t.coresRecovered < t.totalCores ? 'CORE' : t.missionStage === 'exploring' ? 'FREE' : 'EXIT';
  label(c, objective, 580, 104, 28, sea);
  label(c, Number.isFinite(t.nearestObjectiveDist) ? Math.round(t.nearestObjectiveDist) + ' M' : '---', 580, 149, 34, amber);
  // No threat bearing in telemetry. Show the contact in a separate range readout.
  if (t.leviathanAlert > 0.2) {
    ring(c, 602, 253, 8, red, 15);
    ring(c, 602, 253, 18 + 8 * Math.sin(7 * time), red);
    label(c, 'ALERT', 580, 312, 36, red);
    label(c, Math.round(t.leviathanDistance) + ' M', 580, 358, 33, red);
  }
  if (t.scanningCoreId != null) {
    c.fillStyle = '#03131df5';
    c.fillRect(0, 387, 758, 81);
    label(c, 'SCANNING ' + Math.round(t.scanProgress * 100) + '%', 379, 422, 37, white, 'center');
    bar(c, 58, 437, 645, t.scanProgress, cyan);
  }
  c.restore();
}

function hull(c: Context, t: SubTelemetry, time: number, hit: boolean) {
  const damage = hit || t.hullIntegrity < 100;
  const warning = hit || t.hullIntegrity < 40 ? red : amber;
  panel(c, 1389, 624, 600, '03 / HULL STATUS', damage ? 'DMG' : 'OK', hit ? '#ab1528' : dim);
  c.save();
  c.translate(148, 0);
  c.fillStyle = '#0b3343';
  for (let i = -5; i <= 5; i++) c.fillRect(i * 24, 65, 2, 368);
  for (let i = 0; i <= 15; i++) c.fillRect(-120, 65 + i * 24, 240, 2);
  const ink = damage ? warning : cyan;
  if (damage) c.globalAlpha = 0.75 + 0.25 * Math.sin(time * 8);
  c.strokeStyle = ink;
  c.lineWidth = 4;
  for (const side of [-1, 1]) {
    c.save();
    c.scale(side, 1);
    c.beginPath();
    c.moveTo(0, 78);
    c.bezierCurveTo(90, 78, 88, 415, 0, 415);
    c.lineTo(0, 78);
    c.moveTo(0, 163);
    c.lineTo(61, 163);
    c.moveTo(0, 338);
    c.lineTo(56, 338);
    c.stroke();
    c.strokeRect(16, 189, 28, 129);
    for (const y of [153, 285]) {
      c.strokeRect(67, y, 43, 57);
      for (let j = 1; j <= 3; j++) c.strokeRect(72, y + j * 14, 33, 1);
    }
    c.restore();
  }
  ring(c, 0, 131, 38, ink);
  c.restore();
  label(c, 'INTEGRITY', 302, 94, 31, sea);
  label(c, Math.round(t.hullIntegrity) + '%', 300, 161, 69, ink);
  bar(c, 302, 178, 272, t.hullIntegrity / 100, ink);
  label(c, 'BATTERY', 302, 239, 31, sea);
  const power = t.battery < 20 ? amber : cyan;
  label(c, Math.round(t.battery) + '%', 300, 305, 69, power);
  bar(c, 302, 320, 272, t.battery / 100, power);
  label(c, 'SILENT', 302, 380, 32, t.silentRunning ? amber : dim);
  label(c, 'LIGHTS', 454, 380, 32, t.lightsOn ? cyan : dim);
  label(c, 'CORES ' + t.coresRecovered + '/' + t.totalCores, 302, 437, 43, white);
  c.restore();
}

export class CockpitDisplays {
  private texture?: THREE.CanvasTexture;
  private context?: Context;
  private time = 0;
  private elapsed = 0;
  private firstFrame = true;
  private hitUntil = 0;
  private integrity = 0;

  constructor(root: THREE.Group) {
    const cabin = root.getObjectByName('CockpitInterior');
    cabin?.traverse(node => {
      if (!(node instanceof THREE.Mesh)) return;
      const m = node.material;
      if (!(m instanceof THREE.MeshStandardMaterial) || m.name !== 'Mat_AvionicsLCD' || !m.emissiveMap) return;
      const canvas = document.createElement('canvas');
      // Half-resolution atlas keeps uploads below 19 MB/s at 12 Hz.
      canvas.width = 1024;
      canvas.height = 384;
      const c = canvas.getContext('2d', { alpha: false });
      if (!c) return;
      c.scale(0.5, 0.5);
      c.drawImage(m.emissiveMap.image as CanvasImageSource, 0, 0, 2048, 768);
      this.context = c;
      const texture = this.texture = new THREE.CanvasTexture(canvas);
      texture.flipY = false;
      texture.colorSpace = THREE.SRGBColorSpace;
      texture.anisotropy = 4;
      m.emissiveMap.dispose();
      m.emissiveMap = texture;
    });
  }

  update(t: SubTelemetry, dt: number) {
    if (!this.context || !this.texture) return;
    this.time += dt;
    if (t.hullIntegrity < this.integrity || t.collisionImpulse > 0.1) this.hitUntil = this.time + 0.6;
    this.integrity = t.hullIntegrity;
    this.elapsed += dt;
    if (!this.firstFrame && this.elapsed < 1 / 12 - 1e-8) return;
    this.elapsed = this.firstFrame ? 0 : Math.max(0, this.elapsed - 1 / 12) % (1 / 12);
    this.firstFrame = false;
    bathymetry(this.context, t, this.time);
    sonar(this.context, t, this.time);
    hull(this.context, t, this.time, this.time < this.hitUntil);
    this.texture.needsUpdate = true;
  }
}
