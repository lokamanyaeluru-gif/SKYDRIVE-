'use strict';
const assert = require('assert');
const fs = require('fs'); const os = require('os'); const path = require('path');
const { FrameSampler, ScreenStreamCache, downscaleDims, targetFps } = require('../src/agent/stream');
const { VadDetector, rmsLevel, LatencyTracker, bargeInDecision, SpeculativePlanner } = require('../src/agent/voice-loop');
const skills = require('../src/agent/skills');
const connectors = require('../src/agent/connectors');
const { TeachingSequence, sequenceFromPoints } = require('../src/agent/teaching');
const planner = require('../src/agent/planner');
const safety = require('../src/agent/safety');
const tools = require('../src/agent/tools');
const { runComputerUse } = require('../src/agent/computer-use');

function frame(v, capturedAt){
  const bitmap = Buffer.alloc(100*100*4, v);
  return {dataUrl:'data:image/jpeg;base64,'+Buffer.from([v]).toString('base64'),
    width:100, height:100, bitmap, capturedAt,
    display:{bounds:{x:0,y:0,width:1000,height:1000}, scaleFactor:1}};
}
(async()=>{
  // --- stream sampler: rate limit + motion-diff skip + downscale ---
  assert.strictEqual(targetFps({OPENSKY_STREAM_FPS:'99'}), 30);
  assert.deepStrictEqual(downscaleDims(2560,1440,1280), {width:1280,height:720,scaled:true});
  assert.deepStrictEqual(downscaleDims(800,600,1280), {width:800,height:600,scaled:false});
  const sampler = new FrameSampler({fps:10});
  assert.strictEqual(sampler.offer(frame(0), 1000).accept, true);
  assert.strictEqual(sampler.offer(frame(200), 1050).reason, 'rate-limit');
  assert.strictEqual(sampler.offer(frame(0), 1200).reason, 'duplicate-frame'); // v0.5 exact dedupe
  assert.strictEqual(sampler.offer(frame(200), 1300).accept, true);
  const cache = new ScreenStreamCache({env:{OPENSKY_STREAM_FPS:'10'}});
  assert.strictEqual(cache.ingest(frame(0,1000),1000).reason, 'stream-not-active');
  cache.start(1000);
  assert.strictEqual(cache.ingest(frame(0,1000),1010).accept, true);
  assert.strictEqual(cache.ingest(frame(200,1200),1210).accept, true);
  assert.ok(cache.latest(1500)); assert.strictEqual(cache.latest(10000), null); // stale
  const stats = cache.stats(1210);
  assert.strictEqual(stats.active, true); assert.ok(stats.measured_fps > 0);
  assert.strictEqual(stats.last_latency_ms, 10);
  cache.stop(2000); assert.strictEqual(cache.latest(2000), null);

  // --- VAD / barge-in / latency / speculative ---
  const vad = new VadDetector({threshold:0.02, silenceMs:550});
  assert.strictEqual(vad.feed(0.001, 0), null);
  assert.strictEqual(vad.feed(0.2, 100).type, 'speech_start');
  assert.strictEqual(vad.feed(0.2, 400), null);
  assert.strictEqual(vad.feed(0.001, 900), null); // silence not long enough
  assert.strictEqual(vad.feed(0.001, 1000).type, 'speech_end');
  assert.ok(rmsLevel(new Uint8Array([128,128,128])) === 0);
  assert.ok(rmsLevel(new Uint8Array([255,0,255,0])) > 0.5);
  assert.deepStrictEqual(
    bargeInDecision({vadEvent:{type:'speech_start'}, ttsSpeaking:true, agentWorking:true}),
    {interrupt:true, stopTts:true, stopAgent:true, reason:'barge-in: you started talking'});
  assert.strictEqual(bargeInDecision({vadEvent:{type:'speech_end'}, ttsSpeaking:true}).interrupt, false);
  const lat = new LatencyTracker();
  lat.mark('stt_start',1000); lat.mark('stt_interim',1300); lat.mark('stt_final',1600);
  lat.mark('plan_start',1600); lat.mark('plan_end',1750);
  const fin = lat.finish(1800);
  assert.strictEqual(fin.stt_ms, 600); assert.strictEqual(fin.plan_ms, 150);
  assert.strictEqual(fin.final_to_action_ms, 200);
  const spec = new SpeculativePlanner(async(t)=>({steps:[{action:'chat'}], text:t}));
  const pre = await spec.prePlan('open the browser please');
  assert.strictEqual(pre.speculative, true); assert.strictEqual(pre.executed, false);
  assert.strictEqual(spec.takeForFinal('something else entirely').reuse, false);
  await spec.prePlan('open the browser please');
  assert.strictEqual(spec.takeForFinal('open the browser please').reuse, true);

  // --- skills routing/templates ---
  const vid = skills.routeSkill('edit the video, import file 1875.mp4 and add captions, export title "I Love Me"');
  assert.strictEqual(vid.skill, 'video_editor');
  assert.ok(/1875\.mp4/.test(vid.instruction) && /Verification/.test(vid.instruction));
  assert.strictEqual(skills.routeSkill('draw a clock in illustrator').skill, 'design');
  assert.strictEqual(skills.routeSkill('teach me layer mask in illustrator').skill, 'design');
  const em = skills.routeSkill('email to zinnia@example.com about testing opensky, bold amazing');
  assert.strictEqual(em.skill, 'email'); assert.ok(/STOP before Send/.test(em.instruction));
  const yt = skills.routeSkill('open youtube subscriptions, channel Zinnia, third video, scroll to comments, comment "great video"');
  assert.strictEqual(yt.skill, 'browser'); assert.ok(/STOP before posting/.test(yt.instruction));
  const msg = skills.routeSkill('message Karan on whatsapp saying I am testing opensky');
  assert.strictEqual(msg.skill, 'messaging'); assert.ok(/STOP before sending/.test(msg.instruction));
  assert.strictEqual(skills.routeSkill('find file report.pdf in Downloads').skill, 'files');
  assert.strictEqual(skills.routeSkill('send a message to Karan'), null); // generic stays connector
  assert.strictEqual(planner.mockPlan('message Karan on whatsapp saying hi there')[0].action, 'app_skill');
  assert.strictEqual(planner.mockPlan('send a message to Karan')[0].action, 'send');
  assert.strictEqual(planner.mockPlan('next')[0].action, 'teach_next');
  assert.strictEqual(safety.needsApproval({action:'app_skill', risk:'low'}), true);

  // --- connectors: approval, webhook proof, MCP, trash, pay guard ---
  const root = fs.mkdtempSync(path.join(os.tmpdir(),'opensky-v04-'));
  fs.mkdirSync(path.join(root,'workspace-data'), {recursive:true});
  let r = await connectors.runConnector({action:'send', text:'hi'}, {root});
  assert.strictEqual(r.ok, false); assert.strictEqual(r.needsApproval, true);
  r = await connectors.runConnector({action:'send', text:'hi'}, {root, approved:true, env:{}});
  assert.strictEqual(r.ok, false); assert.ok(/no send connector/.test(r.message));
  r = await connectors.runConnector({action:'send', text:'hi', to:'Karan'},
    {root, approved:true, env:{OPENSKY_SEND_WEBHOOK_URL:'https://example.invalid/hook'},
     fetchFn: async(url,opts)=>{ assert.strictEqual(JSON.parse(opts.body).to,'Karan');
       return {status:201, json:async()=>({id:'msg-42'})}; }});
  assert.strictEqual(r.ok, true); assert.strictEqual(r.proof, 'webhook-http-201:msg-42');
  r = await connectors.runConnector({action:'pay', amount:10},
    {root, approved:true, env:{OPENSKY_PAY_WEBHOOK_URL:'https://example.invalid/pay'},
     fetchFn: async()=>({status:500, json:async()=>({})})});
  assert.strictEqual(r.ok, false); assert.ok(/HTTP 500/.test(r.message));
  r = await connectors.runConnector({action:'pay', card_number:'4111'},
    {root, approved:true, env:{OPENSKY_PAY_WEBHOOK_URL:'https://example.invalid/pay'},
     fetchFn: async()=>{ throw new Error('must not be called'); }});
  assert.strictEqual(r.ok, false); assert.ok(/card\/bank fields/.test(r.message));
  r = await connectors.runConnector({action:'send', text:'hi'},
    {root, approved:true, env:{OPENSKY_SEND_MCP:'mail:send_email'},
     mcpCallTool: async(s,t)=>({ok:true, proof:'mcp-result', message:s+'.'+t})});
  assert.strictEqual(r.ok, true); assert.ok(/mail\.send_email/.test(r.message));
  fs.writeFileSync(path.join(root,'workspace-data','old.txt'), 'x');
  r = await tools.execute({action:'delete', path:'old.txt'}, {root, approved:true, env:{}});
  assert.strictEqual(r.ok, true); assert.ok(/^workspace-trash:/.test(r.proof));
  assert.ok(!fs.existsSync(path.join(root,'workspace-data','old.txt')));
  assert.ok(fs.readdirSync(path.join(root,'workspace-data','.trash')).length === 1);
  r = await tools.execute({action:'delete', path:'../escape.txt'}, {root, approved:true, env:{}});
  assert.strictEqual(r.ok, false);

  // --- teaching sequence ---
  const seq = sequenceFromPoints([
    {text:'Click Layer', x:200, y:100, shape:'ring'},
    {text:'Add mask', x:400, y:900, shape:'box', w:200, h:80},
    {text:'Paint here', x:500, y:500, shape:'highlight'}], 'Layer mask');
  assert.strictEqual(seq.length, 3);
  assert.strictEqual(seq.current().text, 'Click Layer');
  assert.strictEqual(seq.next().shape, 'box');
  assert.strictEqual(seq.overlayQuery().step, '1');
  assert.strictEqual(seq.back().text, 'Click Layer');
  seq.goTo(99); assert.strictEqual(seq.isLast(), true);
  let navSeq = null;
  r = await tools.execute({action:'teach_sequence', title:'T',
    steps:[{text:'a',x:1,y:2},{text:'b',x:3,y:4}]},
    {root, teachSequence:(s)=>{navSeq=s;}});
  assert.strictEqual(r.ok, true); assert.ok(/2 step/.test(r.message));
  r = await tools.execute({action:'teach_next'},
    {root, teachNav:(d)=> d==='next' ? navSeq.next() : navSeq.back()});
  assert.ok(/step 2: b/.test(r.message));

  // --- computer-use consumes streamed frame, falls back when stale ---
  safety.clearStop();
  let decisions = 0;
  r = await runComputerUse({instruction:'click Export'}, {
    root, approvedSessionSteps:3, settleMs:0,
    observeStreamFrame: async()=>({...frame(7), hash:'streamhash', source:'stream'}),
    observe: async()=>{ throw new Error('screenshot should not be needed'); },
    decideVision: async(f)=>{ decisions++;
      assert.strictEqual(f.source, 'stream');
      return decisions===1
        ? {action:{action:'click',x:500,y:500,reason:'btn'}, brain:'t'}
        : {action:{action:'done',reason:'visible'}, brain:'t'}; },
    performGesture: async()=>({ok:true, backend:'mock'})});
  assert.strictEqual(r.ok, true); assert.strictEqual(r.history[0].frame_source, 'stream');

  console.log('v0.4 tests passed');
})().catch(e=>{ console.error(e); process.exit(1); });
