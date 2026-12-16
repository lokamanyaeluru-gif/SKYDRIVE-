'use strict';
// Recording/replay macros: record gestures, replay with vision/diff verify.
const fs=require('fs'); const path=require('path');
function macroDir(root){ return path.join(root,'macros'); }
function safeName(name){ const n=String(name||'').toLowerCase().replace(/[^a-z0-9-_]+/g,'-').replace(/^-|-$/g,'');
  if(!n) throw new Error('Macro name required'); return n; }
class MacroRecorder{
  constructor(name){ this.name=safeName(name); this.actions=[]; this.startedAt=Date.now(); this.recording=true; }
  record(action){ if(!this.recording) return null;
    const a={...action,atMs:Date.now()-this.startedAt}; this.actions.push(a); return a; }
  stop(){ this.recording=false; return this.toJSON(); }
  toJSON(){ return {name:this.name,version:1,actions:this.actions,recordedAt:new Date().toISOString()}; }
}
function saveMacro(root,macro){
  const dir=macroDir(root); fs.mkdirSync(dir,{recursive:true});
  const file=path.join(dir,safeName(macro.name)+'.json');
  fs.writeFileSync(file,JSON.stringify(macro,null,2));
  return {ok:true,proof:'macro-saved:'+macro.actions.length+'-actions',path:file,
    message:`Saved macro "${macro.name}" (${macro.actions.length} actions).`};
}
function loadMacro(root,name){
  const file=path.join(macroDir(root),safeName(name)+'.json');
  if(!fs.existsSync(file)) return null;
  return JSON.parse(fs.readFileSync(file,'utf8'));
}
function listMacros(root){
  const dir=macroDir(root); if(!fs.existsSync(dir)) return [];
  return fs.readdirSync(dir).filter(f=>f.endsWith('.json')).map(f=>f.slice(0,-5));
}
async function replayMacro(root,name,ctx){
  ctx=ctx||{};
  if(ctx.approved!==true&&!ctx.approvedSessionSteps)
    return {ok:false,needsApproval:true,message:'Macro replay needs approval. Nothing replayed.'};
  const macro=typeof name==='object'?name:loadMacro(root,name);
  if(!macro) return {ok:false,message:'No macro named "'+name+'".'};
  const perform=ctx.performGesture;
  if(typeof perform!=='function') return {ok:false,configured:false,
    message:'No hands backend wired for macro replay. Nothing replayed.'};
  const history=[]; let verified=0;
  for(const [i,a] of macro.actions.entries()){
    if(ctx.isAborted&&ctx.isAborted()) return {ok:false,verified:false,history,
      message:'Macro replay stopped (takeover) at step '+(i+1)+'.'};
    const before=ctx.observe?await ctx.observe().catch(()=>null):null;
    const r=await perform(a);
    if(!r||!r.ok) return {ok:false,verified:false,history,
      message:`Macro step ${i+1} (${a.action}) failed: ${(r&&r.message)||'hands error'}. Stopped.`};
    let proof='gesture-ok';
    if(ctx.observe){ const after=await ctx.observe().catch(()=>null);
      if(before&&after){ const vision=require('./vision');
        const d=vision.diffFrames(before,after);
        proof='diff:'+d.diff_ratio; if(d.screen_changed) verified++; } }
    history.push({step:i+1,action:a.action,proof});
    if(ctx.sleep&&a.atMs!=null&&macro.actions[i+1])
      await ctx.sleep(Math.min(2000,Math.max(0,macro.actions[i+1].atMs-a.atMs)));
  }
  return {ok:true,proof:'macro-replay:'+history.length+'-steps',history,verifiedSteps:verified,
    message:`Replayed macro "${macro.name}": ${history.length} steps, ${verified} screen-change verified.`};
}
module.exports={MacroRecorder,saveMacro,loadMacro,listMacros,replayMacro,safeName};
