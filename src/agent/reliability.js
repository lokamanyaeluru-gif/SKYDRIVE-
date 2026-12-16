'use strict';
// Reliability primitives (v0.9): retry with exponential backoff + jitter,
// circuit breaker, timeout, and a health-check registry. Used by the
// provider chain so a flaky brain/connector degrades honestly (failover /
// mock / honest error) instead of hanging or hammering a dead endpoint.

const sleep = (ms)=>new Promise(r=>setTimeout(r, Math.max(0, ms)));

function isRetryable(err){
  if(!err) return false;
  const status = err.status || err.statusCode;
  if([408,425,429,500,502,503,504].includes(Number(status))) return true;
  const msg = String(err.message || err).toLowerCase();
  return /timeout|timed out|econnreset|econnrefused|enotfound|eai_again|socket hang up|network|fetch failed|temporarily|rate.?limit|overloaded/.test(msg);
}

// Retry fn up to `retries` extra times on retryable errors only.
// Backoff: base * 2^attempt, capped, ±jitter. sleepFn/random injectable.
async function withRetry(fn, opts){
  opts = opts || {};
  const retries = Math.max(0, Math.min(5, Number(opts.retries ?? 2)));
  const baseMs = Math.max(0, Number(opts.baseMs ?? 250));
  const capMs = Math.max(baseMs, Number(opts.capMs ?? 4000));
  const sleepFn = opts.sleepFn || sleep;
  const random = opts.random || Math.random;
  const shouldRetry = opts.shouldRetry || isRetryable;
  let attempt = 0, lastErr = null;
  for(;;){
    try{
      const value = await fn(attempt);
      return {ok:true, value, attempts:attempt+1};
    }catch(err){
      lastErr = err;
      if(attempt >= retries || !shouldRetry(err))
        return {ok:false, error:lastErr, attempts:attempt+1};
      const backoff = Math.min(capMs, baseMs * Math.pow(2, attempt));
      const jitter = backoff * 0.25 * (random()*2 - 1);
      if(opts.onRetry) opts.onRetry({attempt:attempt+1, error:err, delayMs:Math.round(backoff+jitter)});
      await sleepFn(Math.max(0, backoff + jitter));
      attempt++;
    }
  }
}

// Circuit breaker: after `failureThreshold` consecutive failures the
// breaker opens for `resetMs`; then one half-open probe decides.
class CircuitBreaker {
  constructor(name, opts){
    opts = opts || {};
    this.name = name || 'breaker';
    this.failureThreshold = Math.max(1, Number(opts.failureThreshold ?? 3));
    this.resetMs = Math.max(0, Number(opts.resetMs ?? 60000));
    this.now = opts.now || (()=>Date.now());
    this.state = 'closed'; // closed | open | half-open
    this.failures = 0; this.successes = 0; this.openedAt = 0; this.lastError = null;
  }
  canRun(){
    if(this.state === 'closed' || this.state === 'half-open') return true;
    if(this.now() - this.openedAt >= this.resetMs){ this.state = 'half-open'; return true; }
    return false;
  }
  recordSuccess(){
    this.successes++; this.failures = 0; this.state = 'closed'; this.lastError = null;
  }
  recordFailure(err){
    this.failures++; this.lastError = String((err && err.message) || err || 'error').slice(0,200);
    if(this.state === 'half-open' || this.failures >= this.failureThreshold){
      this.state = 'open'; this.openedAt = this.now();
    }
  }
  async run(fn){
    if(!this.canRun())
      return {ok:false, circuitOpen:true, attempts:0,
        error:Object.assign(new Error(`${this.name} circuit open (failing fast, retry after cooldown)`), {circuitOpen:true})};
    try{ const value = await fn(); this.recordSuccess(); return {ok:true, value, attempts:1}; }
    catch(err){ this.recordFailure(err); return {ok:false, error:err, attempts:1}; }
  }
  status(){
    return {name:this.name, state:this.state, failures:this.failures,
      successes:this.successes, lastError:this.lastError,
      retryAfterMs: this.state==='open' ? Math.max(0, this.resetMs-(this.now()-this.openedAt)) : 0};
  }
  reset(){ this.state='closed'; this.failures=0; this.successes=0; this.lastError=null; }
}

const breakers = new Map();
function breakerFor(name, opts){
  if(!breakers.has(name)) breakers.set(name, new CircuitBreaker(name, opts));
  return breakers.get(name);
}
function breakerStatus(){ return [...breakers.values()].map(b=>b.status()); }

// Promise timeout that never leaves the caller hanging.
function withTimeout(promise, ms, label){
  const limit = Math.max(1, Number(ms) || 30000);
  let timer;
  const timeout = new Promise((_, reject)=>{
    timer = setTimeout(()=>reject(Object.assign(
      new Error(`${label||'operation'} timed out after ${limit}ms`), {status:408, timeout:true})), limit);
    // No unref: a pending timeout must keep the process alive until it
    // fires or the race settles (finally clears it) — otherwise Node can
    // exit 0 silently with the operation still pending.
  });
  return Promise.race([Promise.resolve(promise), timeout])
    .finally(()=>clearTimeout(timer));
}

// Health registry: named checks, each returns {status:ok|warn|fail,detail}
// (or throws -> fail). runHealthChecks never throws; overall = worst.
class HealthRegistry {
  constructor(){ this.checks = new Map(); }
  register(name, fn){ this.checks.set(name, fn); return this; }
  async run(context){
    const results = [];
    for(const [name, fn] of this.checks){
      const t0 = Date.now();
      try{
        const r = await withTimeout(Promise.resolve().then(()=>fn(context||{})), 10000, 'health:'+name);
        const status = r && ['ok','warn','fail'].includes(r.status) ? r.status : (r && r.ok===false ? 'fail' : 'ok');
        results.push({name, status, detail:String((r && (r.detail||r.message)) || '').slice(0,300),
          ms:Date.now()-t0});
      }catch(err){
        results.push({name, status:'fail', detail:String(err.message||err).slice(0,300), ms:Date.now()-t0});
      }
    }
    const overall = results.some(r=>r.status==='fail') ? 'fail'
      : results.some(r=>r.status==='warn') ? 'warn' : 'ok';
    return {overall, checks:results,
      summary: results.map(r=>`${r.status==='ok'?'✓':r.status==='warn'?'⚠':'✗'} ${r.name}${r.detail?' — '+r.detail:''}`).join('\n')};
  }
}

module.exports = { sleep, isRetryable, withRetry, CircuitBreaker,
  breakerFor, breakerStatus, _breakers:breakers, withTimeout, HealthRegistry };
