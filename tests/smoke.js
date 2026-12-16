'use strict';
const assert=require('assert'); const fs=require('fs'); const os=require('os'); const path=require('path');
const planner=require('../src/agent/planner'); const tools=require('../src/agent/tools');
const safety=require('../src/agent/safety'); const providers=require('../src/agent/providers');
const {TaskQueue, Mutex, runSteps}=require('../src/agent/queue');
const {verifyResult, honestSummary}=require('../src/agent/verify');
const adapters=require('../src/adapters'); const voice=require('../src/voice/sidecar');
const {loadEnv}=require('../src/agent/config');
(async()=>{
  // mock planner: intents, chaining, parallel
  assert.strictEqual(planner.mockPlan('open https://example.com')[0].action,'open_url');
  assert.strictEqual(planner.mockPlan('list files')[0].action,'list_files');
  assert.strictEqual(planner.mockPlan('send a message to Karan')[0].action,'send');
  assert.strictEqual(planner.mockPlan('delete that file')[0].action,'delete');
  assert.strictEqual(planner.mockPlan('pay for this')[0].action,'pay');
  assert.strictEqual(planner.mockPlan('teach me layer masks')[0].action,'teach_at');
  assert.strictEqual(planner.mockPlan('status')[0].action,'status');
  assert.strictEqual(planner.mockPlan('youtube search gta 6')[0].action,'youtube_search');
  const chained=planner.mockPlan('list files and then read hello.txt');
  assert.deepStrictEqual(chained.map(s=>s.action),['list_files','read_file']);
  const par=planner.mockPlan('research gta 6 in the meantime remember test');
  assert.strictEqual(par[1].parallel,true);
  // approval gate + takeover
  for(const a of ['send','delete','pay','shell','write_file','computer_use','browser_act'])
    assert.strictEqual(safety.needsApproval({action:a,risk:'low'}),true,a);
  assert.strictEqual(safety.needsApproval({action:'chat',risk:'low'}),false);
  safety.setWorking(true); assert.strictEqual(safety.takeover('mouse'),true);
  assert.strictEqual(safety.isAborted(),true); assert.ok(/mouse/.test(safety.stopReason()));
  safety.clearStop(); safety.setWorking(false);
  assert.strictEqual(safety.takeover('mouse'),false); // idle: no takeover
  // anti-hallucination
  assert.strictEqual(verifyResult({action:'x'},{ok:true,proof:'p',message:'m'}).verified,true);
  const fake=verifyResult({action:'send'},{ok:true,message:'I have successfully sent it'});
  assert.strictEqual(fake.ok,false); assert.strictEqual(fake.verified,false);
  assert.ok(/Not done/.test(honestSummary([{step:{action:'send'},ok:false,verified:false,message:'no connector'}])));
  // FIFO queue order
  const q=new TaskQueue(); const order=[];
  await Promise.all([1,2,3].map(n=>q.enqueue('t'+n,async()=>{await new Promise(r=>setTimeout(r,10-n));order.push(n);})));
  assert.deepStrictEqual(order,[1,2,3]);
  // swarm: parallel steps overlap, cursor steps serialise
  let active=0,maxActive=0;
  const exec=async(step)=>{active++;maxActive=Math.max(maxActive,active);
    await new Promise(r=>setTimeout(r,15));active--;return{step,ok:true,verified:true,message:'ok'};};
  await runSteps([{action:'research',parallel:true},{action:'research',parallel:true}],exec,()=>false);
  assert.strictEqual(maxActive,2);
  active=0;maxActive=0;
  await runSteps([{action:'computer_use',parallel:true},{action:'browser_act',parallel:true}],exec,()=>false);
  assert.strictEqual(maxActive,1); // cursor mutex
  const stopped=await runSteps([{action:'chat'}],exec,()=>true);
  assert.strictEqual(stopped[0].ok,false);
  // provider failover: gemini 429 -> openrouter ok; cooldown recorded
  providers._cooldownUntil.clear();
  const env={GEMINI_API_KEY:'test',OPENROUTER_API_KEY:'test',OPENSKY_PROVIDERS:'gemini,openrouter'};
  const fakeFetch=async(url)=>{
    if(String(url).includes('generativelanguage')) return {status:429,json:async()=>({})};
    return {status:200,json:async()=>({choices:[{message:{content:'[{"action":"chat","risk":"low","label":"Reply","text":"hi"}]'}}]})};
  };
  const pr=await providers.planWithProviders('hi',{env,fetchFn:fakeFetch,now:1000});
  assert.strictEqual(pr.brain,'openrouter'); assert.strictEqual(pr.steps[0].action,'chat');
  assert.ok(providers._cooldownUntil.get('gemini')>1000);
  assert.deepStrictEqual(providers.configuredProviders({GEMINI_API_KEY:'x'}),['gemini']);
  // tools in a temp root: files, write/search jail, shell, memory
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'opensky-'));
  fs.mkdirSync(path.join(root,'workspace-data')); fs.writeFileSync(path.join(root,'workspace-data','hello.txt'),'hello opensky');
  let r=await tools.execute({action:'list_files',path:'.'},{root}); assert.ok(r.message.includes('hello.txt')); assert.ok(r.proof);
  r=await tools.execute({action:'read_file',path:'hello.txt'},{root}); assert.strictEqual(r.message,'hello opensky');
  await assert.rejects(()=>tools.execute({action:'read_file',path:'../secret.txt'},{root}),/escapes/);
  r=await tools.execute({action:'write_file',path:'notes/a.txt',content:'hi'},{root}); assert.ok(r.ok);
  assert.strictEqual(fs.readFileSync(path.join(root,'workspace-data','notes','a.txt'),'utf8'),'hi');
  await assert.rejects(()=>tools.execute({action:'write_file',path:'../evil.txt',content:'x'},{root}),/escapes/);
  r=await tools.execute({action:'search_files',query:'hello'},{root}); assert.ok(r.message.includes('hello.txt'));
  r=await tools.execute({action:'shell',command:'echo hi'},{root}); assert.ok(r.message.includes('hi'));
  r=await tools.execute({action:'shell',command:'rm -rf /'},{root}); assert.strictEqual(r.ok,false);
  r=await tools.execute({action:'remember',text:'test memory'},{root}); assert.ok(r.ok);
  r=await tools.execute({action:'recall'},{root}); assert.ok(r.message.includes('test memory'));
  r=await tools.execute({action:'status'},{root}); assert.ok(/cua-driver/.test(r.message));
  // adapters: honest when binaries absent (they are absent on the build VM;
  // if present on a dev machine, configured may be true — either is honest)
  r=await tools.execute({action:'computer_use',instruction:'click Export'},{root});
  assert.strictEqual(r.ok,false); assert.ok(/NOT done|not installed|not wired|template/i.test(r.message)||r.configured===true);
  r=await adapters.reach.youtubeSearch('gta 6'); assert.ok(r.ok===false||r.proof);
  r=await adapters.mcp.callMcpTool('nope','tool',{}); assert.strictEqual(r.configured,false);
  assert.deepStrictEqual(adapters.templateArgs('OPENSKY_NOPE_ARGS',['act','{instruction}'],{instruction:'click x'}),['act','click x']);
  r=await tools.execute({action:'send',text:'hi'},{root}); assert.strictEqual(r.ok,false);
  // voice sidecar: honest + silent
  const det=voice.detect({}); assert.ok(/Local STT/.test(det.message));
  r=await voice.synthesize('hi',null,{OPENSKY_SILENT:'1'}); assert.ok(r.ok&&/Silent/.test(r.message));
  r=await voice.transcribe('/nonexistent.wav',{}); assert.strictEqual(r.ok,false);
  // .env loader: shell wins, quotes stripped
  fs.writeFileSync(path.join(root,'.env'),'OPENSKY_TEST_A=1\nOPENSKY_TEST_B="two"\n');
  delete process.env.OPENSKY_TEST_A; process.env.OPENSKY_TEST_B='shell';
  loadEnv(root);
  assert.strictEqual(process.env.OPENSKY_TEST_A,'1');
  assert.strictEqual(process.env.OPENSKY_TEST_B,'shell');
  delete process.env.OPENSKY_TEST_A; delete process.env.OPENSKY_TEST_B;
  // Live-only default: no brain -> setup error, never mock. Mock is
  // dev/test only behind explicit OPENSKY_ALLOW_MOCK=1.
  const noBrain=await planner.plan('open https://example.com',
    {env:{OPENSKY_OPENCODE:'off'}});
  assert.strictEqual(noBrain.brain,null);
  assert.strictEqual(noBrain.steps[0].action,'setup_error');
  const planned=await planner.plan('open https://example.com',
    {env:{OPENSKY_OPENCODE:'off',OPENSKY_ALLOW_MOCK:'1'}});
  assert.ok(['mock'].includes(planned.brain)||planned.brain.startsWith('mock'));
  console.log('smoke tests passed');
})().catch(e=>{console.error(e);process.exit(1);});
