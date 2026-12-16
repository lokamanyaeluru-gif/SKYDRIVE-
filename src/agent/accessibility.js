'use strict';
// Accessibility / UI-tree grounding (optional, honest fallback).
// Vision coords can be snapped to a real UI element centre when a tree
// is available: Windows UIA (PowerShell), Linux AT-SPI (python3 +
// pyatspi if present), macOS AX (osascript/System Events). Probes are
// timeout-bounded and cached; a dead/slow tree is skipped fast and the
// loop stays vision-only (the v0.3 lesson: never burn turns probing).
// Elements: {name, role, x,y,width,height} in global screen pixels.
const { execFile } = require('child_process');
const adapters = require('../adapters');
const vision = require('./vision');

function enabled(env){
  env = env || process.env;
  return !['0','false','no','off'].includes(
    String(env.OPENSKY_A11Y ?? '1').toLowerCase().trim());
}
// --- command construction (pure) -----------------------------------------
function probeCommand(platform, env){
  env = env || process.env;
  if(env.OPENSKY_A11Y_CMD) return {file:env.OPENSKY_A11Y_CMD, args:[]};
  if(platform === 'win32') return {file:'powershell.exe',
    args:['-NoProfile','-NonInteractive','-Command', uiaScript()]};
  if(platform === 'darwin') return {file:'osascript', args:['-e', axScript()]};
  return {file:'python3', args:['-c', atspiScript()]};
}
function uiaScript(){
  // Foreground window descendants, JSON lines. Bounded count.
  return [
    "$ErrorActionPreference='Stop'",
    "Add-Type -AssemblyName UIAutomationClient, UIAutomationTypes",
    "$root=[System.Windows.Automation.AutomationElement]::FocusedElement",
    "if($null -eq $root){ $root=[System.Windows.Automation.AutomationElement]::RootElement }",
    "$cond=[System.Windows.Automation.Condition]::TrueCondition",
    "$els=$root.FindAll([System.Windows.Automation.TreeScope]::Descendants,$cond)",
    "$out=@(); $n=0",
    "foreach($e in $els){ if($n -ge 300){break}; $n++; try{ $r=$e.Current.BoundingRectangle;",
    " if($r.Width -gt 0 -and $r.Height -gt 0){ $out+=@{name=$e.Current.Name;role=$e.Current.ControlType.ProgrammaticName;x=[int]$r.X;y=[int]$r.Y;width=[int]$r.Width;height=[int]$r.Height} } }catch{} }",
    "$out | ConvertTo-Json -Compress"
  ].join('\n');
}
function atspiScript(){
  return [
    "import json,sys",
    "try:",
    " import pyatspi",
    "except Exception as e:",
    " print(json.dumps({'error':'pyatspi not available: '+str(e)})); sys.exit(0)",
    "out=[]",
    "def walk(node,depth=0):",
    " if depth>6 or len(out)>=300: return",
    " try:",
    "  ext=node.queryComponent().getExtents(pyatspi.DESKTOP_COORDS)",
    "  if ext.width>0 and ext.height>0:",
    "   out.append({'name':node.name or '','role':node.getRoleName(),'x':ext.x,'y':ext.y,'width':ext.width,'height':ext.height})",
    " except Exception: pass",
    " try:",
    "  for i in range(node.childCount): walk(node.getChildAtIndex(i),depth+1)",
    " except Exception: pass",
    "desktop=pyatspi.Registry.getDesktop(0)",
    "for app in desktop:",
    " try: walk(app)",
    " except Exception: pass",
    "print(json.dumps(out))"
  ].join('\n');
}
function axScript(){
  // Frontmost app windows' UI elements (name/role/position/size), TSV.
  return 'tell application "System Events" to tell (first application process whose frontmost is true) ' +
    'to get {name, role, position, size} of every UI element of window 1';
}
// --- parsing (pure) --------------------------------------------------------
function normalizeElement(e){
  if(!e || typeof e !== 'object') return null;
  const x=Number(e.x), y=Number(e.y), w=Number(e.width), h=Number(e.height);
  if(![x,y,w,h].every(Number.isFinite) || w<=0 || h<=0) return null;
  return {name:String(e.name||'').slice(0,200), role:String(e.role||'').slice(0,80),
    x:Math.round(x), y:Math.round(y), width:Math.round(w), height:Math.round(h),
    cx:Math.round(x+w/2), cy:Math.round(y+h/2)};
}
function parseElements(stdout, platform){
  const s = String(stdout||'').trim();
  if(!s) return {elements:[], error:'empty accessibility output'};
  try{
    const j = JSON.parse(s);
    if(j && j.error) return {elements:[], error:String(j.error)};
    const arr = Array.isArray(j) ? j : [j];
    return {elements:arr.map(normalizeElement).filter(Boolean)};
  }catch(_){ /* fall through to TSV-ish AX output */ }
  // macOS osascript list output is best-effort; extract name + numbers.
  const elements = [];
  const re = /([^,{]+),\s*([A-Za-z ]+),\s*\{(-?\d+),\s*(-?\d+)\},\s*\{(\d+),\s*(\d+)\}/g;
  let m; while((m = re.exec(s)) && elements.length < 300){
    const el = normalizeElement({name:m[1].trim(), role:m[2].trim(),
      x:+m[3], y:+m[4], width:+m[5], height:+m[6]});
    if(el) elements.push(el);
  }
  return elements.length ? {elements}
    : {elements:[], error:'unparseable accessibility output ('+(platform||'?')+')'};
}
// Snap a norm1000 point to the nearest element centre within radiusPx
// (global pixels). Returns {x,y norm1000, element, snappedPx} or null.
function snapToElement(action, elements, display, opts){
  opts = opts || {};
  if(!action || action.x==null || action.y==null || !elements || !elements.length) return null;
  const radius = opts.radiusPx == null ? 80 : opts.radiusPx;
  const p = vision.norm1000ToScreen(action.x, action.y, display);
  let best = null;
  for(const e of elements){
    const el = e.cx != null ? e : normalizeElement(e);
    if(!el) continue;
    // Inside the element beats merely near its centre.
    const inside = p.x>=el.x && p.x<el.x+el.width && p.y>=el.y && p.y<el.y+el.height;
    const d = Math.hypot(el.cx-p.x, el.cy-p.y);
    const score = inside ? d - 10000 : d;
    if((inside || d <= radius) && (!best || score < best.score))
      best = {element:el, distancePx:Math.round(d), inside, score};
  }
  if(!best) return null;
  const norm = vision.screenToNorm1000(best.element.cx, best.element.cy, display);
  return {x:norm.x, y:norm.y, element:best.element,
    snappedPx:best.distancePx, inside:best.inside};
}
function findElement(elements, query){
  const q = String(query||'').toLowerCase().trim();
  if(!q) return null;
  return (elements||[]).find(e=>String(e.name||'').toLowerCase()===q)
      || (elements||[]).find(e=>String(e.name||'').toLowerCase().includes(q)) || null;
}
// --- probe with timeout + cache (dead trees skipped fast) -----------------
class A11yProbe {
  constructor(opts){
    opts = opts || {};
    this.env = opts.env || process.env;
    this.platform = opts.platform || process.platform;
    this.runner = opts.runner || null; // injectable (file,args,timeout)=>{ok,message}
    this.whichFn = opts.whichFn || ((c)=>adapters.which(c,{platform:this.platform,env:this.env}));
    this.timeoutMs = opts.timeoutMs == null
      ? Number(this.env.OPENSKY_A11Y_TIMEOUT_MS || 1500) : opts.timeoutMs;
    this.cacheMs = opts.cacheMs == null
      ? Number(this.env.OPENSKY_A11Y_CACHE_MS || 3000) : opts.cacheMs;
    this.cache = null; this.failures = 0; this.disabledUntil = 0;
  }
  async tree(now){
    now = now == null ? Date.now() : now;
    if(!enabled(this.env)) return {elements:[], source:'disabled', error:'OPENSKY_A11Y=off'};
    if(this.cache && now - this.cache.at < this.cacheMs)
      return {...this.cache.result, cached:true};
    if(now < this.disabledUntil)
      return {elements:[], source:'backoff', error:'accessibility probe failing; vision-only for now'};
    const cmd = probeCommand(this.platform, this.env);
    const file = this.whichFn(cmd.file);
    if(!file && !this.runner){
      this.noteFailure(now);
      return {elements:[], source:'missing',
        error:`${cmd.file} not found; accessibility grounding unavailable, vision-only`};
    }
    let r;
    try{
      r = this.runner ? await this.runner(file||cmd.file, cmd.args, this.timeoutMs)
                      : await runWithTimeout(file, cmd.args, this.timeoutMs, this.platform, this.env);
    }catch(e){ r = {ok:false, message:String(e.message||e)}; }
    if(!r || !r.ok){
      this.noteFailure(now);
      return {elements:[], source:this.platform, error:(r&&r.message)||'accessibility probe failed'};
    }
    const parsed = parseElements(r.message, this.platform);
    if(parsed.error && !parsed.elements.length) this.noteFailure(now);
    else this.failures = 0;
    const result = {elements:parsed.elements, source:this.platform,
      error:parsed.error || null};
    this.cache = {at:now, result};
    return result;
  }
  noteFailure(now){
    this.failures++;
    // After 2 failures, back off 60s: skip dead probes fast.
    if(this.failures >= 2) this.disabledUntil = now + 60000;
  }
  // Ground one action: returns possibly-snapped copy + grounding info.
  async ground(action, display, now){
    if(!action || !['click','click_norm','double_click','right_click','move'].includes(action.action))
      return {action, grounded:false};
    const t = await this.tree(now);
    if(!t.elements.length) return {action, grounded:false, a11yError:t.error};
    const snap = snapToElement(action, t.elements, display,
      {radiusPx:Number(this.env.OPENSKY_A11Y_SNAP_PX || 80)});
    if(!snap) return {action, grounded:false, elements:t.elements.length};
    return {action:{...action, x:snap.x, y:snap.y,
              reason:((action.reason||'')+` [a11y snap: ${snap.element.role} "${snap.element.name}"]`).trim()},
      grounded:true, element:snap.element, snappedPx:snap.snappedPx};
  }
}
function runWithTimeout(file, args, timeoutMs, platform, env){
  return new Promise((resolve)=>{
    let spec;
    try{ spec = adapters.spawnSpec(file, args, {platform, env}); }
    catch(e){ return resolve({ok:false, message:e.message}); }
    execFile(spec.file, spec.args,
      {...spec.options, timeout:timeoutMs, maxBuffer:2*1024*1024},
      (err, stdout, stderr)=>{
        if(err) return resolve({ok:false,
          message:String(stderr||err.message).slice(0,500)});
        resolve({ok:true, message:String(stdout)});
      });
  });
}
module.exports = { enabled, probeCommand, uiaScript, atspiScript, axScript,
  normalizeElement, parseElements, snapToElement, findElement, A11yProbe };
