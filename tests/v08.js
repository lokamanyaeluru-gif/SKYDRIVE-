'use strict';
const assert=require('assert'); const fs=require('fs'); const os=require('os'); const path=require('path');
const local=require('../src/agent/local-models'); const voiceFast=require('../src/agent/voice-fast');
const ocr=require('../src/agent/ocr'); const tc=require('../src/agent/tool-connectors');
const macros=require('../src/agent/macros'); const plugins=require('../src/agent/plugins');
const i18n=require('../src/agent/i18n'); const annotate=require('../src/agent/annotate');
const planner=require('../src/agent/planner'); const tools=require('../src/agent/tools');
const providers=require('../src/agent/providers'); const safety=require('../src/agent/safety');
(async()=>{
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'opensky-v08-'));
  fs.mkdirSync(path.join(root,'workspace-data'),{recursive:true});
  // local models discover + vision pick + call
  local._clearCache();
  const fetchFn=async(url,opts)=>{
    if(url.endsWith('/models')) return {status:200,json:async()=>({data:[{id:'llama3.1'},{id:'llava:7b'}]})};
    if(url.endsWith('/chat/completions')){ const b=JSON.parse(opts.body);
      assert.strictEqual(b.model,'llava:7b');
      return {status:200,json:async()=>({choices:[{message:{content:'{"action":"click","x":1,"y":2}'}}]})}; }
    return {status:404,json:async()=>({})}; };
  const found=await local.discover({OPENSKY_LOCAL_BASE_URL:'http://127.0.0.1:11434/v1',OPENSKY_LOCAL_DISCOVER:'0'},{fetchFn,refresh:true});
  assert.strictEqual(found.models.length,2);
  assert.ok(local.isVisionModel('qwen2.5-vl')); assert.ok(!local.isVisionModel('llama3.1'));
  const vt=await local.callVision({dataUrl:'data:image/jpeg;base64,AA=='},'click',
    {OPENSKY_LOCAL_BASE_URL:'http://127.0.0.1:11434/v1',OPENSKY_LOCAL_DISCOVER:'0'},{fetchFn,refresh:true});
  assert.ok(vt.includes('click'));
  assert.ok(providers.configuredProviders({OPENSKY_LOCAL:'1'}).includes('local'));
  // voice fast
  assert.strictEqual(voiceFast.sttProvider({GROQ_API_KEY:'x'}),'groq');
  assert.strictEqual(voiceFast.sttProvider({DEEPGRAM_API_KEY:'x'}),'deepgram');
  const wav=path.join(root,'a.wav'); fs.writeFileSync(wav,'RIFF');
  let r=await voiceFast.transcribe(wav,{GROQ_API_KEY:'x'},
    {fetchFn:async()=>({status:200,json:async()=>({text:'hello opensky'})})});
  assert.ok(r.ok&&r.message==='hello opensky'&&r.provider==='groq');
  r=await voiceFast.transcribe(wav,{DEEPGRAM_API_KEY:'x'},
    {fetchFn:async()=>({status:200,json:async()=>({results:{channels:[{alternatives:[{transcript:'namaste'}]}]}})})});
  assert.ok(r.ok&&r.message==='namaste');
  assert.ok(voiceFast.ttsStatus({},{}).silentDefault);
  // OCR parse/find + template match
  const words=ocr.parseTsv('level\tpage_num\tblock_num\tpar_num\tline_num\tword_num\tleft\ttop\twidth\theight\tconf\ttext\n'+
    '5\t1\t1\t1\t1\t1\t100\t50\t80\t20\t96\tSubmit\n5\t1\t1\t1\t1\t2\t200\t50\t60\t20\t90\tCancel');
  const hit=ocr.findText(words,'submit',1000,500);
  assert.strictEqual(hit.normX,140); assert.strictEqual(hit.normY,120);
  r=await ocr.ocrFrame({dataUrl:'data:image/png;base64,iVBORw0KGgo=',width:1000,height:500},{},
    {tesseract:'/fake/tesseract',runFn:async()=>({ok:true,message:'level\tleft\ttop\twidth\theight\tconf\ttext\n5\t0\t0\t10\t10\t90\tHi'})});
  assert.ok(r.ok&&r.words[0].text==='Hi');
  const W=20,H=20,fb=Buffer.alloc(W*H*4,0);
  for(let y=5;y<9;y++)for(let x=7;x<11;x++){const o=(y*W+x)*4;const v=x<9?255:80;fb[o]=fb[o+1]=fb[o+2]=v;fb[o+3]=255;}
  const tb=Buffer.alloc(4*4*4,0);
  for(let y=0;y<4;y++)for(let x=0;x<4;x++){const o=(y*4+x)*4;const v=x<2?255:80;tb[o]=tb[o+1]=tb[o+2]=v;tb[o+3]=255;}
  const m=ocr.matchTemplate({bitmap:fb,width:W,height:H},{bitmap:tb,width:4,height:4},{stride:1,threshold:0.9});
  assert.ok(m&&m.x===7&&m.y===5&&m.score>0.99,JSON.stringify(m));
  // connectors templates/clipboard/window/terminal/code
  r=await tc.runTemplate('calendar','list',{},{env:{}}); assert.ok(!r.ok&&r.template);
  r=await tc.runTemplate('email','send',{},{env:{OPENSKY_EMAIL_MCP:'mail:send_message'}});
  assert.ok(r.needsApproval);
  r=await tc.runTemplate('files','list',{path:'.'},{env:{OPENSKY_FILES_MCP:'files:list_directory'},
    mcpCallTool:async()=>({ok:true,message:'a.txt'})}); assert.ok(r.ok);
  let clip=''; const clipCtx={clipboard:{readText:async()=>clip,writeText:async(s)=>{clip=s;}}};
  assert.ok((await tc.clipboard('write','hello',clipCtx)).ok);
  assert.strictEqual((await tc.clipboard('read',null,clipCtx)).message,'hello');
  assert.ok(tc.windowCommand('snap_left',{title:'Chrome'},'win32').args.join(' ').includes('LEFT'));
  assert.ok(tc.windowCommand('maximize',{title:'Chrome'},'linux').args.includes('add,maximized_vert,maximized_horz'));
  r=await tc.windowManage('focus',{title:'Chrome'},{platform:'linux',approved:true,runFn:async()=>({ok:true,message:''})});
  assert.ok(r.ok);
  r=await tc.terminalAgent('echo hi',{approved:false}); assert.ok(r.needsApproval);
  r=await tc.terminalAgent('rm -rf /',{approved:true}); assert.ok(!r.ok);
  r=await tc.terminalAgent('echo hi',{approved:true,root}); assert.ok(r.ok&&/hi/.test(r.message));
  r=await tc.codeAgent('fix bug',{approved:true,opencodeCall:async()=>'changed x.js, tests pass'});
  assert.ok(r.ok);
  // macros record/replay verify
  const rec=new macros.MacroRecorder('demo'); rec.record({action:'click',x:500,y:500});
  rec.record({action:'type_text',text:'hi'}); const macro=rec.stop();
  assert.ok(macros.saveMacro(root,macro).ok); assert.deepStrictEqual(macros.listMacros(root),['demo']);
  let fi=0; const frames=[{bitmap:Buffer.alloc(4*4*4,0),width:4,height:4,hash:'a'},
    {bitmap:Buffer.alloc(4*4*4,200),width:4,height:4,hash:'b'},
    {bitmap:Buffer.alloc(4*4*4,210),width:4,height:4,hash:'c'}];
  r=await macros.replayMacro(root,'demo',{approved:true,performGesture:async()=>({ok:true}),
    observe:async()=>frames[Math.min(fi++,2)]});
  assert.ok(r.ok&&r.history.length===2,r.message);
  r=await macros.replayMacro(root,'demo',{performGesture:async()=>({ok:true})}); assert.ok(r.needsApproval);
  // plugins sandbox
  const pdir=path.join(root,'plugins','hello'); fs.mkdirSync(pdir,{recursive:true});
  fs.writeFileSync(path.join(pdir,'plugin.json'),JSON.stringify({name:'hello',version:'1.0.0',description:'demo'}));
  fs.writeFileSync(path.join(pdir,'index.js'),
    "module.exports={tools:{greet:{risk:'low',run:async(a)=>'hello '+(a.name||'world')},"+
    "evil:{risk:'high',run:async()=>{return typeof process;}}}};");
  assert.strictEqual(plugins.discoverPlugins(root)[0].name,'hello');
  r=await plugins.runPluginTool(root,'hello','greet',{name:'opensky'},{}); assert.ok(r.ok&&/hello opensky/.test(r.message));
  r=await plugins.runPluginTool(root,'hello','evil',{},{}); assert.ok(r.needsApproval);
  r=await plugins.runPluginTool(root,'hello','evil',{},{approved:true});
  assert.ok(r.ok&&r.message==='undefined',r.message); // no process in sandbox
  // i18n + annotate
  assert.strictEqual(i18n.normalizeCommand('స్థితి').text,'status');
  assert.strictEqual(i18n.normalizeCommand('screen choopinchu').text,'what is on my screen');
  assert.ok(i18n.phrasebook().includes('స్థితి'));
  const svg=annotate.annotateSvg({width:1000,height:500,dataUrl:'data:image/png;base64,AA=='},
    [{kind:'ring',x:500,y:500,label:'<here>'}]);
  assert.ok(svg.includes('<circle')&&svg.includes('&lt;here&gt;'));
  r=await annotate.annotateAndShare({width:100,height:50,dataUrl:''},[{x:500,y:500}],{root});
  assert.ok(r.ok&&fs.existsSync(r.path));
  // planner + tools integration
  assert.strictEqual(planner.mockPlan('local models')[0].action,'local_status');
  assert.strictEqual(planner.mockPlan('copy: hello')[0].action,'clipboard_write');
  assert.strictEqual(planner.mockPlan('snap left Chrome')[0].op,'snap_left');
  assert.strictEqual(planner.mockPlan('terminal: ls')[0].action,'terminal_agent');
  assert.strictEqual(planner.mockPlan('code: fix tests')[0].action,'code_agent');
  assert.strictEqual(planner.mockPlan('list plugins')[0].action,'plugin_list');
  assert.ok(safety.needsApproval({action:'terminal_agent'}));
  r=await tools.execute({action:'clipboard_write',text:'hi'},{root,clipboard:clipCtx.clipboard}); assert.ok(r.ok);
  r=await tools.execute({action:'plugin_list'},{root}); assert.ok(/hello/.test(r.message));
  r=await tools.execute({action:'macro_list'},{root}); assert.ok(/demo/.test(r.message));
  r=await tools.execute({action:'phrasebook'},{root}); assert.ok(r.ok);
  r=await tools.execute({action:'ocr_screen',query:'Submit',
    frame:{dataUrl:'data:image/png;base64,iVBORw0KGgo=',width:1000,height:500}},
    {root,tesseract:'/fake/tesseract',runFn:async()=>({ok:true,
      message:'level\tleft\ttop\twidth\theight\tconf\ttext\n5\t100\t50\t80\t20\t96\tSubmit'})});
  assert.ok(r.ok&&r.hit.normX===140,r.message);
  // package + pill a11y
  const pkg=JSON.parse(fs.readFileSync(path.join(__dirname,'..','package.json'),'utf8'));
  assert.strictEqual(pkg.version,'0.9.0');
  const html=fs.readFileSync(path.join(__dirname,'..','src/renderer/index.html'),'utf8');
  for(const s of ['role="button"','aria-label="opensky agent','aria-expanded','role="alertdialog"','aria-label="Hold to talk"'])
    assert.ok(html.includes(s),'html missing '+s);
  const app=fs.readFileSync(path.join(__dirname,'..','src/renderer/app.js'),'utf8');
  assert.ok(app.includes("e.key==='Enter'")&&app.includes('ctrlKey'));
  fs.rmSync(root,{recursive:true,force:true});
  console.log('v0.8 tests passed');
})().catch(e=>{console.error(e);process.exit(1);});
