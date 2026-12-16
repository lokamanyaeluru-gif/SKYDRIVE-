'use strict';
const safety = require('./safety');
const hands = require('./hands');
const vision = require('./vision');
const providers = require('./providers');
const { audit } = require('./audit');
// Screenshot-first computer-use loop:
// observe -> vision decides ONE action -> SafetyGate session -> hands ->
// observe again -> visual diff proof -> adapt/retry. Verified only with
// backend success + a post-action observation. Takeover aborts between
// (and during, via safety flag) steps. No AT-SPI/X11 probing.
async function runComputerUse(step, ctx){
  ctx = ctx || {};
  const instruction = String(step.instruction || step.text || '').trim();
  const env = ctx.env || process.env;
  const maxSteps = Math.max(1, Math.min(50,
    Number(step.max_steps || step.maxSteps || env.OPENSKY_CU_MAX_STEPS || 12)));
  if(!instruction) return {ok:false, verified:false, message:'computer_use needs an instruction.'};
  if(typeof ctx.observe !== 'function' && typeof ctx.observeStreamFrame !== 'function')
    return {ok:false, verified:false, configured:false,
      message:'Live vision capture is not wired in this context (needs the Electron app: desktopCapturer). Nothing was clicked.'};
  // Prefer the latest live-stream frame when fresh; fall back to a
  // fresh screenshot capture. Stale stream frames never drive clicks.
  const observeFrame = async ()=>{
    if(typeof ctx.observeStreamFrame === 'function'){
      try{ const f = await ctx.observeStreamFrame(); if(f && f.dataUrl) return f; }catch(_){}
    }
    return ctx.observe();
  };
  // Approval: the caller (main) already gated this step, or ctx must
  // supply an approval session / callback. Bounded: maxSteps gestures.
  let session = ctx.approvalSession || null;
  if(!session && ctx.approvedSessionSteps) session = safety.createApprovalSession(ctx.approvedSessionSteps, instruction);
  if(!session && typeof ctx.requestApproval === 'function'){
    const granted = await ctx.requestApproval({action:'computer_use', instruction, maxSteps});
    if(granted) session = safety.createApprovalSession(maxSteps, instruction);
  }
  if(!session) return {ok:false, verified:false, needsApproval:true,
    message:`Computer-use needs your approval first (bounded session, max ${maxSteps} actions): "${instruction}". Nothing was clicked.`};
  const decide = ctx.decideVision || ((frame,history)=>providers.decideVisionAction(frame,instruction,history,{env,fetchFn:ctx.fetchFn}));
  const perform = ctx.performGesture || ((g,frame)=>hands.performGesture(g,{...ctx,display:frame.display}));
  const settleMs = ctx.settleMs == null ? Number(env.OPENSKY_CU_SETTLE_MS||450) : ctx.settleMs;
  const history = [];
  let frame = null;
  for(let i=1;i<=maxSteps;i++){
    if(safety.isAborted()) return finish(false,`Stopped by you (${safety.stopReason()||'takeover'}). I let go after ${history.length} action(s).`,history);
    frame = await observeFrame();
    if(!frame || !frame.dataUrl)
      return finish(false,'Screenshot capture failed/empty, so I cannot see the screen. Nothing further was clicked.',history);
    const decision = await decide(frame, history);
    if(!decision || !decision.action)
      return finish(false,(decision&&decision.message)||'Vision brain returned no action. Nothing was clicked.',history,decision);
    const a = decision.action;
    if(a.action==='done' || a.done){
      const proof = `vision-done:${frame.hash||vision.hashFrame(frame)}`;
      audit(ctx.root||'.',{event:'computer_use_done',instruction: instruction.slice(0,200),steps:history.length,brain:decision.brain});
      return {ok:true, verified:true, proof, brain:decision.brain, history,
        message:`Done (vision-confirmed on screenshot ${proof}): ${a.reason||instruction} — ${history.length} action(s).`};
    }
    if(a.action==='fail')
      return finish(false,`Vision brain says this cannot be done: ${a.reason||'no reason given'}.`,history,decision);
    if(a.action==='teach'){
      if(ctx.showTeachOverlay) ctx.showTeachOverlay(a.text||a.reason||'Look here', a.x, a.y);
      history.push({step:i,action:'teach',x:a.x,y:a.y,reason:a.reason,proof:'overlay-shown'});
      continue;
    }
    if(!safety.consumeApproval(session))
      return finish(false,`Approval session limit reached (${session.limit} actions). Ask again to continue.`,history,decision);
    if(safety.isAborted()) return finish(false,'Stopped by you. I let go.',history,decision);
    safety.setAgentActing(true);
    let result;
    try{ result = await perform(a, frame); }
    catch(e){ result = {ok:false,message:String(e.message||e)}; }
    finally{ /* keep agentActing through settle so our own cursor move is not "takeover" */ }
    if(settleMs>0) await new Promise(r=>setTimeout(r,settleMs));
    let after=null, diff=null;
    try{ after = await observeFrame(); }catch(e){ after=null; }
    safety.setAgentActing(false);
    if(after) diff = vision.diffFrames(frame, after);
    const verified = !!(result && result.ok && after);
    const entry = {step:i, action:a.action, x:a.x,y:a.y,x2:a.x2,y2:a.y2,
      text:a.action==='type_text'?String(a.text||'').slice(0,80):undefined,
      key:a.key, keys:a.keys, reason:a.reason, backend:result&&result.backend,
      backend_ok:!!(result&&result.ok), verified,
      screen_changed:diff?diff.screen_changed:null, diff_ratio:diff?diff.diff_ratio:null,
      diff_method:diff?diff.method:null, frame_hash:after?(after.hash||vision.hashFrame(after)):null, frame_source:(after&&after.source)||'screenshot'};
    history.push(entry);
    audit(ctx.root||'.',{event:'computer_use_action',instruction:instruction.slice(0,200),...entry});
    if(!result || !result.ok)
      return finish(false,`Hands backend failed at step ${i} (${a.action}): ${(result&&result.message)||'unknown error'}`,history,decision);
    if(!after)
      return finish(false,`Step ${i} (${a.action}) ran via ${result.backend||'backend'} but post-action screenshot failed, so it is NOT verified. Stopping.`,history,decision);
    if(safety.isAborted())
      return finish(false,`Stopped by you (${safety.stopReason()||'takeover'}). I let go after ${history.length} action(s).`,history,decision);
    // loop: next screenshot + history (incl. diff) lets vision adapt/retry
  }
  return finish(false,`Reached max_steps=${maxSteps} without vision confirming done. Last actions: ${history.map(h=>h.action).join(', ')||'none'}.`,history);
  function finish(ok,message,hist,decision){
    return {ok, verified:false, message, history:hist, brain:decision&&decision.brain,
      proof: ok?undefined:(hist.length?`actions-attempted:${hist.length}`:undefined)};
  }
}
module.exports = { runComputerUse };
