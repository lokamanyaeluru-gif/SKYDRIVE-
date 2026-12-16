'use strict';
// OpenCode CLI free-model provider tests with a fake `opencode` binary.
const assert = require('assert');
const fs = require('fs'); const os = require('os'); const path = require('path');
const opencode = require('../src/agent/opencode');
const providers = require('../src/agent/providers');
const tools = require('../src/agent/tools');

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'opensky-oc-test-'));
const binDir = path.join(root, 'bin'); fs.mkdirSync(binDir);
const logFile = path.join(root, 'calls.log');
// Fake opencode: models --verbose lists paid + free; run behaviour keyed
// by model name: limited-free hits daily limit, vision-free answers click,
// other free models answer a JSON step plan.
const fake = `#!/usr/bin/env node
const fs=require('fs');
fs.appendFileSync(${JSON.stringify(logFile)}, JSON.stringify({argv:process.argv.slice(2),cwd:process.cwd()})+'\\n');
const a=process.argv.slice(2);
if(a[0]==='models'){
  console.log([
    'opencode/big-paid','  cost: {"input": 3, "output": 15}',
    'opencode/limited-free','  cost: {"input": 0, "output": 0}',
    'opencode/good-free','  cost: {"input": 0, "output": 0}',
    'other/zero-model','  input: $0','  output: $0',
    'other/unknown-model'
  ].join('\\n'));
  process.exit(0);
}
if(a[0]==='run'){
  const model=a[a.indexOf('--model')+1]||'';
  const hasFile=a.includes('-f');
  if(hasFile){ const f=a[a.indexOf('-f')+1]; if(!fs.existsSync(f)){console.error('attachment missing');process.exit(2);} }
  if(model.includes('limited')){ console.error('Daily limit reached for free model'); process.exit(1); }
  if(hasFile){ console.log(JSON.stringify({type:'text',part:{text:'{"action":"click","x":500,"y":250,"reason":"btn"}'}})); process.exit(0); }
  console.log(JSON.stringify({type:'step_start',part:{}}));
  console.log(JSON.stringify({type:'text',part:{text:'[{"action":"chat","risk":"low","label":"Reply","text":"hi from free"}]'}}));
  process.exit(0);
}
process.exit(1);
`;
const bin = path.join(binDir, 'opencode');
fs.writeFileSync(bin, fake); fs.chmodSync(bin, 0o755);
const env = { PATH: binDir + path.delimiter + (process.env.PATH||''),
  OPENSKY_WORKSPACE: path.join(root,'workspace-data') };
fs.mkdirSync(env.OPENSKY_WORKSPACE, {recursive:true});
const calls = ()=> fs.existsSync(logFile)
  ? fs.readFileSync(logFile,'utf8').trim().split('\n').filter(Boolean).map(l=>JSON.parse(l)) : [];

(async()=>{
  // --- parsing / free selection / paid refusal ---
  const models = opencode.parseModels(
    'opencode/big-paid\n cost: {"input":3,"output":15}\n' +
    'opencode/good-free\n cost: {"input":0,"output":0}\n' +
    'other/zero-model\n input: $0\n output: $0\nother/unknown-model\n');
  assert.strictEqual(models.find(m=>m.id==='opencode/big-paid').paid, true);
  assert.strictEqual(models.find(m=>m.id==='opencode/good-free').free, true);
  assert.strictEqual(models.find(m=>m.id==='other/zero-model').free, true);
  assert.strictEqual(models.find(m=>m.id==='other/unknown-model').free, false);
  assert.deepStrictEqual(opencode.selectModels(models, {}),
    ['opencode/good-free','other/zero-model']);
  assert.throws(()=>opencode.selectModels(models, {OPENSKY_OPENCODE_MODEL:'opencode/big-paid'}),
    /refuses|FREE_ONLY/);
  assert.deepStrictEqual(
    opencode.selectModels(models, {OPENSKY_OPENCODE_MODEL:'opencode/big-paid', OPENSKY_OPENCODE_FREE_ONLY:'0'}),
    ['opencode/big-paid']);
  // JSON run output parsing + plain fallback + ANSI strip
  assert.strictEqual(opencode.parseRunOutput(
    '{"type":"text","part":{"text":"hel"}}\n{"type":"text","part":{"text":"lo"}}'), 'hello');
  assert.strictEqual(opencode.parseRunOutput('\x1b[32mplain answer\x1b[0m'), 'plain answer');

  // --- auto-prefer: binary present, no Gemini/OpenRouter key ---
  assert.deepStrictEqual(providers.configuredProviders(env), ['opencode']);
  assert.deepStrictEqual(
    providers.configuredProviders({...env, GEMINI_API_KEY:'x'}), ['gemini']);
  assert.deepStrictEqual(
    providers.configuredProviders({...env, OPENSKY_PROVIDER:'opencode', GEMINI_API_KEY:'x'}),
    ['opencode','gemini']);
  assert.deepStrictEqual(
    providers.configuredProviders({...env, OPENSKY_OPENCODE:'off'}), []);

  // --- plan: limited-free rotates to good-free, cwd is workspace jail ---
  opencode._discoveryCache.clear(); opencode._modelCooldownUntil.clear();
  let r = await providers.planWithProviders('say hi', {env});
  assert.strictEqual(r.brain, 'opencode');
  assert.strictEqual(r.steps[0].text, 'hi from free');
  const runCalls = calls().filter(c=>c.argv[0]==='run');
  assert.ok(runCalls.some(c=>c.argv.includes('opencode/limited-free')));
  assert.ok(runCalls.some(c=>c.argv.includes('opencode/good-free')));
  assert.ok(runCalls.every(c=>c.cwd===env.OPENSKY_WORKSPACE));
  assert.ok(!runCalls.some(c=>c.argv.includes('opencode/big-paid')));

  // --- vision: -f temp frame attached, deleted after, action validated ---
  const frame = {dataUrl:'data:image/png;base64,'+Buffer.from('fakepng').toString('base64'),
    width:10, height:10};
  const before = fs.readdirSync(os.tmpdir()).filter(f=>f.startsWith('opensky-frame-'));
  r = await providers.decideVisionAction(frame, 'click the button', [], {env});
  assert.strictEqual(r.brain, 'opencode');
  assert.strictEqual(r.action.action, 'click'); assert.strictEqual(r.action.x, 500);
  const visionCall = calls().filter(c=>c.argv.includes('-f')).pop();
  assert.ok(visionCall, 'vision run must attach -f frame');
  const attached = visionCall.argv[visionCall.argv.indexOf('-f')+1];
  assert.strictEqual(fs.existsSync(attached), false, 'temp frame must be deleted');
  assert.deepStrictEqual(
    fs.readdirSync(os.tmpdir()).filter(f=>f.startsWith('opensky-frame-')), before);

  // --- missing binary honesty + failover to mock chain (no providers) ---
  providers._planCache.clear(); // v0.5 plan cache would otherwise serve 'say hi'
  const noBinEnv = {PATH: root, OPENSKY_PROVIDER:'opencode'};
  r = await providers.planWithProviders('say hi', {env:noBinEnv, whichFn:()=>null});
  assert.strictEqual(r.steps, null);
  assert.ok(/not installed/.test(r.attempts[0].error));
  const st = await opencode.status(noBinEnv, {whichFn:()=>null});
  assert.strictEqual(st.ok, false); assert.ok(/Install OpenCode/.test(st.message));

  // --- status via tools: binary, free count, selected model ---
  opencode._discoveryCache.clear(); opencode._modelCooldownUntil.clear();
  r = await tools.execute({action:'status'}, {root, env});
  assert.ok(/opencode brain: found/.test(r.message), r.message);
  assert.ok(/3 free model/.test(r.message), r.message);
  assert.ok(/selected opencode\/limited-free/.test(r.message), r.message);
  assert.deepStrictEqual(r.brain, ['opencode']);

  fs.rmSync(root, {recursive:true, force:true});
  console.log('opencode tests passed');
})().catch(e=>{ console.error(e); process.exit(1); });
