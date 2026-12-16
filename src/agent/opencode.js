'use strict';
// OpenCode CLI brain provider (free models).
// Verified CLI surface used here, nothing invented:
//   opencode models [provider] [--verbose]   list provider/model (+costs)
//   opencode run [message] --model provider/model --format json [-f file]
// Free models rotate and often end in "-free"; they may need OpenCode
// Console sign-in (/connect) or OPENCODE_API_KEY, have daily limits, and
// a signed-out provider may simply be absent from `opencode models`.
// opensky never handles credentials: sign-in is done by the user in
// OpenCode itself; any OPENCODE_API_KEY in env is only passed through to
// the child process environment, never logged or stored by opensky.
// execFile only, no shell. cwd is the opensky workspace jail so the
// OpenCode agent's own file tools cannot wander the whole disk.
const { execFile, spawn } = require('child_process');
const fs = require('fs'); const os = require('os'); const path = require('path');
const crypto = require('crypto');
const adapters = require('../adapters');

const INSTALL_HINT = 'Install OpenCode CLI: curl -fsSL https://opencode.ai/v2/install | bash  ' +
  '(or: npm i -g @opencode/cli; Windows: scoop/choco install, WSL recommended), ' +
  'then run `opencode` and /connect to sign in to OpenCode Console for free models.';
const LIMIT_RE = /rate.?limit|daily limit|usage limit|limit reached|quota|too many requests|\b429\b/i;
const AUTH_RE = /not (signed|logged) in|sign.?in|log.?in|unauthorized|\b401\b|authentication|no provider|provider not found|unknown provider/i;
const VISION_RE = /image|vision|multimodal|attachment|does not support.*(file|input)/i;

function mode(env){
  const m = String((env||process.env).OPENSKY_OPENCODE || 'auto').toLowerCase().trim();
  return ['auto','on','off'].includes(m) ? m : 'auto';
}
function freeOnly(env){
  const v = String((env||process.env).OPENSKY_OPENCODE_FREE_ONLY ?? '1').toLowerCase().trim();
  return !['0','false','no','off'].includes(v);
}
function findBinary(env, opts){
  env = env || process.env; opts = opts || {};
  if(opts.opencodeBinary !== undefined) return opts.opencodeBinary;
  const cmd = env.OPENSKY_OPENCODE_CMD || 'opencode';
  const whichFn = opts.whichFn || ((c)=>adapters.which(c, {env, platform:opts.platform}));
  return whichFn(cmd) || null;
}
function stripAnsi(s){ return String(s||'').replace(/\x1b\[[0-9;]*m/g, ''); }

// --- Model discovery / parsing -------------------------------------------
function isFreeId(id){
  const model = String(id||'').split('/').slice(1).join('/');
  return /(^|[-_])free$/i.test(model) || model.toLowerCase()==='free';
}
function costInfo(block){
  // Explicit costs only: "input": 0 / input: $1.25 / cost 0 etc.
  const nums = [];
  const re = /(?:input|output|cache(?:_read|_write)?|prompt|completion)\s*["']?\s*[:=]\s*["']?\$?\s*([0-9]*\.?[0-9]+)/gi;
  let m; while((m = re.exec(block))) nums.push(Number(m[1]));
  if(!nums.length){
    const c = block.match(/\bcost\s*["']?\s*[:=]\s*["']?\$?\s*([0-9]*\.?[0-9]+)/i);
    if(c) nums.push(Number(c[1]));
  }
  if(!nums.length) return {known:false, free:false, paid:false};
  return {known:true, free:nums.every(n=>n===0), paid:nums.some(n=>n>0), costs:nums};
}
function parseModels(output){
  const text = stripAnsi(output);
  const byId = new Map();
  const add = (id, block)=>{
    id = String(id||'').trim().replace(/^[`"']|[`"'],?$/g,'');
    if(!/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.:/-]+$/.test(id)) return;
    const cost = costInfo(block||'');
    const prev = byId.get(id);
    const entry = { id, provider:id.split('/')[0],
      free: isFreeId(id) || cost.free, paid: cost.paid && !isFreeId(id),
      costKnown: cost.known };
    if(!prev || (entry.costKnown && !prev.costKnown)) byId.set(id, entry);
  };
  // Whole-output JSON (array/object) if the CLI ever emits it.
  const trimmed = text.trim();
  if(trimmed.startsWith('[') || trimmed.startsWith('{')){
    try{
      const walk = (v)=>{
        if(Array.isArray(v)) return v.forEach(walk);
        if(v && typeof v==='object'){
          const id = v.id || (v.provider && v.model ? `${v.provider}/${v.model}` : null) ||
                     (v.providerID && v.modelID ? `${v.providerID}/${v.modelID}` : null);
          if(id && String(id).includes('/')) add(id, JSON.stringify(v));
          Object.values(v).forEach(walk);
        }
      };
      walk(JSON.parse(trimmed));
      if(byId.size) return [...byId.values()];
    }catch(_){ /* fall through to line parsing */ }
  }
  // Line format: a provider/model line, optionally followed by a verbose
  // metadata block (cost etc.) until the next provider/model line.
  const lines = text.split(/\r?\n/);
  let current = null, block = [];
  const flush = ()=>{ if(current) add(current, block.join('\n')); current=null; block=[]; };
  for(const line of lines){
    const m = line.trim().match(/^([A-Za-z0-9_.-]+\/[A-Za-z0-9_.:-]+)\b/);
    // A metadata line like "provider: opencode" must not start an entry;
    // require the token to be the whole line or followed by space/dash
    // and not be a key: value pair.
    if(m && !/^\S+\s*:/.test(line.trim()) && !/^(https?|file):/i.test(m[1])){
      flush(); current = m[1]; block = [line];
    } else if(current) block.push(line);
  }
  flush();
  return [...byId.values()];
}
function selectModels(models, env){
  env = env || process.env;
  const onlyFree = freeOnly(env);
  const override = String(env.OPENSKY_OPENCODE_MODEL || '').trim();
  if(override){
    const known = (models||[]).find(m=>m.id===override);
    if(onlyFree && !(isFreeId(override) || (known && known.free && !known.paid)))
      throw Object.assign(new Error(
        `OPENSKY_OPENCODE_MODEL=${override} is not a known free model and ` +
        'OPENSKY_OPENCODE_FREE_ONLY=1, so opensky refuses to use it (never silently paid). ' +
        'Pick a model from `opencode models --verbose` with cost 0 / -free, or set OPENSKY_OPENCODE_FREE_ONLY=0.'),
        {code:'OPENCODE_PAID_REFUSED'});
    return [override];
  }
  const free = (models||[]).filter(m=>m.free && !m.paid)
    .sort((a,b)=> (a.provider==='opencode'?0:1)-(b.provider==='opencode'?0:1));
  if(free.length) return free.map(m=>m.id);
  if(onlyFree) return [];
  return (models||[]).filter(m=>!m.paid).map(m=>m.id);
}

const discoveryCache = new Map(); // binary -> {at, models}
const modelCooldownUntil = new Map();
function runExec(file, args, opts){
  opts = opts || {};
  if(opts.execFileFn) return opts.execFileFn(file, args, opts);
  return new Promise((resolve)=>{
    let spec;
    try{ spec = adapters.spawnSpec(file, args, {env:opts.env, platform:opts.platform}); }
    catch(e){ return resolve({ok:false, stdout:'', stderr:e.message, code:null}); }
    execFile(spec.file, spec.args,
      {...spec.options, timeout:opts.timeout||120000, maxBuffer:4*1024*1024,
       cwd:opts.cwd, env:opts.childEnv},
      (err, stdout, stderr)=>{
        if(err) return resolve({ok:false, stdout:String(stdout||''), stderr:String(stderr||err.message),
          code:err.code, killed:!!err.killed});
        resolve({ok:true, stdout:String(stdout||''), stderr:String(stderr||''), code:0});
      });
  });
}
async function discoverModels(env, opts){
  env = env || process.env; opts = opts || {};
  const binary = findBinary(env, opts);
  if(!binary) throw Object.assign(new Error(
    'OpenCode CLI is not installed / not on PATH, so the opencode brain was NOT used. ' + INSTALL_HINT),
    {code:'OPENCODE_MISSING', configured:false});
  const ttl = Number(env.OPENSKY_OPENCODE_MODELS_TTL_MS || 300000);
  const now = opts.now || Date.now();
  const cached = discoveryCache.get(binary);
  if(cached && !opts.noCache && now - cached.at < ttl) return {...cached, binary, cached:true};
  const timeout = Number(env.OPENSKY_OPENCODE_MODELS_TIMEOUT_MS || 20000);
  let r = await runExec(binary, ['models','--verbose'], {...opts, env, timeout});
  let models = r.ok ? parseModels(r.stdout) : [];
  if(!models.length){
    const plain = await runExec(binary, ['models'], {...opts, env, timeout});
    if(plain.ok && parseModels(plain.stdout).length){ r = plain; models = parseModels(plain.stdout); }
  }
  if(!models.length)
    throw Object.assign(new Error(
      'OpenCode CLI found at ' + binary + ' but `opencode models --verbose` listed no models' +
      (r.stderr ? ' (' + stripAnsi(r.stderr).trim().slice(0,300) + ')' : '') +
      '. Free models may need sign-in: run `opencode`, then /connect (OpenCode Console).'),
      {code:'OPENCODE_NO_MODELS', configured:true});
  const entry = {at:now, models};
  discoveryCache.set(binary, entry);
  return {...entry, binary, cached:false};
}

// --- Running a prompt ------------------------------------------------------
function parseRunOutput(stdout){
  const text = stripAnsi(stdout);
  const parts = [];
  const collect = (v)=>{
    if(!v || typeof v!=='object') return;
    if(Array.isArray(v)) return v.forEach(collect);
    // OpenCode JSON events: {type:'text', part:{text:'...'}} and friends.
    const t = (v.part && typeof v.part.text==='string' && v.part.text) ||
              (typeof v.text==='string' && v.text) ||
              (typeof v.content==='string' && v.content) ||
              (v.message && typeof v.message.content==='string' && v.message.content) || null;
    if(t && (v.type===undefined || /text|message|assistant|result/i.test(String(v.type)))){ parts.push(t); return; }
    for(const k of ['part','message','data','result']) if(v[k] && typeof v[k]==='object') collect(v[k]);
  };
  let sawJson = false;
  for(const line of text.split(/\r?\n/)){
    const s = line.trim(); if(!s) continue;
    if(s.startsWith('{') || s.startsWith('[')){
      try{ collect(JSON.parse(s)); sawJson = true; continue; }catch(_){ /* plain line */ }
    }
    if(!sawJson) parts.push(line);
  }
  const out = parts.join('').trim() || parts.join('\n').trim();
  return out || null;
}
function workspaceCwd(env, opts){
  if(opts && opts.cwd) return opts.cwd;
  if(env.OPENSKY_WORKSPACE) return path.resolve(env.OPENSKY_WORKSPACE);
  const ws = path.join(process.cwd(), 'workspace-data');
  return fs.existsSync(ws) ? ws : process.cwd();
}

// --- Serve mode (v0.5): reuse one `opencode serve` process instead of
// cold-starting the CLI per step. External server via
// OPENSKY_OPENCODE_SERVER=http://127.0.0.1:4096, else auto-start a child
// (OPENSKY_OPENCODE_SERVE=off disables). Run flag differs by version:
// newer `--server <url>`, older `--attach <url>` — detected from
// `opencode run --help` once and cached. Any serve failure falls back to
// plain CLI spawn; the child is killed on quit (stopServer / exit hook).
const serveState = {child:null, url:null, flag:null, flagBinary:null,
  starting:null, owned:false, external:false, lastError:null};
const flagCache = new Map();
function serveEnabled(env){
  env = env || process.env;
  return !['0','false','no','off'].includes(
    String(env.OPENSKY_OPENCODE_SERVE ?? 'auto').toLowerCase().trim());
}
async function detectRunFlag(binary, env, opts){
  opts = opts || {};
  if(flagCache.has(binary)) return flagCache.get(binary);
  let flag = null;
  try{
    const r = await runExec(binary, ['run','--help'],
      {...opts, env, cwd:workspaceCwd(env, opts),
       timeout:Number(env.OPENSKY_OPENCODE_HELP_TIMEOUT_MS||8000)});
    const help = stripAnsi((r.stdout||'')+'\n'+(r.stderr||''));
    if(/--server\b/.test(help)) flag = '--server';
    else if(/--attach\b/.test(help)) flag = '--attach';
  }catch(_){ flag = null; }
  flagCache.set(binary, flag);
  return flag;
}
async function healthCheck(url, env, opts){
  opts = opts || {};
  const fetchFn = opts.fetchFn || (typeof fetch!=='undefined' ? fetch : null);
  if(!fetchFn) return false;
  const timeoutMs = Number((env||{}).OPENSKY_OPENCODE_HEALTH_TIMEOUT_MS || 1500);
  for(const pathSuffix of ['/global/health','/health','/']){
    try{
      const ctrl = typeof AbortController!=='undefined' ? new AbortController() : null;
      const timer = ctrl ? setTimeout(()=>ctrl.abort(), timeoutMs) : null;
      const r = await fetchFn(url.replace(/\/$/,'')+pathSuffix,
        ctrl ? {signal:ctrl.signal} : undefined);
      if(timer) clearTimeout(timer);
      if(r && (r.status===200 || r.ok)) return true;
    }catch(_){ /* try next path */ }
  }
  return false;
}
async function ensureServer(env, opts){
  env = env || process.env; opts = opts || {};
  if(!serveEnabled(env) && !env.OPENSKY_OPENCODE_SERVER) return null;
  const binary = findBinary(env, opts);
  if(!binary) return null;
  const flag = await detectRunFlag(binary, env, opts);
  if(!flag) return null; // version without attach/server: CLI spawn path
  if(serveState.url && serveState.flag===flag){
    if(await healthCheck(serveState.url, env, opts)) return {...serveState};
    serveState.url = null; serveState.child = null; serveState.owned = false;
  }
  if(serveState.starting) return serveState.starting;
  serveState.starting = (async()=>{
    const external = String(env.OPENSKY_OPENCODE_SERVER||'').trim();
    if(external){
      if(await healthCheck(external, env, opts)){
        Object.assign(serveState,{url:external, flag, owned:false, external:true, child:null});
        return {...serveState};
      }
      serveState.lastError = 'OPENSKY_OPENCODE_SERVER '+external+' did not answer health check; falling back to CLI spawn.';
      return null;
    }
    if(!serveEnabled(env)) return null;
    const port = Number(env.OPENSKY_OPENCODE_PORT || 4096);
    const url = `http://127.0.0.1:${port}`;
    if(await healthCheck(url, env, opts)){ // already running (user-started)
      Object.assign(serveState,{url, flag, owned:false, external:true, child:null});
      return {...serveState};
    }
    const spawnFn = opts.spawnFn || ((file,args,o)=>{
      const spec = adapters.spawnSpec(file, args, {env, platform:opts.platform});
      return spawn(spec.file, spec.args, {...spec.options, ...o});
    });
    let child;
    try{
      child = spawnFn(binary, ['serve','--port',String(port),'--hostname','127.0.0.1'],
        {cwd:workspaceCwd(env, opts), env:{...process.env, ...env},
         stdio:'ignore', detached:false});
    }catch(e){ serveState.lastError = String(e.message||e); return null; }
    if(!child || typeof child.on!=='function'){ serveState.lastError='serve spawn failed'; return null; }
    let exited = false;
    child.on('exit', ()=>{ exited=true;
      if(serveState.child===child){ serveState.child=null; serveState.url=null; serveState.owned=false; } });
    child.on('error', ()=>{ exited=true; });
    const deadline = Date.now() + Number(env.OPENSKY_OPENCODE_SERVE_TIMEOUT_MS || 20000);
    while(Date.now() < deadline && !exited){
      if(await healthCheck(url, env, opts)){
        Object.assign(serveState,{url, flag, owned:true, external:false, child});
        if(!serveState._exitHook){ serveState._exitHook = true;
          process.once('exit', ()=>stopServer()); }
        return {...serveState};
      }
      await new Promise(r=>setTimeout(r, 200));
    }
    serveState.lastError = exited ? 'opencode serve exited before health check; falling back to CLI spawn.'
      : 'opencode serve health check timed out; falling back to CLI spawn.';
    try{ child.kill(); }catch(_){}
    return null;
  })().finally(()=>{ serveState.starting = null; });
  return serveState.starting;
}
function stopServer(){
  const child = serveState.child;
  serveState.child = null; serveState.url = null; serveState.owned = false;
  if(child){ try{ child.kill(); }catch(_){} return true; }
  return false;
}
function serverStatus(){
  return {url:serveState.url, flag:serveState.flag, owned:serveState.owned,
    external:serveState.external, running:!!serveState.url, lastError:serveState.lastError};
}

async function runPrompt(prompt, env, opts){
  env = env || process.env; opts = opts || {};
  const {binary, models} = await discoverModels(env, opts);
  const candidates = selectModels(models, env);
  if(!candidates.length)
    throw Object.assign(new Error(
      'OpenCode CLI is installed but no free models are listed' +
      (freeOnly(env) ? ' and OPENSKY_OPENCODE_FREE_ONLY=1, so opensky will not use a paid model. ' : '. ') +
      'Free models rotate and may need sign-in: run `opencode`, then /connect. ' +
      'Check with `opencode models --verbose`.'),
      {code:'OPENCODE_NO_FREE_MODEL', configured:true});
  const now = opts.now || Date.now();
  const usable = candidates.filter(id => (modelCooldownUntil.get(id)||0) <= now);
  const queue = usable.length ? usable : candidates;
  const timeout = Number(env.OPENSKY_OPENCODE_TIMEOUT_MS || 120000);
  const errors = [];
  let server = null;
  try{ server = await ensureServer(env, opts); }catch(_){ server = null; }
  for(const model of queue){
    const runOnce = async (srv)=>{
      const args = ['run','--format','json','--model',model];
      if(srv && srv.url && srv.flag) args.push(srv.flag, srv.url);
      if(opts.imagePath) args.push('-f', opts.imagePath);
      args.push(String(prompt));
      return runExec(binary, args, {...opts, env, timeout,
        cwd:workspaceCwd(env, opts), childEnv:{...process.env, ...env}});
    };
    let r = await runOnce(server);
    let outText = r.ok ? parseRunOutput(r.stdout) : null;
    if(!outText && server){
      // Serve path failed (stale server / flag mismatch): one CLI retry.
      const detail0 = stripAnsi([r.stderr, r.stdout].filter(Boolean).join('\n'));
      if(/connect|ECONNREFUSED|fetch failed|server|attach/i.test(detail0) || !r.ok){
        if(serveState.owned) stopServer(); else { serveState.url=null; }
        server = null;
        r = await runOnce(null);
        outText = r.ok ? parseRunOutput(r.stdout) : null;
      }
    }
    if(outText) return {text:outText, model, binary, viaServer:!!server,
      serverUrl: server ? server.url : null};
    const detail = stripAnsi([r.stderr, r.ok?'':r.stdout].filter(Boolean).join('\n')).trim().slice(0,500);
    const msg = `opencode ${model} failed${detail?': '+detail:' (no output)'}`;
    errors.push(msg);
    if(LIMIT_RE.test(detail)){
      modelCooldownUntil.set(model, now + Number(env.OPENSKY_OPENCODE_COOLDOWN_MS || env.OPENSKY_COOLDOWN_MS || 3600000));
      continue; // rotate to next free model
    }
    if(opts.imagePath && VISION_RE.test(detail)) continue; // try next free model for vision
    if(AUTH_RE.test(detail))
      throw Object.assign(new Error(msg + ' — sign in first: run `opencode`, then /connect (OpenCode Console).'),
        {code:'OPENCODE_AUTH', configured:true});
    // Other errors: try the next free model too, failover stays honest.
  }
  const limited = errors.some(e=>LIMIT_RE.test(e));
  throw Object.assign(new Error('OpenCode free models all failed: ' + errors.join('; ')),
    {code: limited?'OPENCODE_LIMIT':'OPENCODE_FAILED', status: limited?429:undefined, configured:true});
}
async function callText(prompt, env, opts){
  const r = await runPrompt(prompt, env, opts);
  return r.text;
}
async function callVision(frame, prompt, env, opts){
  env = env || process.env; opts = opts || {};
  const m = String((frame && frame.dataUrl) || '').match(/^data:([^;]+);base64,(.+)$/);
  if(!m) throw new Error('No screenshot data URL to attach for OpenCode vision');
  const ext = /jpe?g/i.test(m[1]) ? 'jpg' : 'png';
  const tmpDir = opts.tmpDir || os.tmpdir();
  const file = path.join(tmpDir,
    `opensky-frame-${process.pid}-${crypto.randomBytes(6).toString('hex')}.${ext}`);
  fs.writeFileSync(file, Buffer.from(m[2], 'base64'));
  try{
    const r = await runPrompt(prompt, env, {...opts, imagePath:file});
    return r.text;
  } finally {
    try{ fs.unlinkSync(file); }catch(_){/* already gone */}
  }
}
async function status(env, opts){
  env = env || process.env; opts = opts || {};
  const m = mode(env);
  if(m==='off') return {ok:false, configured:false, mode:m,
    message:'opencode brain: off (OPENSKY_OPENCODE=off).'};
  const binary = findBinary(env, opts);
  if(!binary) return {ok:false, configured:false, mode:m,
    message:'opencode brain: CLI not found on PATH. ' + INSTALL_HINT};
  try{
    const {models} = await discoverModels(env, opts);
    const free = models.filter(x=>x.free && !x.paid);
    let selected = null, selectError = null;
    try{ selected = selectModels(models, env)[0] || null; }
    catch(e){ selectError = e.message; }
    return {ok:!!selected, configured:true, mode:m, binary, server:serverStatus(), freeCount:free.length,
      freeModels:free.map(x=>x.id), selected,
      message:`opencode brain: found at ${binary} (mode ${m}, free-only ${freeOnly(env)?'on':'off'}); ` +
        `${free.length} free model(s) listed${free.length?': '+free.slice(0,6).map(x=>x.id).join(', '):''}; ` +
        (selected ? `selected ${selected}.` : 'no usable free model selected.') +
        (selectError ? ' ' + selectError : '') +
        (serveState.url ? ` Serve mode: ${serveState.url} (${serveState.flag}${serveState.owned?', auto-started':''}).` : '') +
        ' Free models have daily limits and may use prompts for training — do not send secrets.'};
  }catch(e){
    return {ok:false, configured:true, mode:m, binary, message:'opencode brain: ' + e.message};
  }
}
module.exports = { mode, freeOnly, findBinary, parseModels, selectModels, discoverModels,
  parseRunOutput, runPrompt, callText, callVision, status, isFreeId, stripAnsi,
  ensureServer, stopServer, serverStatus, detectRunFlag, healthCheck, serveEnabled,
  INSTALL_HINT, LIMIT_RE, _discoveryCache:discoveryCache, _modelCooldownUntil:modelCooldownUntil,
  _flagCache:flagCache, _serveState:serveState };
