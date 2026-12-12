import './ui/styles.css';
import { Vector3 } from 'three';
import { SpaceAudio } from './audio/SpaceAudio';
import { SpaceInput, type Action } from './input/SpaceInput';
import { CAMERAS, type CameraMode } from './physics/SpaceCameraRig';
import { ZeroGPhysics } from './physics/ZeroGPhysics';
import { SpaceEngine, type Preset } from './graphics/SpaceEngine';
import { RetroHud, choices, defaults, el, type Settings } from './ui/RetroHud';

const key='orbital.signal.1989.v1';
const config={...defaults};
function valid(k:keyof Settings,v:unknown){
  return typeof defaults[k]==='boolean'?typeof v==='boolean':(choices[k] as readonly unknown[]).includes(v);
}
try{
  const saved=JSON.parse(localStorage.getItem(key)??'{}');
  for(const k of Object.keys(defaults) as (keyof Settings)[])if(valid(k,saved[k]))Object.assign(config,{[k]:saved[k]});
}catch{}

async function start(){
  const s=new ZeroGPhysics(),audio=new SpaceAudio();
  const canvas=el('game-canvas') as HTMLCanvasElement;
  const hud=new RetroHud(action,change,()=>{
    s.reset(); s.sas=config.sas; openDrawer(false);
  },()=>{s.freeFlight();input.reset()});
  const engine=new SpaceEngine(canvas,s);
  await engine.load();
  const input=new SpaceInput(canvas,engine.rig,action,()=>audio.unlock());
  let paused=false;
  function openDrawer(open=true){
    paused=input.suspended=open;
    input.reset();
    el('drawer').hidden=!open;
    el('hud').hidden=open;
    audio.fade(open);
  }
  function change<K extends keyof Settings>(k:K,v:Settings[K]){
    if(!valid(k,v))return;
    config[k]=v;
    if(k==='quality')engine.setQuality(config.quality);
    if(k==='camera')engine.rig.setCamera(config.camera);
    if(k==='vhs')engine.vhs=config.vhs;
    if(k==='sas')s.sas=config.sas;
    if(k==='mute')audio.setMuted(config.mute);
    hud.sync(config);
    try{localStorage.setItem(key,JSON.stringify(config))}catch{}
  }
  function action(a:Action){
    switch(a){
      case 'camera':change('camera',CAMERAS[(CAMERAS.indexOf(config.camera)+1)%CAMERAS.length]);break;
      case 'sas':case 'mute':case 'vhs':change(a,!config[a]);break;
      case 'track':s.tracking=!s.tracking;break;
      case 'hud':el('hud').hidden=!el('hud').hidden;break;
      case 'escape':case 'systems':openDrawer(!paused);
    }
  }
  s.sas=config.sas; audio.muted=config.mute;
  engine.setQuality(config.quality);
  engine.rig.setCamera(config.camera);
  engine.vhs=config.vhs;
  hud.sync(config);
  s.onEvent=ev=>{
    if(ev.type==='capture'){
      audio.play('capture_chime');hud.notify(ev.id+' DECODED');
    } else if(ev.type==='collision'){
      audio.play('hull_clang',ev.strength);hud.notify('IMPACT / '+ev.body);
    } else if(ev.type==='complete')audio.play('dock_complete');
    else if(ev.type==='restart')hud.notify('SYSTEMS ONLINE');
  };
  window.addEventListener('resize',()=>{engine.resize();hud.sync(config)});
  document.addEventListener('visibilitychange',()=>{audio.visibility(document.hidden); input.reset()});
  let last=performance.now();
  function frame(now:number){
    const dt=paused?0:Math.max(0,Math.min(.125,(now-last)/1000));
    last=now;
    if(!paused)s.step(input.sample(),dt);
    engine.render(dt,now/1000);
    hud.update(s,engine);
    audio.update(s.throttle,s.jets,s.lock,s.range,-s.localBearing.x/Math.max(1,s.range),!s.finished&&!paused);
    requestAnimationFrame(frame);
  }
  frame(last);
  el('loading').hidden=true;
  Object.assign(window,{__ORBITAL__:{
    setCamera:(c:CameraMode)=>change('camera',c),
    setQuality:(q:Preset)=>change('quality',q),
    setVhs:(v:boolean)=>change('vhs',v),
    teleportTo:(x:number|string|number[],y=0,z=0)=>{
      const pod=s.capsules.find(c=>c.id===x);
      if(pod)s.teleport(pod.position.clone().add(new Vector3(0,0,12)));
      else if(x==='ZARYA-7')s.teleport(new Vector3(0,0,20));
      else if(typeof x==='number')s.teleport(new Vector3(x,y,z));
      else if(Array.isArray(x)&&x.length===3&&x.every(Number.isFinite))s.teleport(new Vector3(...x));
    },
    openDrawer,
    getStats:()=>({...engine.stats,audio:audio.stats,paused}),
    getTelemetry:()=>({position:s.position.toArray(),velocity:s.velocity.toArray(),range:s.range,
      bearing:s.localBearing.toArray(),target:s.targetId,phase:s.phase,signals:s.count,hull:s.hull,
      lock:s.lock,beam:s.beam,sas:s.sas,tracking:s.tracking,elapsed:s.elapsed,relativeSpeed:s.relativeSpeed})
  }});
}
start().catch(error=>{
  el('loading').textContent='SYSTEM FAILURE / '+error.message;
  console.error(error);
});
