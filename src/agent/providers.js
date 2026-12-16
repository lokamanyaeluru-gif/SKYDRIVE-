'use strict';
// Brain providers with 429/503 failover + cooldown. Order comes from
// OPENSKY_PROVIDERS (comma list) or OPENSKY_PROVIDER; any provider with a
// key configured joins the chain, mock is always the last resort.
const cooldownUntil = new Map();
const vision = require('./vision');
const opencode = require('./opencode');
function configuredProviders(env, opts){
  env = env || process.env; opts = opts || {};
  const wanted = (env.OPENSKY_PROVIDERS || env.OPENSKY_PROVIDER || '')
    .split(',').map(s=>s.trim().toLowerCase()).filter(Boolean);
  const all = [];
  if(env.GEMINI_API_KEY) all.push('gemini');
  if(env.OPENROUTER_API_KEY) all.push('openrouter');
  if(env.OPENAI_API_KEY) all.push('openai-compatible');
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
  const ordered = [...wanted.filter(p=>all.includes(p)), ...all.filter(p=>!wanted.includes(p))];
  if(ocFirst){
    const i = ordered.indexOf('opencode');
    if(i > 0){ ordered.splice(i,1); ordered.unshift('opencode'); }
  }
  return ordered;
}
const SYSTEM = 'You are opensky, a desktop agent. Reply ONLY with a JSON array of steps. Each step: {"action":"chat|open_url|open_app|list_files|read_file|write_file|search_files|shell|remember|recall|research|youtube_search|browser_act|computer_use|observe_screen|teach|teach_at|status|send|delete|pay","label":"short","risk":"low|medium|high","parallel":false, plus fields like url/app/path/content/command/text/query/instruction}. Mark send/delete/pay/shell/write_file as high risk. Only mark parallel:true for independent steps that do not share the screen. Never claim a step already happened.';
async function callProvider(name, prompt, env, fetchFn, opts){
  env = env || process.env; fetchFn = fetchFn || fetch; opts = opts || {};
  if(name==='opencode')
    return opencode.callText(SYSTEM+'\n\nDo not use tools or edit files. Reply only with the JSON step array.\n\nTask: '+prompt, env, opts);
  if(name==='gemini'){
    const models = (env.OPENSKY_GEMINI_MODELS || env.OPENSKY_MODEL || 'gemini-2.5-flash')
      .split(',').map(s=>s.trim()).filter(Boolean);
    let lastErr;
    for(const model of models){
      const r = await fetchFn(`https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`, {
        method:'POST', headers:{'Content-Type':'application/json','x-goog-api-key':env.GEMINI_API_KEY},
        body: JSON.stringify({contents:[{parts:[{text: SYSTEM+'\n\nTask: '+prompt}]}]})});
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
  const attempts = [];
  for(const name of configuredProviders(env, opts)){
    if((cooldownUntil.get(name)||0) > now){ attempts.push({provider:name, ok:false, error:'cooling down after 429/503'}); continue; }
    try{
      const text = await callProvider(name, prompt, env, opts.fetchFn, opts);
      const steps = parseSteps(text);
      if(steps){ attempts.push({provider:name, ok:true}); return {steps, brain:name, attempts}; }
      attempts.push({provider:name, ok:false, error:'unparseable plan'});
    }catch(e){
      attempts.push({provider:name, ok:false, error:String(e.message||e)});
      if(e.status===429 || e.status===503)
        cooldownUntil.set(name, now + Number(env.OPENSKY_COOLDOWN_MS||60000));
    }
  }
  return attempts.length ? {steps:null, brain:null, attempts} : null;
}
module.exports = { configuredProviders, callProvider, parseSteps, planWithProviders, SYSTEM, _cooldownUntil: cooldownUntil };

// --- Vision brain: screenshot + instruction -> one structured action ---
function dataUrlParts(dataUrl){
  const m = String(dataUrl||'').match(/^data:([^;]+);base64,(.+)$/);
  return m ? {mime:m[1], base64:m[2]} : null;
}
async function callVisionProvider(name, frame, prompt, env, fetchFn, opts){
  env = env || process.env; fetchFn = fetchFn || fetch; opts = opts || {};
  if(name==='opencode')
    return opencode.callVision(frame, prompt+'\nDo not use tools or edit files. Reply only with the action JSON for the attached screenshot.', env, opts);
  const parts = dataUrlParts(frame && frame.dataUrl);
  if(!parts) throw new Error('No screenshot data URL to send to vision provider');
  if(name==='gemini'){
    const models = (env.OPENSKY_GEMINI_VISION_MODELS || env.OPENSKY_GEMINI_MODELS || env.OPENSKY_MODEL || 'gemini-2.5-flash')
      .split(',').map(s=>s.trim()).filter(Boolean);
    let lastErr;
    for(const model of models){
      const r = await fetchFn(`https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`, {
        method:'POST', headers:{'Content-Type':'application/json','x-goog-api-key':env.GEMINI_API_KEY},
        body: JSON.stringify({contents:[{parts:[{text:prompt},
          {inlineData:{mimeType:parts.mime, data:parts.base64}}]}],
          generationConfig:{responseMimeType:'application/json'}})});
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
  const names = configuredProviders(env, opts);
  if(!names.length) return {action:null, brain:null, configured:false, attempts:[],
    message:'No vision brain configured (mock has no vision). Set GEMINI_API_KEY / OPENROUTER_API_KEY / OPENAI_API_KEY with a vision model, or install OpenCode CLI and /connect for free models (OPENSKY_PROVIDER=opencode). Nothing was clicked.'};
  const prompt = vision.VISION_SYSTEM + '\n\nInstruction: ' + instruction +
    (history && history.length ? '\nSteps already taken (with screen-diff proof): ' + JSON.stringify(history.slice(-8)) : '') +
    '\nReply with the single next action JSON now.';
  const attempts = [];
  for(const name of names){
    if((cooldownUntil.get(name)||0) > now){ attempts.push({provider:name,ok:false,error:'cooling down after 429/503'}); continue; }
    try{
      const text = await callVisionProvider(name, frame, prompt, env, opts.fetchFn, opts);
      const action = vision.parseVisionAction(text);
      if(action){ attempts.push({provider:name,ok:true}); return {action, brain:name, attempts}; }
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
