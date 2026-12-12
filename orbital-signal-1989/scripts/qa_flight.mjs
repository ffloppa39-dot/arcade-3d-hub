// End-to-end control test. The pilot reads telemetry and presses the same keys as a player.
import { chromium } from 'playwright';
import { preview } from 'vite';
import { mkdir,writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import assert from 'node:assert/strict';

process.env.TMPDIR=resolve('.qa-tmp');
await mkdir(process.env.TMPDIR,{recursive:true});
const server=await preview({preview:{host:'127.0.0.1',port:0,open:false}});
const url='http://127.0.0.1:'+server.httpServer.address().port+'/';
let browser;
try {
  browser=await chromium.launch({
    executablePath:'/Users/bo/Library/Caches/ms-playwright/chromium-1223/chrome-mac-x64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing',
    args:['--use-gl=angle','--use-angle=metal','--ignore-gpu-blocklist','--enable-webgl']
  });
  const page=await browser.newPage({viewport:{width:1280,height:800}});
  const errors=[];
  page.on('console',m=>{if(m.type()==='error')errors.push(m.text())});
  page.on('pageerror',e=>errors.push(e.message));
  page.on('requestfailed',r=>errors.push(r.url()));
  await page.goto(url);
  await page.waitForFunction(()=>window.__ORBITAL__);
  await page.keyboard.press('f');
  const held=new Set();
  async function set(key,down){
    if(held.has(key)===down)return;
    if(down){await page.keyboard.down(key);held.add(key)}
    else{await page.keyboard.up(key);held.delete(key)}
  }
  const route=[];
  let last='';
  while(true){
    const s=await page.evaluate(()=>window.__ORBITAL__.getTelemetry());
    if(s.target+s.phase!==last){
      last=s.target+s.phase;
      route.push(s);
      console.log(last,s.elapsed.toFixed(2),s.hull);
    }
    assert(s.elapsed<110 && s.phase!=='failed');
    if(s.phase==='complete')break;
    const aligned=s.bearing[2]/Math.hypot(...s.bearing)>.972;
    const lock=s.range<=(s.phase==='return'?22:18);
    await set('w',!lock&&aligned);
    await set('Space',lock);
    await page.waitForTimeout(35);
  }
  await set('Space',false);
  assert.equal(route.at(-1).signals,6);
  assert.deepEqual(errors,[]);
  await page.click('#free');
  assert.equal(await page.evaluate(()=>window.__ORBITAL__.getTelemetry().phase),'free');
  await writeFile('qa_screenshots/flight.json',JSON.stringify({route,errors,freeFlight:true},null,2)+'\n');
} finally {
  await browser?.close();
  await server.close();
}
