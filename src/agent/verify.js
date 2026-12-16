'use strict';
// Anti-hallucination: a step is only "verified" when a real tool result
// proves it ran. No proof -> honest unverified answer, never fake success.
function verifyResult(step, result){
  if(!result) return {ok:false, verified:false, message:'No tool result came back. Not verified — nothing is claimed done.'};
  const proof = result.proof || null; // explicit proof only — a bare "success" message proves nothing
  if(result.ok && proof) return {...result, verified:true, proof};
  if(result.ok && !proof) return {...result, ok:false, verified:false,
    message:`Unverified: "${step && step.action}" reported success with no proof, so I am not claiming it worked. ${result.message||''}`.trim()};
  return {...result, verified:false};
}
function honestSummary(results){
  const done = results.filter(r=>r.verified);
  const failed = results.filter(r=>!r.verified && !r.needsApproval);
  const waiting = results.filter(r=>r.needsApproval);
  const parts = [];
  if(done.length) parts.push(`Done and verified: ${done.map(r=>r.step.label||r.step.action).join('; ')}.`);
  if(waiting.length) parts.push(`Waiting for your approval: ${waiting.map(r=>r.step.label||r.step.action).join('; ')}.`);
  if(failed.length) parts.push(`Not done / not verified: ${failed.map(r=>`${r.step.label||r.step.action} — ${r.message}`).join('; ')}`);
  return parts.join(' ') || 'Nothing ran.';
}
// Visual verification hook: ctx.observe() may return {screen_changed,
// diff_ratio, window_after} (live vision on the laptop build). Here it is
// optional; absence is reported, never invented.
async function visualCheck(ctx, before){
  if(!ctx || typeof ctx.observe !== 'function')
    return {available:false, message:'No live-vision observer wired in this build; result rests on tool proof only.'};
  try{
    const after = await ctx.observe();
    const vision = require('./vision');
    const diff = before && after ? vision.diffFrames(before, after)
      : (after && after.diff) || {screen_changed:null, diff_ratio:null, method:'no-before-frame'};
    return {available:true, screen_changed: diff.screen_changed,
      diff_ratio: diff.diff_ratio, diff_method: diff.method,
      frame_hash: after ? (after.hash || vision.hashFrame(after)) : null,
      window_after: after && after.window ? after.window : null};
  }catch(e){ return {available:false, message:'Visual check failed: '+String(e.message||e)}; }
}
module.exports = { verifyResult, honestSummary, visualCheck };
