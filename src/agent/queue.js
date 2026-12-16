'use strict';
// FIFO task queue + swarm helpers. One task runs at a time by default;
// steps explicitly marked parallel may run together, but anything that
// drives the shared cursor/screen serialises through the cursor mutex.
class TaskQueue {
  constructor(){ this.chain = Promise.resolve(); this.pending = 0; this.seq = 0; }
  enqueue(label, fn){
    const id = ++this.seq; this.pending++;
    const run = this.chain.then(async () => {
      try { return await fn(id); } finally { this.pending--; }
    });
    // Keep the chain alive even when a task fails.
    this.chain = run.then(()=>undefined, ()=>undefined);
    return run;
  }
  get size(){ return this.pending; }
}
class Mutex {
  constructor(){ this.chain = Promise.resolve(); this.holder = null; }
  run(label, fn){
    const run = this.chain.then(async () => {
      this.holder = label;
      try { return await fn(); } finally { if(this.holder===label) this.holder=null; }
    });
    this.chain = run.then(()=>undefined, ()=>undefined);
    return run;
  }
}
const cursorMutex = new Mutex();
const CURSOR_ACTIONS = new Set(['computer_use','browser_act','teach','teach_at','observe_screen']);
// Run steps: sequential normally; a run of consecutive parallel:true steps
// runs concurrently (max 4, like the laptop build's swarm semaphore),
// cursor actions still serialise.
async function runSteps(steps, executeOne, isAborted){
  const results = new Array(steps.length);
  let i = 0;
  while(i < steps.length){
    if(isAborted && isAborted()){
      for(let j=i;j<steps.length;j++) results[j] = {step:steps[j], ok:false, verified:false, message:'Stopped by you. I let go.'};
      break;
    }
    if(steps[i].parallel){
      const batch = [];
      while(i < steps.length && steps[i].parallel && batch.length < 4){ batch.push(i); i++; }
      await Promise.all(batch.map(async (idx)=>{
        const step = steps[idx];
        results[idx] = CURSOR_ACTIONS.has(step.action)
          ? await cursorMutex.run(step.action, ()=>executeOne(step))
          : await executeOne(step);
      }));
    } else {
      results[i] = await executeOne(steps[i]); i++;
    }
  }
  return results;
}
module.exports = { TaskQueue, Mutex, cursorMutex, runSteps, CURSOR_ACTIONS };
