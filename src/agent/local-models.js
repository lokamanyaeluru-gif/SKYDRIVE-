'use strict';
// Local models: Ollama / LM Studio / any OpenAI-compatible local server.
// Auto-discover probes well-known localhost ports (short timeout, cached);
// vision only when the model name/capabilities say it can see — never fake.
const ENDPOINTS=[
 {name:'ollama',base:'http://127.0.0.1:11434/v1',tags:'http://127.0.0.1:11434/api/tags'},
 {name:'lmstudio',base:'http://127.0.0.1:1234/v1'}];
const VISION_RE=/llava|vision|moondream|minicpm-v|qwen[^ ]*vl|llama3\.2-vision|gemma3|pixtral|internvl|smolvlm/i;
function isVisionModel(id,meta){
  if(meta&&(meta.vision===true||(meta.capabilities||[]).includes('vision')||
    (meta.modalities||[]).includes('image'))) return true;
  return VISION_RE.test(String(id||''));
}
function endpoints(env){
  env=env||process.env; const out=[];
  if(env.OPENSKY_LOCAL_BASE_URL) out.push({name:'custom',base:env.OPENSKY_LOCAL_BASE_URL.replace(/\/$/,'')});
  if(!['0','off','false'].includes(String(env.OPENSKY_LOCAL_DISCOVER??'1').toLowerCase()))
    for(const e of ENDPOINTS) if(!out.some(x=>x.base===e.base)) out.push(e);
  return out;
}
let cache=null;
async function fetchJson(fetchFn,url,ms){
  const ctl=typeof AbortController!=='undefined'?new AbortController():null;
  const t=ctl?setTimeout(()=>ctl.abort(),ms||1500):null;
  try{ const r=await fetchFn(url,{signal:ctl&&ctl.signal});
    if(!r||r.status>=400) return null; return await r.json();
  }catch(_){ return null; } finally{ if(t)clearTimeout(t); }
}
async function discover(env,opts){
  env=env||process.env; opts=opts||{};
  const now=opts.now||Date.now();
  if(cache&&!opts.refresh&&now-cache.at<60000&&cache.key===endpoints(env).map(e=>e.base).join(',')) return cache.value;
  const fetchFn=opts.fetchFn||globalThis.fetch; const servers=[];
  if(typeof fetchFn==='function') for(const ep of endpoints(env)){
    let models=[];
    const j=await fetchJson(fetchFn,ep.base+'/models',opts.timeoutMs);
    if(j&&Array.isArray(j.data)) models=j.data.map(m=>({id:m.id,vision:isVisionModel(m.id,m)}));
    if(!models.length&&ep.tags){ const t=await fetchJson(fetchFn,ep.tags,opts.timeoutMs);
      if(t&&Array.isArray(t.models)) models=t.models.map(m=>({id:m.name||m.model,
        vision:isVisionModel(m.name||m.model,m)})); }
    if(models.length) servers.push({name:ep.name,base:ep.base,models});
  }
  const value={servers,models:servers.flatMap(s=>s.models.map(m=>({...m,server:s.name,base:s.base})))};
  cache={at:now,key:endpoints(env).map(e=>e.base).join(','),value}; return value;
}
function pickModel(found,env,wantVision){
  env=env||process.env; const models=(found&&found.models)||[];
  const forced=env.OPENSKY_LOCAL_MODEL;
  if(forced){ const hit=models.find(m=>m.id===forced);
    return hit||{id:forced,vision:isVisionModel(forced),
      base:(env.OPENSKY_LOCAL_BASE_URL||ENDPOINTS[0].base).replace(/\/$/,''),server:'custom'}; }
  const pool=wantVision?models.filter(m=>m.vision):models;
  return pool[0]||null;
}
async function resolve(env,opts,wantVision){
  const found=await discover(env,opts); const model=pickModel(found,env,wantVision);
  if(!model) throw new Error(wantVision
    ?'No local vision model found (Ollama/LM Studio). Pull e.g. llava/moondream/qwen2.5-vl, or set OPENSKY_LOCAL_MODEL. Nothing was clicked.'
    :'No local model server found (Ollama :11434 / LM Studio :1234). Start one or set OPENSKY_LOCAL_BASE_URL+OPENSKY_LOCAL_MODEL.');
  if(wantVision&&!model.vision) throw new Error(`Local model ${model.id} does not look vision-capable. Pick a vision model. Nothing was clicked.`);
  return {found,model};
}
async function callChat(messages,env,opts,wantVision){
  env=env||process.env; opts=opts||{};
  const {model}=await resolve(env,opts,wantVision);
  const fetchFn=opts.fetchFn||globalThis.fetch;
  const r=await fetchFn(model.base+'/chat/completions',{method:'POST',
    headers:{'Content-Type':'application/json',Authorization:'Bearer '+(env.OPENSKY_LOCAL_API_KEY||'local')},
    body:JSON.stringify({model:model.id,messages,temperature:0})});
  if(r.status===429||r.status===503) throw Object.assign(new Error('local '+r.status),{status:r.status});
  const j=await r.json(); const text=j?.choices?.[0]?.message?.content;
  if(!text) throw new Error('local model returned no text'); return text;
}
const callText=(prompt,env,opts)=>callChat([{role:'user',content:prompt}],env,opts,false);
const callVision=(frame,prompt,env,opts)=>callChat([{role:'user',content:[
  {type:'text',text:prompt},{type:'image_url',image_url:{url:frame.dataUrl}}]}],env,opts,true);
async function status(env,opts){
  try{ const f=await discover(env,opts);
    return {configured:f.models.length>0,servers:f.servers.map(s=>s.name),models:f.models,
      message:f.models.length?`local models: ${f.models.map(m=>m.id+(m.vision?' (vision)':'')).join(', ')}`
        :'local models: none found (Ollama :11434 / LM Studio :1234 not running)'};
  }catch(e){ return {configured:false,models:[],message:'local models: '+e.message}; }
}
module.exports={ENDPOINTS,isVisionModel,endpoints,discover,pickModel,resolve,callText,callVision,status,_clearCache:()=>{cache=null;}};
