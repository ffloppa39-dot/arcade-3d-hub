import { chromium } from 'playwright';
import { preview } from 'vite';
import { mkdir,writeFile } from 'node:fs/promises';
import assert from 'node:assert/strict';
import { resolve } from 'node:path';
const tmp=resolve('.qa-tmp');
await mkdir(tmp,{recursive:true});
await mkdir('qa_screenshots',{recursive:true});
process.env.TMPDIR=tmp;
const executablePath='/Users/bo/Library/Caches/ms-playwright/chromium-1223/chrome-mac-x64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing';
const server=await preview({preview:{host:'127.0.0.1',port:0,open:false}});
const url='http://127.0.0.1:'+server.httpServer.address().port+'/';
let browser;
const report={errors:[],pageErrors:[],failed:[],fps:{},layouts:[],shots:[]};
try{
  browser=await chromium.launch({executablePath,headless:true,args:['--use-gl=angle','--use-angle=metal','--ignore-gpu-blocklist','--enable-webgl','--disable-background-timer-throttling']});
  const open=async (width,height,touch=false)=>{
    const p=await browser.newPage({viewport:{width,height},hasTouch:touch,isMobile:touch});
    p.on('console',m=>{
      if(m.type()==='error')report.errors.push(m.text());
      if(['error','warning'].includes(m.type()))console.log(m.type(),m.text());
    });
    p.on('pageerror',e=>{report.pageErrors.push(e.message);console.error(e)});
    p.on('requestfailed',r=>report.failed.push(r.url()));
    p.on('response',r=>{if(r.status()>=400)report.failed.push(r.url())});
    await p.goto(url);
    await p.waitForFunction(()=>window.__ORBITAL__||document.querySelector('#loading')?.textContent.includes('FAILURE'));
    assert(await p.evaluate(()=>!!window.__ORBITAL__));
    return p;
  };
  let p=await open(1440,900);
  const call=(name,...args)=>p.evaluate(([n,a])=>window.__ORBITAL__[n](...a),[name,args]);
  const settle=async()=>p.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(()=>resolve()))));
  const shot=async name=>{
    await settle();
    await p.screenshot({path:'qa_screenshots/'+name+'.png'});
    report.shots.push(name);
    console.log(name);
  };
  const layout=async()=>{
    const result=await p.evaluate(()=>{
      const rects=[...document.querySelectorAll('header,.panel,#guide,#flight-pad,#buttons')].map(e=>[e.id||e.tagName,e.getBoundingClientRect()]).filter(([,r])=>r.width);
      const problems=[];
      for(const [name,r] of rects){
        if(r.left<0||r.right>innerWidth||r.top<0||r.bottom>innerHeight)problems.push(name+' clipped');
        for(const [other,b] of rects)if(name!==other&&b.right>r.left&&b.left<r.right&&b.bottom>r.top&&b.top<r.bottom)problems.push(name+' '+other);
      }
      const camera=window.__ORBITAL__.getStats().camera;
      if(camera==='cockpit'&&innerWidth<innerHeight){
        for(const [name,r] of rects){
          if(r.top<innerHeight*.86 && r.bottom>innerHeight*.61)problems.push(name+' covers CRT');
        }
      }
      return {size:[innerWidth,innerHeight],camera,problems};
    });
    report.layouts.push(result);console.log(result);assert.deepEqual(result.problems,[]);
  };
  report.gpu=await p.evaluate(()=>{
    const gl=document.querySelector('canvas').getContext('webgl2');
    return gl.getParameter(gl.getExtension('WEBGL_debug_renderer_info').UNMASKED_RENDERER_WEBGL);
  });
  console.log(report.gpu);
  await p.mouse.click(660,410);
  await p.waitForFunction(()=>window.__ORBITAL__.getStats().audio.loaded===8);
  await p.waitForTimeout(2300);
  report.initial=await call('getStats');console.log(report.initial);
  assert.equal(report.initial.models.length,5);
  await layout();
  await call('setCamera','cockpit');
  await shot('01_cockpit_crt_vhs');
  const scope=await call('getStats');
  await p.waitForTimeout(2000);
  report.scopeHz=((await call('getStats')).scopeFrames-scope.scopeFrames)/2;
  assert(report.scopeHz>=12&&report.scopeHz<=17);
  await call('setCamera','close');await settle();
  assert.equal((await call('getStats')).camera,'close');
  await call('setCamera','chase');
  await shot('02_chase_saturn_rings');
  for(const [q,count] of Object.entries({low:350,medium:500,high:720,ultra:900})){
    await call('setQuality',q);
    await p.waitForTimeout(850);
    const stats=await call('getStats');
    assert.equal(stats.quality,q);assert.equal(stats.ice,count);
    report.fps[q]=await p.evaluate(()=>new Promise(resolve=>{
      let n=0;const start=performance.now();
      function tick(){n++;const dt=performance.now()-start;if(dt>=2200)resolve(+(n*1000/dt).toFixed(1));else requestAnimationFrame(tick)}
      requestAnimationFrame(tick);
    }));
    console.log(q,report.fps[q]);
  }
  await call('setCamera','orbit');
  await call('teleportTo','SIG-01');
  await p.keyboard.down('Space');
  await p.waitForFunction(()=>window.__ORBITAL__.getTelemetry().lock>.26);
  await shot('03_capture_beam_capsule');
  for(let i=1;i<=6;i++){
    if(i>1)await call('teleportTo','SIG-0'+i);
    await p.waitForFunction(n=>window.__ORBITAL__.getTelemetry().signals===n,i);
  }
  await p.keyboard.up('Space');
  await call('setCamera','chase');
  await call('teleportTo',0,0,45);
  await p.waitForTimeout(2100);
  await shot('04_zarya7_docking_ultra');
  await call('teleportTo','ZARYA-7');
  await p.keyboard.down('Space');
  await p.waitForFunction(()=>window.__ORBITAL__.getTelemetry().phase==='complete');
  await p.keyboard.up('Space');
  report.dock=await call('getTelemetry');console.log(report.dock);
  await p.click('#replay');
  await p.keyboard.press('v');
  assert.equal((await call('getStats')).vhs,false);
  await call('setCamera','orbit');
  await call('openDrawer',true);
  await shot('05_systems_clean_orbit');
  await p.selectOption('#set-sas',{index:1});
  await p.reload();
  await p.waitForFunction(()=>window.__ORBITAL__);
  const saved=await call('getStats');
  assert.equal(saved.camera,'orbit');assert.equal(saved.vhs,false);assert.equal(saved.preset,'ultra');
  assert.equal((await call('getTelemetry')).sas,false);
  await p.close();
  p=await open(390,844,true);
  await layout();
  await p.screenshot({path:tmp+'/portrait.png'});
  await call('setCamera','cockpit');await settle();
  await layout(); await p.screenshot({path:tmp+'/portrait-cockpit.png'});
  await p.tap('#track');assert((await call('getTelemetry')).tracking);
  await p.setViewportSize({width:844,height:390});
  await call('setCamera','cockpit');await settle();
  await layout();
  await shot('06_mobile_landscape_cockpit');
  const session=await p.context().newCDPSession(p);
  const pad=await p.locator('#flight-pad').boundingBox();
  await session.send('Input.dispatchTouchEvent',{type:'touchStart',touchPoints:[{x:pad.x+pad.width/2,y:pad.y+12}]});
  await p.waitForFunction(()=>window.__ORBITAL__.getTelemetry().range<28);
  await session.send('Input.dispatchTouchEvent',{type:'touchEnd',touchPoints:[]});
  await call('teleportTo','SIG-01');
  const lock=await p.locator('#lock').boundingBox();
  await session.send('Input.dispatchTouchEvent',{type:'touchStart',touchPoints:[{x:lock.x+20,y:lock.y+20}]});
  await p.waitForFunction(()=>window.__ORBITAL__.getTelemetry().signals===1);
  await session.send('Input.dispatchTouchEvent',{type:'touchEnd',touchPoints:[]});
  report.mobileCapture=await call('getTelemetry');
  await p.close();
  assert.deepEqual(report.errors,[]);assert.deepEqual(report.pageErrors,[]);assert.deepEqual(report.failed,[]);
  assert.match(report.gpu,/Metal/i);
}finally{
  await browser?.close();
  await server.close();
  await writeFile('qa_screenshots/report.json',JSON.stringify(report,null,2)+'\n');
  console.log(report.errors.length,report.pageErrors.length,report.failed.length);
}
