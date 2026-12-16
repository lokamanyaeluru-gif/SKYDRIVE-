'use strict';
// Streaming pipeline (v0.7): plan the next batch WHILE the current step
// executes, so planner latency hides behind execution instead of adding
// to it. Steps still execute strictly in order (one cursor, one screen);
// only planning overlaps. interrupt() (or opts.isAborted) stops new
// steps and new planning; a step already executing is allowed to settle
// because a half-finished click cannot be un-clicked. The in-flight
// plan-next is the predictive prefetch: cancelPrefetch()/interrupt()
// discards it when it lands — prefetched steps are never executed
// after takeover, and each still runs through execute() (approval
// rules live there) in order.

function clampLookahead(n){
  n = Math.floor(Number(n));
  return Number.isFinite(n) && n >= 0 ? Math.min(n, 16) : 1;
}

// Pure schedule maths: given per-batch plan/execute durations, when does
// each phase run if planning batch i+1 starts as soon as executing
// batch i starts (lookahead 1), vs fully serial plan-then-execute?
// Input: [{planMs, execMs}, ...] or {planMs, execMs, count}.
// Returns {serialMs, pipelinedMs, savedMs, overlappedMs,
//          schedule:[{planStart, planEnd, execStart, execEnd}]}.
function overlapSchedule(input){
  let batches;
  if(Array.isArray(input)) batches = input;
  else if(input && typeof input === 'object'){
    const count = Math.max(0, Math.floor(input.count) || 0);
    batches = Array.from({ length:count },
      ()=>({ planMs:input.planMs, execMs:input.execMs }));
  } else batches = [];
  const norm = batches.map(b => ({
    planMs:Math.max(0, Number(b && b.planMs) || 0),
    execMs:Math.max(0, Number(b && b.execMs) || 0) }));
  const schedule = [];
  let planFreeAt = 0;   // planner is one worker
  let execFreeAt = 0;   // executor is one worker
  let serialMs = 0;
  for(let i = 0; i < norm.length; i++){
    const { planMs, execMs } = norm[i];
    serialMs += planMs + execMs;
    // Plan i starts when execution of batch i-1 starts (batch 0 plans
    // immediately), and never before the planner itself is free.
    const planStart = i === 0 ? 0
      : Math.max(schedule[i - 1].execStart, planFreeAt);
    const planEnd = planStart + planMs;
    planFreeAt = planEnd;
    const execStart = Math.max(planEnd, execFreeAt);
    const execEnd = execStart + execMs;
    execFreeAt = execEnd;
    schedule.push({ planStart, planEnd, execStart, execEnd });
  }
  let overlappedMs = 0;
  for(const p of schedule)
    for(const e of schedule)
      overlappedMs += Math.max(0,
        Math.min(p.planEnd, e.execEnd) - Math.max(p.planStart, e.execStart));
  const pipelinedMs = schedule.length ? schedule[schedule.length - 1].execEnd : 0;
  return { serialMs, pipelinedMs, savedMs:serialMs - pipelinedMs,
    overlappedMs, schedule };
}

class StreamingPipeline {
  // opts: {planNext, execute, isAborted, onEvent, lookahead=1,
  //        continueOnError=false, maxSteps=200}
  // planNext(ctx) -> [steps] | {steps, done} | null/[] when finished.
  //   ctx: {results, executed, queued, batchIndex}
  // execute(step, ctx) -> result; {ok:false} (or a throw) fails the
  //   step and stops the pipeline unless continueOnError is set.
  // lookahead: start planning the next batch once this many steps (or
  //   fewer) remain queued. 1 = plan while the last queued step runs;
  //   0 = only plan when the queue is empty (no overlap).
  constructor(opts){
    opts = opts || {};
    if(typeof opts.execute !== 'function')
      throw new Error('StreamingPipeline needs an execute(step) function.');
    this.planNext = typeof opts.planNext === 'function' ? opts.planNext : null;
    this.execute = opts.execute;
    this.isAborted = typeof opts.isAborted === 'function'
      ? opts.isAborted : () => false;
    this.onEvent = typeof opts.onEvent === 'function' ? opts.onEvent : null;
    this.lookahead = clampLookahead(opts.lookahead == null ? 1 : opts.lookahead);
    this.continueOnError = !!opts.continueOnError;
    this.maxSteps = Math.max(1, Math.floor(opts.maxSteps) || 200);
    this.queue = [];
    this.running = false;
    this.interrupted = false;
    this._stats = { planned:0, executed:0, overlappedMs:0,
      planCalls:0, failed:0,
      prefetchStarted:0, prefetchCancelled:0, prefetchDiscarded:0 };
    this._prefetchInFlight = false;
    this._prefetchCancelReason = null;
    this._planIntervals = [];
    this._execIntervals = [];
  }
  // Queue one step or an array of steps (before or during run()).
  // Returns the queue length.
  enqueue(stepOrSteps){
    const steps = Array.isArray(stepOrSteps) ? stepOrSteps : [stepOrSteps];
    for(const s of steps) if(s != null) this.queue.push(s);
    return this.queue.length;
  }
  // Stop after the current step settles: no new steps, no new planning,
  // and a plan already in flight is discarded when it lands.
  interrupt(){
    this.interrupted = true;
    this.cancelPrefetch('interrupt');
    this.emit('interrupt', {});
  }
  // Cancel the predictive next-batch prefetch (takeover/divergence).
  // The promise itself cannot be un-started; its result is discarded
  // on landing and counted, never queued or executed.
  cancelPrefetch(reason){
    if(this._prefetchInFlight){
      this._stats.prefetchCancelled++;
      this._prefetchCancelReason = reason || 'cancelled';
      this.emit('prefetch-cancelled', {reason:this._prefetchCancelReason});
      return true;
    }
    return false;
  }
  emit(type, extra){
    if(!this.onEvent) return;
    try{ this.onEvent({ type, stats:this.stats(), ...(extra || {}) }); }
    catch(_){ /* a broken listener must not break the pipeline */ }
  }
  stats(){
    // Overlap = plan time that ran concurrently with execution time.
    let overlappedMs = 0;
    for(const p of this._planIntervals)
      for(const e of this._execIntervals)
        overlappedMs += Math.max(0,
          Math.min(p.end, e.end) - Math.max(p.start, e.start));
    this._stats.overlappedMs = Math.round(overlappedMs);
    return { ...this._stats, queued:this.queue.length,
      interrupted:this.interrupted };
  }
  stopped(){ return this.interrupted || this.isAborted(); }

  // Run initialSteps plus whatever planNext produces, in order.
  // Returns {ok, interrupted, results, stats, error?} where results are
  // the execute() return values in execution order. ok is false on
  // interrupt/abort, a failed step (unless continueOnError), or a
  // planner error. A second run() while one is active is refused.
  async run(initialSteps){
    if(this.running)
      return { ok:false, interrupted:this.interrupted, results:[],
        stats:this.stats(), error:'Pipeline is already running.' };
    this.running = true;
    this.interrupted = false;
    if(initialSteps) this.enqueue(initialSteps);
    const results = [];
    let error = null;
    let planPromise = null;   // in-flight planNext, or null
    let closed = false;       // run() returned; late plans are discarded
    let planExhausted = !this.planNext;
    let batchIndex = 0;
    let accepted = this.queue.length; // steps taken in, vs maxSteps

    const startPlanning = ()=>{
      if(planPromise || planExhausted || this.stopped()) return;
      if(accepted >= this.maxSteps){ planExhausted = true; return; }
      const startedAt = Date.now();
      this._stats.planCalls++;
      this._stats.prefetchStarted++;
      this._prefetchInFlight = true;
      this.emit('plan-start', { batchIndex });
      const ctx = { results:[...results], executed:this._stats.executed,
        queued:this.queue.length, batchIndex };
      planPromise = Promise.resolve()
        .then(()=> this.planNext(ctx))
        .then((out)=>{
          this._planIntervals.push({ start:startedAt, end:Date.now() });
          planPromise = null;
          this._prefetchInFlight = false;
          if(closed){ this._stats.prefetchDiscarded++; return; }
          const steps = Array.isArray(out) ? out
            : (out && Array.isArray(out.steps) ? out.steps : []);
          const done = !out || steps.length === 0 || !!(out && out.done);
          if(done) planExhausted = true;
          if(this.stopped()){
            this._stats.prefetchDiscarded++;
            this.emit('plan-discarded', { batchIndex, steps:steps.length,
              reason:this._prefetchCancelReason || 'stopped' });
            return;
          }
          const room = Math.max(0, this.maxSteps - accepted);
          const taken = steps.slice(0, room);
          if(taken.length < steps.length) planExhausted = true;
          accepted += taken.length;
          this._stats.planned += taken.length;
          this.enqueue(taken);
          this.emit('plan-done', { batchIndex, steps:taken.length, done });
          batchIndex++;
        }, (err)=>{
          this._planIntervals.push({ start:startedAt, end:Date.now() });
          planPromise = null;
          this._prefetchInFlight = false;
          planExhausted = true;
          if(closed) return;
          if(!error) error = `Planner failed: ${String((err && err.message) || err)}`;
          this.emit('plan-failed', { batchIndex, error });
        });
    };

    try{
      while(true){
        if(this.stopped()) break;
        if(error && !this.continueOnError) break;
        // Plan ahead while there is still work to execute.
        if(this.queue.length <= this.lookahead) startPlanning();
        if(!this.queue.length){
          if(planPromise){ await planPromise; continue; }
          break; // queue empty and planner finished: done
        }
        const step = this.queue.shift();
        const index = this._stats.executed;
        this.emit('step-start', { step, index });
        const startedAt = Date.now();
        let result, failed = false;
        try{
          result = await this.execute(step,
            { index, results:[...results], pipeline:this });
          if(result && typeof result === 'object' && result.ok === false)
            failed = true;
        }catch(err){
          failed = true;
          result = { ok:false, message:String((err && err.message) || err) };
        }
        this._execIntervals.push({ start:startedAt, end:Date.now() });
        this._stats.executed++;
        results.push(result);
        if(failed){
          this.cancelPrefetch('step-failed');
          this._stats.failed++;
          this.emit('step-failed', { step, index, result });
          if(!error)
            error = String((result && (result.message || result.error))
              || 'A step failed.');
          if(!this.continueOnError) break;
        } else {
          this.emit('step-done', { step, index, result });
        }
        // Top up planning as soon as the queue drains to lookahead,
        // so the next plan overlaps the step after this one.
        if(this.queue.length <= this.lookahead) startPlanning();
      }
    } finally {
      // Do not wait on an in-flight plan after interrupt/failure: a
      // slow planner must not delay the stop. Its promise already has
      // handlers attached, and `closed` makes it discard its steps.
      closed = true;
      this.running = false;
    }
    const interrupted = this.stopped();
    const ok = !interrupted && !error && this._stats.failed === 0;
    this.emit('done', { ok, interrupted });
    return { ok, interrupted, results, stats:this.stats(),
      ...(error ? { error } : {}) };
  }
}

module.exports = { StreamingPipeline, overlapSchedule };
