'use strict';
// Performance guards (v0.9): startup timing, idle-CPU guard, memory cap.
// Goal: the pill must never cook the laptop while idle. Watch/stream
// loops consult the guard; caches evict when RSS passes the cap.
const { performance } = require('perf_hooks');
const ultra = require('./ultra');

const bootAt = performance.now();
const marks = new Map([['process_start', 0]]);
function mark(name){ marks.set(name, Math.round(performance.now() - bootAt)); return marks.get(name); }
function startupStats(){
  return {marks:Object.fromEntries(marks),
    uptime_ms:Math.round(performance.now() - bootAt),
    process_uptime_s:Math.round(process.uptime())};
}

// Idle CPU guard: samples process.cpuUsage() deltas. If our own CPU
// fraction over the window exceeds the budget while "idle" (no task
// working), callers should throttle/skip (watcher, stream sampler).
class IdleCpuGuard {
  constructor(opts){
    opts = opts || {};
    this.budget = Math.min(1, Math.max(0.01, Number(opts.budget ?? 0.25))); // 25% of one core
    this.now = opts.now || (()=>Date.now());
    this.cpuUsage = opts.cpuUsage || (()=>process.cpuUsage());
    this.lastCpu = this.cpuUsage(); this.lastAt = this.now();
    this.lastFraction = 0; this.samples = 0; this.throttled = 0;
  }
  sample(){
    const cpu = this.cpuUsage(); const at = this.now();
    const wallUs = Math.max(1, (at - this.lastAt) * 1000);
    const usedUs = (cpu.user - this.lastCpu.user) + (cpu.system - this.lastCpu.system);
    this.lastFraction = Math.max(0, usedUs / wallUs);
    this.lastCpu = cpu; this.lastAt = at; this.samples++;
    return this.lastFraction;
  }
  // true = caller may do optional idle work; false = skip this tick.
  allowIdleWork(isWorking){
    if(isWorking) return true; // a real task is running; don't starve it
    const fraction = this.sample();
    if(fraction > this.budget){ this.throttled++; return false; }
    return true;
  }
  stats(){
    return {cpu_fraction:Math.round(this.lastFraction*1000)/1000,
      budget:this.budget, samples:this.samples, throttled_ticks:this.throttled};
  }
}

function memoryStats(env){
  env = env || process.env;
  const m = process.memoryUsage();
  const capMb = Math.max(64, Number(env.OPENSKY_MEMORY_CAP_MB || 1024));
  const rssMb = Math.round(m.rss / 1048576);
  return {rss_mb:rssMb, heap_used_mb:Math.round(m.heapUsed/1048576),
    heap_total_mb:Math.round(m.heapTotal/1048576),
    external_mb:Math.round((m.external||0)/1048576),
    cap_mb:capMb, over_cap:rssMb > capMb,
    headroom_mb:capMb - rssMb};
}

// Evict registered caches when over the memory cap. Caches register a
// clear() callback; returns which were evicted (honest, no fake GC).
const evictors = new Map();
function registerEvictor(name, clearFn){ evictors.set(name, clearFn); }
function enforceMemoryCap(env){
  const stats = memoryStats(env);
  if(!stats.over_cap) return {...stats, evicted:[]};
  const evicted = [];
  for(const [name, clearFn] of evictors){
    try{ clearFn(); evicted.push(name); }catch(_){}
  }
  if(global.gc) try{ global.gc(); }catch(_){}
  return {...memoryStats(env), evicted, was_over_cap:true};
}

// Time an async fn, record into a small ring for status/bench.
class TimingRing {
  constructor(cap){ this.cap = cap || 50; this.values = []; }
  record(ms){ this.values.push(ms); if(this.values.length > this.cap) this.values.shift(); }
  async time(fn){ const t0 = performance.now(); try{ return await fn(); }
    finally{ this.record(Math.round(performance.now()-t0)); } }
  stats(){
    if(!this.values.length) return {n:0, avg_ms:null, p95_ms:null, last_ms:null};
    const sorted = [...this.values].sort((a,b)=>a-b);
    return {n:this.values.length,
      avg_ms:Math.round(this.values.reduce((a,b)=>a+b,0)/this.values.length),
      p95_ms:sorted[Math.min(sorted.length-1, Math.floor(sorted.length*0.95))],
      last_ms:this.values[this.values.length-1]};
  }
}

// Performance budget dashboard data (v1.0): idle CPU / memory / stream
// fps / brain latency vs budgets. Values are measured or injected only —
// with no measurement the status is 'unknown' and value null, never an
// invented number (live-only rule).
function budgetStatus(opts){
  opts = opts || {};
  const env = opts.env || process.env;
  const num = (v, d) => { const n = Number(v); return Number.isFinite(n) && n > 0 ? n : d; };
  const idleBudget = Math.min(1, num(env.OPENSKY_IDLE_CPU_BUDGET, 0.25));
  const idleValue = opts.guard ? opts.guard.stats().cpu_fraction
    : (typeof opts.idleCpuFraction === 'number' ? opts.idleCpuFraction : null);
  const mem = opts.memory || memoryStats(env);
  const targetFps = num(opts.targetFps || env.OPENSKY_STREAM_FPS,
    ultra.resolveConfig(env).streamFps);
  const measuredFps = opts.streamStats && typeof opts.streamStats.measured_fps === 'number'
    ? opts.streamStats.measured_fps
    : (typeof opts.fps === 'number' ? opts.fps : null);
  const brainBudgetMs = num(env.OPENSKY_BRAIN_BUDGET_MS, 10000);
  const brainP95 = opts.latency && opts.latency.brain_ms
    ? opts.latency.brain_ms.p95
    : (typeof opts.brainMs === 'number' ? opts.brainMs : null);
  // Ultra latency budget: p50/p95 from real measured samples only
  // (passed in, or the ultra tracker when the caller asks for it).
  // No samples = unknown/null, never an invented number.
  const ultraCfg = ultra.resolveConfig(env);
  const ultraLat = opts.ultraLatency ||
    (opts.ultra ? ultra.latencyStats() : null);
  const brainLat = ultraLat && ultraLat.brain ? ultraLat.brain
    : (opts.latency && opts.latency.brain_ms
      ? {status:'measured', n:opts.latency.brain_ms.n,
         p50Ms:opts.latency.brain_ms.p50 == null ? null : opts.latency.brain_ms.p50,
         p95Ms:opts.latency.brain_ms.p95}
      : {status:'unknown', n:0, p50Ms:null, p95Ms:null});
  const targetFpsUltra = ultraCfg.streamFps;
  const judge = (value, ok) => value == null ? 'unknown' : ok ? 'ok' : 'over';
  const budgets = {
    idleCpu: { value: idleValue, budget: idleBudget, unit: 'fraction-of-one-core',
      status: judge(idleValue, idleValue != null && idleValue <= idleBudget) },
    memory: { value: mem.rss_mb, budget: mem.cap_mb, unit: 'MB-rss',
      headroom_mb: mem.headroom_mb,
      status: mem.over_cap ? 'over' : 'ok' },
    fps: { value: measuredFps, budget: targetFps, unit: 'fps',
      status: judge(measuredFps, measuredFps != null && measuredFps >= targetFps * 0.8) },
    brain: { value: brainP95, budget: brainBudgetMs, unit: 'ms-p95',
      status: judge(brainP95, brainP95 != null && brainP95 <= brainBudgetMs) },
    latency: { p50Ms: brainLat.p50Ms, p95Ms: brainLat.p95Ms,
      n: brainLat.n || 0, budget: brainBudgetMs, unit: 'ms',
      status: brainLat.status !== 'measured' ? 'unknown'
        : judge(brainLat.p95Ms,
            brainLat.p95Ms != null && brainLat.p95Ms <= brainBudgetMs) },
  };
  const statuses = Object.values(budgets).map(b => b.status);
  const overall = statuses.includes('over') ? 'over'
    : statuses.every(s => s === 'ok') ? 'ok' : 'unknown';
  const over = Object.entries(budgets).filter(([, b]) => b.status === 'over')
    .map(([k]) => k);
  return { budgets, overall, startup: startupStats(),
    ultra: { enabled: ultraCfg.enabled, source: ultraCfg.source,
      livePreferred: ultraCfg.livePreferred,
      frameWidth: ultraCfg.frameWidth, jpegQuality: ultraCfg.jpegQuality,
      streamFps: targetFpsUltra, adaptiveFps: ultraCfg.adaptiveFps,
      streamFpsMin: ultraCfg.streamFpsMin, streamFpsMax: ultraCfg.streamFpsMax,
      batchMax: ultraCfg.batchMax, prefetch: ultraCfg.prefetch,
      reflex: ultraCfg.reflex, warmup: ultraCfg.warmup,
      latency: ultraLat || { brain: brainLat } },
    summary: overall === 'over'
      ? `Over budget: ${over.join(', ')}.`
      : overall === 'ok' ? 'All measured budgets are within limits.'
      : 'Some budgets have no measurement yet (shown as unknown, not guessed).' };
}

module.exports = { mark, startupStats, IdleCpuGuard, memoryStats,
  registerEvictor, enforceMemoryCap, _evictors:evictors, TimingRing,
  budgetStatus };
