import * as T from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { DRACOLoader } from 'three/addons/loaders/DRACOLoader.js';
import type { ZeroGPhysics } from '../physics/ZeroGPhysics';
import { Scope } from './Scope';

const models = ['voskhod89_tug','station_ring','signal_capsule','solar_debris','ice_rock'];
const up = new T.Vector3(0,1,0);
const tube = new T.CylinderGeometry(1,1,1,24,1,true).translate(0,.5,0);

function plume(color:number, beam=false) {
  return new T.Mesh(tube,new T.ShaderMaterial({
    transparent:true, depthWrite:false, blending:T.AdditiveBlending, side:T.DoubleSide,
    uniforms:{tint:{value:new T.Color(color)}, time:{value:0}, beam:{value:beam}},
    vertexShader:`
      varying vec2 v;
      uniform bool beam;
      void main(){
        v=uv;
        vec3 p=position;
        p.xz *= beam ? (.38+uv.y*.62) : (1.-uv.y*.92);
        gl_Position=projectionMatrix*modelViewMatrix*vec4(p,1.);
      }`,
    fragmentShader:`
      varying vec2 v;
      uniform vec3 tint;
      uniform float time;
      uniform bool beam;
      void main(){
        float wave=sin(v.y*46.+time*14.);
        float a=beam ? .14+.42*pow(.5+.5*wave,12.) : pow(1.-v.y,2.)*(.84+.16*wave);
        gl_FragColor=vec4(tint*(beam && tint.r>.9 ? 3.2 : 1.),a);
      }`
  }));
}

function required(root:T.Object3D, name:string) {
  const obj=root.getObjectByName(name);
  if(!obj) throw new Error('Missing GLB node '+name);
  return obj;
}

function standard(root:T.Object3D,name:string) {
  let found:T.MeshStandardMaterial | undefined;
  root.traverse(o=>{
    if(o instanceof T.Mesh && o.material.name===name)found=o.material;
  });
  if(!found)throw new Error('Missing GLB material '+name);
  return found;
}

export class Hardware {
  readonly scope=new Scope();
  private tug!:T.Group;
  private station!:T.Group;
  private pods:T.Group[]=[];
  private wings:T.Group[]=[];
  private sticks:T.Object3D[]=[];
  private jets:ReturnType<typeof plume>[]=[];
  private engines:ReturnType<typeof plume>[]=[];
  private beacon!:T.MeshStandardMaterial;
  private bay!:T.MeshStandardMaterial;
  private glow!:T.MeshStandardMaterial;
  private beam=[plume(0x47dcff,true),plume(0xff9a26,true)];
  private direction=new T.Vector3();
  ice!:T.InstancedMesh;
  loaded:string[]=[];

  async load(scene:T.Scene, s:ZeroGPhysics) {
    const draco=new DRACOLoader().setDecoderPath('./draco/').setWorkerLimit(2);
    const loader=new GLTFLoader().setDRACOLoader(draco);
    try {
      const [tug,station,pod,wing,rock]=await Promise.all(models.map(async name=>{
        const gltf=await loader.loadAsync('./assets/models/'+name+'.glb');
        if(!gltf.parser.json.extensionsUsed.includes('KHR_draco_mesh_compression')) throw Error(name+' requires Draco');
        this.loaded.push(name);
        gltf.scene.traverse(o=>{
          if(o instanceof T.Mesh) o.castShadow=o.receiveShadow=true;
        });
        return gltf.scene;
      }));
      this.tug=tug;
      this.station=station;
      this.beacon=standard(pod,'Mat_CapsuleBeacon');
      this.bay=standard(station,'Mat_DockBeacon');
      this.glow=standard(tug,'Mat_EngineGlow');
      const glass=standard(tug,'Mat_ViewportGlass');
      glass.side=T.FrontSide;
      const screen=standard(tug,'Mat_CRT_Screen');
      tug.traverse(o=>{
        if(!(o instanceof T.Mesh))return;
        if(o.material===screen)o.material=this.scope.material;
        if(o.material===glass)o.castShadow=false;
      });
      for(const side of ['L','R']){
        this.sticks.push(required(tug,'Stick_'+side));
        const fire=plume(0x42caff);
        fire.position.z=-.84; fire.rotation.x=-Math.PI/2;
        required(tug,'Engine_'+side).add(fire);
        this.engines.push(fire);
        for(const end of ['F','R']){
          const puff=plume(0x9ee5ff);
          const sign=side==='L'?1:-1;
          puff.position.x=.38*sign; puff.rotation.z=-sign*Math.PI/2;
          required(tug,'RCS_'+end+side).add(puff);
          this.jets.push(puff);
        }
      }
      this.pods=s.capsules.map(()=>pod.clone());
      this.wings=s.wings.map(()=>wing.clone());
      const ice=required(rock,'Ice') as T.Mesh;
      rock.updateMatrixWorld(true);
      this.ice=new T.InstancedMesh(ice.geometry,ice.material,s.ice.length);
      const matrix=new T.Matrix4(), scale=new T.Vector3();
      s.ice.forEach((b,i)=>this.ice.setMatrixAt(i,matrix.compose(b.position,b.rotation,scale.setScalar(b.scale)).multiply(ice.matrixWorld)));
      this.ice.computeBoundingSphere();
      scene.add(tug,station,...this.pods,...this.wings,this.ice,...this.beam);
      const lamp=new T.PointLight(0xffb361,1.1,2.6);
      lamp.position.set(0,.88,.28); tug.add(lamp);
    } finally { draco.dispose(); }
  }

  update(s:ZeroGPhysics,now:number) {
    const t=s.elapsed, input=s.lastInput;
    this.scope.update(s,now);
    this.tug.position.copy(s.position); this.tug.quaternion.copy(s.orientation);
    this.station.rotation.z=s.stationAngle;
    this.bay.emissiveIntensity=3+2*Math.sin(3*t);
    this.beacon.emissiveIntensity=5+4*Math.sin(5*t);
    this.beacon.emissive.set(0xff9e22).lerp(cyan,.5+.5*Math.sin(t*3));
    this.glow.emissiveIntensity=1.5+s.throttle*6;
    this.pods.forEach((p,i)=>{
      const c=s.capsules[i];
      p.visible=!c.captured;
      p.position.copy(c.position); p.rotation.set(.23*Math.sin(t+i),t*.24+i,.3*Math.cos(t*.5+i));
    });
    this.wings.forEach((w,i)=>{
      w.position.copy(s.wings[i].position); w.quaternion.copy(s.wings[i].rotation);
    });
    this.sticks[0].rotation.set(input.thrust*.29,0,input.strafe*.24);
    this.sticks[1].rotation.set(input.pitch*.24,0,(input.yaw+input.roll)*.19);
    for(const e of this.engines){
      e.material.uniforms.time.value=t;
      e.scale.set(.42,.25+s.throttle*(3+.22*Math.sin(57*t)),.42);
    }
    this.jets.forEach((j,i)=>{
      j.visible=s.jets>.025;
      j.material.uniforms.time.value=t;
      j.scale.set(.105,s.jets*(1.15+.35*Math.sin(40*t+i)),.105);
    });
    this.beam.forEach((b,i)=>{
      b.visible=s.beam;
      if(!s.beam)return;
      b.position.set(0,-.485,2.31).applyQuaternion(s.orientation).add(s.position);
      const d=this.direction.subVectors(s.target,b.position);
      const r=i===0?.74:.105;
      b.scale.set(r,d.length(),r);
      b.quaternion.setFromUnitVectors(up,d.normalize());
      b.material.uniforms.time.value=t;
    });
  }
}
const cyan=new T.Color(0x23dfff);
