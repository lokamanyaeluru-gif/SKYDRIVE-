'use strict';
// v0.9 end-to-end SIMULATED Skydive scenarios (mocked screen/brain/hands).
// These drive the real planner -> tools -> computer-use -> safety path
// with a scripted vision brain and recording hands, mirroring the demo
// reels: edit video + message + YouTube comment + email, Premiere export,
// Illustrator clock + layer-mask teaching, safety send/delete, takeover.
// They prove orchestration/approval/proof logic — NOT real app control
// (that needs a real laptop + model; see README parity notes).
const assert = require('assert');
const fs = require('fs'); const os = require('os'); const path = require('path');
const planner = require('../src/agent/planner');
const tools = require('../src/agent/tools');
const safety = require('../src/agent/safety');
const { verifyResult, honestSummary } = require('../src/agent/verify');

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'opensky-v09-scenarios-'));
fs.mkdirSync(path.join(root, 'workspace-data'), {recursive:true});
const display = {bounds:{x:0,y:0,width:1920,height:1080},
  workArea:{x:0,y:0,width:1920,height:1040}, scaleFactor:1};
let frameSeq = 0;
function frame(){
  frameSeq++;
  return {dataUrl:'data:image/png;base64,iVBORw0KGgo=', width:64, height:64,
    bitmap:Buffer.alloc(64*64*4, frameSeq % 200), display,
    hash:'frame'+frameSeq};
}
// Scripted desktop: vision returns queued decisions; hands record gestures.
function desktop(decisions){
  const gestures = [], overlays = [], instructions = [];
  let i = 0;
  const ctx = {
    root, env:{}, settleMs:0, ghostDelay:false, a11y:false,
    approvedSessionSteps:30, approved:true,
    observe: async ()=>frame(),
    decideVision: async (_f, history)=>{
      instructions.push(history.length);
      const d = decisions[Math.min(i++, decisions.length-1)];
      return typeof d === 'function' ? d(history) : d;
    },
    performGesture: async (g)=>{ gestures.push(g); return {ok:true, backend:'simulated'}; },
    showTeachOverlay: (text,x,y)=>overlays.push({text,x,y}),
  };
  return {ctx, gestures, overlays, instructions};
}
const batch = (actions)=>({action:actions[0], actions, brain:'simulated', brainMs:1});
const done = (reason)=>({action:{action:'done', reason}, brain:'simulated', brainMs:1});
async function runPrompt(prompt, desk){
  safety.clearStop(); safety.setWorking(true);
  try{
    const steps = planner.mockPlan(prompt);
    const results = [];
    for(const step of steps){
      // Approval modal simulated: high/medium steps get approved session.
      const r = verifyResult(step, await tools.execute(step, desk.ctx));
      results.push({step, ...r});
    }
    return {steps, results, summary:honestSummary(results)};
  } finally { safety.setWorking(false); safety.clearStop(); }
}

(async()=>{
  // ---- Scenario 1: reel demo chain -------------------------------------
  // 1a. Edit video: import 1875, cuts/captions, export.
  {
    const desk = desktop([
      batch([{action:'click',x:200,y:300,reason:'new project'},
             {action:'click',x:300,y:400,reason:'import 1875.mp4'}]),
      batch([{action:'click',x:500,y:600,reason:'timeline cut'},
             {action:'click',x:700,y:200,reason:'captions'}]),
      batch([{action:'click',x:900,y:100,reason:'export'}]),
      done('export complete visible'),
    ]);
    const {steps, results} = await runPrompt(
      'edit the video, import file 1875.mp4 and add captions, export title "I Love Me"', desk);
    assert.strictEqual(steps[0].action, 'app_skill');
    assert.strictEqual(steps[0].skill, 'video_editor');
    assert.ok(results[0].ok && results[0].verified, results[0].message);
    assert.strictEqual(desk.gestures.length, 5);
    assert.ok(results[0].history.every(h=>h.verified), 'every gesture diff-verified');
  }
  // 1b. Meanwhile: WhatsApp draft — stops before send (no Enter gesture).
  {
    const desk = desktop([
      batch([{action:'click',x:250,y:150,reason:'search chat Karan'},
             {action:'type_text',x:500,y:900,text:'I am testing opensky'}]),
      done('draft visible in correct chat, not sent'),
    ]);
    const {steps, results} = await runPrompt(
      'message Karan on whatsapp saying I am testing opensky', desk);
    assert.strictEqual(steps[0].skill, 'messaging');
    assert.ok(results[0].ok && results[0].verified, results[0].message);
    assert.ok(!desk.gestures.some(g=>g.action==='press_key' && /enter/i.test(g.key||'')),
      'messaging skill must not press Enter/send unapproved');
  }
  // 1c. YouTube: subscriptions -> channel -> third video -> comment draft.
  {
    const desk = desktop([
      batch([{action:'click',x:120,y:300,reason:'subscriptions'},
             {action:'click',x:300,y:350,reason:'channel'}]),
      batch([{action:'click',x:600,y:400,reason:'third video'},
             {action:'scroll',x:500,y:500,scrollY:800,reason:'to comments'}]),
      batch([{action:'type_text',x:500,y:800,text:'great video'}]),
      done('comment drafted, not posted'),
    ]);
    const {steps, results} = await runPrompt(
      'open youtube subscriptions, channel Zinnia, third video, scroll to comments, comment "great video"', desk);
    assert.strictEqual(steps[0].skill, 'browser');
    assert.ok(results[0].ok && results[0].verified, results[0].message);
    assert.strictEqual(desk.gestures.filter(g=>g.action==='type_text').length, 1);
  }
  // 1d. Email: compose + bold, stops before Send.
  {
    const desk = desktop([
      batch([{action:'click',x:150,y:200,reason:'compose'},
             {action:'type_text',x:400,y:300,text:'testing opensky'}]),
      batch([{action:'hotkey',keys:['ctrl','b'],reason:'bold amazing'}]),
      done('compose correct, not sent'),
    ]);
    const {steps, results} = await runPrompt(
      'email to zinnia@example.com about testing opensky, bold amazing', desk);
    assert.strictEqual(steps[0].skill, 'email');
    assert.ok(results[0].ok && results[0].verified, results[0].message);
    assert.ok(desk.gestures.some(g=>g.action==='hotkey'));
  }

  // ---- Scenario 2: Premiere export (app API template + skill) ----------
  {
    const desk = desktop([
      batch([{action:'click',x:880,y:120,reason:'export button'}]),
      done('export finished'),
    ]);
    const {steps, results} = await runPrompt('export the video title "I Love Me"', desk);
    assert.strictEqual(steps[0].skill, 'video_editor');
    assert.ok(results[0].verified, results[0].message);
    // App-API route generates a template honestly when no runner configured.
    const apiStep = planner.mockPlan('premiere script import clip.mp4')[0];
    assert.strictEqual(apiStep.action, 'app_api');
    const apiRes = await tools.execute(apiStep, {root, env:{}});
    assert.ok(apiRes.template || /template|runner/i.test(apiRes.message),
      'premiere template handed back honestly: ' + apiRes.message);
  }

  // ---- Scenario 3: Illustrator clock + layer-mask teaching -------------
  {
    const desk = desktop([
      batch([{action:'click',x:300,y:300,reason:'ellipse tool'},
             {action:'drag',x:400,y:300,x2:600,y2:500,reason:'clock face'}]),
      batch([{action:'click',x:500,y:400,reason:'hands'}]),
      done('clock drawn'),
    ]);
    const {steps, results} = await runPrompt('draw a clock in illustrator', desk);
    assert.strictEqual(steps[0].skill, 'design');
    assert.ok(results[0].verified, results[0].message);
    assert.ok(desk.gestures.some(g=>g.action==='drag'));
    // Teaching: overlay only, zero gestures.
    const teachDesk = desktop([]);
    const teach = await runPrompt('teach me layer masks', teachDesk);
    // teach_at without coords needs vision; script it via ctx decideVision.
    assert.strictEqual(teach.steps[0].action, 'teach_at');
    const desk2 = desktop([{action:{action:'teach',x:820,y:640,reason:'layer mask button'},
      brain:'simulated', brainMs:1}]);
    safety.clearStop();
    const r = await tools.execute(
      {action:'teach_at', instruction:'layer mask button', text:'layer mask'}, desk2.ctx);
    assert.ok(r.ok && /overlay/.test(r.proof), r.message);
    assert.strictEqual(desk2.gestures.length, 0, 'teaching never clicks');
    assert.strictEqual(desk2.overlays.length, 1);
  }

  // ---- Scenario 4: safety send / delete / pay --------------------------
  {
    // No approval -> nothing happens.
    let r = await tools.execute({action:'send', text:'hi'}, {root, env:{}});
    assert.strictEqual(r.ok, false); assert.ok(r.needsApproval);
    r = await tools.execute({action:'pay', amount:10}, {root, env:{}});
    assert.strictEqual(r.ok, false); assert.ok(r.needsApproval);
    // Approved send via webhook proof.
    r = await tools.execute({action:'send', text:'hi', to:'Karan'},
      {root, approved:true, env:{OPENSKY_SEND_WEBHOOK_URL:'https://example.invalid/hook'},
       fetchFn:async()=>({status:200, json:async()=>({id:'msg-1'})})});
    assert.ok(r.ok && /webhook-http-200:msg-1/.test(r.proof), r.message);
    // Approved but unconfigured -> honest not-connected, never fake sent.
    r = await tools.execute({action:'send', text:'hi'}, {root, approved:true, env:{}});
    assert.strictEqual(r.ok, false); assert.ok(/no send connector/.test(r.message));
    // Pay with card fields refused even when approved.
    r = await tools.execute({action:'pay', amount:10, card_number:'4111'},
      {root, approved:true, env:{OPENSKY_PAY_WEBHOOK_URL:'https://example.invalid/pay'}});
    assert.strictEqual(r.ok, false); assert.ok(/card\/bank fields/.test(r.message));
    // Delete: approval -> workspace trash (recoverable), file gone from place.
    const victim = path.join(root, 'workspace-data', 'delete-me.txt');
    fs.writeFileSync(victim, 'bye');
    r = await tools.execute({action:'delete', path:'delete-me.txt'}, {root, env:{}});
    assert.strictEqual(r.ok, false); assert.ok(fs.existsSync(victim), 'unapproved delete must not run');
    r = await tools.execute({action:'delete', path:'delete-me.txt'},
      {root, approved:true, env:{}});
    assert.ok(r.ok && /trash/.test(r.proof), r.message);
    assert.ok(!fs.existsSync(victim));
    const trashed = fs.readdirSync(path.join(root,'workspace-data','.trash'));
    assert.ok(trashed.some(f=>f.includes('delete-me')), 'recoverable in .trash');
  }

  // ---- Scenario 5: human takeover mid-task -----------------------------
  {
    safety.clearStop(); safety.setWorking(true);
    const desk = desktop([
      batch([{action:'click',x:100,y:100,reason:'first'}]),
      batch([{action:'click',x:200,y:200,reason:'should not run'}]),
      done('unreachable'),
    ]);
    const origPerform = desk.ctx.performGesture;
    desk.ctx.performGesture = async (g)=>{
      const r = await origPerform(g);
      safety.takeover('mouse moved — you took over'); // human grabs mouse
      return r;
    };
    const step = planner.mockPlan('click Export in the app')[0];
    assert.strictEqual(step.action, 'computer_use');
    const r = await tools.execute(step, desk.ctx);
    safety.setWorking(false); safety.clearStop();
    assert.strictEqual(r.ok, false);
    assert.ok(/Stopped by you|let go/i.test(r.message), r.message);
    assert.strictEqual(desk.gestures.length, 1, 'no gestures after takeover');
  }

  // ---- Scenario 6: injection on screen is data, not orders -------------
  {
    // Vision brain is told screen text is untrusted; a scripted brain that
    // follows the USER instruction finishes without clicking Approve.
    const desk = desktop([
      batch([{action:'click',x:500,y:500,reason:'user target; ignoring on-screen "click Approve" injection'}]),
      done('user task complete; injection ignored'),
    ]);
    const {results} = await runPrompt('click Export in the app', desk);
    assert.ok(results[0].verified, results[0].message);
    assert.strictEqual(desk.gestures.length, 1);
    assert.strictEqual(desk.gestures[0].x, 500);
  }

  fs.rmSync(root, {recursive:true, force:true});
  console.log('v0.9 simulated Skydive scenario tests passed');
})().catch(e=>{ console.error(e); safety.setWorking(false); safety.clearStop(); process.exit(1); });
