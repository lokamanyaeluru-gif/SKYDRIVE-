'use strict';
const assert = require('assert');
const fs = require('fs'); const os = require('os'); const path = require('path');
const audio = require('../src/agent/audio');
const geminiLive = require('../src/agent/gemini-live');
const { ScreenWatcher, relevanceScore } = require('../src/agent/watcher');
const a11y = require('../src/agent/accessibility');
const displays = require('../src/agent/displays');
const appApis = require('../src/agent/app-apis');
const { UndoStack, inverseFor } = require('../src/agent/undo');
const planner = require('../src/agent/planner');
const safety = require('../src/agent/safety');
const tools = require('../src/agent/tools');
const { runComputerUse } = require('../src/agent/computer-use');

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'opensky-v06-'));
fs.mkdirSync(path.join(root,'workspace-data'), {recursive:true});
function frame(v, extra){
  const bitmap = Buffer.alloc(100*100*4, v);
  return {dataUrl:'data:image/jpeg;base64,'+Buffer.from([v]).toString('base64'),
    width:100, height:100, bitmap, hash:'h'+v,
    display:{id:'1', bounds:{x:0,y:0,width:1000,height:1000}, scaleFactor:1}, ...(extra||{})};
}
class FakeWS {
  constructor(url, opts){ this.url=url; this.readyState=0; this.handlers={}; this.sent=[];
    this.opts=opts||{}; FakeWS.instances.push(this); }
  addEventListener(ev, fn){ this.handlers[ev]=fn;
    if(ev==='open') setTimeout(()=>{ this.readyState=1; fn(); }, 1); }
  emit(obj){ this.handlers.message({data:JSON.stringify(obj)}); }
  send(data){ const msg=JSON.parse(data); this.sent.push(msg);
    if(msg.setup) setTimeout(()=>{
      this.emit({sessionResumptionUpdate:{newHandle:'handle-123', resumable:true}});
      this.emit({setupComplete:{}});
    },1);
    if(msg.realtimeInput && msg.realtimeInput.text) setTimeout(()=>{
      this.emit({serverContent:{inputTranscription:{text:'click export'},
        outputTranscription:{text:'{"action":"click","x":10,"y":20}'},
        modelTurn:{parts:[{text:'{"action":"click","x":10,"y":20}'},
          {inlineData:{mimeType:'audio/pcm;rate=24000', data:audio.pcm16ToBase64(new Int16Array([0,1000,-1000]))}}]},
        turnComplete:true}});
    },1);
  }
  close(){ this.readyState=3; if(this.handlers.close) this.handlers.close(); }
}
FakeWS.instances = [];

(async()=>{
  // --- audio PCM ---
  const pcm = audio.floatToPcm16(new Float32Array([0,1,-1,0.5,2]));
  assert.deepStrictEqual([...pcm], [0,32767,-32768,16384,32767]);
  const back = audio.base64ToPcm16(audio.pcm16ToBase64(pcm));
  assert.deepStrictEqual([...back], [...pcm]);
  const resampled = audio.resampleLinear(new Float32Array(4800).fill(0.5), 48000, 16000);
  assert.strictEqual(resampled.length, 1600);
  const part = audio.micChunkToLivePart(new Float32Array(4800).fill(0.25), 48000);
  assert.strictEqual(part.mimeType, 'audio/pcm;rate=16000');
  assert.strictEqual(part.samples, 1600); assert.strictEqual(part.durationMs, 100);
  const q = new audio.PlaybackQueue({maxQueuedMs:1000});
  assert.strictEqual(q.enqueue(400, 0).accept, true);
  assert.strictEqual(q.enqueue(400, 0).delayMs, 400);
  assert.strictEqual(q.enqueue(400, 0).accept, false); // queue full
  const gen = q.flush(); assert.strictEqual(gen, 1);
  assert.strictEqual(q.enqueue(100, 0).accept, true); // barge-in flush

  // --- Gemini Live full duplex ---
  assert.strictEqual(geminiLive.audioReplyEnabled({}), false); // silent default
  assert.strictEqual(geminiLive.buildSetup({},'sys').setup.generationConfig.responseModalities[0], 'TEXT');
  assert.strictEqual(geminiLive.buildSetup({OPENSKY_LIVE_AUDIO_REPLY:'1'},'sys')
    .setup.generationConfig.responseModalities[0], 'AUDIO');
  const setupResume = geminiLive.buildSetup({},'sys',{resumeHandle:'h1'});
  assert.strictEqual(setupResume.setup.sessionResumption.handle, 'h1');
  const parsed = geminiLive.parseServerMessage(JSON.stringify({serverContent:{
    interrupted:true, inputTranscription:{text:'hi'}, outputTranscription:{text:'yo'},
    modelTurn:{parts:[{inlineData:{mimeType:'audio/pcm;rate=24000',data:'AA=='}}]},
    turnComplete:true}}));
  assert.strictEqual(parsed.interrupted, true);
  assert.strictEqual(parsed.audioParts.length, 1);
  assert.strictEqual(parsed.inputTranscript, 'hi');
  assert.strictEqual(geminiLive.parseServerMessage('{"goAway":{"timeLeft":"5s"}}').type, 'goAway');

  const heard=[]; const transcripts=[]; let interrupts=0;
  const client = new geminiLive.GeminiLiveClient(
    {GEMINI_API_KEY:'fake-key', OPENSKY_GEMINI_LIVE:'1', OPENSKY_LIVE_AUDIO_REPLY:'1'},
    {wsFactory:(url)=>new FakeWS(url), backoffMs:5,
     onAudio:(p)=>heard.push(p), onTranscript:(t)=>transcripts.push(t),
     onInterrupted:()=>interrupts++});
  await client.connect();
  assert.strictEqual(client.resumeHandle, 'handle-123');
  assert.strictEqual(client.status().audioReply, true);
  const text = await client.decide(frame(1), 'click export', part);
  assert.strictEqual(JSON.parse(text).action, 'click');
  const ws1 = FakeWS.instances[FakeWS.instances.length-1];
  const rt = ws1.sent.find(m=>m.realtimeInput && m.realtimeInput.text);
  assert.ok(rt.realtimeInput.video.data, 'frame sent');
  assert.ok(rt.realtimeInput.audio.data, 'audio sent with frame+text');
  assert.strictEqual(heard.length, 1, 'audio reply forwarded');
  assert.ok(transcripts.length >= 1);
  assert.ok(!JSON.stringify(ws1.sent).includes('fake-key'));
  await client.sendAudio(part);
  assert.strictEqual(client.stats.audioChunksSent, 2);
  const bi = await client.bargeIn();
  assert.strictEqual(bi.ok, true); assert.ok(interrupts >= 1);
  assert.ok(ws1.sent.some(m=>m.realtimeInput && m.realtimeInput.activityStart));
  // goAway -> reconnect with resume handle
  const before = FakeWS.instances.length;
  ws1.emit({goAway:{timeLeft:'1s'}});
  await new Promise(r=>setTimeout(r, 40));
  assert.ok(FakeWS.instances.length > before, 'reconnected after goAway');
  const ws2 = FakeWS.instances[FakeWS.instances.length-1];
  await new Promise(r=>setTimeout(r, 10));
  assert.strictEqual(ws2.sent[0].setup.sessionResumption.handle, 'handle-123');
  assert.strictEqual(client.reconnects, 1);
  client.close();

  // --- watcher: suggest only, guards ---
  assert.strictEqual(relevanceScore('Export finished', null).score, 2);
  const suggestions=[];
  const watcher = new ScreenWatcher({enabled:true, minIntervalMs:1000,
    cooldownMs:10000, onSuggest:(s)=>suggestions.push(s)});
  let r = await watcher.ingest(frame(0), 0);
  assert.strictEqual(r.reason, 'first-frame');
  r = await watcher.ingest(frame(255), 500); // idle guard
  assert.strictEqual(r.reason, 'idle-guard-interval');
  const changed = frame(0); changed.bitmap = Buffer.from(changed.bitmap);
  changed.bitmap.fill(255, 0, 20000); changed.hash='changed'; changed.text='Export finished';
  r = await watcher.ingest(changed, 2000);
  assert.ok(r.suggestion, JSON.stringify(r));
  assert.strictEqual(r.suggestion.advisoryOnly, true);
  assert.strictEqual(suggestions.length, 1);
  const changed2 = {...changed, hash:'changed2', text:'Download complete'};
  changed2.bitmap = Buffer.alloc(100*100*4, 200);
  r = await watcher.ingest(changed2, 4000); // cooldown
  assert.strictEqual(r.reason, 'suggestion-cooldown');
  assert.strictEqual(watcher.stats().suggestions, 1);
  const off = new ScreenWatcher({enabled:false});
  assert.strictEqual((await off.ingest(frame(1), 0)).reason, 'watch-off');

  // --- accessibility grounding ---
  const els = a11y.parseElements(JSON.stringify([
    {name:'Export', role:'Button', x:400,y:400,width:200,height:100},
    {name:'Cancel', role:'Button', x:0,y:0,width:100,height:50},
    {name:'bad', x:'x',y:0,width:0,height:0}]), 'win32').elements;
  assert.strictEqual(els.length, 2);
  assert.strictEqual(a11y.findElement(els,'export').name, 'Export');
  const snap = a11y.snapToElement({action:'click',x:480,y:460}, els,
    {bounds:{x:0,y:0,width:1000,height:1000}});
  assert.strictEqual(snap.x, 500); assert.strictEqual(snap.y, 450);
  assert.strictEqual(a11y.snapToElement({action:'click',x:900,y:900}, els,
    {bounds:{x:0,y:0,width:1000,height:1000}}), null);
  assert.ok(a11y.probeCommand('win32',{}).args.join(' ').includes('UIAutomation'));
  assert.ok(a11y.probeCommand('linux',{}).args.join(' ').includes('pyatspi'));
  assert.strictEqual(a11y.probeCommand('darwin',{}).file, 'osascript');
  let probeCalls=0;
  const probe = new a11y.A11yProbe({platform:'linux', env:{},
    runner:async()=>{ probeCalls++;
      return {ok:true, message:JSON.stringify([{name:'Export',role:'push button',x:400,y:400,width:200,height:100}])}; }});
  const grounded = await probe.ground({action:'click',x:480,y:460,reason:'export'},
    {bounds:{x:0,y:0,width:1000,height:1000}}, 1000);
  assert.strictEqual(grounded.grounded, true); assert.strictEqual(grounded.action.x, 500);
  await probe.tree(1500); assert.strictEqual(probeCalls, 1, 'cache hit');
  // dead probe backoff
  const dead = new a11y.A11yProbe({platform:'linux', env:{},
    runner:async()=>({ok:false, message:'no at-spi'})});
  await dead.tree(0); await dead.tree(4000);
  const backed = await dead.tree(5000);
  assert.strictEqual(backed.source, 'backoff');
  assert.strictEqual(a11y.enabled({OPENSKY_A11Y:'off'}), false);

  // --- multi-monitor ---
  const list = displays.normalizeDisplays([
    {id:2, label:'Left', bounds:{x:-1920,y:0,width:1920,height:1080}, scaleFactor:1},
    {id:1, label:'Main', bounds:{x:0,y:0,width:2560,height:1440}, scaleFactor:1.25}], 1);
  assert.strictEqual(displays.pickDisplay(list).id, '1');
  assert.strictEqual(displays.pickDisplay(list,'left').id, '2');
  assert.strictEqual(displays.pickDisplay(list,'2').id, '2');
  const g = displays.globalToNorm(list, -960, 540);
  assert.strictEqual(g.display.id, '2'); assert.strictEqual(g.x, 500); assert.strictEqual(g.y, 500);
  const px = displays.normToGlobal(list[0], 500, 500);
  assert.strictEqual(px.x, -960); assert.strictEqual(px.y, 540);
  assert.strictEqual(displays.matchSource([{display_id:'2',name:'a'},{display_id:'1',name:'b'}], list[0]).name, 'a');
  assert.deepStrictEqual(displays.overlayBounds(list[0]),
    {x:-1920,y:0,width:1920,height:1080,displayId:'2'});

  // --- app APIs ---
  const prem = appApis.buildTemplate('premiere', {file:'clip.mp4', captions:true});
  assert.ok(prem.script.includes('importFiles')); assert.ok(prem.script.includes('clip.mp4'));
  const ill = appApis.buildTemplate('illustrator', {drawing:'clock', layerMask:true});
  assert.ok(ill.script.includes('ellipse')); assert.ok(ill.script.includes('layer mask'));
  assert.strictEqual(appApis.gmailPayload({to:'a@b.c'}).operation, 'draft.create');
  assert.strictEqual(appApis.whatsappPayload({chat:'Karan', send:true}).requiresApproval, true);
  const cdp = appApis.browserCdpCommands({url:'https://example.com', clickRef:'@e3'});
  assert.deepStrictEqual(cdp[0], ['open','https://example.com']);
  assert.strictEqual(cdp[cdp.length-1][0], 'snapshot');
  assert.strictEqual(appApis.routeAppApi('premiere script import clip.mp4 and export').app, 'premiere');
  r = await appApis.runAppApi({app:'premiere', params:{file:'clip.mp4'}}, {env:{}});
  assert.strictEqual(r.needsApproval, true);
  r = await appApis.runAppApi({app:'premiere', params:{file:'clip.mp4'}}, {env:{}, approved:true});
  assert.strictEqual(r.ok, true); assert.strictEqual(r.proof, 'template-generated');
  r = await appApis.runAppApi({app:'browser_cdp', params:{url:'https://example.com'}},
    {env:{}, approved:true, browserRunner:async(args)=>({ok:true, message:'snap '+args[0]})});
  assert.strictEqual(r.ok, true); assert.strictEqual(r.proof, 'agent-browser-snapshot');
  r = await appApis.runAppApi({app:'gmail', params:{to:'a@b.c'}},
    {env:{OPENSKY_APP_API_MCP:'mail:draft'}, approved:true,
     mcpCallTool:async(s,t,a)=>({ok:true, proof:'mcp-id-1'})});
  assert.strictEqual(r.ok, true);

  // --- undo ---
  const stack = new UndoStack();
  let ctx = {root, env:{}, undoStack:stack};
  r = await tools.execute({action:'write_file', path:'notes.txt', content:'v1'}, ctx);
  assert.strictEqual(r.ok, true); assert.strictEqual(stack.size, 1);
  r = await tools.execute({action:'write_file', path:'notes.txt', content:'v2'}, ctx);
  r = await tools.execute({action:'undo_last'}, ctx);
  assert.strictEqual(fs.readFileSync(path.join(root,'workspace-data','notes.txt'),'utf8'), 'v1');
  r = await tools.execute({action:'undo_last'}, ctx); // created file -> trash
  assert.strictEqual(fs.existsSync(path.join(root,'workspace-data','notes.txt')), false);
  r = await tools.execute({action:'undo_last'}, ctx);
  assert.strictEqual(r.ok, false);
  fs.writeFileSync(path.join(root,'workspace-data','del.txt'), 'x');
  r = await tools.execute({action:'delete', path:'del.txt'}, {...ctx, approved:true});
  assert.strictEqual(r.ok, true, r.message);
  r = await tools.execute({action:'undo_last'}, ctx);
  assert.strictEqual(fs.existsSync(path.join(root,'workspace-data','del.txt')), true);
  assert.strictEqual(inverseFor({action:'open_url'}, {ok:true}), null);
  stack.push({kind:'app_undo_key', label:'test'});
  r = await tools.execute({action:'undo_last'},
    {...ctx, performGesture:async(g)=>({ok:true, backend:'mock'})});
  assert.strictEqual(r.proof, 'undo-key-sent');

  // --- planner/safety/tools wiring ---
  assert.strictEqual(planner.mockOne('undo').action, 'undo_last');
  assert.strictEqual(planner.mockOne('list displays').action, 'list_displays');
  assert.strictEqual(planner.mockOne('premiere script import clip.mp4').action, 'app_api');
  assert.strictEqual(safety.needsApproval({action:'app_api', risk:'low'}), true);
  assert.strictEqual(safety.needsApproval({action:'undo_last', risk:'low'}), true);
  r = await tools.execute({action:'list_displays'}, {root, env:{}, listDisplays:()=>list});
  assert.strictEqual(r.displays.length, 2);
  r = await tools.execute({action:'status'}, {root, env:{}, listDisplays:()=>list,
    watchStats:()=>watcher.stats(), undoStack:stack});
  assert.ok(r.message.includes('displays:')); assert.ok(r.message.includes('watch mode:'));
  assert.ok(r.message.includes('accessibility grounding:'));

  // --- computer-use: a11y snap + ghost preview ---
  safety.clearStop();
  let previews=0, performed=null;
  const frames=[frame(10), frame(220), frame(230)];
  let fi=0;
  r = await runComputerUse({instruction:'click Export'}, {
    root, approvedSessionSteps:5, settleMs:50, env:{},
    a11yProbe:probe, ghostDelay:false,
    previewAction:async()=>{ previews++; },
    observe:async()=>frames[Math.min(fi++, frames.length-1)],
    decideVision:async(f,h)=> h.length
      ? {action:{action:'done',reason:'visible'}, brain:'mock', brainMs:1}
      : {action:{action:'click',x:480,y:460,reason:'export'}, brain:'mock', brainMs:1},
    performGesture:async(g)=>{ performed=g; return {ok:true, backend:'mock'}; }});
  assert.strictEqual(r.ok, true, r.message);
  assert.strictEqual(previews, 1, 'ghost preview shown');
  assert.strictEqual(performed.x, 500, 'snapped to element centre');
  assert.ok(r.history[0].a11y_grounded);
  assert.strictEqual(r.history[0].display_id, '1');

  // --- release config ---
  const pkg = JSON.parse(fs.readFileSync(path.join(__dirname,'..','package.json'),'utf8'));
  assert.strictEqual(pkg.version, '0.8.0');
  assert.ok(pkg.build.win.target.includes('nsis'));
  assert.ok(pkg.build.linux.target.includes('AppImage'));
  const wf = fs.readFileSync(path.join(__dirname,'..','.github/workflows/build.yml'),'utf8');
  assert.ok(wf.includes('windows-latest') && wf.includes('ubuntu-latest'));
  assert.ok(wf.includes('dist:win') && wf.includes('dist:linux'));

  fs.rmSync(root, {recursive:true, force:true});
  console.log('v0.6 tests passed');
})().catch(e=>{ console.error(e); process.exit(1); });
