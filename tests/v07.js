'use strict';
const assert=require('assert'); const fs=require('fs'); const os=require('os'); const path=require('path');
const planner=require('../src/agent/planner'); const tools=require('../src/agent/tools');
const settings=require('../src/agent/settings'); const safety=require('../src/agent/safety');
(async()=>{
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'opensky-v07-'));
  fs.mkdirSync(path.join(root,'workspace-data'),{recursive:true});
  fs.mkdirSync(path.join(root,'memory'),{recursive:true});
  fs.writeFileSync(path.join(root,'memory','MEMORY.md'),'- likes dark mode and fast Gemini vision\n- weekly report on Friday\n');
  // planner routes
  assert.strictEqual(planner.mockPlan('browser snapshot')[0].action,'browser_snapshot');
  assert.strictEqual(planner.mockPlan('browser click @e3')[0].ref,'@e3');
  assert.strictEqual(planner.mockPlan('find in home report.pdf')[0].action,'find_home_file');
  assert.strictEqual(planner.mockPlan('search memory for dark mode')[0].action,'memory_search');
  assert.strictEqual(planner.mockPlan('check for updates')[0].action,'update_check');
  assert.strictEqual(planner.mockPlan('set profile to trusted')[0].patch.profile,'trusted');
  // permissions: send always ask, deny list, profile auto
  assert.strictEqual(settings.permissionFor({action:'send',app:'chrome'},
    {approvalMode:'never-send-delete-pay',allowApps:['chrome']}).decision,'ask');
  assert.strictEqual(settings.permissionFor({action:'open_app',app:'chrome'},
    {approvalMode:'profile',profile:'trusted',denyApps:['chrome']}).decision,'deny');
  assert.strictEqual(settings.permissionFor({action:'read_file'},
    {approvalMode:'profile',profile:'balanced'}).decision,'allow');
  assert.ok(safety.needsApproval({action:'browser_click'}));
  // tools integration (mocked browser/home)
  let r=await tools.execute({action:'settings_set',patch:{profile:'strict',wakeWord:false}},{root});
  assert.ok(r.ok && r.settings.profile==='strict');
  r=await tools.execute({action:'settings_get'},{root}); assert.ok(r.ok&&r.onboarding.length>=4);
  r=await tools.execute({action:'memory_search',query:'dark mode'},{root});
  assert.ok(r.ok&&/dark mode/.test(r.message));
  r=await tools.execute({action:'browser_snapshot'},{root,
    browserRunFn:async()=>({ok:true,configured:true,proof:'cli-exit-0',message:'- button "Submit" [ref=e1]'}),
    whichFn:()=>'agent-browser'});
  assert.ok(r.ok, JSON.stringify(r));
  const home=path.join(root,'home'); fs.mkdirSync(path.join(home,'docs'),{recursive:true});
  fs.writeFileSync(path.join(home,'docs','report.pdf'),'x');
  r=await tools.execute({action:'find_home_file',query:'report.pdf'},{root,home});
  assert.ok(r.ok&&/report\.pdf/.test(r.message),r.message);
  r=await tools.execute({action:'swarm_decompose',instruction:'research x in parallel and list files'},{root});
  assert.ok(r.ok&&r.tasks.length>=1&&r.graph);
  r=await tools.execute({action:'diagnostics_export'},{root,diagnosticsExtra:{apiKey:'should-not-appear'}});
  assert.ok(r.ok); assert.ok(!fs.readFileSync(r.diagnostics.path,'utf8').includes('should-not-appear'));
  r=await tools.execute({action:'wake_status'},{root}); assert.ok(/OFF/.test(r.message));
  r=await tools.execute({action:'update_check'},{root,env:{OPENSKY_UPDATES:'off'}});
  assert.ok(/turned off/.test(r.message));
  // package / UI wiring
  const pkg=JSON.parse(fs.readFileSync(path.join(__dirname,'..','package.json'),'utf8'));
  assert.strictEqual(pkg.version,'0.8.0');
  assert.ok(pkg.dependencies['electron-updater']);
  assert.strictEqual(pkg.build.publish[0].provider,'github');
  const main=fs.readFileSync(path.join(__dirname,'..','src/main.js'),'utf8');
  for(const s of ['settings_get','onboarding_complete','wake_transcript','StreamingPipeline','SessionStore','permissionFor'])
    assert.ok(main.includes(s),'main missing '+s);
  const html=fs.readFileSync(path.join(__dirname,'..','src/renderer/index.html'),'utf8');
  for(const s of ['settingsPanel','onboarding','swarmGraph','setWake']) assert.ok(html.includes(s));
  fs.rmSync(root,{recursive:true,force:true});
  console.log('v0.7 integration tests passed');
})().catch(e=>{console.error(e);process.exit(1);});
