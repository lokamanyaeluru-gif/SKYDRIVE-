'use strict';
// Speed primitives (v0.5): plan cache, frame dedupe, adaptive settle,
// provider racing, latency stats. Pure + injectable for tests/bench.
const crypto = require('crypto');

function normalizePrompt(p){
  return String(p||'').toLowerCase().replace(/\s+/g,' ').replace(/[.!?]+$/,'').trim();
}
class PlanCache {
  constructor(opts){
    opts = opts || {};
    this.max = opts.max || 100;
    this.ttlMs = opts.ttlMs == null ? 300000 : opts.ttlMs;
    this.map = new Map(); this.hits = 0; this.misses = 0;
  }
  key(prompt, chain){ return normalizePrompt(prompt) + '|' + (chain||[]).join(','); }
  get(prompt, chain, now){
    now = now == null ? Date.now() : now;
    const k = this.key(prompt, chain);
    const e = this.map.get(k);
    if(!e || now - e.at > this.ttlMs){ if(e) this.map.delete(k); this.misses++; return null; }
    this.map.delete(k); this.map.set(k, e); // LRU touch
    this.hits++;
    return {...e.value, steps: JSON.parse(JSON.stringify(e.value.steps)), cached:true, cacheAgeMs: now-e.at};
  }
  set(prompt, chain, value, now){
    if(!value || !value.steps) return;
    const k = this.key(prompt, chain);
    this.map.delete(k);
    this.map.set(k, {at: now == null ? Date.now() : now,
      value:{steps:JSON.parse(JSON.stringify(value.steps)), brain:value.brain}});
    while(this.map.size > this.max) this.map.delete(this.map.keys().next().value);
  }
  stats(){ return {size:this.map.size, hits:this.hits, misses:this.misses,
    hit_rate:(this.hits+this.misses) ? Math.round(this.hits/(this.hits+this.misses)*100)/100 : null}; }
  clear(){ this.map.clear(); this.hits=0; this.misses=0; }
}

// Exact-frame dedupe: never send the same frame to a brain twice.
class FrameDeduper {
  constructor(){ this.lastHash = null; this.sent=0; this.skipped=0; }
  hash(frame){
    if(!frame) return null;
    if(frame.hash) return frame.hash;
    const data = frame.bitmap || frame.dataUrl || '';
    return crypto.createHash('sha256').update(data).digest('hex').slice(0,16);
  }
  shouldSend(frame){
    const h = this.hash(frame);
    if(h && h === this.lastHash){ this.skipped++; return {send:false, hash:h, reason:'duplicate-frame'}; }
    this.lastHash = h; this.sent++;
    return {send:true, hash:h, reason:'changed'};
  }
  reset(){ this.lastHash=null; }
  stats(){ return {sent:this.sent, skipped_duplicate:this.skipped}; }
}

const sleep = (ms)=> new Promise(r=>setTimeout(r, Math.max(0,ms)));
// Adaptive settle: poll observe() until the screen changes (diff) or a
// short timeout, instead of a fixed sleep. Returns as soon as change is
// seen, so fast UIs don't pay the full settle and slow UIs still get proof.
async function adaptiveSettle(opts){
  opts = opts || {};
  const observe = opts.observe;
  const before = opts.before || null;
  const diffFn = opts.diffFn || ((a,b)=>({screen_changed: !a || !b || a.hash!==b.hash, diff_ratio:null, method:'hash'}));
  const timeoutMs = opts.timeoutMs == null ? 900 : opts.timeoutMs;
  const pollMs = opts.pollMs == null ? 60 : opts.pollMs;
  const minMs = opts.minMs == null ? 40 : opts.minMs;
  const sleepFn = opts.sleepFn || sleep;
  const nowFn = opts.nowFn || Date.now;
  const t0 = nowFn();
  if(minMs > 0) await sleepFn(minMs);
  let frame = null, diff = null, polls = 0;
  while(true){
    polls++;
    try{ frame = await observe(); }catch(_){ frame = null; }
    if(frame && before){ diff = diffFn(before, frame); if(diff.screen_changed) break; }
    else if(frame && !before) break;
    if(nowFn() - t0 >= timeoutMs) break;
    await sleepFn(pollMs);
    if(opts.isAborted && opts.isAborted()) break;
  }
  return {frame, diff, polls, waitedMs: nowFn()-t0,
    changed: !!(diff && diff.screen_changed)};
}

// Provider race: first success wins, losers get an AbortSignal. Env-gated
// by callers (cost: every racer may bill / burn free-model quota).
async function raceProviders(entries, opts){
  opts = opts || {};
  const attempts = [];
  if(!entries || !entries.length) return {value:null, winner:null, attempts};
  const controllers = entries.map(()=>{ try{ return new AbortController(); }catch(_){ return null; } });
  let settled = false;
  const wrapped = entries.map((e,i)=> (async()=>{
    const t0 = Date.now();
    try{
      const value = await e.run(controllers[i] ? controllers[i].signal : undefined);
      if(value == null || value === false) throw new Error(e.name+' returned nothing');
      attempts.push({provider:e.name, ok:true, ms:Date.now()-t0});
      if(!settled){ settled = true;
        controllers.forEach((c,j)=>{ if(j!==i && c) try{c.abort();}catch(_){} }); }
      return {value, winner:e.name};
    }catch(err){
      attempts.push({provider:e.name, ok:false, ms:Date.now()-t0, error:String(err.message||err)});
      throw err;
    }
  })());
  try{
    const r = await Promise.any(wrapped);
    return {...r, attempts, raced:true};
  }catch(_){
    return {value:null, winner:null, attempts, raced:true};
  }
}

class LatencyStats {
  constructor(max){ this.max = max || 50; this.brain=[]; this.step=[]; }
  record(kind, ms){
    if(!Number.isFinite(ms)) return;
    const arr = kind==='step' ? this.step : this.brain;
    arr.push(Math.round(ms)); if(arr.length > this.max) arr.shift();
  }
  summary(arr){
    if(!arr.length) return null;
    const s=[...arr].sort((a,b)=>a-b);
    return {last:arr[arr.length-1], avg:Math.round(arr.reduce((a,b)=>a+b,0)/arr.length),
      p95:s[Math.min(s.length-1, Math.floor(s.length*0.95))], n:arr.length};
  }
  stats(){ return {brain_ms:this.summary(this.brain), step_ms:this.summary(this.step),
    last_brain_ms:this.brain.length?this.brain[this.brain.length-1]:null,
    last_step_ms:this.step.length?this.step[this.step.length-1]:null}; }
  clear(){ this.brain=[]; this.step=[]; }
}
const latencyStats = new LatencyStats();

function jpegQuality(env, fallback){
  env = env || process.env;
  let q = Number(env.OPENSKY_JPEG_QUALITY ?? env.OPENSKY_STREAM_JPEG_QUALITY ?? (fallback == null ? 0.6 : fallback));
  if(!Number.isFinite(q) || q <= 0) q = 0.6;
  if(q > 1) q = q/100; // accept 60 or 0.6
  return Math.max(0.3, Math.min(0.95, q));
}
function captureWidth(env){
  env = env || process.env;
  const n = Number(env.OPENSKY_CAPTURE_WIDTH || env.OPENSKY_STREAM_WIDTH || 960);
  return Math.max(320, Math.min(3840, Number.isFinite(n) && n>0 ? n : 960));
}
module.exports = { PlanCache, FrameDeduper, adaptiveSettle, raceProviders,
  LatencyStats, latencyStats, normalizePrompt, jpegQuality, captureWidth, sleep };
