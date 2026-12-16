'use strict';
const assert=require('assert'); const fs=require('fs'); const os=require('os'); const path=require('path');
const vision=require('../src/agent/vision'); const hands=require('../src/agent/hands');
const providers=require('../src/agent/providers'); const safety=require('../src/agent/safety');
const planner=require('../src/agent/planner'); const tools=require('../src/agent/tools');
const {runComputerUse}=require('../src/agent/computer-use');
const root=fs.mkdtempSync(path.join(os.tmpdir(),'opensky-cu-'));
const display={bounds:{x:100,y:50,width:1920,height:1200},workArea:{x:100,y:50,width:1920,height:1160},scaleFactor:1.25};
function frame(fill,w=64,h=64){ const bitmap=Buffer.alloc(w*h*4,fill);
  return {dataUrl:'data:image/png;base64,iVBORw0KGgo=',width:w,height:h,bitmap,display}; }
(async()=>{
  // coordinate mapping incl. origin + HiDPI
  assert.deepStrictEqual(vision.norm1000ToScreen(0,0,display),
    {x:100,y:50,physicalX:125,physicalY:63,scaleFactor:1.25});
  const c=vision.norm1000ToScreen(500,500,display);
  assert.strictEqual(c.x,1060); assert.strictEqual(c.y,650);
  assert.deepStrictEqual(vision.screenToNorm1000(1060,650,display),{x:500,y:500});
  assert.strictEqual(vision.norm1000ToScreen(9999,-5,display).x,2020); // clamped
  // diff: identical, changed, hash fallback
  let d=vision.diffFrames(frame(10),frame(10)); assert.strictEqual(d.screen_changed,false); assert.strictEqual(d.diff_ratio,0);
  const changed=frame(10); for(let i=0;i<changed.bitmap.length;i+=4) changed.bitmap[i]=200;
  d=vision.diffFrames(frame(10),changed); assert.strictEqual(d.screen_changed,true); assert.ok(d.diff_ratio>0.9);
  d=vision.diffFrames({dataUrl:'data:image/png;base64,AAA'},{dataUrl:'data:image/png;base64,BBB'});
  assert.strictEqual(d.method,'hash'); assert.strictEqual(d.screen_changed,true);
  const cache=new vision.ScreenCache(); cache.put(frame(1));
  assert.strictEqual(cache.put(changed).diff.screen_changed,true);
  // action parsing / normalization / rejection
  assert.strictEqual(vision.parseVisionAction('{"action":"click","x":1200,"y":40,"reason":"Export"}').x,1000);
  assert.strictEqual(vision.parseVisionAction('```json {"action":"type","text":"hi"} ```').action,'type_text');
  assert.strictEqual(vision.parseVisionAction('{"action":"rm_rf"}'),null);
  assert.strictEqual(vision.parseVisionAction('no json'),null);
  assert.strictEqual(vision.parseVisionAction('{"action":"done","reason":"visible"}').done,true);
  // backend command construction + quoting
  assert.deepStrictEqual(hands.xdotoolCommands({action:'click',x:500,y:500},display),
    [['mousemove','1060','650'],['click','1']]);
  assert.deepStrictEqual(hands.ydotoolCommands({action:'right_click',x:0,y:0},display),
    [['mousemove','--absolute','-x','100','-y','50'],['click','0xC1']]);
  assert.ok(hands.ydotoolCommands({action:'drag',x:0,y:0,x2:1000,y2:1000},display).length===4);
  assert.deepStrictEqual(hands.xdotoolCommands({action:'hotkey',keys:['ctrl','s']},display),
    [['key','--clearmodifiers','ctrl+s']]);
  assert.deepStrictEqual(hands.cliclickCommands({action:'double_click',x:500,y:500},display),[['dc:1060,650']]);
  assert.strictEqual(hands.cliclickCommands({action:'scroll',scrollY:300},display),null);
  assert.ok(hands.osascriptCommands({action:'type_text',text:'a"b\\c'})[0][1].includes('a\\"b\\\\c'));
  const ps=hands.powershellGesture({action:'type_text',text:'a+b (x)\nnext'},display);
  assert.strictEqual(ps.sendKeysText,'a{+}b {(}x{)}{ENTER}next');
  assert.strictEqual(hands.sendKeysKey({action:'hotkey',keys:['ctrl','shift','s']}),'^+s');
  assert.ok(hands.powershellScript().includes('OPENSKY_GESTURE_JSON'));
  assert.ok(!hands.powershellScript().includes('a+b')); // text never interpolated
  // honest missing backend (Linux, nothing installed, cua skipped by env absence)
  let r=await hands.performGesture({action:'click',x:10,y:10},
    {platform:'linux',env:{},whichFn:()=>null,display});
  assert.strictEqual(r.ok,false); assert.strictEqual(r.configured,false);
  assert.ok(/NOT done/.test(r.message)&&/ydotool/.test(r.message));
  // mocked ydotool runner receives argv, no shell
  const calls=[];
  r=await hands.performGesture({action:'type_text',text:'hi; rm -rf /'},
    {platform:'linux',env:{},whichFn:(c)=>c==='ydotool'?'/usr/bin/ydotool':null,display,
     runner:async(file,args)=>{calls.push([file,args]);return{ok:true,proof:'backend-exit-0',message:'ok'};}});
  assert.strictEqual(r.ok,true); assert.strictEqual(r.backend,'ydotool');
  assert.deepStrictEqual(calls[0][1],['type','--','hi; rm -rf /']);
  // cua MCP priority + strict failure
  r=await hands.performGesture({action:'click',x:1,y:2},
    {platform:'linux',env:{OPENSKY_CUA_MCP:'cua'},whichFn:()=>null,display,
     mcpCall:async(server,tool,args)=>({ok:true,proof:'mcp-result',message:server+'.'+tool})});
  assert.strictEqual(r.backend,'cua-driver MCP');
  r=await hands.performGesture({action:'click',x:1,y:2},
    {platform:'linux',env:{OPENSKY_CUA_MCP:'cua',OPENSKY_CUA_STRICT:'1'},whichFn:()=>null,display,
     mcpCall:async()=>({ok:false,message:'mcp down'})});
  assert.strictEqual(r.ok,false); assert.ok(/STRICT/.test(r.message));
  // Windows fallback construction via mocked runner
  let winCall=null;
  r=await hands.performGesture({action:'click',x:500,y:500},
    {platform:'win32',env:{},whichFn:(c)=>c==='powershell.exe'?'C:\\Windows\\powershell.exe':null,display,
     runner:async(file,args,opts)=>{winCall={file,args,opts};return{ok:true,proof:'backend-exit-0',message:'ok'};}});
  assert.strictEqual(r.backend,'PowerShell+user32');
  assert.strictEqual(JSON.parse(winCall.opts.extraEnv.OPENSKY_GESTURE_JSON).px,1060);
  // vision provider: gemini inline image, 429 -> openrouter image_url failover
  providers._cooldownUntil.clear();
  const seen=[];
  const fakeFetch=async(url,opts)=>{ seen.push([String(url),JSON.parse(opts.body)]);
    if(String(url).includes('generativelanguage')) return {status:429,json:async()=>({})};
    return {status:200,json:async()=>({choices:[{message:{content:'{"action":"click","x":10,"y":20,"reason":"btn"}'}}]})}; };
  let dec=await providers.decideVisionAction(frame(1),'click Export',[],
    {env:{GEMINI_API_KEY:'g',OPENROUTER_API_KEY:'o'},fetchFn:fakeFetch,now:5000});
  assert.strictEqual(dec.brain,'openrouter'); assert.strictEqual(dec.action.action,'click');
  assert.ok(seen[0][1].contents[0].parts[1].inlineData.data);
  assert.ok(seen[1][1].messages[0].content[1].image_url.url.startsWith('data:image/png'));
  assert.ok(providers._cooldownUntil.get('gemini')>5000);
  dec=await providers.decideVisionAction(frame(1),'x',[],{env:{}});
  assert.strictEqual(dec.action,null); assert.ok(/No vision brain configured/.test(dec.message));
  // loop: approval required, then click -> diff proof -> vision done
  safety.clearStop(); safety.setWorking(true);
  r=await runComputerUse({instruction:'click Export'},{root,observe:async()=>frame(1),settleMs:0});
  assert.strictEqual(r.needsApproval,true);
  let frames=[frame(1),changed,changed]; let fi=0; const gestures=[];
  const actions=[{action:'click',x:500,y:500,reason:'Export'},{action:'done',reason:'exported',done:true}];
  r=await runComputerUse({instruction:'click Export',max_steps:5},
    {root,approvedSessionSteps:5,settleMs:0,observe:async()=>frames[Math.min(fi++,frames.length-1)],
     decideVision:async()=>({action:actions.shift(),brain:'mock-test'}),
     performGesture:async(g)=>{gestures.push(g);return{ok:true,backend:'test',proof:'backend-exit-0'};}});
  assert.strictEqual(r.ok,true); assert.strictEqual(r.verified,true);
  assert.strictEqual(gestures.length,1); assert.strictEqual(r.history[0].screen_changed,true);
  assert.strictEqual(r.history[0].verified,true);
  // loop: backend ok but no post screenshot => NOT verified, stops
  let obs=0;
  r=await runComputerUse({instruction:'click x',max_steps:3},
    {root,approvedSessionSteps:3,settleMs:0,
     observe:async()=>{ if(++obs>1) throw new Error('capture died'); return frame(1); },
     decideVision:async()=>({action:{action:'click',x:1,y:1},brain:'t'}),
     performGesture:async()=>({ok:true,backend:'test'})});
  assert.strictEqual(r.ok,false); assert.strictEqual(r.verified,false); assert.ok(/NOT verified/.test(r.message));
  // loop: takeover aborts before gesture
  safety.requestStop('mouse moved');
  r=await runComputerUse({instruction:'click x'},
    {root,approvedSessionSteps:3,settleMs:0,observe:async()=>frame(1),
     decideVision:async()=>({action:{action:'click',x:1,y:1}}),
     performGesture:async()=>{throw new Error('must not run');}});
  assert.strictEqual(r.ok,false); assert.ok(/let go/.test(r.message));
  safety.clearStop(); safety.setWorking(false);
  // approval session bound
  const s=safety.createApprovalSession(2,'t');
  assert.strictEqual(safety.consumeApproval(s),true);
  assert.strictEqual(safety.consumeApproval(s),true);
  assert.strictEqual(safety.consumeApproval(s),false);
  // planner + tools integration (mocked observe)
  assert.strictEqual(planner.mockPlan('what is on my screen')[0].action,'observe_screen');
  assert.strictEqual(planner.mockPlan('teach me where Export is')[0].action,'teach_at');
  const cu=planner.mockPlan('click Export in the app max steps 7')[0];
  assert.strictEqual(cu.action,'computer_use'); assert.strictEqual(cu.max_steps,7);
  assert.strictEqual(safety.needsApproval({action:'observe_screen',risk:'low'}),true);
  assert.strictEqual(safety.needsApproval({action:'teach_at',risk:'low'}),true);
  r=await tools.execute({action:'observe_screen'},{root,observe:async()=>({...frame(3),hash:'abc123'})});
  assert.strictEqual(r.ok,true); assert.ok(/screenshot:abc123/.test(r.proof));
  r=await tools.execute({action:'observe_screen'},{root});
  assert.strictEqual(r.ok,false); assert.ok(/not wired/.test(r.message));
  let overlay=null;
  r=await tools.execute({action:'teach_at',instruction:'Export button'},
    {root,observe:async()=>frame(1),showTeachOverlay:(t,x,y)=>{overlay=[t,x,y];},
     decideVision:async()=>({action:{action:'teach',x:800,y:100,reason:'Export'},brain:'t'})});
  assert.strictEqual(r.ok,true); assert.deepStrictEqual(overlay.slice(1),[800,100]);
  console.log('vision+hands tests passed');
})().catch(e=>{console.error(e);process.exit(1);});
