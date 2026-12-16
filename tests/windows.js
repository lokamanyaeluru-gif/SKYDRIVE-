'use strict';
// Windows-parity unit tests that run on Linux: platform is injected /
// path.win32 is used directly, so no Windows machine is needed here.
// Real-Windows GUI behaviour still needs a manual check on Windows.
const assert = require('assert'); const fs = require('fs'); const os = require('os');
const path = require('path'); const w = path.win32;
const tools = require('../src/agent/tools');
const adapters = require('../src/adapters');
const planner = require('../src/agent/planner');
(async()=>{
  // --- file jail under win32 rules ---
  assert.strictEqual(tools.safeJoin('C:\\Users\\me\\opensky\\workspace-data','notes\\a.txt',w),
    'C:\\Users\\me\\opensky\\workspace-data\\notes\\a.txt');
  assert.strictEqual(tools.safeJoin('C:\\ws','notes/a.txt',w),'C:\\ws\\notes\\a.txt');
  // case-insensitive base is the same folder on Windows
  assert.strictEqual(tools.safeJoin('C:\\WS','a.txt',w),'C:\\WS\\a.txt');
  for(const evil of ['..\\secret.txt','../secret.txt','notes\\..\\..\\secret.txt',
                     'C:\\Windows\\win.ini','\\\\server\\share\\x.txt','..\\ws-evil\\x.txt'])
    assert.throws(()=>tools.safeJoin('C:\\ws',evil,w),/escapes/,evil);
  // backslash paths also work through execute() on Linux
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'opensky-win-'));
  fs.mkdirSync(path.join(root,'workspace-data','notes'),{recursive:true});
  fs.writeFileSync(path.join(root,'workspace-data','notes','a.txt'),'win path');
  let r=await tools.execute({action:'read_file',path:'notes\\a.txt'},{root});
  assert.strictEqual(r.message,'win path');
  await assert.rejects(()=>tools.execute({action:'read_file',path:'..\\secret.txt'},{root}),/escapes/);

  // --- win32 app map / aliases / candidates / settings URI ---
  const env={ProgramFiles:'C:\\Program Files','ProgramFiles(x86)':'C:\\Program Files (x86)',
             LOCALAPPDATA:'C:\\Users\\me\\AppData\\Local'};
  const fakeWhich=(c)=>'C:\\Windows\\System32\\'+c;
  for(const [ask,cmd] of [['notepad','notepad.exe'],['calc','calc.exe'],['calculator','calc.exe'],
      ['explorer','explorer.exe'],['file explorer','explorer.exe'],['chrome','chrome.exe'],
      ['google chrome','chrome.exe'],['edge','msedge.exe'],['microsoft edge','msedge.exe'],
      ['VS Code','code.cmd'],['visual studio code','code.cmd'],['powershell','powershell.exe'],
      ['windows terminal','wt.exe'],['paint','mspaint.exe'],['task manager','taskmgr.exe']]){
    const app=tools.resolveApp(ask,'win32',env,fakeWhich);
    assert.strictEqual(app.command,cmd,ask); assert.ok(app.found,ask);
  }
  assert.strictEqual(tools.resolveApp('settings','win32',env,fakeWhich).uri,'ms-settings:');
  assert.strictEqual(tools.resolveApp('chrome','win32',env,()=>null).configured,false);
  // open_app through execute() with injected platform/launcher (no real launch)
  const launched=[];
  r=await tools.execute({action:'open_app',app:'google chrome'},
    {root,platform:'win32',env,whichFn:fakeWhich,launchApp:async(f,a)=>launched.push([f,a])});
  assert.ok(r.ok&&r.proof); assert.ok(/chrome\.exe$/.test(launched[0][0]));
  let opened=null;
  r=await tools.execute({action:'open_app',app:'settings'},
    {root,platform:'win32',env,openExternal:async(u)=>{opened=u;}});
  assert.ok(r.ok); assert.strictEqual(opened,'ms-settings:');
  assert.strictEqual(planner.mockPlan('open google chrome')[0].action,'open_app');
  assert.strictEqual(planner.mockPlan('open powershell')[0].app,'powershell');

  // --- shell built-ins: cmd.exe built-ins have no .exe, must not execFile ---
  const ctx={root,env:{USERNAME:'lokamanya'}};
  assert.strictEqual(tools.runShell('echo hi there',ctx).message,'hi there');
  assert.strictEqual(tools.runShell('echo "hi there"',ctx).message,'hi there');
  assert.ok(tools.runShell('dir',ctx).message.includes('notes'));
  assert.ok(tools.runShell('ls notes',ctx).message.includes('a.txt'));
  assert.ok(tools.runShell('pwd',ctx).message.endsWith('workspace-data'));
  assert.strictEqual(tools.runShell('whoami',ctx).message,'lokamanya');
  assert.ok(tools.runShell('hostname',ctx).message.length>0);
  assert.ok(tools.runShell('date /t',ctx).ok); assert.ok(tools.runShell('time /t',ctx).ok);
  assert.strictEqual(tools.runShell('node --version',ctx).message,process.version);
  assert.strictEqual(tools.runShell('node',ctx).ok,false);
  for(const bad of ['del notes\\a.txt','format c:','cmd /c dir','powershell -enc x','rm -rf /'])
    assert.strictEqual(tools.runShell(bad,ctx).ok,false,bad);
  assert.throws(()=>tools.runShell('dir ..',ctx),/escapes/);

  // --- which(): PATHEXT, quoted PATH, System32, explicit extension ---
  const bin=fs.mkdtempSync(path.join(os.tmpdir(),'opensky-bin-'));
  fs.writeFileSync(path.join(bin,'code.cmd'),'@echo off'); fs.writeFileSync(path.join(bin,'tool.exe'),'');
  const wenv={PATH:'"'+bin+'"',PATHEXT:'.EXE;.CMD',SystemRoot:'C:\\Windows'};
  // NOTE: on Linux the joined candidate uses win32 separators, so this
  // asserts the search logic shape, not a real fs hit:
  assert.strictEqual(adapters.which('missing-thing',{platform:'win32',env:wenv}),null);
  assert.ok(adapters.which('node',{platform:process.platform,env:process.env}));

  // --- .cmd/.bat must go through cmd.exe, quoted, expansion refused ---
  assert.strictEqual(adapters.isBatchFile('C:\\x\\code.cmd','win32'),true);
  assert.strictEqual(adapters.isBatchFile('C:\\x\\code.cmd','linux'),false);
  const spec=adapters.spawnSpec('C:\\Program Files\\code.cmd',['a b','x'],
    {platform:'win32',env:{ComSpec:'C:\\Windows\\System32\\cmd.exe'}});
  assert.strictEqual(spec.file,'C:\\Windows\\System32\\cmd.exe');
  assert.deepStrictEqual(spec.args.slice(0,3),['/d','/s','/c']);
  assert.ok(spec.args[3].includes('"C:\\Program Files\\code.cmd" "a b" "x"'));
  assert.strictEqual(spec.options.windowsVerbatimArguments,true);
  assert.throws(()=>adapters.windowsQuoteArg('%PATH%'),/expand/);
  const exeSpec=adapters.spawnSpec('C:\\Windows\\System32\\notepad.exe',[],
    {platform:'win32',env:{}});
  assert.strictEqual(exeSpec.file,'C:\\Windows\\System32\\notepad.exe');

  // --- packaging config + PowerShell script hygiene ---
  const pkg=JSON.parse(fs.readFileSync(path.join(__dirname,'..','package.json'),'utf8'));
  assert.strictEqual(pkg.scripts['dist:win'],'electron-builder --win nsis');
  assert.strictEqual(pkg.scripts['dist:linux'],'electron-builder --linux AppImage');
  assert.ok(pkg.build.win.target.includes('nsis')); assert.ok(pkg.devDependencies['electron-builder']);
  // build/icon.png is generated locally (binary, not in git snapshot)
  const ps1=fs.readFileSync(path.join(__dirname,'..','scripts','check-voice.ps1'),'utf8');
  assert.ok(/^[\x00-\x7F]*$/.test(ps1),'ps1 must be ASCII for Windows PowerShell 5.1');
  assert.ok(/ExecutionPolicy Bypass/.test(ps1));
  console.log('windows parity tests passed');
})().catch(e=>{console.error(e);process.exit(1);});
