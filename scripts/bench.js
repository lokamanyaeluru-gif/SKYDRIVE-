'use strict';
// Latency benchmark with mock providers (no network, no keys).
// Measures opensky's own overhead: planner, plan cache, frame diff/dedupe,
// computer-use loop (mock vision+hands, adaptive settle vs fixed settle),
// provider race. Real brain latency (Gemini/OpenCode) is on top of this.
const { performance } = require('perf_hooks');
const fs = require('fs'); const os = require('os'); const path = require('path');
const planner = require('../src/agent/planner');
const providers = require('../src/agent/providers');
const vision = require('../src/agent/vision');
const speed = require('../src/agent/speed');
const safety = require('../src/agent/safety');
const { runComputerUse } = require('../src/agent/computer-use');
const audio = require('../src/agent/audio');
const a11y = require('../src/agent/accessibility');
const displays = require('../src/agent/displays');
const { ScreenWatcher } = require('../src/agent/watcher');

async function bench(name, n, fn){
  // warmup
  await fn(0);
  const t0 = performance.now();
  for(let i=0;i<n;i++) await fn(i);
  const total = performance.now()-t0;
  return {name, n, total_ms:Math.round(total*10)/10,
    per_op_ms:Math.round(total/n*1000)/1000};
}
function frame(v){
  const bitmap = Buffer.alloc(960*540*4, v);
  return {dataUrl:'data:image/jpeg;base64,'+Buffer.from([v]).toString('base64'),
    width:960, height:540, bitmap, hash:'h'+v,
    display:{bounds:{x:0,y:0,width:1920,height:1080}, scaleFactor:1}};
}
(async()=>{
  const rows = [];
  rows.push(await bench('mockPlan (chained)', 2000,
    ()=>planner.mockPlan('open https://example.com and then list files')));
  const a = frame(10), b = frame(10); b.bitmap = Buffer.from(a.bitmap); b.bitmap.fill(220, 0, 8000);
  rows.push(await bench('diffFrames 960x540 bitmap+region', 300, ()=>vision.diffFrames(a,b)));
  const deduper = new speed.FrameDeduper();
  rows.push(await bench('frame dedupe (same frame)', 2000, ()=>deduper.shouldSend(a)));
  rows.push(await bench('parseVisionActions batch', 2000,
    ()=>vision.parseVisionActions('{"actions":[{"action":"click","x":500,"y":500},{"action":"type_text","text":"hi"},{"action":"press_key","key":"Enter"}]}')));

  // Plan cache: mock Gemini fetch (20ms simulated brain), 2nd call = hit.
  const root = fs.mkdtempSync(path.join(os.tmpdir(),'opensky-bench-'));
  let fetchCalls = 0;
  const fetchFn = async()=>{ fetchCalls++; await speed.sleep(20);
    return {status:200, json:async()=>({candidates:[{content:{parts:[{text:'[{"action":"chat","risk":"low","label":"Reply","text":"hi"}]'}]}}]})}; };
  const env = {GEMINI_API_KEY:'bench-fake-key'};
  providers._planCache.clear();
  let t0 = performance.now();
  await providers.planWithProviders('bench prompt unique', {env, fetchFn});
  const coldMs = performance.now()-t0;
  t0 = performance.now();
  const hit = await providers.planWithProviders('bench prompt unique', {env, fetchFn});
  const hitMs = performance.now()-t0;
  rows.push({name:'plan cold (mock brain 20ms)', n:1, total_ms:Math.round(coldMs*10)/10, per_op_ms:Math.round(coldMs*1000)/1000});
  rows.push({name:`plan cache hit (cached=${!!hit.cached}, fetchCalls=${fetchCalls})`, n:1,
    total_ms:Math.round(hitMs*10)/10, per_op_ms:Math.round(hitMs*1000)/1000});

  // Computer-use loop: mock vision returns batch of 3, screen changes fast.
  async function cuRun(settleMs, label){
    safety.clearStop();
    let fi = 0;
    const frames = [frame(10), frame(220), frame(230)];
    const start = performance.now();
    const r = await runComputerUse({instruction:'click, type, enter'}, {
      root, approvedSessionSteps:10, settleMs, env:{},
      observe: async()=>frames[Math.min(fi++, frames.length-1)],
      decideVision: async(f,h)=> h.length
        ? {action:{action:'done',reason:'visible'}, brain:'mock', brainMs:1}
        : {action:{action:'click',x:500,y:500}, brain:'mock', brainMs:1,
           actions:[{action:'click',x:500,y:500},{action:'type_text',text:'hi'},{action:'press_key',key:'Enter'}]},
      performGesture: async()=>({ok:true, backend:'mock'})});
    const ms = performance.now()-start;
    rows.push({name:label+` (ok=${r.ok}, actions=${r.history.length})`, n:1,
      total_ms:Math.round(ms*10)/10, per_op_ms:Math.round(ms*1000)/1000});
    return r;
  }
  await cuRun(450, 'CU batch-of-3, settle budget 450ms adaptive');
  await cuRun(0, 'CU batch-of-3, settle 0 (floor)');

  // Provider race: slow 60ms vs fast 10ms.
  t0 = performance.now();
  const race = await speed.raceProviders([
    {name:'slow', run:async()=>{ await speed.sleep(60); return 'slow'; }},
    {name:'fast', run:async()=>{ await speed.sleep(10); return 'fast'; }}]);
  rows.push({name:`provider race winner=${race.winner}`, n:1,
    total_ms:Math.round((performance.now()-t0)*10)/10,
    per_op_ms:Math.round((performance.now()-t0)*1000)/1000});

  // v0.6: audio PCM, a11y snap, display mapping, watcher ingest
  const mic = new Float32Array(4096).fill(0.25);
  rows.push(await bench('mic PCM 4096@48k -> 16k base64', 2000,
    ()=>audio.micChunkToLivePart(mic, 48000)));
  const els = Array.from({length:200},(_,i)=>({name:'el'+i,role:'Button',
    x:(i%20)*50,y:Math.floor(i/20)*50,width:40,height:40,cx:(i%20)*50+20,cy:Math.floor(i/20)*50+20}));
  rows.push(await bench('a11y snap (200 elements)', 2000,
    ()=>a11y.snapToElement({action:'click',x:500,y:250}, els, {bounds:{x:0,y:0,width:1000,height:1000}})));
  const dlist = displays.normalizeDisplays([
    {id:2,bounds:{x:-1920,y:0,width:1920,height:1080}},
    {id:1,bounds:{x:0,y:0,width:2560,height:1440},scaleFactor:1.25}],1);
  rows.push(await bench('multi-monitor global->norm', 5000,
    ()=>displays.globalToNorm(dlist,-960,540)));
  const watcher = new ScreenWatcher({enabled:true, minIntervalMs:0, cooldownMs:0});
  let wi=0; const wf=[frame(10),frame(220)];
  rows.push(await bench('watcher ingest (diff+guard)', 200,
    ()=>watcher.ingest(wf[wi++%2], Date.now()+wi*10000)));

  console.log('\nopensky bench (mock providers, local overhead only)\n');
  console.log('benchmark'.padEnd(52), 'n'.padStart(6), 'total ms'.padStart(10), 'per-op ms'.padStart(10));
  for(const r of rows)
    console.log(r.name.padEnd(52), String(r.n).padStart(6),
      String(r.total_ms).padStart(10), String(r.per_op_ms).padStart(10));
  console.log('\nNote: real step latency = this overhead + brain round-trip');
  console.log('(Gemini Flash REST ~1-3s typical, OpenCode free CLI ~2-8s,');
  console.log('Gemini Live / OpenCode serve remove per-step spawn/connect).');
  fs.rmSync(root, {recursive:true, force:true});
})().catch(e=>{ console.error(e); process.exit(1); });
