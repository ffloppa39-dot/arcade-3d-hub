import { CanvasTexture, MeshBasicMaterial, SRGBColorSpace } from 'three';
import type { ZeroGPhysics } from '../physics/ZeroGPhysics';

export class Scope {
  private canvas = document.createElement('canvas');
  private ctx = this.canvas.getContext('2d')!;
  private map = new CanvasTexture(this.canvas);
  readonly material = new MeshBasicMaterial({map:this.map});
  private next = 0;
  frames = 0;

  constructor() {
    this.canvas.width = 600;
    this.canvas.height = 400;
    this.map.flipY = false;
    this.map.colorSpace = SRGBColorSpace;
    this.material.color.setScalar(1.55);
  }

  update(s: ZeroGPhysics, now: number) {
    if (now < this.next) return;
    this.next = Math.max(now, this.next + 1/15);
    this.frames++;
    const c = this.ctx;
    const amber = '#ffa31d', dim = '#8d490d';
    c.fillStyle = '#1c0a02';
    c.fillRect(0,0,600,400);
    const line = (x:number,y:number,X:number,Y:number) => {
      c.beginPath(); c.moveTo(x,y); c.lineTo(X,Y); c.stroke();
    };
    c.save();
    c.translate(300,193);
    c.strokeStyle = dim;
    c.lineWidth = 2;
    for (let i=-6;i<=6;i++) line(42*i,-126,42*i,126);
    for (let i=-3;i<=3;i++) line(-252,42*i,252,42*i);
    for(const r of [62,124]) {
      c.beginPath(); c.arc(0,0,r,0,Math.PI*2); c.stroke();
    }
    c.shadowBlur = 9;
    c.shadowColor = amber;
    c.strokeStyle = amber;
    c.lineWidth = 4;
    c.save();
    c.beginPath(); c.rect(-248,-124,496,248); c.clip();
    c.rotate(-s.roll);
    const h = s.pitch * 125;
    line(-190,h,-58,h); line(58,h,190,h);
    for(let i=-4;i<=4;i++) if(i) line(-24,h+i*36,24,h+i*36);
    c.restore();
    const b=s.localBearing, v=s.localVelocity;
    const x=Math.atan2(-b.x,b.z)*145, y=-Math.atan2(b.y,Math.hypot(b.x,b.z))*145;
    const k=Math.max(1,Math.abs(x)/225,Math.abs(y)/106);
    c.save(); c.translate(x/k,y/k);
    c.strokeStyle = '#ffda77'; c.lineWidth = 6;
    line(-36,0,36,0); line(0,-36,0,36);
    c.rotate(Math.PI/4); c.strokeRect(-16,-16,32,32); c.restore();
    c.strokeStyle = '#ffd56e';
    const vx=-v.x*4, vy=-v.y*3;
    line(0,0,vx,vy); c.beginPath(); c.arc(vx,vy,10,0,Math.PI*2); c.stroke();
    c.restore();
    c.font='bold 36px monospace';
    c.fillStyle=amber;
    c.fillText(s.selected?.id ?? 'ZARYA-7 DOCK',22,44);
    c.textAlign='right'; c.fillText(s.range.toFixed(1)+' M',578,44); c.textAlign='left';
    c.font='bold 30px monospace';
    c.fillText(s.beam ? 'LOCK '+Math.round(s.lock*100)+'%' : v.z.toFixed(1)+' M/S',22,378);
    c.strokeStyle=amber; c.lineWidth=4; c.beginPath();
    for(let i=0;i<=320;i++){
      const amplitude = s.beam ? 19+10*Math.sin(i*.047+now*8) : 4;
      c.lineTo(250+i,365+amplitude*Math.sin(i*.15-now*12));
    }
    c.stroke();
    c.fillStyle='rgba(25,6,0,.22)';
    for(let i=0;i<400;i+=5)c.fillRect(0,i,600,1);
    this.map.needsUpdate=true;
  }
}
