import * as T from 'three';
import { UnrealBloomPass } from 'three/addons/postprocessing/UnrealBloomPass.js';
import { FullScreenQuad } from 'three/addons/postprocessing/Pass.js';
import { SaturnSpace, SUN } from '../world/SaturnSpace';
import { SpaceCameraRig } from '../physics/SpaceCameraRig';
import type { ZeroGPhysics } from '../physics/ZeroGPhysics';
import { Hardware } from './Hardware';

const levels = {
  low:    {ratio:.75, ice:350, stars:.5, shadow:0, bloom:0},
  medium: {ratio:.9, ice:500, stars:.7, shadow:1024, bloom:.45},
  high:   {ratio:1.15, ice:720, stars:.9, shadow:2048, bloom:.65},
  ultra:  {ratio:1.6, ice:900, stars:1, shadow:3072, bloom:1}
};
export type GraphicsQuality = keyof typeof levels;
export type Preset = GraphicsQuality | 'auto';
export const presets:Preset[]=['auto','low','medium','high','ultra'];

export class SpaceEngine {
  readonly rig=new SpaceCameraRig();
  private renderer:T.WebGLRenderer;
  private sky=new SaturnSpace();
  private scene=new T.Scene();
  private hardware=new Hardware();
  private sun=new T.DirectionalLight(0xffe3bb,4.35);
  private target=new T.WebGLRenderTarget(1,1,{type:T.HalfFloatType});
  private bloom=new UnrealBloomPass(new T.Vector2(1,1),.24,.43,1.05);
  private uniforms={
    picture:{value:this.target.texture}, tape:{value:true}, time:{value:0},
    pixel:{value:new T.Vector2()}
  };
  private output=new FullScreenQuad(new T.ShaderMaterial({
    uniforms:this.uniforms,depthTest:false,depthWrite:false,
    vertexShader:`
      varying vec2 v;
      void main(){v=uv;gl_Position=vec4(position.xy,0.,1.);}
    `,
    fragmentShader:`
      varying vec2 v;
      uniform sampler2D picture;
      uniform vec2 pixel;
      uniform float time;
      uniform bool tape;
      void main(){
        vec2 p=v-.5;
        vec3 c=texture2D(picture,v).rgb;
        if(tape){
          vec2 fringe=p*dot(p,p)*pixel*6.;
          c.r=texture2D(picture,v+fringe).r;
          c.b=texture2D(picture,v-fringe).b;
          c*=vec3(1.055,1.,.945)*(1.-.68*dot(p,p));
        }
        gl_FragColor=vec4(c,1.);
        #include <tonemapping_fragment>
        #include <colorspace_fragment>
        if(tape){
          float grain=fract(52.982*fract(dot(gl_FragCoord.xy+floor(time*24.),vec2(.06711,.00584))));
          gl_FragColor.rgb*=.97+.03*cos(gl_FragCoord.y*2.094);
          gl_FragColor.rgb+=(grain-.45)*.034;
        }
      }
    `
  }));
  quality:GraphicsQuality='high';
  preset:Preset='auto';
  fps=0;
  private frames=0;
  private last=0;
  private ratio=1;
  private slow=0;
  get vhs(){return this.uniforms.tape.value}
  set vhs(value:boolean){this.uniforms.tape.value=value}

  constructor(canvas:HTMLCanvasElement,private ship:ZeroGPhysics) {
    this.renderer=new T.WebGLRenderer({canvas,powerPreference:'high-performance',alpha:false});
    this.renderer.autoClear=false;
    this.renderer.info.autoReset=false;
    this.renderer.toneMapping=T.ACESFilmicToneMapping;
    this.renderer.shadowMap.type=T.PCFShadowMap;
    const shadow=this.sun.shadow;
    Object.assign(shadow.camera,{left:-26,right:26,bottom:-26,top:26,near:.5,far:125});
    shadow.camera.updateProjectionMatrix();
    shadow.normalBias=.022; shadow.bias=-.00018;
    const rim=new T.DirectionalLight(0x80beff,1.32);
    rim.position.set(-1,.25,-.66);
    this.scene.add(this.sun,this.sun.target,rim,new T.HemisphereLight(0xc3deff,0x827595,1.08));
  }

  async load() { await this.hardware.load(this.scene,this.ship); }

  setQuality(preset:Preset) {
    this.preset=preset;
    this.apply(preset==='auto' ? (matchMedia('(pointer:coarse)').matches?'medium':'high') : preset);
  }

  private apply(q:GraphicsQuality) {
    this.quality=q;
    this.slow=0;
    const {shadow,ice}=levels[q];
    this.hardware.ice.count=ice;
    this.sun.castShadow=this.renderer.shadowMap.enabled=!!shadow;
    const map=this.sun.shadow;
    if(shadow && shadow!==map.mapSize.x){
      map.map?.dispose(); map.map=null;
      map.mapSize.setScalar(shadow);
    }
    this.resize();
  }

  resize() {
    const w=innerWidth,h=innerHeight,level=levels[this.quality];
    this.ratio=Math.min(level.ratio,Math.sqrt(4400000/(w*h)));
    this.renderer.setPixelRatio(Math.min(devicePixelRatio,2));
    this.renderer.setSize(w,h,false);
    const x=Math.round(w*this.ratio),y=Math.round(h*this.ratio);
    this.target.setSize(x,y);
    this.uniforms.pixel.value.set(1/x,1/y);
    if(level.bloom)this.bloom.setSize(Math.round(x*level.bloom),Math.round(y*level.bloom));
    this.rig.resize(w/h);
    this.sky.resize(w/h,this.ratio,level.stars);
  }

  render(dt:number,now:number) {
    const r=this.renderer,s=this.ship;
    this.rig.update(s,dt);
    this.hardware.update(s,now);
    this.sun.target.position.copy(s.position);
    this.sun.position.copy(s.position).addScaledVector(SUN,62);
    this.uniforms.time.value=now;
    r.info.reset();
    r.setRenderTarget(this.target);
    r.clear();
    this.sky.render(r,this.rig.camera);
    r.render(this.scene,this.rig.camera);
    if(levels[this.quality].bloom)this.bloom.render(r,this.target,this.target,dt,false);
    r.setRenderTarget(null);
    this.output.render(r);
    if(!this.last)this.last=now;
    this.frames++;
    if(now-this.last>=1){
      this.fps=Math.round(this.frames/(now-this.last));
      this.frames=0; this.last=now;
      if(this.preset==='auto' && this.quality!=='low'){
        this.slow=this.fps<32?this.slow+1:0;
        if(this.slow>=3)this.apply(this.quality==='high'?'medium':'low');
      }
    }
  }

  get stats(){
    return {fps:this.fps,preset:this.preset,quality:this.quality,vhs:this.vhs,
      camera:this.rig.mode,models:this.hardware.loaded,ice:this.hardware.ice.count,
      scopeFrames:this.hardware.scope.frames,renderSize:[this.target.width,this.target.height],
      calls:this.renderer.info.render.calls,triangles:this.renderer.info.render.triangles};
  }
}
