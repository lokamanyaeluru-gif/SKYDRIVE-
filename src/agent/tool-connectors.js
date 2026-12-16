'use strict';
// v0.8 tools: calendar/email/files MCP templates, clipboard, window
// management, terminal agent (approval), code agent via OpenCode.
const fs=require('fs'); const path=require('path'); const {execFile}=require('child_process');
const adapters=require('../adapters'); const opencode=require('./opencode');
// --- MCP templates for calendar/email/files ---
const TEMPLATES={
 calendar:{env:'OPENSKY_CALENDAR_MCP',tools:{list:'list_events',create:'create_event',search:'search_events'},
   sample:{title:'Focus block',start:'2026-01-01T10:00:00',end:'2026-01-01T11:00:00'}},
 email:{env:'OPENSKY_EMAIL_MCP',tools:{list:'list_messages',search:'search_messages',draft:'create_draft',send:'send_message'},
   sample:{to:'name@example.com',subject:'Hello',body:'Draft only until approved.'}},
 files:{env:'OPENSKY_FILES_MCP',tools:{list:'list_directory',read:'read_file',search:'search_files'},
   sample:{path:'.'}}};
function templateConfig(kind,env){
  env=env||process.env; const t=TEMPLATES[kind]; if(!t) return null;
  const spec=env[t.env]||'';
  const [server,tool]=spec.includes(':')?spec.split(/:(.+)/).filter(Boolean):[spec||null,null];
  return {kind,server:server||null,tool:tool||null,tools:t.tools,sample:t.sample,
    configured:!!server,envVar:t.env};
}
async function runTemplate(kind,op,args,ctx){
  ctx=ctx||{}; const cfg=templateConfig(kind,ctx.env);
  if(!cfg) return {ok:false,message:'Unknown connector template: '+kind};
  const tool=cfg.tool||cfg.tools[op]||op;
  if(kind==='email'&&op==='send'&&ctx.approved!==true)
    return {ok:false,needsApproval:true,message:'Email send needs explicit approval. Draft instead. Nothing sent.'};
  if(!cfg.configured) return {ok:false,configured:false,template:{kind,op,tool,sample:cfg.sample},
    message:`${kind} connector not connected. Set ${cfg.envVar}="server:tool" (server in OPENSKY_MCP_SERVERS). Template ready: ${tool} ${JSON.stringify(args||cfg.sample)}`};
  const call=ctx.mcpCallTool||((s,t,a)=>adapters.mcp.callMcpTool(s,t,a));
  const r=await call(cfg.server,tool,args||{});
  return r&&r.ok?{...r,proof:r.proof||`mcp:${cfg.server}.${tool}`,
    message:`${kind} ${op} via MCP ${cfg.server}.${tool}: ${r.message||'done'}`}
    :{ok:false,configured:true,message:(r&&r.message)||`${kind} MCP call failed. Nothing claimed done.`};
}
// --- Clipboard ---
let memoryClipboard='';
function clipboardCommand(op,platform){
  if(platform==='win32') return op==='read'
    ?{cmd:'powershell.exe',args:['-NoProfile','-Command','Get-Clipboard']}
    :{cmd:'clip.exe',args:[]};
  if(platform==='darwin') return op==='read'?{cmd:'pbpaste',args:[]}:{cmd:'pbcopy',args:[]};
  return op==='read'?{cmd:'wl-paste',args:['--no-newline'],fallback:{cmd:'xclip',args:['-selection','clipboard','-o']}}
    :{cmd:'wl-copy',args:[],fallback:{cmd:'xclip',args:['-selection','clipboard']}};
}
async function clipboard(op,text,ctx){
  ctx=ctx||{};
  if(ctx.clipboard){ if(op==='read') return {ok:true,proof:'clipboard-read',message:await ctx.clipboard.readText()};
    await ctx.clipboard.writeText(String(text||'')); memoryClipboard=String(text||'');
    return {ok:true,proof:'clipboard-write',message:'Copied to clipboard ('+String(text||'').length+' chars).'}; }
  const platform=ctx.platform||process.platform;
  const spec=clipboardCommand(op,platform);
  const run=ctx.runFn||((cmd,args,input)=>new Promise(res=>{
    const p=execFile(cmd,args,{timeout:5000},(e,stdout)=>res(e?{ok:false,message:String(e.message)}:{ok:true,message:stdout}));
    if(input!=null){p.stdin.end(input);} }));
  let r=await run(spec.cmd,spec.args,op==='write'?String(text||''):null);
  if(!r.ok&&spec.fallback) r=await run(spec.fallback.cmd,spec.fallback.args,op==='write'?String(text||''):null);
  if(!r.ok){ if(op==='read'&&memoryClipboard) return {ok:true,proof:'clipboard-memory',message:memoryClipboard};
    return {ok:false,configured:false,message:'Clipboard tool unavailable ('+spec.cmd+'). Nothing copied/read.'}; }
  if(op==='write') memoryClipboard=String(text||'');
  return {ok:true,proof:'clipboard-'+op,message:op==='read'?String(r.message||''): 'Copied to clipboard.'};
}
// --- Window management ---
function windowCommand(op,params,platform){
  params=params||{}; const title=String(params.title||params.app||'').replace(/["'`$\\]/g,'');
  if(platform==='win32'){
    const ps={focus:`(New-Object -ComObject WScript.Shell).AppActivate('${title}')`,
      minimize:`Add-Type -Name W -Namespace N -MemberDefinition '[DllImport("user32.dll")] public static extern bool ShowWindowAsync(IntPtr h,int n);'; $p=Get-Process | Where-Object {$_.MainWindowTitle -like '*${title}*'} | Select-Object -First 1; [N.W]::ShowWindowAsync($p.MainWindowHandle,6)`,
      maximize:`Add-Type -Name W -Namespace N -MemberDefinition '[DllImport("user32.dll")] public static extern bool ShowWindowAsync(IntPtr h,int n);'; $p=Get-Process | Where-Object {$_.MainWindowTitle -like '*${title}*'} | Select-Object -First 1; [N.W]::ShowWindowAsync($p.MainWindowHandle,3)`};
    if(op==='snap_left'||op==='snap_right') return {cmd:'powershell.exe',args:['-NoProfile','-Command',
      `$ws=New-Object -ComObject WScript.Shell; $ws.AppActivate('${title}'); Start-Sleep -Milliseconds 200; $ws.SendKeys('%{${op==='snap_left'?'LEFT':'RIGHT'}}')`]};
    if(ps[op]) return {cmd:'powershell.exe',args:['-NoProfile','-Command',ps[op]]};
    return null;
  }
  if(platform==='darwin'){
    const app=title||'Finder';
    const scripts={focus:`tell application "${app}" to activate`,
      minimize:`tell application "System Events" to set miniaturized of window 1 of process "${app}" to true`,
      maximize:`tell application "System Events" to set size of window 1 of process "${app}" to {1920,1080}`};
    return scripts[op]?{cmd:'osascript',args:['-e',scripts[op]]}:null;
  }
  // Linux: wmctrl preferred, xdotool fallback (X11/XWayland; Wayland honest)
  const wm={focus:['-a',title],minimize:['-r',title,'-b','add,hidden'],
    maximize:['-r',title,'-b','add,maximized_vert,maximized_horz'],
    snap_left:['-r',title,'-e','0,0,0,960,1080'],snap_right:['-r',title,'-e','0,960,0,960,1080'],
    move:['-r',title,'-e',`0,${params.x||0},${params.y||0},${params.width||-1},${params.height||-1}`],
    list:['-l']};
  return wm[op]?{cmd:'wmctrl',args:wm[op],fallback:{cmd:'xdotool',args:['search','--name',title,'windowactivate']}}:null;
}
async function windowManage(op,params,ctx){
  ctx=ctx||{}; const platform=ctx.platform||process.platform;
  if(op!=='list'&&ctx.approved!==true&&!ctx.approvedSessionSteps)
    return {ok:false,needsApproval:true,message:'Window '+op+' needs approval. Nothing moved.'};
  const spec=windowCommand(op,params,platform);
  if(!spec) return {ok:false,message:'Unsupported window op: '+op};
  const run=ctx.runFn||((cmd,args)=>adapters.runCli(cmd,args,8000));
  let r=await run(spec.cmd,spec.args);
  if(!r.ok&&spec.fallback) r=await run(spec.fallback.cmd,spec.fallback.args);
  return r.ok?{ok:true,proof:'window-'+op,message:'Window '+op+' done'+(r.message?': '+String(r.message).slice(0,500):'.')}
    :{ok:false,configured:false,message:'Window '+op+' failed ('+spec.cmd+' missing or Wayland restriction). Nothing claimed done.'};
}
// --- Terminal agent (approval + denylist + workspace cwd + timeout) ---
const TERMINAL_DENY=/\b(rm\s+-rf\s+\/|mkfs|dd\s+if=|shutdown|reboot|format\s+[a-z]:|del\s+\/[sq].*\\\*)/i;
async function terminalAgent(command,ctx){
  ctx=ctx||{};
  if(ctx.approved!==true) return {ok:false,needsApproval:true,
    message:'Terminal commands need explicit approval. Nothing ran.'};
  if(!command||TERMINAL_DENY.test(command)) return {ok:false,
    message:'Terminal command refused by denylist. Nothing ran.'};
  const cwd=ctx.cwd||ctx.root||process.cwd();
  const run=ctx.runFn||((cmd)=>new Promise(res=>{
    const shell=process.platform==='win32'?'powershell.exe':'/bin/sh';
    const args=process.platform==='win32'?['-NoProfile','-Command',cmd]:['-c',cmd];
    execFile(shell,args,{cwd,timeout:ctx.timeoutMs||60000,maxBuffer:1024*1024},
      (e,stdout,stderr)=>res({ok:!e,exitCode:e?e.code:0,
        message:String(stdout||'')+(stderr?'\n'+stderr:'')})); }));
  const r=await run(command);
  return {ok:!!r.ok,proof:'terminal-exit-'+(r.exitCode??(r.ok?0:'?')),
    message:String(r.message||'').slice(0,8000)||'(no output)'};
}
// --- Code agent via OpenCode ---
async function codeAgent(instruction,ctx){
  ctx=ctx||{};
  if(ctx.approved!==true) return {ok:false,needsApproval:true,
    message:'Code agent edits need explicit approval. Nothing changed.'};
  const call=ctx.opencodeCall||((p)=>opencode.callText(p,ctx.env,ctx));
  try{ const text=await call('You are a coding agent in the current workspace. Task: '+instruction+
      '\nMake the change, run relevant tests, and summarise files changed + test result. Do not commit or push.');
    return {ok:true,proof:'opencode-code-agent',message:String(text).slice(0,8000)};
  }catch(e){ return {ok:false,configured:false,
    message:'Code agent unavailable: '+e.message+'. Install OpenCode CLI and /connect, or set a provider key.'}; }
}
module.exports={TEMPLATES,templateConfig,runTemplate,clipboard,clipboardCommand,
  windowCommand,windowManage,terminalAgent,codeAgent,TERMINAL_DENY};
