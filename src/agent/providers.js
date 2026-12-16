'use strict';
// Brain providers with 429/503 failover + cooldown. Order comes from
// OPENSKY_PROVIDERS (comma list) or OPENSKY_PROVIDER; any provider with a
// key configured joins the chain, mock is always the last resort.
const cooldownUntil = new Map();
const vision = require('./vision');
const opencode = require('./opencode');
const geminiLive = require('./gemini-live');
const speed = require('./speed');
const localModels = require('./local-models');
const planCache = new speed.PlanCache({
  ttlMs: Number(process.env.OPENSKY_PLAN_CACHE_TTL_MS || 300000)});
function configuredProviders(env, opts){
  env = env || process.env; opts = opts || {};
  const wanted = (env.OPENSKY_PROVIDERS || env.OPENSKY_PROVIDER || '')
    .split(',').map(s=>s.trim().toLowerCase()).filter(Boolean);
  const all = [];
  if(env.GEMINI_API_KEY) all.push('gemini');
  if(env.OPENROUTER_API_KEY) all.push('openrouter');
  if(env.OPENAI_API_KEY) all.push('openai-compatible');
  if(env.OPENSKY_LOCAL_MODEL||env.OPENSKY_LOCAL_BASE_URL||['1','on','true'].includes(String(env.OPENSKY_LOCAL||'').toLowerCase())||wanted.includes('local')) all.push('local');
  // OpenCode CLI free models: explicit OPENSKY_PROVIDER=opencode, or
  // OPENSKY_OPENCODE=on, or auto (default) when the binary is present and
  // no Gemini/OpenRouter key is configured — then it is preferred first.
  const ocMode = opencode.mode(env);
  let ocIncluded = false, ocFirst = false;
  if(ocMode !== 'off'){
    if(wanted.includes('opencode')) ocIncluded = true;
    else if(ocMode === 'on') ocIncluded = true;
    else if(opencode.findBinary(env, opts) && !env.GEMINI_API_KEY && !env.OPENROUTER_API_KEY &&
            !wanted.some(w=>all.includes(w))){ ocIncluded = true; ocFirst = true; }
  }
  if(ocIncluded) all.push('opencode');
  let ordered = [...wanted.filter(p=>all.includes(p)), ...all.filter(p=>!wanted.includes(p))];
  // Gemini fast path (default): with GEMINI_API_KEY, Gemini Flash plans /
  // sees first (fastest); OpenCode free models are the fallback. Only an
  // explicit OPENSKY_PROVIDER=opencode or OPENSKY_GEMINI_FIRST=0 opts out.
  const geminiFirst = env.GEMINI_API_KEY && ordered.includes('gemini') &&
    String(env.OPENSKY_PROVIDER||'').toLowerCase().trim() !== 'opencode' &&
    !['0','false','no','off'].includes(String(env.OPENSKY_GEMINI_FIRST ?? '1').toLowerCase().trim());
  if(geminiFirst){ ordered = ordered.filter(p=>p!=='gemini'); ordered.unshift('gemini'); ocFirst = false; }
  if(ocFirst){
    const i = ordered.indexOf('opencode');
    if(i > 0){ ordered.splice(i,1); ordered.unshift('opencode'); }
  }
  return ordered;
}
const SYSTEM = 'You are opensky, a desktop agent. Reply ONLY with a JSON array of steps. Each step: {"action":"chat|open_url|open_app|list_files|read_file|write_file|search_files|shell|remember|recall|research|youtube_search|browser_act|computer_use|observe_screen|teach|teach_at|status|app_api|undo_last|list_displays|watch_status|send|delete|pay","label":"short","risk":"low|medium|high","parallel":false, plus fields like url/app/path/content/command/text/query/instruction}. Mark send/delete/pay/shell/write_file as high risk. Only mark parallel:true for independent steps that do not share the screen. Never claim a step already happened.';
async function callProvider(name, prompt, env, fetchFn, opts){
  env = env || process.env; fetchFn = fetchFn || fetch; opts = opts || {};
  if(name==='local') return localModels.callText(SYSTEM+'\n\nTask: '+prompt, env, opts);
  if(name==='opencode')
    return opencode.callText(SYSTEM+'\n\nDo not use tools or edit files. Reply only with the JSON step array.\n\nTask: '+prompt, env, opts);
  if(name==='gemini'){
    const models = (env.OPENSKY_GEMINI_MODELS || env.OPENSKY_GEMINI_FAST_MODEL || env.OPENSKY_MODEL || 'gemini-2.5-flash')
      .split(',').map(s=>s.trim()).filter(Boolean);
    let lastErr;
    for(const model of models){
      const r = await fetchFn(`https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`, {
        method:'POST', headers:{'Content-Type':'application/json','x-goog-api-key':env.GEMINI_API_KEY},
        body: JSON.stringify({contents:[{parts:[{text: SYSTEM+'\n\nTask: '+prompt}]}],
          generationConfig:{temperature:0, maxOutputTokens:1024, responseMimeType:'application/json'}})});
      if(r.status===429 || r.status===503){ lastErr = Object.assign(new Error(`gemini ${model} ${r.status}`),{status:r.status}); continue; }
      const j = await r.json();
      const text = j?.candidates?.[0]?.content?.parts?.map(x=>x.text).join('') || null;
      if(text) return text;
      lastErr = new Error('gemini returned no text');
    }
    throw lastErr || new Error('gemini failed');
  }
  const isRouter = name==='openrouter';
  const base = (isRouter ? (env.OPENROUTER_BASE_URL||'https://openrouter.ai/api/v1')
                         : (env.OPENAI_BASE_URL||'https://api.openai.com/v1')).replace(/\/$/,'');
  const key = isRouter ? env.OPENROUTER_API_KEY : env.OPENAI_API_KEY;
  const model = isRouter ? (env.OPENSKY_OPENROUTER_MODEL||env.OPENSKY_MODEL||'openai/gpt-4o-mini')
                         : (env.OPENSKY_MODEL||'gpt-4o-mini');
  const r = await fetchFn(base+'/chat/completions', {
    method:'POST', headers:{'Content-Type':'application/json','Authorization':'Bearer '+key},
    body: JSON.stringify({model, messages:[{role:'system',content:SYSTEM},{role:'user',content:prompt}]})});
  if(r.status===429 || r.status===503) throw Object.assign(new Error(`${name} ${r.status}`),{status:r.status});
  const j = await r.json();
  const text = j?.choices?.[0]?.message?.content || null;
  if(!text) throw new Error(name+' returned no text');
  return text;
}
function parseSteps(text){
  const match = String(text).match(/\[[\s\S]*\]/);
  if(!match) return [{action:'chat', risk:'low', label:'Reply', text:String(text).slice(0,2000)}];
  const steps = JSON.parse(match[0]);
  return Array.isArray(steps) && steps.length ? steps : null;
}
// Returns {steps, brain, attempts:[{provider,ok,error?}]} or null if every
// configured provider is cooling down / failed (caller falls back to mock).
async function planWithProviders(prompt, opts){
  opts = opts || {}; const env = opts.env || process.env;
  const now = opts.now || Date.now();
  const chain = configuredProviders(env, opts);
  const cacheOn = !opts.noCache &&
    !['0','false','no','off'].includes(String(env.OPENSKY_PLAN_CACHE ?? '1').toLowerCase().trim());
  if(cacheOn){
    const hit = planCache.get(prompt, chain, now);
    if(hit) return {steps:hit.steps, brain:hit.brain, cached:true, cacheAgeMs:hit.cacheAgeMs,
      attempts:[{provider:hit.brain, ok:true, cached:true, ms:0}]};
  }
  const usable = chain.filter(name=>{
    return (cooldownUntil.get(name)||0) <= now; });
  const attempts = chain.filter(n=>!usable.includes(n))
    .map(name=>({provider:name, ok:false, error:'cooling down after 429/503'}));
  const tryOne = async (name, signal)=>{
    const t0 = Date.now();
    try{
      const text = await callProvider(name, prompt, env, opts.fetchFn, {...opts, signal});
      const steps = parseSteps(text);
      if(!steps) throw new Error('unparseable plan');
      speed.latencyStats.record('brain', Date.now()-t0);
      return {steps, brain:name, ms:Date.now()-t0};
    }catch(e){
      if(e.status===429 || e.status===503)
        cooldownUntil.set(name, now + Number(env.OPENSKY_COOLDOWN_MS||60000));
      throw e;
    }
  };
  // Optional race: first success wins (costs quota on every racer).
  const raceOn = ['1','on','true','yes'].includes(String(env.OPENSKY_PROVIDER_RACE||'').toLowerCase().trim());
  if(raceOn && usable.length > 1){
    const r = await speed.raceProviders(usable.map(name=>({name, run:(signal)=>tryOne(name, signal)})));
    attempts.push(...r.attempts);
    if(r.value){
      if(cacheOn) planCache.set(prompt, chain, r.value, now);
      return {steps:r.value.steps, brain:r.value.brain, attempts, raced:true};
    }
    return {steps:null, brain:null, attempts, raced:true};
  }
  for(const name of usable){
    try{
      const r = await tryOne(name);
      attempts.push({provider:name, ok:true, ms:r.ms});
      if(cacheOn) planCache.set(prompt, chain, r, now);
      return {steps:r.steps, brain:name, attempts};
    }catch(e){
      attempts.push({provider:name, ok:false, error:String(e.message||e)});
    }
  }
  return attempts.length ? {steps:null, brain:null, attempts} : null;
}
// Warm caches in background (model list / status) so first task is fast.
function prefetch(env, opts){
  env = env || process.env; opts = opts || {};
  const jobs = [];
  jobs.push(localModels.discover(env, opts).catch(()=>null));
  if(opencode.mode(env) !== 'off' && opencode.findBinary(env, opts))
    jobs.push(opencode.discoverModels(env, opts).catch(()=>null));
  return Promise.all(jobs).then(()=>({prefetched:jobs.length}));
}
module.exports = { configuredProviders, callProvider, parseSteps, planWithProviders, prefetch,
  SYSTEM, _cooldownUntil: cooldownUntil, _planCache: planCache };

// --- Vision brain: screenshot + instruction -> one structured action ---
function dataUrlParts(dataUrl){
  const m = String(dataUrl||'').match(/^data:([^;]+);base64,(.+)$/);
  return m ? {mime:m[1], base64:m[2]} : null;
}
async function callVisionProvider(name, frame, prompt, env, fetchFn, opts){
  env = env || process.env; fetchFn = fetchFn || fetch; opts = opts || {};
  if(name==='gemini-live') return geminiLive.callVision(frame, prompt, env, opts);
  if(name==='local') return localModels.callVision(frame, prompt, env, opts);
  if(name==='opencode')
    return opencode.callVision(frame, prompt+'\nDo not use tools or edit files. Reply only with the action JSON for the attached screenshot.', env, opts);
  const parts = dataUrlParts(frame && frame.dataUrl);
  if(!parts) throw new Error('No screenshot data URL to send to vision provider');
  if(name==='gemini'){
    const models = (env.OPENSKY_GEMINI_VISION_MODELS || env.OPENSKY_GEMINI_FAST_MODEL || env.OPENSKY_GEMINI_MODELS || env.OPENSKY_MODEL || 'gemini-2.5-flash')
      .split(',').map(s=>s.trim()).filter(Boolean);
    let lastErr;
    for(const model of models){
      const r = await fetchFn(`https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`, {
        method:'POST', headers:{'Content-Type':'application/json','x-goog-api-key':env.GEMINI_API_KEY},
        body: JSON.stringify({contents:[{parts:[{text:prompt},
          {inlineData:{mimeType:parts.mime, data:parts.base64}}]}],
          generationConfig:{responseMimeType:'application/json', temperature:0, maxOutputTokens:512}})});
      if(r.status===429 || r.status===503){ lastErr = Object.assign(new Error(`gemini vision ${model} ${r.status}`),{status:r.status}); continue; }
      const j = await r.json();
      const text = j?.candidates?.[0]?.content?.parts?.map(x=>x.text).join('') || null;
      if(text) return text;
      lastErr = new Error('gemini vision returned no text');
    }
    throw lastErr || new Error('gemini vision failed');
  }
  const isRouter = name==='openrouter';
  const base = (isRouter ? (env.OPENROUTER_BASE_URL||'https://openrouter.ai/api/v1')
                         : (env.OPENAI_BASE_URL||'https://api.openai.com/v1')).replace(/\/$/,'');
  const key = isRouter ? env.OPENROUTER_API_KEY : env.OPENAI_API_KEY;
  const model = isRouter ? (env.OPENSKY_OPENROUTER_VISION_MODEL||env.OPENSKY_OPENROUTER_MODEL||env.OPENSKY_MODEL||'openai/gpt-4o-mini')
                         : (env.OPENSKY_VISION_MODEL||env.OPENSKY_MODEL||'gpt-4o-mini');
  const r = await fetchFn(base+'/chat/completions', {
    method:'POST', headers:{'Content-Type':'application/json','Authorization':'Bearer '+key},
    body: JSON.stringify({model, messages:[{role:'user',content:[
      {type:'text',text:prompt},{type:'image_url',image_url:{url:frame.dataUrl}}]}]})});
  if(r.status===429 || r.status===503) throw Object.assign(new Error(`${name} vision ${r.status}`),{status:r.status});
  const j = await r.json();
  const text = j?.choices?.[0]?.message?.content || null;
  if(!text) throw new Error(name+' vision returned no text');
  return text;
}
// {action, brain, attempts} or honest no-vision when no provider/key.
async function decideVisionAction(frame, instruction, history, opts){
  opts = opts || {}; const env = opts.env || process.env; const now = opts.now || Date.now();
  let names = configuredProviders(env, opts);
  if(geminiLive.enabled(env)) names = ['gemini-live', ...names.filter(n=>n!=='gemini-live')];
  if(!names.length) return {action:null, brain:null, configured:false, attempts:[],
    message:'No vision brain configured (mock has no vision). Set GEMINI_API_KEY / OPENROUTER_API_KEY / OPENAI_API_KEY with a vision model, or install OpenCode CLI and /connect for free models, or run a local vision model in Ollama/LM Studio (OPENSKY_LOCAL=1). Nothing was clicked.'};
  const prompt = vision.VISION_SYSTEM + '\n\nInstruction: ' + instruction +
    (history && history.length ? '\nSteps already taken (with screen-diff proof): ' + JSON.stringify(history.slice(-8)) : '') +
    '\nReply with the next action JSON (or a short predictable batch) now.';
  const attempts = [];
  for(const name of names){
    if((cooldownUntil.get(name)||0) > now){ attempts.push({provider:name,ok:false,error:'cooling down after 429/503'}); continue; }
    try{
      const t0 = Date.now();
      const text = await callVisionProvider(name, frame, prompt, env, opts.fetchFn, opts);
      const maxBatch = Number(env.OPENSKY_CU_BATCH || 4);
      const actions = vision.parseVisionActions(text, maxBatch);
      const action = actions && actions[0];
      if(action){ const ms = Date.now()-t0; speed.latencyStats.record('brain', ms);
        attempts.push({provider:name,ok:true,ms});
        return {action, actions, brain:name, attempts, brainMs:ms}; }
      attempts.push({provider:name,ok:false,error:'unparseable vision action: '+String(text).slice(0,200)});
    }catch(e){
      attempts.push({provider:name,ok:false,error:String(e.message||e)});
      if(e.status===429 || e.status===503)
        cooldownUntil.set(name, now + Number(env.OPENSKY_COOLDOWN_MS||60000));
    }
  }
  return {action:null, brain:null, configured:true, attempts,
    message:'Vision providers failed: '+attempts.map(a=>`${a.provider}: ${a.error}`).join('; ')+'. Nothing was clicked.'};
}
module.exports.decideVisionAction = decideVisionAction;
module.exports.callVisionProvider = callVisionProvider;
module.exports.dataUrlParts = dataUrlParts;
