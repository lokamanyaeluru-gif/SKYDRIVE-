'use strict';
// v0.7: swarm task graph, agent-browser wrapper, home file index,
// streaming pipeline. All mocked / temp-dir; no network, no real home.
const assert = require('assert');
const fs = require('fs'); const os = require('os'); const path = require('path');
const { TaskGraph, runSwarm, decompose } = require('../src/agent/swarm');
const { BrowserAgent, parseSnapshot, validateUrl, isRef }
  = require('../src/agent/browser-agent');
const fileIndex = require('../src/agent/file-index');
const { StreamingPipeline, overlapSchedule } = require('../src/agent/pipeline');

const delay = (ms)=> new Promise(r=> setTimeout(r, ms));
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'opensky-v07-'));

(async()=>{
  // --- swarm: validation ---
  const bad = new TaskGraph();
  bad.add('a', 'A', ['b']); bad.add('b', 'B', ['a']);
  bad.add('c', 'C', ['ghost']); bad.add('d', 'D', ['d']);
  const check = bad.validate();
  assert.strictEqual(check.ok, false);
  assert.ok(check.errors.some(e=> /cycle/i.test(e) && e.includes('a')), check.errors.join());
  assert.ok(check.errors.some(e=> e.includes('ghost')));
  assert.ok(check.errors.some(e=> e.includes('itself')));
  assert.throws(()=> bad.add('a', 'again'), /duplicate/);
  const refused = await runSwarm(bad);
  assert.strictEqual(refused.ok, false);
  assert.ok(refused.errors.length >= 3);

  // --- swarm: deps, parallelism, snapshot, events ---
  const order = [];
  let active = 0, maxActive = 0;
  const worker = (id, ms)=> async ()=>{
    active++; maxActive = Math.max(maxActive, active);
    await delay(ms); active--; order.push(id); return id.toUpperCase();
  };
  const events = [];
  const graph = new TaskGraph([
    { id:'a', label:'Alpha', run:worker('a', 30) },
    { id:'b', label:'Beta', run:worker('b', 30) },
    { id:'c', label:'Gamma', run:worker('c', 30) },
    { id:'d', label:'Delta', deps:['a','b','c'], run:worker('d', 5) }
  ]);
  assert.deepStrictEqual(graph.ready().map(n=>n.id), ['a','b','c']);
  const snap0 = graph.snapshot();
  assert.strictEqual(snap0.nodes.length, 4);
  assert.deepStrictEqual(snap0.edges,
    [{from:'a',to:'d'},{from:'b',to:'d'},{from:'c',to:'d'}]);
  assert.strictEqual(snap0.counts.pending, 4);
  const t0 = Date.now();
  const swarm = await runSwarm(graph,
    { concurrency:3, onEvent:(e)=> events.push(e) });
  const swarmMs = Date.now() - t0;
  assert.strictEqual(swarm.ok, true);
  assert.strictEqual(swarm.results.d.value, 'D');
  assert.strictEqual(order[order.length - 1], 'd', 'deps finish before dependent');
  assert.ok(maxActive >= 2 && maxActive <= 3, `maxActive=${maxActive}`);
  assert.ok(swarmMs < 85, `parallel, not serial (${swarmMs}ms)`);
  assert.strictEqual(swarm.graph.snapshot().counts.done, 4);
  assert.ok(events.some(e=> e.type === 'start' && e.id === 'd'
    && e.snapshot.counts.done === 3));

  // concurrency cap is respected
  active = 0; maxActive = 0;
  await runSwarm([1,2,3,4,5,6].map(i=>(
    { id:'w'+i, label:'W'+i, run:worker('w'+i, 20) })), { concurrency:2 });
  assert.strictEqual(maxActive, 2);

  // --- swarm: failure skips dependents, independents continue ---
  const failRun = await runSwarm([
    { id:'x', label:'X', run:async ()=>{ throw new Error('boom'); } },
    { id:'y', label:'Y', deps:['x'], run:async ()=> 'never' },
    { id:'z', label:'Z', deps:['y'], run:async ()=> 'never' },
    { id:'ok', label:'OK', run:async ()=> ({ ok:false, message:'nope' }) },
    { id:'free', label:'Free', run:async ()=> 'done' }
  ], { concurrency:4 });
  assert.strictEqual(failRun.ok, false);
  assert.strictEqual(failRun.results.x.status, 'failed');
  assert.strictEqual(failRun.results.x.error, 'boom');
  assert.strictEqual(failRun.results.y.status, 'skipped');
  assert.strictEqual(failRun.results.z.status, 'skipped', 'transitive skip');
  assert.strictEqual(failRun.results.ok.status, 'failed', '{ok:false} fails');
  assert.strictEqual(failRun.results.free.status, 'done');

  // --- swarm: cursor tasks serialise, others still parallel ---
  let cursorActive = 0, maxCursor = 0, otherActive = 0, maxOther = 0;
  const cursorWorker = async ()=>{
    cursorActive++; maxCursor = Math.max(maxCursor, cursorActive);
    await delay(25); cursorActive--; return true;
  };
  const otherWorker = async ()=>{
    otherActive++; maxOther = Math.max(maxOther, otherActive);
    await delay(25); otherActive--; return true;
  };
  const cursorRun = await runSwarm([
    { id:'c1', label:'Click 1', cursor:true, run:cursorWorker },
    { id:'c2', label:'Click 2', cursor:true, run:cursorWorker },
    { id:'c3', label:'Click 3', cursor:true, run:cursorWorker },
    { id:'o1', label:'Think 1', run:otherWorker },
    { id:'o2', label:'Think 2', run:otherWorker }
  ], { concurrency:5 });
  assert.strictEqual(cursorRun.ok, true);
  assert.strictEqual(maxCursor, 1, 'one hand on the cursor');
  assert.ok(maxOther >= 2, 'non-cursor work still parallel');

  // --- swarm: abort stops new starts ---
  let abort = false; const ranAfterAbort = [];
  const abortRun = await runSwarm([
    { id:'first', label:'First', run:async ()=>{ abort = true; return 1; } },
    { id:'second', label:'Second', deps:['first'],
      run:async ()=>{ ranAfterAbort.push('second'); } }
  ], { isAborted:()=> abort });
  assert.strictEqual(abortRun.ok, false);
  assert.strictEqual(abortRun.results.second.status, 'aborted');
  assert.deepStrictEqual(ranAfterAbort, []);

  // --- decompose: chained vs parallel ---
  const chained = decompose('open the report then read it then summarize it');
  assert.strictEqual(chained.length, 3);
  assert.deepStrictEqual(chained[0].deps, []);
  assert.deepStrictEqual(chained[1].deps, ['t1']);
  assert.deepStrictEqual(chained[2].deps, ['t2']);
  assert.strictEqual(chained[0].cursor, true, 'open is a cursor task');
  const parallel = decompose(
    'check email, check calendar and check news in parallel, then write a summary');
  assert.strictEqual(parallel.length, 4, JSON.stringify(parallel));
  assert.deepStrictEqual(parallel.slice(0,3).map(t=>t.deps), [[],[],[]]);
  assert.deepStrictEqual(parallel[3].deps, ['t1','t2','t3']);
  assert.ok(!parallel.some(t=> /in parallel/i.test(t.label)));
  const verbSplit = decompose('research batteries and research motors');
  assert.strictEqual(verbSplit.length, 2);
  assert.deepStrictEqual(verbSplit[1].deps, [], 'independent branches');
  assert.strictEqual(decompose('buy milk and eggs').length, 1,
    'noun list stays one task');
  assert.deepStrictEqual(decompose(''), []);
  assert.deepStrictEqual(decompose('  '), []);

  // --- browser-agent: snapshot parsing ---
  const textSnap = parseSnapshot([
    '- heading "Welcome" [ref=e1]',
    '[ref=e2] button "Submit"',
    '- textbox "Email" [ref=e3]',
    '- button "Submit" [ref=e2]',   // duplicate ref: first wins
    '- paragraph "no ref here"',
    'random noise'
  ].join('\n'));
  assert.deepStrictEqual(textSnap, [
    { ref:'@e1', role:'heading', name:'Welcome', text:'Welcome' },
    { ref:'@e2', role:'button', name:'Submit', text:'Submit' },
    { ref:'@e3', role:'textbox', name:'Email', text:'Email' }
  ]);
  const jsonSnap = parseSnapshot(JSON.stringify({ elements:[
    { ref:'e1', role:'button', name:'Go' },
    { ref:'@e2', role:'link', text:'Docs',
      children:[{ ref:'e3', role:'img', name:'logo' }] }
  ]}));
  assert.deepStrictEqual(jsonSnap.map(e=>e.ref), ['@e1','@e2','@e3']);
  assert.strictEqual(jsonSnap[1].text, 'Docs');
  assert.deepStrictEqual(parseSnapshot(''), []);
  assert.deepStrictEqual(parseSnapshot(null), []);
  assert.strictEqual(isRef('@e12'), true);
  assert.strictEqual(isRef('Submit'), false);
  assert.strictEqual(validateUrl('https://example.com/x').ok, true);
  assert.strictEqual(validateUrl('file:///etc/passwd').ok, false);
  assert.strictEqual(validateUrl('https://user:secret@example.com').ok, false);

  // --- browser-agent: mocked CLI ---
  const calls = [];
  const agent = new BrowserAgent({
    env:{},
    whichFn:(cmd)=> '/fake/' + cmd,
    runFn:async (file, args)=>{
      calls.push([file, args]);
      if(args[0] === 'snapshot')
        return { ok:true, message:'- button "Submit" [ref=e1]\n- textbox "Email" [ref=e2]' };
      if(args[0] === 'get') return { ok:true, message:'page text here' };
      return { ok:true, message:'done' };
    }
  });
  assert.strictEqual((await agent.status()).ok, true);
  assert.strictEqual((await agent.open('https://example.com')).ok, true);
  assert.deepStrictEqual(calls[calls.length-1][1], ['open','https://example.com']);
  const badUrl = await agent.open('javascript:alert(1)');
  assert.strictEqual(badUrl.ok, false);
  assert.strictEqual(calls.filter(c=>c[1][0] === 'open').length, 1,
    'invalid URL never reaches the CLI');
  const snap = await agent.snapshot();
  assert.strictEqual(snap.elements.length, 2);
  assert.strictEqual(snap.elements[0].ref, '@e1');
  await agent.click('e1');
  assert.deepStrictEqual(calls[calls.length-1][1], ['click','@e1']);
  await agent.click('Submit');
  assert.deepStrictEqual(calls[calls.length-1][1],
    ['find','text','Submit','click']);
  await agent.fill('@e2', 'a@b.c');
  assert.deepStrictEqual(calls[calls.length-1][1], ['fill','@e2','a@b.c']);
  assert.strictEqual((await agent.fill('Email', 'a@b.c')).ok, false,
    'fill needs a ref');
  await agent.type('@e2', 'hello');
  assert.deepStrictEqual(calls[calls.length-1][1], ['type','@e2','hello']);
  await agent.type('hello');
  assert.deepStrictEqual(calls[calls.length-1][1], ['keyboard','type','hello']);
  await agent.press('Enter');
  assert.deepStrictEqual(calls[calls.length-1][1], ['press','Enter']);
  assert.strictEqual((await agent.press('Enter; rm -rf')).ok, false);
  await agent.screenshot('/tmp/shot.png');
  assert.deepStrictEqual(calls[calls.length-1][1], ['screenshot','/tmp/shot.png']);
  await agent.screenshot();
  assert.deepStrictEqual(calls[calls.length-1][1], ['screenshot'],
    'no empty path arg');
  const got = await agent.getText();
  assert.strictEqual(got.text, 'page text here');
  assert.deepStrictEqual(calls[calls.length-1][1], ['get','text','body']);
  await agent.getText('@e1');
  assert.deepStrictEqual(calls[calls.length-1][1], ['get','text','@e1']);
  await agent.close();
  assert.deepStrictEqual(calls[calls.length-1][1], ['close']);

  // env template override + malformed template
  const templated = new BrowserAgent({
    env:{ OPENSKY_BROWSER_CLICK_ARGS:'["tap","{ref}"]',
          OPENSKY_BROWSER_OPEN_ARGS:'not json' },
    whichFn:()=> '/fake/agent-browser',
    runFn:async (file, args)=>{ calls.push([file, args]);
      return { ok:true, message:'ok' }; }
  });
  await templated.click('@e5');
  assert.deepStrictEqual(calls[calls.length-1][1], ['tap','@e5']);
  const badTpl = await templated.open('https://example.com');
  assert.strictEqual(badTpl.ok, false);
  assert.ok(/OPENSKY_BROWSER_OPEN_ARGS/.test(badTpl.message));

  // not installed: honest, runs nothing
  let ranWhenMissing = 0;
  const missing = new BrowserAgent({
    env:{}, whichFn:()=> null,
    runFn:async ()=>{ ranWhenMissing++; return { ok:true, message:'' }; }
  });
  const miss = await missing.open('https://example.com');
  assert.strictEqual(miss.ok, false);
  assert.strictEqual(miss.configured, false);
  assert.ok(/not installed/.test(miss.message) && /NOT done/.test(miss.message));
  assert.strictEqual((await missing.snapshot()).elements.length, 0);
  assert.strictEqual(ranWhenMissing, 0);

  // --- file-index: build, exclusions, symlinks, search ---
  const home = path.join(root, 'home');
  const dataRoot = path.join(root, 'data');
  fs.mkdirSync(path.join(home, 'docs', 'tax'), { recursive:true });
  fs.mkdirSync(path.join(home, 'node_modules', 'pkg'), { recursive:true });
  fs.mkdirSync(path.join(home, '.git'), { recursive:true });
  fs.mkdirSync(path.join(home, '.cache'), { recursive:true });
  fs.mkdirSync(path.join(home, 'secret-stuff'), { recursive:true });
  fs.writeFileSync(path.join(home, 'docs', 'tax', 'tax-report-2025.pdf'), 'pdf');
  fs.writeFileSync(path.join(home, 'docs', 'tax-notes.txt'), 'notes');
  fs.writeFileSync(path.join(home, 'docs', 'report-final.docx'), 'doc');
  fs.writeFileSync(path.join(home, 'photo.png'), 'img');
  fs.writeFileSync(path.join(home, 'node_modules', 'pkg', 'index.js'), 'x');
  fs.writeFileSync(path.join(home, '.git', 'config'), 'x');
  fs.writeFileSync(path.join(home, '.cache', 'blob'), 'x');
  fs.writeFileSync(path.join(home, 'secret-stuff', 'hidden.txt'), 'x');
  let symlinksMade = false;
  try{
    fs.symlinkSync(path.join(home, 'docs'), path.join(home, 'docs-link'));
    fs.symlinkSync(path.join(home, 'photo.png'), path.join(home, 'photo-link.png'));
    symlinksMade = true;
  }catch(_){ /* platform without symlink permission: skip those asserts */ }

  const index = await fileIndex.buildIndex(home, { exclude:['secret-stuff'] });
  const names = index.entries.map(e=>e.name).sort();
  assert.deepStrictEqual(names,
    ['photo.png', 'report-final.docx', 'tax-notes.txt', 'tax-report-2025.pdf'],
    'excluded dirs and symlinks are not indexed: ' + names.join());
  if(symlinksMade) assert.strictEqual(index.skippedSymlinks, 2);
  const pdf = index.entries.find(e=>e.ext === 'pdf');
  assert.strictEqual(pdf.name, 'tax-report-2025.pdf');
  assert.strictEqual(pdf.dir, path.join(home, 'docs', 'tax'));
  assert.strictEqual(pdf.size, 3);
  assert.ok(!Number.isNaN(Date.parse(pdf.mtime)));
  assert.strictEqual(index.truncated, false);

  const capped = await fileIndex.buildIndex(home, { maxFiles:2 });
  assert.strictEqual(capped.entries.length, 2);
  assert.strictEqual(capped.truncated, true);
  const shallow = await fileIndex.buildIndex(home, { maxDepth:1 });
  assert.deepStrictEqual(shallow.entries.map(e=>e.name), ['photo.png']);
  await assert.rejects(()=> fileIndex.buildIndex(path.join(root, 'nope')),
    /not a readable directory/);

  // search scoring: exact/ext/multi-token/fuzzy
  const hits = fileIndex.searchIndex(index.entries, 'tax report pdf');
  assert.strictEqual(hits[0].name, 'tax-report-2025.pdf');
  assert.ok(hits[0].score > 0);
  assert.strictEqual(fileIndex.searchIndex(index, 'report')[0].name,
    'report-final.docx', 'name-start beats name-contains');
  assert.strictEqual(fileIndex.searchIndex(index.entries, 'rprt')[0].name,
    'report-final.docx', 'subsequence fuzzy match');
  assert.deepStrictEqual(fileIndex.searchIndex(index.entries, ''), []);
  assert.deepStrictEqual(fileIndex.searchIndex(index.entries, 'zzzznope'), []);
  assert.strictEqual(fileIndex.searchIndex(index.entries, 'tax', 1).length, 1);

  // save / load / cache behaviour
  await fileIndex.saveIndex(dataRoot, index);
  const loaded = await fileIndex.loadIndex(dataRoot);
  assert.strictEqual(loaded.entries.length, index.entries.length);
  assert.strictEqual(loaded.root, home);
  assert.strictEqual(await fileIndex.loadIndex(path.join(root, 'missing')), null);
  fs.writeFileSync(fileIndex.indexPath(dataRoot), '{corrupt');
  assert.strictEqual(await fileIndex.loadIndex(dataRoot), null,
    'corrupt cache loads as null, not a crash');

  const first = await fileIndex.findFiles(
    { home, dataRoot, query:'tax report', exclude:['secret-stuff'] });
  assert.strictEqual(first.fromCache, false, 'corrupt cache forces rebuild');
  assert.strictEqual(first.results[0].name, 'tax-report-2025.pdf');
  fs.writeFileSync(path.join(home, 'docs', 'tax-report-2026.pdf'), 'new');
  const cached = await fileIndex.findFiles(
    { home, dataRoot, query:'tax-report-2026' });
  assert.strictEqual(cached.fromCache, true);
  assert.deepStrictEqual(cached.results, [], 'cache does not see the new file');
  const refreshed = await fileIndex.findFiles(
    { home, dataRoot, query:'tax-report-2026', refresh:true,
      exclude:['secret-stuff'] });
  assert.strictEqual(refreshed.fromCache, false);
  assert.strictEqual(refreshed.results[0].name, 'tax-report-2026.pdf');

  // --- pipeline: pure overlap schedule ---
  const sched = overlapSchedule([
    { planMs:100, execMs:100 }, { planMs:100, execMs:100 },
    { planMs:100, execMs:100 }]);
  assert.strictEqual(sched.serialMs, 600);
  assert.strictEqual(sched.pipelinedMs, 400);
  assert.strictEqual(sched.savedMs, 200);
  assert.strictEqual(sched.overlappedMs, 200);
  assert.deepStrictEqual(sched.schedule[1],
    { planStart:100, planEnd:200, execStart:200, execEnd:300 });
  const sched2 = overlapSchedule({ planMs:50, execMs:10, count:2 });
  assert.strictEqual(sched2.serialMs, 120);
  assert.strictEqual(sched2.pipelinedMs, 110, 'slow planner still bounds it');
  assert.deepStrictEqual(overlapSchedule([]).schedule, []);

  // --- pipeline: planning overlaps execution (timing) ---
  const executedSteps = [];
  let planCalls = 0;
  const pipe = new StreamingPipeline({
    lookahead:1,
    planNext:async ()=>{
      planCalls++;
      await delay(50);
      return planCalls === 1 ? ['step-2'] : [];
    },
    execute:async (step)=>{ await delay(50); executedSteps.push(step);
      return { ok:true, step }; }
  });
  const p0 = Date.now();
  const pipeRun = await pipe.run(['step-1']);
  const pipeMs = Date.now() - p0;
  assert.strictEqual(pipeRun.ok, true, JSON.stringify(pipeRun));
  assert.deepStrictEqual(executedSteps, ['step-1', 'step-2']);
  assert.strictEqual(pipeRun.stats.planned, 1);
  assert.strictEqual(pipeRun.stats.executed, 2);
  assert.ok(pipeRun.stats.overlappedMs >= 25,
    `planning overlapped execution (${pipeRun.stats.overlappedMs}ms)`);
  // Serial would be plan50+exec50+plan50+exec50 = 200ms; overlapped ~100.
  assert.ok(pipeMs < 170, `pipelined wall time ${pipeMs}ms`);

  // enqueue during run + events
  const pipeEvents = [];
  const pipe2 = new StreamingPipeline({
    planNext:async ()=> null,
    onEvent:(e)=> pipeEvents.push(e.type),
    execute:async (step)=>{ if(step === 'a') pipe2.enqueue('b');
      return { ok:true }; }
  });
  const pipe2Run = await pipe2.run(['a']);
  assert.strictEqual(pipe2Run.stats.executed, 2);
  assert.ok(pipeEvents.includes('step-done') && pipeEvents.includes('done'));

  // --- pipeline: interrupt stops new steps and planning ---
  const ranSteps = [];
  let plansAfterInterrupt = 0;
  const pipe3 = new StreamingPipeline({
    lookahead:1,
    planNext:async ()=>{ plansAfterInterrupt++; await delay(10);
      return ['later']; },
    execute:async (step)=>{ await delay(30); ranSteps.push(step);
      pipe3.interrupt(); return { ok:true }; }
  });
  const pipe3Run = await pipe3.run(['first', 'second']);
  assert.strictEqual(pipe3Run.ok, false);
  assert.strictEqual(pipe3Run.interrupted, true);
  assert.deepStrictEqual(ranSteps, ['first'], 'second never started');
  assert.strictEqual(pipe3Run.stats.executed, 1);
  const plansAtReturn = plansAfterInterrupt;
  await delay(40);
  assert.strictEqual(plansAfterInterrupt, plansAtReturn,
    'no planning after interrupt');

  // failed step stops; planner failure is reported, not hidden
  const pipe4 = new StreamingPipeline({
    planNext:async ()=> ['never'],
    execute:async ()=> ({ ok:false, message:'click missed' })
  });
  const pipe4Run = await pipe4.run(['only']);
  assert.strictEqual(pipe4Run.ok, false);
  assert.strictEqual(pipe4Run.error, 'click missed');
  assert.strictEqual(pipe4Run.stats.executed, 1);
  const pipe5 = new StreamingPipeline({
    planNext:async ()=>{ throw new Error('brain offline'); },
    execute:async ()=> ({ ok:true })
  });
  const pipe5Run = await pipe5.run([]);
  assert.strictEqual(pipe5Run.ok, false);
  assert.ok(/brain offline/.test(pipe5Run.error));

  fs.rmSync(root, { recursive:true, force:true });
  console.log('v0.7 swarm/browser/file-index/pipeline tests passed');
})().catch(e=>{ console.error(e); process.exit(1); });
