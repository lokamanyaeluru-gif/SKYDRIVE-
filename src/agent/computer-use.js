'use strict';
const safety = require('./safety');
const hands = require('./hands');
const vision = require('./vision');
const providers = require('./providers');
const speed = require('./speed');
const accessibility = require('./accessibility');
const ultra = require('./ultra');
const reflex = require('./reflex');
const settingsMod = require('./settings');
const { audit } = require('./audit');
// Screenshot/stream-first computer-use loop (v0.5 speed):
// observe -> vision decides 1..N batched actions -> SafetyGate session ->
// hands back-to-back -> adaptive settle (poll diff until change, no fixed
// sleep) -> one diff proof per batch -> adapt/retry. Verified only with
// backend success + a post-action observation. Takeover aborts between
// (and during, via safety flag) steps.
// Ultra mode adds: local reflex clicks for safe obstruction patterns
// (cookie/close/skip-ad/next-continue via a11y/OCR labels, approval
// session + diff proof, never send/delete/pay) before a brain call,
// and predictive next-action prefetch — the next decision is requested
// WHILE the current batch executes, then validated against a fresh
// observation (divergence/takeover/risky/terminal all force a fresh
// decision) and still consumes approval per action. A prefetched
// action is never executed blind.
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
  const observeFrame = async ()=>{
    if(typeof ctx.observeStreamFrame === 'function'){
      try{ const f = await ctx.observeStreamFrame(); if(f && f.dataUrl) return f; }catch(_){}
    }
    return ctx.observe();
  };
  let session = ctx.approvalSession || null;
  if(!session && ctx.approvedSessionSteps) session = safety.createApprovalSession(ctx.approvedSessionSteps, instruction);
  if(!session && typeof ctx.requestApproval === 'function'){
    const granted = await ctx.requestApproval({action:'computer_use', instruction, maxSteps});
    if(granted) session = safety.createApprovalSession(maxSteps, instruction);
  }
  if(!session) return {ok:false, verified:false, needsApproval:true,
    message:`Computer-use needs your approval first (bounded session, max ${maxSteps} actions): "${instruction}". Nothing was clicked.`};
  const cfg = ultra.resolveConfig(env);
  const decide = ctx.decideVision || ((frame,history)=>providers.decideVisionAction(frame,instruction,history,{env,fetchFn:ctx.fetchFn,wsFactory:ctx.wsFactory}));
  const perform = ctx.performGesture || ((g,frame)=>hands.performGesture(g,{...ctx,display:frame.display}));
  // Adaptive settle budget: poll until screen changes, up to timeout.
  const settleTimeout = ctx.settleMs == null
    ? Number(env.OPENSKY_CU_SETTLE_MS || 900) : ctx.settleMs;
  const settlePoll = Number(env.OPENSKY_CU_SETTLE_POLL_MS || 60);
  const batchOn = cfg.batchEnabled;
  const history = [];
  let frame = null, actionsDone = 0, brainMs = null, lastBrain = null;
  const prefetch = new ultra.NextActionPrefetch({
    enabled: cfg.prefetch && ctx.prefetch !== false,
    isAborted: ()=>safety.isAborted()});
  let reflexCount = 0;
  const triedReflex = new Set();
  const ultraStats = ()=>({enabled:cfg.enabled, livePreferred:cfg.livePreferred,
    batchMax:cfg.batchMax, prefetch:prefetch.stats(), reflexCount});
  // Reflex candidate sources: injected scan/candidates, else the a11y
  // tree when a probe is wired, else OCR words only when explicitly
  // enabled (tesseract latency is not free). No source = no reflex.
  async function reflexOptsFor(frame){
    const base = {instruction, display:frame.display, frame,
      settings:ctx.settings, app:ctx.app,
      permissionFor:ctx.permissionFor ||
        ((step,settings)=>settingsMod.permissionFor(step, settings || ctx.settings)),
      approvalSession:session, excludeKeys:triedReflex};
    if(typeof ctx.reflexScan === 'function'){
      const scanned = await ctx.reflexScan(frame);
      return scanned ? {...base, ...scanned} : null;
    }
    if(Array.isArray(ctx.reflexCandidates))
      return {...base, candidates:ctx.reflexCandidates};
    if(Array.isArray(ctx.ocrWords)) return {...base, words:ctx.ocrWords};
    if(ctx.a11y !== false && accessibility.enabled(env) &&
       (ctx.a11yProbe || ctx.a11yRunner || ctx.a11y === true ||
        ['1','on','true','yes'].includes(String(env.OPENSKY_A11Y||'').toLowerCase().trim()))){
      try{
        const probe = ctx.a11yProbe || (ctx._a11yProbe || (ctx._a11yProbe = new accessibility.A11yProbe({env, platform:ctx.platform, runner:ctx.a11yRunner, whichFn:ctx.whichFn})));
        const tree = await probe.tree();
        if(tree.elements && tree.elements.length)
          return {...base, elements:tree.elements};
      }catch(_){ /* vision-only fallback */ }
    }
    if(env.OPENSKY_ULTRA_REFLEX_OCR === '1'){
      try{
        const ocr = require('./ocr');
        const r = await ocr.ocrFrame(frame, env, ctx);
        if(r.words && r.words.length) return {...base, words:r.words};
      }catch(_){ /* no OCR, no reflex */ }
    }
    return null;
  }
  for(let round=1; actionsDone<maxSteps && round<=maxSteps; round++){
    if(safety.isAborted()) return finish(false,`Stopped by you (${safety.stopReason()||'takeover'}). I let go after ${history.length} action(s).`,history);
    frame = await observeFrame();
    if(!frame || !frame.dataUrl){
      prefetch.cancel('capture-failed');
      return finish(false,'Screenshot capture failed/empty, so I cannot see the screen. Nothing further was clicked.',history);
    }
    // Ultra reflex: safe obstruction patterns click locally, no brain
    // round-trip. Approval session + diff proof still apply.
    if(cfg.reflex && ctx.reflex !== false && reflexCount < 3 &&
       actionsDone < maxSteps && !safety.isAborted()){
      const rOpts = await reflexOptsFor(frame).catch(()=>null);
      const found = rOpts ? reflex.findReflex(rOpts) : null;
      if(found && found.action){
        if(typeof ctx.previewAction === 'function'){
          try{ await ctx.previewAction(found.action, frame); }catch(_){}
          if(safety.isAborted()){
            prefetch.cancel('takeover');
            return finish(false,'Stopped by you at ghost preview. I let go.',history);
          }
        }
        const rr = await reflex.runReflex({...rOpts,
          beforeFrame:frame, observe:observeFrame,
          perform:(a)=>perform(a, frame),
          consumeApproval:()=>safety.consumeApproval(session)});
        if(rr.reason === 'approval-session-exhausted')
          return finish(false,`Approval session limit reached (${session.limit} actions). Ask again to continue.`,history);
        if(rr.reflex){
          triedReflex.add(`${found.label}@${found.action.x},${found.action.y}`);
          reflexCount++; actionsDone++;
          history.push({step:history.length+1, action:'reflex_click',
            pattern:rr.pattern, label:rr.label, x:found.action.x, y:found.action.y,
            reason:found.action.reason, backend:rr.backend,
            backend_ok:rr.ok, verified:rr.verified, proof:rr.proof,
            screen_changed:rr.diff?rr.diff.screen_changed:null,
            diff_ratio:rr.diff?rr.diff.diff_ratio:null,
            frame_hash:rr.afterHash, frame_source:'reflex'});
          audit(ctx.root||'.',{event:'computer_use_reflex',instruction:instruction.slice(0,200),
            pattern:rr.pattern,label:rr.label,verified:rr.verified,proof:rr.proof});
          if(!rr.ok){
            prefetch.cancel('reflex-failed');
            return finish(false,rr.message,history);
          }
          if(rr.verified){
            // Screen changed under the prediction: prefetched next
            // action is stale, discard it and re-observe.
            prefetch.cancel('reflex-changed-screen');
            continue;
          }
          // Clicked but no diff proof: fall through to a fresh brain
          // decision on this same frame (target is excluded next time).
        }
      }
    }
    const t0 = Date.now();
    let decision = null;
    // Predictive prefetch: validate against this fresh observation.
    if(prefetch.peek()){
      const baseFrame = prefetch.current && prefetch.current.meta
        ? prefetch.current.meta.baseFrame : null;
      const candidate = await prefetch.take('round-'+round);
      if(candidate){
        const rawDiff = baseFrame ? vision.diffFrames(baseFrame, frame) : null;
        // Hash-only diffs report ratio 0/1, which cannot judge
        // divergence; only bitmap diffs gate on magnitude.
        const diff = rawDiff && rawDiff.method === 'bitmap-sample' ? rawDiff : null;
        const verdict = ultra.validatePrefetched(candidate, frame,
          {aborted:safety.isAborted(), diff, maxDiff:cfg.prefetchMaxDiff});
        if(verdict.usable){
          decision = {...candidate, prefetched:true,
            prefetchValidation:verdict.reason};
        } else {
          prefetch.discardTaken();
          audit(ctx.root||'.',{event:'computer_use_prefetch_discarded',
            instruction:instruction.slice(0,200), reason:verdict.reason});
        }
      }
    }
    if(!decision) decision = await decide(frame, history);
    brainMs = decision && decision.brainMs != null ? decision.brainMs : Date.now()-t0;
    lastBrain = decision && decision.brain;
    if(!decision || !decision.action)
      return finish(false,(decision&&decision.message)||'Vision brain returned no action. Nothing was clicked.',history,decision);
    let batch = (batchOn && Array.isArray(decision.actions) && decision.actions.length)
      ? decision.actions : [decision.action];
    batch = batch.slice(0, Math.max(1,
      Math.min(cfg.batchMax, maxSteps - actionsDone)));
    // Crop-to-change frames: model coords are crop-relative, remap to full.
    const cropRegion = frame.cropRegion || frame.cropHint || null;
    if(cropRegion && frame.cropped) batch = batch.map(a=>vision.remapCropAction(a, cropRegion));
    const batchResults = [];
    let terminal = null;
    // Start predicting the NEXT decision while this batch executes.
    // Basis: current frame + this batch marked predicted. The result
    // is validated against a fresh frame next round (see above) and
    // cancelled on takeover/failure/divergence — never run blind.
    if(prefetch.enabled && round < maxSteps &&
       actionsDone + batch.filter(a=>!['done','fail'].includes(a.action)).length < maxSteps &&
       !batch.some(a=>a.action==='done' || a.action==='fail')){
      const predicted = [...history,
        ...batch.map(a=>({action:a.action, x:a.x, y:a.y,
          reason:a.reason, predicted:true}))];
      prefetch.start('round-'+(round+1),
        ()=>decide(frame, predicted),
        {baseHash:frame.hash || vision.hashFrame(frame), baseFrame:frame});
    }
    for(let a of batch){
      if(a.action==='done' || a.done){ terminal = {kind:'done', a}; break; }
      if(a.action==='fail'){ terminal = {kind:'fail', a}; break; }
      if(a.action==='teach'){
        if(ctx.showTeachOverlay) ctx.showTeachOverlay(a.text||a.reason||'Look here', a.x, a.y);
        history.push({step:history.length+1,action:'teach',x:a.x,y:a.y,reason:a.reason,proof:'overlay-shown'});
        actionsDone++; continue;
      }
      if(!safety.consumeApproval(session)){
        prefetch.cancel('approval-limit');
        return finish(false,`Approval session limit reached (${session.limit} actions). Ask again to continue.`,history,decision);
      }
      if(safety.isAborted()){
        prefetch.cancel('takeover');
        return finish(false,'Stopped by you. I let go.',history,decision);
      }
      // Accessibility grounding: snap vision coords to a real UI element
      // when a tree is available; dead probes back off fast (vision-only).
      let grounded = null;
      if(ctx.a11y !== false && accessibility.enabled(env) &&
         (ctx.a11yProbe || ctx.a11yRunner || ctx.a11y === true ||
          ['1','on','true','yes'].includes(String(env.OPENSKY_A11Y||'').toLowerCase().trim()))){
        try{
          const probe = ctx.a11yProbe || (ctx._a11yProbe || (ctx._a11yProbe = new accessibility.A11yProbe({env, platform:ctx.platform, runner:ctx.a11yRunner, whichFn:ctx.whichFn})));
          const g = await probe.ground(a, frame.display);
          if(g.grounded){ grounded = g; a = g.action; }
        }catch(_){ /* vision-only fallback */ }
      }
      // Ghost-cursor preview: show where the click will land first.
      if(typeof ctx.previewAction === 'function' && a.x != null){
        try{ await ctx.previewAction(a, frame); }catch(_){}
        const ghostMs = Number(env.OPENSKY_GHOST_CURSOR_MS ?? 350);
        if(ghostMs > 0 && ctx.ghostDelay !== false)
          await new Promise(r=>setTimeout(r, Math.min(ghostMs, 2000)));
        if(safety.isAborted()){
          prefetch.cancel('takeover');
          return finish(false,'Stopped by you at ghost preview. I let go.',history,decision);
        }
      }
      safety.setAgentActing(true);
      let result;
      try{ result = await perform(a, frame); }
      catch(e){ result = {ok:false,message:String(e.message||e)}; }
      batchResults.push({a, result, grounded});
      actionsDone++;
      if(!result || !result.ok){ prefetch.cancel('hands-failed'); break; }
      if(safety.isAborted()){ prefetch.cancel('takeover'); break; }
    }
    if(terminal && terminal.kind==='done' && !batchResults.length){
      const proof = `vision-done:${frame.hash||vision.hashFrame(frame)}`;
      audit(ctx.root||'.',{event:'computer_use_done',instruction: instruction.slice(0,200),steps:history.length,brain:decision.brain,brain_ms:brainMs});
      prefetch.cancel('done');
      return {ok:true, verified:true, proof, brain:decision.brain, brainMs, history,
        ultra:ultraStats(),
        message:`Done (vision-confirmed on screenshot ${proof}): ${terminal.a.reason||instruction} — ${history.length} action(s).`};
    }
    if(terminal && terminal.kind==='fail' && !batchResults.length)
      return finish(false,`Vision brain says this cannot be done: ${terminal.a.reason||'no reason given'}.`,history,decision);
    if(!batchResults.length) continue; // teach-only batch: re-observe
    // One adaptive settle + diff proof for the whole batch.
    const stepT0 = Date.now();
    const settled = await speed.adaptiveSettle({
      observe: observeFrame, before: frame,
      diffFn: vision.diffFrames,
      timeoutMs: Math.max(0, settleTimeout),
      pollMs: settlePoll,
      minMs: Math.min(40, Math.max(0, settleTimeout)),
      isAborted: ()=>safety.isAborted()});
    safety.setAgentActing(false);
    const after = settled.frame, diff = settled.diff;
    speed.latencyStats.record('step', Date.now()-stepT0 + (brainMs||0));
    for(const {a, result, grounded} of batchResults){
      const verified = !!(result && result.ok && after);
      const entry = {step:history.length+1, action:a.action, x:a.x,y:a.y,x2:a.x2,y2:a.y2,
        text:a.action==='type_text'?String(a.text||'').slice(0,80):undefined,
        key:a.key, keys:a.keys, reason:a.reason, backend:result&&result.backend,
        backend_ok:!!(result&&result.ok), verified, batch:batchResults.length,
        brain_ms:brainMs, settle_ms:settled.waitedMs, settle_polls:settled.polls,
        screen_changed:diff?diff.screen_changed:null, diff_ratio:diff?diff.diff_ratio:null,
        diff_method:diff?diff.method:null,
        change_region:diff&&diff.region?{x:diff.region.x,y:diff.region.y,x2:diff.region.x2,y2:diff.region.y2}:null,
        frame_hash:after?(after.hash||vision.hashFrame(after)):null,
        frame_source:(after&&after.source)||'screenshot',
        a11y_grounded: grounded ? {name:grounded.element.name, role:grounded.element.role, snapped_px:grounded.snappedPx} : null,
        display_id: frame.display && frame.display.id != null ? String(frame.display.id) : null};
      history.push(entry);
      audit(ctx.root||'.',{event:'computer_use_action',instruction:instruction.slice(0,200),...entry});
    }
    const failed = batchResults.find(({result})=>!result || !result.ok);
    if(failed)
      return finish(false,`Hands backend failed (${failed.a.action}): ${(failed.result&&failed.result.message)||'unknown error'}`,history,decision);
    if(!after)
      return finish(false,`Batch of ${batchResults.length} action(s) ran but post-action screenshot failed, so it is NOT verified. Stopping.`,history,decision);
    if(terminal && terminal.kind==='done'){
      const proof = `vision-done:${after.hash||vision.hashFrame(after)}`;
      prefetch.cancel('done');
      return {ok:true, verified:true, proof, brain:decision.brain, brainMs, history,
        ultra:ultraStats(),
        message:`Done (vision-confirmed after batch, ${proof}): ${terminal.a.reason||instruction} — ${history.length} action(s).`};
    }
    if(terminal && terminal.kind==='fail')
      return finish(false,`Vision brain says this cannot be done: ${terminal.a.reason||'no reason given'}.`,history,decision);
    if(safety.isAborted())
      return finish(false,`Stopped by you (${safety.stopReason()||'takeover'}). I let go after ${history.length} action(s).`,history,decision);
    frame = after; // next round re-observes (stream latest / fresh capture)
  }
  return finish(false,`Reached max_steps=${maxSteps} without vision confirming done. Last actions: ${history.map(h=>h.action).join(', ')||'none'}.`,history);
  function finish(ok,message,hist,decision){
    prefetch.cancel('finished');
    return {ok, verified:false, message, history:hist, brain:(decision&&decision.brain)||lastBrain, brainMs,
      ultra:ultraStats(),
      proof: ok?undefined:(hist.length?`actions-attempted:${hist.length}`:undefined)};
  }
}
module.exports = { runComputerUse };
