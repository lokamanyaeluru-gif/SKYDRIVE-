'use strict';
/**
 * Adapters: real CLI invocation when the binary exists, honest
 * not-installed errors (with install hint) when it does not. Nothing here
 * fakes success. Command templates are env-configurable because these
 * CLIs evolve; {instruction}/{query}/{url} placeholders are substituted as
 * single argv entries (no shell, no injection).
 *  OPENSKY_CUA_CMD / OPENSKY_BROWSER_CMD / OPENSKY_REACH_CMD  binary name
 *  OPENSKY_CUA_ARGS / OPENSKY_BROWSER_ARGS / OPENSKY_REACH_ARGS
 *    JSON array template, e.g. '["act","{instruction}"]'
 * MCP: OPENSKY_MCP_SERVERS='{"name":{"command":"...","args":[...]}}'
 *  a minimal stdio JSON-RPC client (initialize, tools/list, tools/call).
 */
const { execFile, spawn } = require('child_process');
const fs = require('fs'); const path = require('path');

function which(cmd, opts){
  opts = opts || {};
  const platform = opts.platform || process.platform;
  const env = opts.env || process.env;
  const pathImpl = platform==='win32' ? path.win32 : path.posix;
  if(!cmd) return null;
  cmd = String(cmd).trim().replace(/^"|"$/g,'');
  if(!cmd) return null;
  const hasSep = cmd.includes('/') || cmd.includes('\\');
  // Windows PATHEXT decides what counts as executable; .exe/.cmd/.bat first.
  let exts = [''];
  if(platform==='win32'){
    const pathext = (env.PATHEXT || '.COM;.EXE;.BAT;.CMD')
      .split(';').map(e=>e.trim().toLowerCase()).filter(Boolean);
    const lower = cmd.toLowerCase();
    exts = pathext.some(e=>lower.endsWith(e)) ? [''] : [...pathext, ''];
  }
  const candidates = [];
  if(hasSep){
    const base = platform==='win32' ? cmd.replace(/\//g,'\\') : cmd;
    for(const e of exts) candidates.push(base+e);
  } else {
    const dirs = (env.PATH || env.Path || '').split(pathImpl.delimiter)
      .map(d=>d.trim().replace(/^"|"$/g,'')).filter(Boolean);
    // Windows always searches System32 for built-in tools (notepad, calc...)
    if(platform==='win32' && env.SystemRoot)
      dirs.push(pathImpl.join(env.SystemRoot,'System32'));
    for(const d of dirs) for(const e of exts) candidates.push(pathImpl.join(d, cmd+e));
  }
  for(const c of candidates){
    try{
      if(platform==='win32'){ if(fs.statSync(c).isFile()) return c; }
      else { fs.accessSync(c, fs.constants.X_OK); return c; }
    }catch(_){/* keep looking */}
  }
  return null;
}
// .cmd/.bat files cannot be execFile'd directly on Windows (EINVAL since
// the Node batch-file security fix); they must go through cmd.exe with
// every argument quoted. Reject the characters cmd would expand/interpret.
function windowsQuoteArg(arg){
  const a = String(arg);
  if(/[\r\n%!]/.test(a)) throw new Error('Argument contains characters cmd.exe would expand (% ! or newline); refused for batch-file safety.');
  return '"' + a.replace(/"/g,'\\"') + '"';
}
function isBatchFile(file, platform){
  return (platform||process.platform)==='win32' && /\.(cmd|bat)$/i.test(String(file||''));
}
function spawnSpec(file, args, opts){
  opts = opts || {};
  const platform = opts.platform || process.platform;
  const env = opts.env || process.env;
  args = args || [];
  if(isBatchFile(file, platform)){
    const line = [windowsQuoteArg(file), ...args.map(windowsQuoteArg)].join(' ');
    return { file: env.ComSpec || 'cmd.exe', args:['/d','/s','/c', line],
             options:{ windowsHide:true, windowsVerbatimArguments:true } };
  }
  return { file, args, options:{ windowsHide:true } };
}
function launchDetached(file, args, opts){
  opts = opts || {};
  return new Promise((resolve,reject)=>{
    let spec;
    try{ spec = spawnSpec(file, args, opts); }catch(e){ return reject(e); }
    const child = spawn(spec.file, spec.args,
      {...spec.options, detached:true, stdio:'ignore', windowsHide:false});
    let settled=false;
    child.on('error', e=>{ if(!settled){ settled=true; reject(e); } });
    // GUI apps (explorer.exe especially) may exit non-zero or stay running;
    // a short no-error window is the launch proof.
    setTimeout(()=>{ if(!settled){ settled=true; try{child.unref();}catch(_){} resolve({pid:child.pid}); } }, 350);
  });
}
function runCli(cmd, args, timeout=60000, opts){
  return new Promise((resolve)=>{
    let spec;
    try{ spec = spawnSpec(cmd, args, opts); }
    catch(e){ return resolve({ok:false, configured:true, message:e.message}); }
    execFile(spec.file, spec.args, {...spec.options, timeout, maxBuffer:1024*1024}, (err, stdout, stderr)=>{
      if(err && err.code==='ENOENT') return resolve({ok:false, configured:false, message:`${cmd} is not installed.`});
      if(err) return resolve({ok:false, configured:true, message:String(stderr||err.message).slice(0,1000)});
      resolve({ok:true, configured:true, proof:'cli-exit-0', message:String(stdout).trim().slice(0,6000) || '(no output)'});
    });
  });
}
function templateArgs(envName, fallback, vars, env){
  let tpl = fallback; env = env || process.env;
  if(env[envName]){ try{ tpl = JSON.parse(env[envName]); }catch(_){ /* keep fallback */ } }
  return tpl.map(a => String(a).replace(/\{(\w+)\}/g, (_,k)=> vars[k] ?? ''));
}
function makeAdapter({name, envCmd, defaultCmd, envArgs, fallbackArgs, install}){
  const cmd = () => process.env[envCmd] || defaultCmd;
  return {
    name,
    async status(){
      const found = which(cmd());
      if(!found) return {ok:false, configured:false, message:`${name}: not installed (${cmd()} not on PATH). ${install}`};
      const r = await runCli(found, ['--version'], 10000);
      return {...r, message:`${name}: found at ${found}. ${r.ok?r.message:'(--version failed: '+r.message+')'}`};
    },
    async act(vars){
      const found = which(cmd());
      if(!found) return {ok:false, configured:false,
        message:`${name} is not installed, so this was NOT done. Held: "${vars.instruction||vars.query||''}". ${install}`};
      return runCli(found, templateArgs(envArgs, fallbackArgs, vars));
    }
  };
}
const win = process.platform==='win32';
const cua = makeAdapter({name:'cua-driver', envCmd:'OPENSKY_CUA_CMD',
  defaultCmd: win?'cua-driver.exe':'cua-driver', envArgs:'OPENSKY_CUA_ARGS',
  fallbackArgs:['act','{instruction}'],
  install:'Install Cua Driver (trycua/cua) and set OPENSKY_CUA_ARGS to its act command template if it differs.'});
const browser = makeAdapter({name:'agent-browser', envCmd:'OPENSKY_BROWSER_CMD',
  defaultCmd: win?'agent-browser.cmd':'agent-browser', envArgs:'OPENSKY_BROWSER_ARGS',
  fallbackArgs:['open','{url}'],
  install:'Install agent-browser (vercel-labs/agent-browser); set OPENSKY_BROWSER_ARGS if its CLI differs.'});
browser.act = async function(instruction){
  const url = (String(instruction).match(/https?:\/\/\S+/)||[])[0];
  if(url) return makeAdapter({name:'agent-browser',envCmd:'OPENSKY_BROWSER_CMD',
    defaultCmd:win?'agent-browser.cmd':'agent-browser',envArgs:'OPENSKY_BROWSER_ARGS',
    fallbackArgs:['open','{url}'],install:'Install agent-browser (vercel-labs/agent-browser).'})
    .act({instruction, url});
  const found = which(process.env.OPENSKY_BROWSER_CMD || (win?'agent-browser.cmd':'agent-browser'));
  if(!found) return {ok:false, configured:false,
    message:`agent-browser is not installed, so this was NOT done. Held: "${instruction}". Install agent-browser (vercel-labs/agent-browser).`};
  if(!process.env.OPENSKY_BROWSER_ARGS) return {ok:false, configured:true,
    message:`agent-browser is installed but no instruction template is set, so this was NOT done. Set OPENSKY_BROWSER_ARGS (JSON argv template with {instruction}), or give a URL to open. Held: "${instruction}".`};
  return runCli(found, templateArgs('OPENSKY_BROWSER_ARGS', ['{instruction}'], {instruction}));
};
const reach = makeAdapter({name:'agent-reach', envCmd:'OPENSKY_REACH_CMD',
  defaultCmd: win?'agent-reach.cmd':'agent-reach', envArgs:'OPENSKY_REACH_ARGS',
  fallbackArgs:['search','{query}'],
  install:'Install agent-reach (Panniantong/agent-reach); set OPENSKY_REACH_ARGS if its CLI differs.'});
reach.search = (query)=>reach.act({query, instruction:query});
reach.youtubeSearch = (query)=>{
  const found = which(process.env.OPENSKY_REACH_CMD || (win?'agent-reach.cmd':'agent-reach'));
  if(found && process.env.OPENSKY_REACH_YOUTUBE_ARGS)
    return runCli(found, templateArgs('OPENSKY_REACH_YOUTUBE_ARGS', ['{query}'], {query}));
  if(found) return reach.act({query:`youtube ${query}`, instruction:query});
  return {ok:false, configured:false,
    message:`YouTube search NOT done: agent-reach is not installed. Query held: "${query}". Install agent-reach, or open https://www.youtube.com/results?search_query=${encodeURIComponent(query)} yourself.`};
};

// --- Minimal MCP stdio client -------------------------------------------
function mcpServers(env){
  try{ return JSON.parse((env||process.env).OPENSKY_MCP_SERVERS || '{}'); }catch(_){ return {}; }
}
function mcpCall(serverCfg, method, params, timeoutMs=30000){
  return new Promise((resolve)=>{
    const resolved = which(serverCfg.command) || serverCfg.command;
    let spec;
    try{ spec = spawnSpec(resolved, serverCfg.args||[]); }
    catch(e){ return resolve({ok:false,configured:true,message:e.message}); }
    const child = spawn(spec.file, spec.args, {...spec.options});
    let buf='', id=0; const pending=new Map();
    const timer=setTimeout(()=>{ child.kill(); resolve({ok:false,configured:true,message:'MCP server timed out.'}); }, timeoutMs);
    const send=(m,p)=>{ const i=++id; child.stdin.write(JSON.stringify({jsonrpc:'2.0',id:i,method:m,params:p})+'\n'); return new Promise(r=>pending.set(i,r)); };
    child.stdout.on('data', d=>{ buf+=d;
      let nl; while((nl=buf.indexOf('\n'))>=0){ const line=buf.slice(0,nl); buf=buf.slice(nl+1);
        try{ const msg=JSON.parse(line); if(pending.has(msg.id)){ pending.get(msg.id)(msg); pending.delete(msg.id); } }catch(_){/* ignore */}
      }});
    child.on('error', e=>{ clearTimeout(timer); resolve({ok:false,configured:false,message:'MCP server failed to start: '+e.message}); });
    (async()=>{
      const init = await send('initialize',{protocolVersion:'2024-11-05',capabilities:{},clientInfo:{name:'opensky',version:'0.2.1'}});
      if(init.error){ clearTimeout(timer); child.kill(); return resolve({ok:false,configured:true,message:'MCP initialize failed: '+JSON.stringify(init.error).slice(0,500)}); }
      child.stdin.write(JSON.stringify({jsonrpc:'2.0',method:'notifications/initialized'})+'\n');
      const res = await send(method, params||{});
      clearTimeout(timer); child.kill();
      if(res.error) return resolve({ok:false,configured:true,message:'MCP error: '+JSON.stringify(res.error).slice(0,1000)});
      resolve({ok:true, configured:true, proof:'mcp-result', message:JSON.stringify(res.result).slice(0,6000), data:res.result});
    })().catch(e=>{ clearTimeout(timer); child.kill(); resolve({ok:false,configured:true,message:String(e.message||e)}); });
  });
}
const mcp = {
  name:'mcp', servers: mcpServers,
  async status(){
    const names = Object.keys(mcpServers());
    return names.length
      ? {ok:true, configured:true, message:`MCP servers configured: ${names.join(', ')}`}
      : {ok:false, configured:false, message:'No MCP servers configured. Set OPENSKY_MCP_SERVERS in .env (JSON: {"name":{"command":"...","args":[...]}}).'};
  },
  async listTools(server){
    const cfg = mcpServers()[server];
    if(!cfg) return {ok:false, configured:false, message:`No MCP server "${server}" configured.`};
    return mcpCall(cfg, 'tools/list', {});
  },
  async callMcpTool(server, tool, args){
    const cfg = mcpServers()[server];
    if(!cfg) return {ok:false, configured:false, message:`No MCP server "${server}" configured. Wanted ${server}.${tool}. Set OPENSKY_MCP_SERVERS.`};
    return mcpCall(cfg, 'tools/call', {name:tool, arguments:args||{}});
  }
};
async function statusAll(){
  const out = [];
  for(const a of [cua,browser,reach,mcp]){ const s = await a.status(); out.push(s.message); }
  return {ok:true, proof:'status-check', message:out.join('\n')};
}
module.exports = { cua, browser, reach, mcp, mcpCall, runCli, which, templateArgs, statusAll,
  windowsQuoteArg, isBatchFile, spawnSpec, launchDetached };
