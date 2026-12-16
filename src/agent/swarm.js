'use strict';
// Swarm task graph (v0.7): many small workers in parallel, respecting
// dependencies. Anything that drives the shared cursor/screen is marked
// cursor:true and serialises through the same cursor mutex as queue.js,
// so parallel planning never means two hands on one mouse. A failed task
// skips its dependents (transitively); independent branches keep going.
// Pure orchestration: each task supplies its own run(ctx) function.
const { cursorMutex } = require('./queue');

const STATUSES = ['pending', 'running', 'done', 'failed', 'skipped', 'aborted'];

class TaskGraph {
  // tasks: optional [{id,label,deps,run,cursor}]
  constructor(tasks){
    this.nodes = new Map(); // id -> node, insertion ordered
    for(const t of tasks || []) this.add(t);
  }
  // add(id, label, deps, run, opts?) or add({id,label,deps,run,cursor}).
  // deps: array of task ids that must finish first. run may be omitted
  // for a milestone/planning node (counts as done when reached).
  add(id, label, deps, run, opts){
    let node;
    if(id && typeof id === 'object'){
      const t = id;
      node = { id:t.id, label:t.label || t.id, deps:[...(t.deps || [])],
        run:t.run || null, cursor:!!t.cursor };
    } else {
      node = { id, label:label || id, deps:[...(deps || [])],
        run:run || null, cursor:!!(opts && opts.cursor) };
    }
    if(!node.id || typeof node.id !== 'string')
      throw new Error('TaskGraph.add: every task needs a string id.');
    if(this.nodes.has(node.id))
      throw new Error(`TaskGraph.add: duplicate task id "${node.id}".`);
    node.status = 'pending';
    node.error = null;
    this.nodes.set(node.id, node);
    return node;
  }
  get(id){ return this.nodes.get(id) || null; }
  get size(){ return this.nodes.size; }
  // {ok, errors:[...]} — missing deps, self-deps and cycles are errors,
  // never silently dropped. Cycle errors name the loop (a -> b -> a).
  validate(){
    const errors = [];
    for(const node of this.nodes.values()){
      for(const dep of node.deps){
        if(dep === node.id) errors.push(`Task "${node.id}" depends on itself.`);
        else if(!this.nodes.has(dep))
          errors.push(`Task "${node.id}" depends on missing task "${dep}".`);
      }
    }
    // DFS cycle detection over existing deps only.
    const state = new Map(); // id -> 1 visiting | 2 done
    const stack = [];
    const visit = (id)=>{
      state.set(id, 1); stack.push(id);
      for(const dep of this.nodes.get(id).deps){
        if(!this.nodes.has(dep) || dep === id) continue;
        if(state.get(dep) === 1){
          const loop = stack.slice(stack.indexOf(dep)).concat(dep);
          errors.push(`Dependency cycle: ${loop.join(' -> ')}.`);
        } else if(!state.has(dep)) visit(dep);
      }
      stack.pop(); state.set(id, 2);
    };
    for(const id of this.nodes.keys()) if(!state.has(id)) visit(id);
    return { ok: errors.length === 0, errors };
  }
  // Pending tasks whose deps are all done, in insertion order.
  ready(){
    const out = [];
    for(const node of this.nodes.values()){
      if(node.status !== 'pending') continue;
      if(node.deps.every(d => {
        const dep = this.nodes.get(d);
        return dep && dep.status === 'done';
      })) out.push(node);
    }
    return out;
  }
  // UI-ready view: nodes + dep->task edges + per-status counts.
  snapshot(){
    const nodes = [...this.nodes.values()].map(n => ({
      id:n.id, label:n.label, status:n.status, deps:[...n.deps],
      cursor:n.cursor, error:n.error }));
    const edges = [];
    for(const n of this.nodes.values())
      for(const dep of n.deps) edges.push({ from:dep, to:n.id });
    const counts = {};
    for(const s of STATUSES) counts[s] = 0;
    for(const n of nodes) counts[n.status]++;
    return { nodes, edges, counts,
      done: nodes.every(n => ['done','failed','skipped','aborted'].includes(n.status)) };
  }
}

function clampConcurrency(n){
  n = Math.floor(Number(n));
  return Number.isFinite(n) && n >= 1 ? Math.min(n, 32) : 4;
}

// Run a task list (or TaskGraph) with real parallel workers.
// opts: {concurrency=4, isAborted, onEvent}
// onEvent({type:'start'|'done'|'failed'|'skipped'|'aborted', id, label,
//           status, error?, snapshot}) — snapshot is the UI graph view.
// A run() that throws, or returns {ok:false}, fails the task; dependents
// are skipped, independent tasks still run. isAborted() stops new starts;
// tasks already running are allowed to settle.
// Returns {ok, results:{id:{ok,status,value,error,durationMs}}, graph}
// where graph is the TaskGraph (call .snapshot() for the UI view).
// An invalid graph runs nothing and returns ok:false with errors.
async function runSwarm(tasks, opts){
  opts = opts || {};
  const graph = tasks instanceof TaskGraph ? tasks : new TaskGraph(tasks || []);
  const concurrency = clampConcurrency(opts.concurrency == null ? 4 : opts.concurrency);
  const isAborted = typeof opts.isAborted === 'function' ? opts.isAborted : () => false;
  const emit = (type, node, extra)=>{
    if(typeof opts.onEvent !== 'function') return;
    try{ opts.onEvent({ type, id:node.id, label:node.label,
      status:node.status, ...(extra || {}), snapshot:graph.snapshot() }); }
    catch(_){ /* a broken listener must not break the swarm */ }
  };
  const results = {};
  const check = graph.validate();
  if(!check.ok)
    return { ok:false, errors:check.errors, results, graph };

  const settle = (node, status, value, error, startedAt)=>{
    node.status = status;
    node.error = error || null;
    results[node.id] = { ok:status === 'done', status,
      value: value === undefined ? null : value,
      error: error || null,
      durationMs: startedAt == null ? 0 : Math.max(0, Date.now() - startedAt) };
    emit(status === 'done' ? 'done' : status, node,
      error ? { error } : undefined);
  };
  // Skip every pending task that (transitively) depends on a task that
  // did not finish done. Returns true if anything changed.
  const propagateSkips = ()=>{
    let changed = false;
    for(const node of graph.nodes.values()){
      if(node.status !== 'pending') continue;
      const bad = node.deps.find(d => {
        const dep = graph.get(d);
        return dep && ['failed','skipped','aborted'].includes(dep.status);
      });
      if(bad){
        settle(node, 'skipped', null,
          `Skipped: dependency "${bad}" did not finish.`, null);
        changed = true;
      }
    }
    return changed;
  };

  let running = 0;
  await new Promise((resolve)=>{
    const pump = ()=>{
      propagateSkips();
      if(isAborted()){
        for(const node of graph.nodes.values())
          if(node.status === 'pending')
            settle(node, 'aborted', null, 'Stopped before this task started.', null);
      } else {
        for(const node of graph.ready()){
          if(running >= concurrency) break;
          if(isAborted()) break;
          running++;
          node.status = 'running';
          emit('start', node);
          const startedAt = Date.now();
          const depValues = {};
          for(const d of node.deps)
            depValues[d] = results[d] ? results[d].value : null;
          const ctx = { id:node.id, label:node.label, deps:depValues,
            results, graph, isAborted };
          const work = () => node.run ? node.run(ctx) : null;
          // Cursor tasks share one mouse/screen: serialise globally.
          const job = node.cursor
            ? cursorMutex.run(`swarm:${node.id}`, work)
            : Promise.resolve().then(work);
          job.then((value)=>{
            if(value && typeof value === 'object' && value.ok === false)
              settle(node, 'failed', value,
                String(value.message || value.error || 'Task reported failure.'),
                startedAt);
            else settle(node, 'done', value, null, startedAt);
          }, (err)=>{
            settle(node, 'failed', null,
              String((err && err.message) || err), startedAt);
          }).then(()=>{ running--; pump(); });
        }
      }
      const pending = [...graph.nodes.values()]
        .some(n => n.status === 'pending' || n.status === 'running');
      if(!pending && running === 0) resolve();
    };
    pump();
  });

  const ok = [...graph.nodes.values()].every(n => n.status === 'done');
  return { ok, results, graph };
}

// --- decompose: prompt -> graph tasks (labels only, no run attached) ---
const CURSOR_RE = /\b(click|type|press|drag|scroll|fill|open|launch|tap|hover|select)\b/i;
const ACTION_VERB_RE = /^(check|search|find|read|write|send|open|download|summari[sz]e|research|list|fetch|get|review|compare|draft|create|update|book|order|play|watch|ask|call|email|message|upload|delete|move|copy|rename|install|run|test|fix|build|plan|prepare|collect|scan|look|show|tell|remind|set|add|remove|close|save|print|share|post|reply|forward|archive|clean|organi[sz]e)\b/i;

function cleanLabel(s){
  return String(s || '').replace(/\s+/g, ' ')
    .replace(/^[\s,;:.!?-]+|[\s,;:.!?-]+$/g, '').trim();
}
// Split one stage into parallel branches when it asks for parallelism
// explicitly ("in parallel", "at the same time", "simultaneously") or
// when "and" joins two action phrases ("research A and research B").
// Plain noun lists ("buy milk and eggs") stay one task.
function splitParallel(stage){
  const explicit = /\b(in parallel|at the same time|simultaneously|in the background)\b/i.test(stage);
  const body = cleanLabel(stage.replace(
    /\b(in parallel|at the same time|simultaneously|in the background)\b/gi, ' '));
  if(!body) return [];
  if(explicit){
    const parts = body.split(/\s*,\s*|\s+and\s+/i).map(cleanLabel).filter(Boolean);
    return parts.length > 1 ? parts : [body];
  }
  const andParts = body.split(/\s+and\s+(?:also\s+)?/i).map(cleanLabel).filter(Boolean);
  if(andParts.length > 1 && andParts.slice(1).every(p => ACTION_VERB_RE.test(p)))
    return andParts;
  return [body];
}
// Heuristic split of a prompt into chained stages (then / after that /
// next / finally / ; / sentences / numbered lines) with parallel
// branches inside a stage. Stage N depends on every task of stage N-1;
// branches within a stage are independent. Returns task objects ready
// for runSwarm / new TaskGraph once the caller attaches run functions:
// [{id:'t1', label, deps:[...], cursor}] (cursor guessed from the label).
function decompose(prompt){
  const text = String(prompt || '').trim();
  if(!text) return [];
  // Lines / bullets / numbering first, then chain connectors per chunk.
  const chunks = text.split(/\r?\n+/)
    .map(l => l.replace(/^\s*(?:[-*•]|\d+[.)])\s*/, '').trim())
    .filter(Boolean);
  const stages = [];
  for(const chunk of chunks){
    const parts = chunk.split(
      /\s*(?:->|;|\bthen\b|\bafter that\b|\bafterwards\b|\bnext\b|\bfinally\b|\bfollowed by\b)\s*/i)
      .flatMap(p => p.split(/(?<=[.!?])\s+(?=[A-Z0-9])/));
    for(const part of parts){
      const label = cleanLabel(part.replace(/^(please|and|also)\s+/i, ''));
      if(label) stages.push(label);
    }
  }
  const tasks = [];
  let prevStageIds = [];
  for(const stage of stages){
    const branches = splitParallel(stage);
    const stageIds = [];
    for(const label of branches){
      if(tasks.length >= 24) break;
      const id = `t${tasks.length + 1}`;
      tasks.push({ id, label, deps:[...prevStageIds],
        cursor:CURSOR_RE.test(label) });
      stageIds.push(id);
    }
    if(stageIds.length) prevStageIds = stageIds;
    if(tasks.length >= 24) break;
  }
  return tasks;
}
function graphFromPrompt(prompt){ return new TaskGraph(decompose(prompt)); }

module.exports = { TaskGraph, runSwarm, decompose, graphFromPrompt, STATUSES };
