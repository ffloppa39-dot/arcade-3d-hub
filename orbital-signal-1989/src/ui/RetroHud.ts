import { Vector3 } from 'three';
import { CAMERAS, type CameraMode } from '../physics/SpaceCameraRig';
import { CAPTURE_RADIUS, CAPTURE_SECONDS, type ZeroGPhysics } from '../physics/ZeroGPhysics';
import { presets, type Preset, type SpaceEngine } from '../graphics/SpaceEngine';
import type { Action, TouchMode } from '../input/SpaceInput';

export interface Settings {
  quality:Preset; camera:CameraMode; vhs:boolean; sas:boolean; touch:TouchMode; mute:boolean;
}
export const defaults:Settings={quality:'auto',camera:'chase',vhs:true,sas:true,touch:'auto',mute:false};
export const choices={
  quality:presets,camera:CAMERAS,vhs:['VHS 1989','Clean'],sas:['On','Off'],touch:['auto','on','off'],mute:['Muted','On']
};
const labels={quality:'Graphics',camera:'Camera',vhs:'Video',sas:'SAS dampener',touch:'Touch',mute:'Audio'};
export const el=(id:string)=>document.getElementById(id)!;
const write=(id:string,value:string)=>{
  const node=el(id);
  if(node.textContent!==value)node.textContent=value;
};
const keys=Object.keys(choices) as (keyof Settings)[];
const holds=[['KeyQ','↶'],['ShiftLeft','▲'],['KeyE','↷'],['KeyA','◀'],['ControlLeft','▼'],['KeyD','▶']];

export class RetroHud {
  private aim=new Vector3();
  private message='';
  private until=0;
  private compact=false;

  constructor(action:(a:Action)=>void,change:(key:keyof Settings,value:Settings[keyof Settings])=>void,
    restart:()=>void,free:()=>void){
    el('ui-root').innerHTML=`
    <main id="hud">
      <header>
        <div class="brand"><svg width="44" height="38" viewBox="0 0 44 38" fill="none" stroke="currentColor" stroke-width="2">
          <circle cx="22" cy="19" r="14"/><ellipse cx="22" cy="19" rx="22" ry="5" transform="rotate(-31 22 19)"/>
          <path d="M12 14h22M9 18h25M10 22h19M13 26h11"/></svg>
          <div>ORBITAL SIGNAL<small>VOSKHOD–89 &nbsp; // &nbsp; SATURN</small></div></div>
        <nav><span id="perf"></span><button data-action="vhs" id="vhs"></button><button data-action="camera" id="camera"></button><button data-action="systems">☰ SYSTEMS</button></nav>
      </header>
      <div id="marker"><i></i></div>
      <section id="flight" class="panel"><div class="row"><span>VELOCITY</span><button id="sas" data-action="sas"></button></div>
        <strong id="speed"></strong> M/S<div class="meter"><div id="tach"></div></div>
        <div class="row"><span id="hull"></span><span id="axis"></span></div>
      </section>
      <section id="objective" class="panel"><div class="row"><span id="id"></span><span id="freq"></span></div>
        <strong id="range"></strong> M
        <div class="row"><span id="signals"></span><div id="lights">${'<b></b>'.repeat(6)}</div></div>
      </section>
      <div id="guide"><div id="status"></div><div id="progress"></div><small id="help"></small></div>
      <div id="touch"><div id="flight-pad"><div class="knob"></div></div>
        <div id="buttons">${holds.map(([key,glyph])=>`<button data-hold="${key}">${glyph}</button>`).join('')}
        <button data-action="track" id="track">FIND</button><button data-hold="Space" id="lock">LOCK</button></div>
      </div>
    </main>
    <aside id="drawer" hidden>
      <div class="row"><h2>01 / SYSTEMS</h2><button id="close" data-action="systems">✕</button></div>
      ${keys.map(k=>`<label>${labels[k]}<select id="set-${k}">${choices[k].map(v=>`<option>${v}</option>`).join('')}</select></label>`).join('')}
      <h3>FLIGHT MANUAL</h3>
      <p>Match drift below 3.65 m/s. Hold LOCK within ${CAPTURE_RADIUS} m for ${CAPTURE_SECONDS} s. Recover six signals, then hold LOCK within 22 m of the relay.</p>
      <p>W/S thrust · A/D strafe · Shift/Ctrl lift · Q/E roll · Drag / arrows steer · F track · Space brake / lock</p>
      <p>Pad thrust / yaw · Drag to aim · FIND auto-track · Orbit drag / pinch / wheel</p>
      <p>C camera · Z SAS · V video · M sound · H HUD · P pause</p>
      <button id="restart">RESTART MISSION</button>
    </aside>
    <section id="end" hidden><h2 id="result"></h2><button id="replay">NEW MISSION</button> <button id="free">FREE FLIGHT</button></section>
    <div id="loading">ORBITAL SIGNAL &nbsp; // &nbsp; INITIALIZING…</div>`;
    document.querySelectorAll<HTMLButtonElement>('[data-action]').forEach(b=>b.onclick=()=>{
      b.blur();action(b.dataset.action as Action);
    });
    for(const k of keys){
      const select=el('set-'+k) as HTMLSelectElement;
      select.onchange=()=>{
        change(k,typeof defaults[k]==='boolean'?select.selectedIndex===0:select.value as Settings[keyof Settings]);
        select.blur();
      };
    }
    el('restart').onclick=el('replay').onclick=restart;
    el('free').onclick=free;
  }

  sync(p:Settings){
    keys.forEach(k=>{
      const select=el('set-'+k) as HTMLSelectElement;
      if(typeof p[k]==='boolean')select.selectedIndex=p[k]?0:1;
      else select.value=String(p[k]);
    });
    this.compact=p.touch==='on'||(p.touch==='auto'&&(navigator.maxTouchPoints>0||matchMedia('(pointer:coarse)').matches));
    el('hud').classList.toggle('touch',this.compact);
    el('hud').classList.toggle('cockpit',p.camera==='cockpit');
    write('vhs',p.vhs?'VHS 1989':'CLEAN');
    write('camera',p.camera.toUpperCase());
    write('sas',p.sas?'SAS ON':'SAS OFF');
    el('sas').classList.toggle('off',!p.sas);
  }

  notify(text:string){this.message=text;this.until=performance.now()+1900}

  update(s:ZeroGPhysics,e:SpaceEngine){
    const dock=!s.selected;
    write('perf',e.fps+' FPS / '+e.quality.toUpperCase());
    write('speed',s.velocity.length().toFixed(1));
    write('range',s.range.toFixed(1));
    write('id',dock?'ZARYA-7 DOCK':s.targetId);
    write('freq',s.selected?s.selected.frequency.toFixed(2)+' MHz':'');
    write('hull','HULL '+s.hull+'%');
    write('axis',s.tracking?'TRACK':'MANUAL');
    write('signals','SIGNALS '+s.count+' / 6');
    el('tach').style.width=Math.min(100,s.velocity.length()/24*100)+'%';
    Array.from(el('lights').children).forEach((b,i)=>b.classList.toggle('on',i<s.count));
    const close=s.range<=(dock?22:CAPTURE_RADIUS);
    const key=this.compact?'LOCK':'SPACE';
    const hint=s.phase==='free'?'FREE FLIGHT':s.docking?'DOCKING':s.beam?'CAPTURE '+Math.round(s.lock*100)+'%':
      s.braking?'BRAKING':close?'HOLD '+key+' / '+(dock?'DOCK':'CAPTURE'):
      dock?'RETURN TO ZARYA-7':s.tracking?'TRACKING '+s.targetId:'INTERCEPT '+s.targetId;
    write('status',performance.now()<this.until?this.message:hint);
    write('help',this.compact?(close?'HOLD TO ENGAGE':'DRAG TO AIM'):(close?'MATCH DRIFT  /  ΔV '+s.relativeSpeed.toFixed(1)+' M/S':'W S  THRUST   ·   F  TRACK   ·   SPACE  BRAKE'));
    write('lock',close?(dock?'DOCK':'LOCK'):'BRAKE');
    write('track',s.tracking?'AUTO':'FIND');
    el('progress').style.width=100*s.lock+'%';
    const m=el('marker'),cam=e.rig.camera;
    this.aim.copy(s.target).project(cam);
    const sign=this.aim.z>1?-1:1;
    const x=this.aim.x*innerWidth*.5*sign,y=-this.aim.y*innerHeight*.5*sign;
    const edge=Math.max(Math.abs(x)/(innerWidth*.5-30),Math.abs(y)/Math.max(35,innerHeight*.5-105));
    const factor=sign<0?Math.max(1e-12,edge):Math.max(1,edge);
    m.hidden=s.phase==='free'||s.finished||!Number.isFinite(factor);
    m.style.transform=`translate(${x/factor}px,${y/factor}px)`;
    m.classList.toggle('edge',factor>1||sign<0);
    m.style.setProperty('--angle',Math.atan2(y,x)+'rad');
    el('hud').classList.toggle('finished',s.finished);
    el('end').hidden=!s.finished;
    if(s.finished){
      write('result',s.phase==='complete'?'SIGNAL TRANSMITTED':'HULL BREACH');
      el('free').hidden=s.phase!=='complete';
    }
  }
}
