'use strict';
// v0.5 speed tests: Gemini-first, plan cache, race, frame dedupe/crop,
// batch actions, adaptive settle, OpenCode serve reuse/fallback,
// Gemini Live skeleton, bench smoke.
const assert = require('assert');
const fs = require('fs'); const os = require('os'); const path = require('path');
const http = require('http');
const speed = require('../src/agent/speed');
const vision = require('../src/agent/vision');
const providers = require('../src/agent/providers');
const planner = require('../src/agent/planner');
const opencode = require('../src/agent/opencode');
const geminiLive = require('../src/agent/gemini-live');
const safety = require('../src/agent/safety');
const tools = require('../src/agent/tools');
const { FrameSampler, maxWidth, jpegQuality } = require('../src/agent/stream');
const { runComputerUse } = require('../src/agent/computer-use');

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'opensky-v05-'));
function frame(v, extra){
  const bitmap = Buffer.alloc(100*100*4, v);
  return {dataUrl:'data:image/jpeg;base64,'+Buffer.from([v]).toString('base64'),
    width:100, height:100, bitmap, hash:'h'+v,
    display:{bounds:{x:0,y:0,width:1000,height:1000}, scaleFactor:1}, ...(extra||{})};
}
(async()=>{
  // --- frame pipeline defaults ---
  assert.strictEqual(maxWidth({}), 960);
  assert.strictEqual(speed.captureWidth({}), 960);
  assert.strictEqual(jpegQuality({}), 0.6);
  assert.strictEqual(jpegQuality({OPENSKY_JPEG_QUALITY:'80'}), 0.8);
  assert.strictEqual(jpegQuality({OPENSKY_JPEG_QUALITY:'0.45'}), 0.45);
  const sampler = new FrameSampler({fps:30, env:{}});
  assert.strictEqual(sampler.offer(frame(1), 1000).accept, true);
  assert.strictEqual(sampler.offer(frame(1), 1100).reason, 'duplicate-frame');
  assert.strictEqual(sampler.stats().skipped_duplicate, 1);

  // --- diff change region + crop remap ---
  const a = frame(0), b = frame(0); b.bitmap = Buffer.from(a.bitmap);
  for(let y=40;y<60;y++) for(let x=40;x<60;x++){ const i=(y*100+x)*4; b.bitmap[i]=255; }
  const diff = vision.diffFrames(a, b);
  assert.strictEqual(diff.screen_changed, true);
  assert.ok(diff.region && diff.region.x < 400 && diff.region.x2 > 600, JSON.stringify(diff.region));
  assert.deepStrictEqual(
    vision.remapCropAction({action:'click',x:500,y:500},{x:200,y:200,x2:600,y2:600}),
    {action:'click',x:400,y:400});

  // --- batch parsing ---
  const batch = vision.parseVisionActions(
    '{"actions":[{"action":"click","x":1,"y":2},{"action":"type_text","text":"hi"},{"action":"press_key","key":"Enter"},{"action":"done"},{"action":"click","x":9}]}');
  assert.strictEqual(batch.length, 4); // stops at done
  assert.strictEqual(vision.parseVisionActions('[{"action":"click","x":1}]').length, 1);
  assert.strictEqual(vision.parseVisionAction('{"action":"click","x":5}').x, 5);

  // --- adaptive settle: returns on change, not full timeout ---
  let polls = 0;
  const settled = await speed.adaptiveSettle({
    before: frame(1), timeoutMs: 5000, pollMs: 5, minMs: 0,
    observe: async()=> frame(++polls >= 3 ? 2 : 1),
    diffFn: (x,y)=>({screen_changed:x.hash!==y.hash, diff_ratio:x.hash!==y.hash?1:0})});
  assert.strictEqual(settled.changed, true);
  assert.ok(settled.waitedMs < 1000, 'adaptive settle waited '+settled.waitedMs);
  const settledTimeout = await speed.adaptiveSettle({
    before: frame(1), timeoutMs: 30, pollMs: 5, minMs: 0,
    observe: async()=>frame(1),
    diffFn: ()=>({screen_changed:false, diff_ratio:0})});
  assert.strictEqual(settledTimeout.changed, false);

  // --- plan cache + Gemini-first + race ---
  assert.deepStrictEqual(
    providers.configuredProviders({GEMINI_API_KEY:'k', OPENSKY_PROVIDERS:'opencode,gemini',
      OPENSKY_OPENCODE:'on', PATH:process.env.PATH})[0], 'gemini');
  assert.deepStrictEqual(
    providers.configuredProviders({GEMINI_API_KEY:'k', OPENSKY_PROVIDER:'opencode',
      OPENSKY_OPENCODE:'on', PATH:process.env.PATH})[0], 'opencode');
  providers._planCache.clear();
  let fetchCalls = 0;
  const fetchFn = async()=>{ fetchCalls++;
    return {status:200, json:async()=>({candidates:[{content:{parts:[{text:'[{"action":"chat","risk":"low","label":"Reply","text":"hi"}]'}]}}]})}; };
  const envG = {GEMINI_API_KEY:'fake-test-key'};
  let r = await providers.planWithProviders('unique speed prompt', {env:envG, fetchFn});
  assert.strictEqual(r.brain, 'gemini'); assert.strictEqual(fetchCalls, 1);
  r = await providers.planWithProviders('unique speed prompt', {env:envG, fetchFn});
  assert.strictEqual(r.cached, true); assert.strictEqual(fetchCalls, 1, 'cache hit must not call brain');
  assert.ok(providers._planCache.stats().hits >= 1);
  // speculative preplan reuse
  await planner.preplan('status please now');
  r = await planner.plan('status please now');
  assert.strictEqual(r.cached, true);
  // race: fast wins, loser aborted
  let loserAborted = false;
  const race = await speed.raceProviders([
    {name:'slow', run:(signal)=>new Promise((res,rej)=>{
      const t=setTimeout(()=>res('slow'), 200);
      if(signal) signal.addEventListener('abort', ()=>{ loserAborted=true; clearTimeout(t); rej(new Error('aborted')); }); })},
    {name:'fast', run:async()=>{ await speed.sleep(10); return 'fast'; }}]);
  assert.strictEqual(race.winner, 'fast'); assert.strictEqual(race.value, 'fast');
  await speed.sleep(20); assert.strictEqual(loserAborted, true);
  // race via providers env gate
  providers._planCache.clear(); providers._cooldownUntil.clear();
  r = await providers.planWithProviders('race prompt unique',
    {env:{...envG, OPENSKY_PROVIDER_RACE:'1', OPENROUTER_API_KEY:'k2'}, fetchFn});
  assert.strictEqual(r.brain, 'gemini');

  // --- CU batch execution: 3 actions, one diff proof ---
  safety.clearStop();
  let decideCalls = 0; const performed = [];
  r = await runComputerUse({instruction:'click type enter'}, {
    root, approvedSessionSteps:10, settleMs:50, env:{},
    observe: async()=> frame(performed.length ? 2 : 1),
    decideVision: async()=>{ decideCalls++;
      return decideCalls===1
        ? {action:{action:'click',x:500,y:500}, brain:'mock', brainMs:3,
           actions:[{action:'click',x:500,y:500},{action:'type_text',text:'hi'},{action:'press_key',key:'Enter'}]}
        : {action:{action:'done',reason:'visible'}, brain:'mock', brainMs:2}; },
    performGesture: async(g)=>{ performed.push(g.action); return {ok:true, backend:'mock'}; }});
  assert.strictEqual(r.ok, true, r.message);
  assert.deepStrictEqual(performed, ['click','type_text','press_key']);
  assert.strictEqual(r.history.length, 3);
  assert.ok(r.history.every(h=>h.batch===3 && h.verified));
  assert.strictEqual(decideCalls, 2, 'batch must save brain calls');

  // --- Gemini Live skeleton with fake socket ---
  assert.strictEqual(geminiLive.enabled({GEMINI_API_KEY:'k'}), false);
  assert.strictEqual(geminiLive.enabled({GEMINI_API_KEY:'k', OPENSKY_GEMINI_LIVE:'1'}), true);
  const sent = [];
  class FakeWS {
    constructor(url){ this.url=url; this.readyState=0; this.handlers={}; }
    addEventListener(ev, fn){ this.handlers[ev]=fn;
      if(ev==='open') setTimeout(()=>{ this.readyState=1; fn(); }, 1); }
    send(data){ sent.push(JSON.parse(data));
      const msg = JSON.parse(data);
      if(msg.setup) setTimeout(()=>this.handlers.message({data:JSON.stringify({setupComplete:{}})}), 1);
      if(msg.realtimeInput) setTimeout(()=>this.handlers.message({data:JSON.stringify(
        {serverContent:{modelTurn:{parts:[{text:'{"action":"click","x":250,"y":750,"reason":"btn"}'}]}, turnComplete:true}})}), 1); }
    close(){ this.readyState=3; }
  }
  const liveEnv = {GEMINI_API_KEY:'fake-live-key', OPENSKY_GEMINI_LIVE:'1'};
  const liveText = await geminiLive.callVision(frame(1), 'click btn', liveEnv,
    {wsFactory:(url)=>new FakeWS(url)});
  assert.strictEqual(vision.parseVisionAction(liveText).x, 250);
  assert.strictEqual(sent[0].setup.generationConfig.responseModalities[0], 'TEXT');
  assert.ok(sent[1].realtimeInput.video.data, 'frame sent as realtimeInput video');
  assert.ok(!JSON.stringify(sent).includes('fake-live-key'), 'key must not be in messages');
  geminiLive.closeSingleton();
  // vision decision prefers gemini-live when enabled, falls back on failure
  r = await providers.decideVisionAction(frame(1), 'click btn', [],
    {env:liveEnv, wsFactory:(url)=>new FakeWS(url)});
  assert.strictEqual(r.brain, 'gemini-live'); assert.strictEqual(r.action.y, 750);
  geminiLive.closeSingleton();

  // --- OpenCode serve: external server reuse + fallback ---
  const binDir = path.join(root,'bin'); fs.mkdirSync(binDir, {recursive:true});
  const logFile = path.join(root,'oc-calls.log');
  const fake = `#!/usr/bin/env node
const fs=require('fs');
const a=process.argv.slice(2);
fs.appendFileSync(${JSON.stringify(logFile)}, JSON.stringify(a)+'\\n');
if(a[0]==='models'){ console.log('opencode/good-free\\n cost: {"input":0,"output":0}'); process.exit(0); }
if(a[0]==='run' && a.includes('--help')){ console.log('Usage: opencode run [message] --model <m> --server <url> --format json -f file'); process.exit(0); }
if(a[0]==='run'){
  if(process.env.FAKE_OC_FAIL_SERVER && (a.includes('--server')||a.includes('--attach'))){
    console.error('connect ECONNREFUSED to server'); process.exit(1); }
  console.log(JSON.stringify({type:'text',part:{text:'[{"action":"chat","risk":"low","label":"Reply","text":"via '+(a.includes('--server')?'server':'cli')+'"}]'}}));
  process.exit(0);
}
if(a[0]==='serve'){
  const port=Number(a[a.indexOf('--port')+1]||4096);
  require('http').createServer((req,res)=>{ res.writeHead(200,{'Content-Type':'application/json'}); res.end('{"ok":true}'); }).listen(port,'127.0.0.1');
  setInterval(()=>{}, 1000);
} else process.exit(1);
`;
  const bin = path.join(binDir,'opencode');
  fs.writeFileSync(bin, fake); fs.chmodSync(bin, 0o755);
  const ocEnv = {PATH:binDir+path.delimiter+(process.env.PATH||''),
    OPENSKY_WORKSPACE:path.join(root,'workspace-data'), OPENSKY_PROVIDER:'opencode'};
  fs.mkdirSync(ocEnv.OPENSKY_WORKSPACE, {recursive:true});
  opencode._discoveryCache.clear(); opencode._flagCache.clear(); opencode.stopServer();
  // auto-start serve child, reuse across two runs (one serve spawn)
  const port = 14096 + Math.floor(Math.random()*500);
  const envServe = {...ocEnv, OPENSKY_OPENCODE_PORT:String(port)};
  r = await opencode.runPrompt('hi', envServe, {});
  assert.strictEqual(r.viaServer, true, JSON.stringify(r));
  assert.ok(/via server/.test(r.text));
  r = await opencode.runPrompt('hi again', envServe, {});
  assert.strictEqual(r.viaServer, true);
  let calls = fs.readFileSync(logFile,'utf8').trim().split('\n').map(l=>JSON.parse(l));
  assert.strictEqual(calls.filter(c=>c[0]==='serve').length, 1, 'serve child spawned once');
  assert.ok(calls.filter(c=>c[0]==='run' && c.includes('--server')).length >= 2);
  assert.strictEqual(opencode.serverStatus().owned, true);
  opencode.stopServer();
  await speed.sleep(50);
  assert.strictEqual(opencode.serverStatus().running, false);
  // external server via OPENSKY_OPENCODE_SERVER
  const ext = http.createServer((req,res)=>{ res.writeHead(200); res.end('{}'); });
  await new Promise(res=>ext.listen(0,'127.0.0.1',res));
  const extUrl = 'http://127.0.0.1:'+ext.address().port;
  r = await opencode.runPrompt('hi external', {...ocEnv, OPENSKY_OPENCODE_SERVER:extUrl}, {});
  assert.strictEqual(r.viaServer, true); assert.strictEqual(r.serverUrl, extUrl);
  opencode.stopServer(); ext.close();
  // serve failure falls back to CLI spawn
  fs.writeFileSync(logFile,'');
  r = await opencode.runPrompt('hi fallback',
    {...ocEnv, OPENSKY_OPENCODE_SERVER:extUrl, FAKE_OC_FAIL_SERVER:'1'},
    {fetchFn: async()=>({status:200, ok:true})});
  assert.ok(/via cli/.test(r.text), r.text);
  assert.strictEqual(r.viaServer, false);
  opencode.stopServer();
  // serve off = plain CLI
  r = await opencode.runPrompt('hi cli', {...ocEnv, OPENSKY_OPENCODE_SERVE:'off'}, {});
  assert.strictEqual(r.viaServer, false); assert.ok(/via cli/.test(r.text));

  // --- status shows brain=gemini + last brain ms, never the key ---
  speed.latencyStats.clear(); speed.latencyStats.record('brain', 1234);
  r = await tools.execute({action:'status'}, {root, env:{GEMINI_API_KEY:'super-secret-fake'}});
  assert.ok(/brain=gemini/.test(r.message), r.message);
  assert.ok(/last brain ms: 1234/.test(r.message), r.message);
  assert.ok(!r.message.includes('super-secret-fake'), 'key must never appear in status');

  fs.rmSync(root, {recursive:true, force:true});
  console.log('v0.5 tests passed');
})().catch(e=>{ try{opencode.stopServer();}catch(_){} console.error(e); process.exit(1); });
