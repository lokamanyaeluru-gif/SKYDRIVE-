'use strict';
const { execFile } = require('child_process');
const adapters = require('../adapters');
const { norm1000ToScreen } = require('./vision');
// Real hands. Backend priority: cua-driver (MCP, then CLI template), then
// OS fallback if present: ydotool/xdotool (Linux), PowerShell+user32
// (Windows, no install), cliclick/osascript (macOS). Missing backend =
// honest error, never fake success. Commands are argv arrays, no shell,
// except the generated PowerShell script which receives the gesture via
// an environment variable (no string interpolation of user text).
const GESTURES = new Set(['move','click','click_norm','double_click','right_click','drag','scroll','type_text','press_key','hotkey','wait']);
const KEYMAP = {enter:'Return',return:'Return',esc:'Escape',escape:'Escape',tab:'Tab',space:'space',
  backspace:'BackSpace',delete:'Delete',del:'Delete',up:'Up',down:'Down',left:'Left',right:'Right',
  home:'Home',end:'End',pageup:'Prior',pagedown:'Next',ctrl:'ctrl',control:'ctrl',alt:'alt',
  shift:'shift',super:'super',win:'super',cmd:'command',command:'command',meta:'super'};
function normKey(k){ const s=String(k||'').trim().toLowerCase(); return KEYMAP[s] || (s.length===1 ? s : s.replace(/\s+/g,'')); }
function validateGesture(g){
  if(!g || !GESTURES.has(g.action)) return `Unknown gesture: ${g && g.action}`;
  if(['move','click','click_norm','double_click','right_click','drag','scroll'].includes(g.action)
     && (g.x==null || g.y==null) && g.action!=='scroll') return `${g.action} needs x,y (norm1000)`;
  if(g.action==='drag' && (g.x2==null || g.y2==null)) return 'drag needs x2,y2 (norm1000)';
  if(g.action==='type_text' && !g.text) return 'type_text needs text';
  if(g.action==='press_key' && !g.key) return 'press_key needs key';
  if(g.action==='hotkey' && !(g.keys && g.keys.length) && !g.key) return 'hotkey needs keys[]';
  return null;
}
function resolvePoints(g, display){
  const p = (g.x!=null && g.y!=null) ? norm1000ToScreen(g.x,g.y,display) : null;
  const p2 = (g.x2!=null && g.y2!=null) ? norm1000ToScreen(g.x2,g.y2,display) : null;
  return {p, p2};
}
// --- command construction (pure, unit-tested) -----------------------------
function ydotoolCommands(g, display){
  const {p,p2} = resolvePoints(g,display); const mv=(q)=>['mousemove','--absolute','-x',String(q.x),'-y',String(q.y)];
  switch(g.action){
    case 'move': return [mv(p)];
    case 'click': case 'click_norm': return [mv(p),['click','0xC0']];
    case 'double_click': return [mv(p),['click','0xC0'],['click','0xC0']];
    case 'right_click': return [mv(p),['click','0xC1']];
    case 'drag': return [mv(p),['click','0x40'],mv(p2),['click','0x80']];
    case 'scroll': { const n=Math.max(1,Math.min(20,Math.round(Math.abs(g.scrollY||300)/120)));
      return [...(p?[mv(p)]:[]), ['mousemove','--wheel','-y',String((g.scrollY||300)>0?-n:n)]]; }
    case 'type_text': return [['type','--',String(g.text)]];
    case 'press_key': return [['key', ydotoolKey(g.key)]];
    case 'hotkey': return [['key', (g.keys||[g.key]).map(ydotoolKey).join('+')]];
    default: return null;
  }
}
function ydotoolKey(k){ const n=normKey(k);
  return {Return:'28:1 28:0',Escape:'1:1 1:0',Tab:'15:1 15:0',space:'57:1 57:0',ctrl:'29',alt:'56',shift:'42',super:'125'}[n] || n; }
function xdotoolCommands(g, display){
  const {p,p2} = resolvePoints(g,display); const mv=(q)=>['mousemove',String(q.x),String(q.y)];
  switch(g.action){
    case 'move': return [mv(p)];
    case 'click': case 'click_norm': return [mv(p),['click','1']];
    case 'double_click': return [mv(p),['click','--repeat','2','--delay','120','1']];
    case 'right_click': return [mv(p),['click','3']];
    case 'drag': return [mv(p),['mousedown','1'],mv(p2),['mouseup','1']];
    case 'scroll': { const n=Math.max(1,Math.min(20,Math.round(Math.abs(g.scrollY||300)/120)));
      return [...(p?[mv(p)]:[]), ['click','--repeat',String(n),(g.scrollY||300)>0?'5':'4']]; }
    case 'type_text': return [['type','--clearmodifiers','--',String(g.text)]];
    case 'press_key': return [['key','--clearmodifiers',normKey(g.key)]];
    case 'hotkey': return [['key','--clearmodifiers',(g.keys||[g.key]).map(normKey).join('+')]];
    default: return null;
  }
}
function cliclickCommands(g, display){
  const {p,p2} = resolvePoints(g,display); const at=(q)=>`${q.x},${q.y}`;
  switch(g.action){
    case 'move': return [['m:'+at(p)]];
    case 'click': case 'click_norm': return [['c:'+at(p)]];
    case 'double_click': return [['dc:'+at(p)]];
    case 'right_click': return [['rc:'+at(p)]];
    case 'drag': return [['dd:'+at(p)],['m:'+at(p2)],['du:'+at(p2)]];
    case 'scroll': return null; // cliclick has no wheel; honest partial
    case 'type_text': return [['t:'+String(g.text)]];
    case 'press_key': return [['kp:'+normKey(g.key).toLowerCase()]];
    case 'hotkey': { const ks=(g.keys||[g.key]).map(k=>normKey(k).toLowerCase());
      return [['kd:'+ks.slice(0,-1).join(',')],['kp:'+ks[ks.length-1]],['ku:'+ks.slice(0,-1).join(',')]]; }
    default: return null;
  }
}
function osaEscape(s){ return String(s).replace(/\\/g,'\\\\').replace(/"/g,'\\"').replace(/[\r\n]/g,' '); }
function osascriptCommands(g){
  switch(g.action){
    case 'type_text': return [['-e',`tell application "System Events" to keystroke "${osaEscape(g.text)}"`]];
    case 'press_key': { const codes={Return:36,Escape:53,Tab:48,space:49,BackSpace:51,Delete:117,Up:126,Down:125,Left:123,Right:124};
      const c=codes[normKey(g.key)]; return c?[['-e',`tell application "System Events" to key code ${c}`]]:null; }
    case 'hotkey': { const ks=(g.keys||[g.key]).map(normKey); const mods=ks.slice(0,-1)
        .map(k=>({command:'command down',ctrl:'control down',alt:'option down',shift:'shift down'}[k])).filter(Boolean);
      return [['-e',`tell application "System Events" to keystroke "${osaEscape(ks[ks.length-1])}"${mods.length?' using {'+mods.join(', ')+'}':''}`]]; }
    default: return null; // mouse needs cliclick
  }
}
// Windows: one generated PowerShell script, gesture JSON via env var.
function powershellScript(){
  return [
    "$ErrorActionPreference='Stop'",
    "$g = $env:OPENSKY_GESTURE_JSON | ConvertFrom-Json",
    "Add-Type -AssemblyName System.Windows.Forms",
    "Add-Type @'",
    "using System; using System.Runtime.InteropServices;",
    "public class OpenskyMouse {",
    " [DllImport(\"user32.dll\")] public static extern bool SetCursorPos(int x,int y);",
    " [DllImport(\"user32.dll\")] public static extern void mouse_event(uint f,int dx,int dy,int d,IntPtr e); }",
    "'@",
    "function Move-To($x,$y){ [OpenskyMouse]::SetCursorPos([int]$x,[int]$y) | Out-Null; Start-Sleep -Milliseconds 60 }",
    "function Click-Btn($down,$up){ [OpenskyMouse]::mouse_event($down,0,0,0,[IntPtr]::Zero); Start-Sleep -Milliseconds 50; [OpenskyMouse]::mouse_event($up,0,0,0,[IntPtr]::Zero) }",
    "switch($g.action){",
    " 'move' { Move-To $g.px $g.py }",
    " {$_ -in 'click','click_norm'} { Move-To $g.px $g.py; Click-Btn 0x0002 0x0004 }",
    " 'double_click' { Move-To $g.px $g.py; Click-Btn 0x0002 0x0004; Start-Sleep -Milliseconds 120; Click-Btn 0x0002 0x0004 }",
    " 'right_click' { Move-To $g.px $g.py; Click-Btn 0x0008 0x0010 }",
    " 'drag' { Move-To $g.px $g.py; [OpenskyMouse]::mouse_event(0x0002,0,0,0,[IntPtr]::Zero); Start-Sleep -Milliseconds 120; Move-To $g.px2 $g.py2; [OpenskyMouse]::mouse_event(0x0004,0,0,0,[IntPtr]::Zero) }",
    " 'scroll' { if($null -ne $g.px){ Move-To $g.px $g.py }; [OpenskyMouse]::mouse_event(0x0800,0,0,[int](-1*$g.scrollY),[IntPtr]::Zero) }",
    " 'type_text' { [System.Windows.Forms.SendKeys]::SendWait($g.sendKeysText) }",
    " 'press_key' { [System.Windows.Forms.SendKeys]::SendWait($g.sendKeysKey) }",
    " 'hotkey' { [System.Windows.Forms.SendKeys]::SendWait($g.sendKeysKey) }",
    " default { throw \"unknown gesture $($g.action)\" }",
    "}",
    "Write-Output 'ok'"
  ].join('\n');
}
function sendKeysEscape(text){ return String(text).replace(/([+^%~(){}[\]])/g,'{$1}').replace(/\r\n|\n/g,'{ENTER}'); }
function sendKeysKey(g){
  const map={Return:'{ENTER}',Escape:'{ESC}',Tab:'{TAB}',space:' ',BackSpace:'{BACKSPACE}',Delete:'{DELETE}',
    Up:'{UP}',Down:'{DOWN}',Left:'{LEFT}',Right:'{RIGHT}',Home:'{HOME}',End:'{END}',Prior:'{PGUP}',Next:'{PGDN}'};
  if(g.action==='press_key') return map[normKey(g.key)] || String(g.key);
  const ks=(g.keys||[g.key]).map(normKey); const mods=ks.slice(0,-1)
    .map(k=>({ctrl:'^',alt:'%',shift:'+',super:'',command:''}[k]||'')).join('');
  const last=ks[ks.length-1]; return mods + (map[last] || last);
}
function powershellGesture(g, display){
  const {p,p2}=resolvePoints(g,display);
  return {...g, px:p?p.x:null, py:p?p.y:null, px2:p2?p2.x:null, py2:p2?p2.y:null,
    scrollY:g.scrollY||300, sendKeysText:sendKeysEscape(g.text||''), sendKeysKey:sendKeysKey(g)};
}
// --- backend selection / execution ----------------------------------------
function defaultRunner(file, args, opts){
  opts=opts||{};
  return new Promise((resolve)=>{
    let spec; try{ spec=adapters.spawnSpec(file,args,opts); }
    catch(e){ return resolve({ok:false,message:e.message}); }
    execFile(spec.file, spec.args, {...spec.options, timeout:opts.timeout||30000,
      maxBuffer:1024*1024, env:{...process.env,...(opts.env||{}),...(opts.extraEnv||{})}},
      (err,stdout,stderr)=>{
        if(err) return resolve({ok:false,message:String(stderr||err.message).slice(0,1000)});
        resolve({ok:true,proof:'backend-exit-0',message:String(stdout).trim().slice(0,1000)||'ok'});
      });
  });
}
function backendStatus(ctx){
  ctx=ctx||{}; const env=ctx.env||process.env; const platform=ctx.platform||process.platform;
  const which=ctx.whichFn||((c)=>adapters.which(c,{platform,env}));
  const cuaCmd=env.OPENSKY_CUA_CMD||(platform==='win32'?'cua-driver.exe':'cua-driver');
  const found=[];
  if(env.OPENSKY_CUA_MCP) found.push('cua-driver MCP ('+env.OPENSKY_CUA_MCP+')');
  if(which(cuaCmd)) found.push('cua-driver CLI');
  if(platform==='linux'){ if(which('ydotool'))found.push('ydotool'); if(which('xdotool'))found.push('xdotool'); }
  if(platform==='win32') found.push('PowerShell+user32 (built-in)');
  if(platform==='darwin'){ if(which('cliclick'))found.push('cliclick'); if(which('osascript'))found.push('osascript'); }
  return {platform, backends:found,
    message: found.length?`hands backends: ${found.join(', ')}`
      :'hands: NO backend found. Install cua-driver, or ydotool/xdotool on Linux (Windows has a built-in fallback).'};
}
async function performGesture(g, ctx){
  ctx=ctx||{}; const env=ctx.env||process.env; const platform=ctx.platform||process.platform;
  const which=ctx.whichFn||((c)=>adapters.which(c,{platform,env}));
  const run=ctx.runner||defaultRunner;
  const err=validateGesture(g); if(err) return {ok:false,configured:true,message:err};
  if(g.action==='wait'){ await new Promise(r=>setTimeout(r,Math.min(g.ms||500,10000)));
    return {ok:true,proof:'wait-elapsed',backend:'timer',message:`Waited ${g.ms||500}ms`}; }
  const display=ctx.display;
  // 1) cua-driver MCP
  if(env.OPENSKY_CUA_MCP && !ctx.skipCua){
    const tool=env.OPENSKY_CUA_MCP_TOOL||'computer_use';
    const args={...g, ...(display?{display}:{})};
    let r;
    if(ctx.mcpCall) r=await ctx.mcpCall(env.OPENSKY_CUA_MCP, tool, args);
    else {
      let cfg=null; try{ cfg=JSON.parse(env.OPENSKY_CUA_MCP); }catch(_){}
      if(cfg && cfg.command) r=await adapters.mcpCall(cfg,'tools/call',{name:tool,arguments:args});
      else r=await adapters.mcp.callMcpTool(env.OPENSKY_CUA_MCP, tool, args);
    }
    if(r && r.ok) return {...r,backend:'cua-driver MCP',proof:r.proof||'mcp-result'};
    if(env.OPENSKY_CUA_STRICT==='1') return {...r,backend:'cua-driver MCP',
      message:'cua-driver MCP failed and OPENSKY_CUA_STRICT=1, so no fallback was tried. '+(r.message||'')};
    // else fall through to CLI/OS fallback, honestly noting it in result
    ctx._cuaMcpError=r && r.message;
  }
  // 2) cua-driver CLI template
  const cuaCmd=env.OPENSKY_CUA_CMD||(platform==='win32'?'cua-driver.exe':'cua-driver');
  const cuaFound=!ctx.skipCua && which(cuaCmd);
  if(cuaFound){
    const {p,p2}=resolvePoints(g,display);
    const vars={instruction:g.reason||g.action, action:g.action, x:g.x??'',y:g.y??'',x2:g.x2??'',y2:g.y2??'',
      px:p?p.x:'',py:p?p.y:'',px2:p2?p2.x:'',py2:p2?p2.y:'',text:g.text||'',key:g.key||'',
      keys:(g.keys||[]).join('+'),scrollY:g.scrollY||'',json:JSON.stringify(g)};
    const args=adapters.templateArgs('OPENSKY_CUA_GESTURE_ARGS',
      ['gesture','{action}','--json','{json}'], vars, env);
    const r=await run(cuaFound,args,{platform,env});
    if(r.ok) return {...r,backend:'cua-driver CLI'};
    if(env.OPENSKY_CUA_STRICT==='1') return {...r,backend:'cua-driver CLI'};
    ctx._cuaCliError=r.message;
  }
  // 3) OS fallback
  const seq = async (file, commands, backend)=>{
    for(const args of commands){ const r=await run(file,args,{platform,env});
      if(!r.ok) return {...r,backend,message:`${backend} failed on [${args.join(' ')}]: ${r.message}`}; }
    return {ok:true,proof:'backend-exit-0',backend,message:`${g.action} done via ${backend}`};
  };
  if(platform==='win32'){
    const ps=which('powershell.exe')||'powershell.exe';
    const r=await run(ps,['-NoProfile','-NonInteractive','-Command',powershellScript()],
      {platform,env,extraEnv:{OPENSKY_GESTURE_JSON:JSON.stringify(powershellGesture(g,display))}});
    return r.ok?{...r,backend:'PowerShell+user32'}:{...r,backend:'PowerShell+user32',
      message:'Windows hands failed (PowerShell/user32): '+r.message};
  }
  if(platform==='darwin'){
    const cc=which('cliclick');
    if(cc){ const cmds=cliclickCommands(g,display);
      if(cmds) return seq(cc,cmds,'cliclick');
      if(g.action!=='scroll') return {ok:false,configured:true,backend:'cliclick',message:`cliclick cannot do ${g.action}. NOT done.`}; }
    const osa=which('osascript');
    if(osa){ const cmds=osascriptCommands(g); if(cmds) return seq(osa,cmds,'osascript'); }
    return {ok:false,configured:false,message:`No macOS hands backend for ${g.action} (install cliclick: brew install cliclick). NOT done.`};
  }
  // Linux / Omarchy
  const yd=which('ydotool');
  if(yd){ const cmds=ydotoolCommands(g,display); if(cmds) return seq(yd,cmds,'ydotool'); }
  const xd=which('xdotool');
  if(xd){ const cmds=xdotoolCommands(g,display); if(cmds) return seq(xd,cmds,'xdotool'); }
  return {ok:false,configured:false,
    message:`No hands backend installed, so ${g.action} was NOT done. Install cua-driver, or on Omarchy: sudo pacman -S ydotool (then enable ydotoold) or xdotool (X11/XWayland only).`+
      (ctx._cuaMcpError?` cua MCP error: ${ctx._cuaMcpError}`:'')+(ctx._cuaCliError?` cua CLI error: ${ctx._cuaCliError}`:'')};
}
module.exports={ GESTURES, normKey, validateGesture, resolvePoints, ydotoolCommands, xdotoolCommands,
  cliclickCommands, osascriptCommands, powershellScript, powershellGesture, sendKeysEscape, sendKeysKey,
  backendStatus, performGesture, defaultRunner };
