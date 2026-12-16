'use strict';
// Direct app-API templates (v0.6): where an app has a real scripting/API
// surface, generate that instead of vision-clicking. Templates are
// returned for approval/execution through existing gated paths:
//  - Premiere / Illustrator: ExtendScript (.jsx) the user/app runs, or
//    an MCP/webhook runner if configured (OPENSKY_APP_API_MCP/WEBHOOK).
//  - Gmail / WhatsApp: MCP/webhook payload templates (send still needs
//    the send connector + approval; drafts are the default).
//  - Browser CDP: agent-browser command templates (snapshot/click/fill).
// Nothing executes here without ctx.approved + a configured runner;
// otherwise the template + verification step is the honest result.
const adapters = require('../adapters');

function jsString(s){ return JSON.stringify(String(s == null ? '' : s)); }
function premiereScript(p){
  p = p || {};
  return [
    '// opensky Premiere ExtendScript — review before running (File > Scripts > Run Script File)',
    'var proj = app.project || app.newProject();',
    p.file ? `var importFile = new File(${jsString(p.file)});` : '// import file: not specified',
    p.file ? 'if (!importFile.exists) { alert("opensky: import file not found: " + importFile.fsName); }' +
             ' else { proj.importFiles([importFile.fsName], true, proj.rootItem, false); }' : '',
    p.sequence ? `// sequence: ${String(p.sequence).replace(/[\r\n]/g,' ')}` : '',
    p.captions ? '// captions: use Text panel > Create captions from transcript, then verify caption text on timeline' : '',
    p.exportPath
      ? `var seq = proj.activeSequence; if (seq) { seq.exportAsMediaDirect(${jsString(p.exportPath)}, ${jsString(p.preset||'H.264')}, 1); }`
      : '// export: not requested (export stays an approval point)',
    '$.writeln("opensky premiere script done");'
  ].filter(Boolean).join('\n');
}
function illustratorScript(p){
  p = p || {};
  const drawing = String(p.drawing || 'clock').toLowerCase();
  const lines = [
    '// opensky Illustrator ExtendScript — review before running (File > Scripts > Other Script)',
    'var doc = app.documents.length ? app.activeDocument : app.documents.add();'
  ];
  if(/clock|circle/.test(drawing)){
    lines.push(
      'var cx = doc.width/2, cy = -doc.height/2;',
      'var face = doc.pathItems.ellipse(cy+150, cx-150, 300, 300);',
      'face.filled = false; face.stroked = true; face.strokeWidth = 4;',
      'for (var i=0;i<12;i++){ var a=i*Math.PI/6;',
      '  var tick = doc.pathItems.add();',
      '  tick.setEntirePath([[cx+Math.sin(a)*130, cy+Math.cos(a)*130],[cx+Math.sin(a)*145, cy+Math.cos(a)*145]]); }',
      'var hour = doc.pathItems.add(); hour.setEntirePath([[cx,cy],[cx+60,cy+40]]);',
      'var minute = doc.pathItems.add(); minute.setEntirePath([[cx,cy],[cx-20,cy+110]]);');
  } else {
    lines.push(`// drawing requested: ${drawing.replace(/[\r\n]/g,' ')}`,
      'var shape = doc.pathItems.rectangle(-100, 100, 200, 200);',
      'shape.filled = false; shape.stroked = true;');
  }
  if(p.layerMask) lines.push('// layer mask: select layer > Layer panel > Add Layer Mask (teaching overlay can point at it)');
  lines.push('$.writeln("opensky illustrator script done");');
  return lines.join('\n');
}
function gmailPayload(p){
  p = p || {};
  return {service:'gmail', operation:p.send ? 'send' : 'draft.create',
    to:p.to||null, subject:p.subject||'', body:p.body||'',
    format:p.format||null, requiresApproval:!!p.send,
    verify:p.send ? 'sent message id returned by connector' : 'draft id returned by connector'};
}
function whatsappPayload(p){
  p = p || {};
  return {service:'whatsapp', operation:p.send ? 'message.send' : 'message.draft',
    chat:p.chat||null, message:p.message||'', requiresApproval:!!p.send,
    verify:p.send ? 'sent bubble / message id' : 'draft visible in correct chat'};
}
// agent-browser CDP-style templates: snapshot first, act on refs.
function browserCdpCommands(p){
  p = p || {};
  const cmds = [];
  if(p.url) cmds.push(['open', String(p.url)]);
  cmds.push(['snapshot','-i']);
  if(p.clickRef) cmds.push(['click', String(p.clickRef)]);
  if(p.fillRef) cmds.push(['fill', String(p.fillRef), String(p.fillText||'')]);
  if(p.press) cmds.push(['press', String(p.press)]);
  cmds.push(['snapshot','-i']); // verification snapshot
  return cmds;
}
const TEMPLATES = {
  premiere:{title:'Premiere Pro (ExtendScript)', make:(p)=>({kind:'extendscript',
    filename:'opensky-premiere.jsx', script:premiereScript(p),
    verify:'Imported clip on timeline / export file exists; script writeln in ExtendScript console',
    approvalPoints:['export']})},
  illustrator:{title:'Illustrator (ExtendScript)', make:(p)=>({kind:'extendscript',
    filename:'opensky-illustrator.jsx', script:illustratorScript(p),
    verify:'Artwork visible in document; script writeln in ExtendScript console',
    approvalPoints:['save']})},
  gmail:{title:'Gmail (MCP/webhook payload)', make:(p)=>({kind:'payload',
    payload:gmailPayload(p), verify:gmailPayload(p).verify, approvalPoints:['send']})},
  whatsapp:{title:'WhatsApp (MCP/webhook payload)', make:(p)=>({kind:'payload',
    payload:whatsappPayload(p), verify:whatsappPayload(p).verify, approvalPoints:['send']})},
  browser_cdp:{title:'Browser CDP (agent-browser)', make:(p)=>({kind:'cli',
    commands:browserCdpCommands(p),
    verify:'Final snapshot shows target state', approvalPoints:['post/send']})}
};
function buildTemplate(app, params){
  const t = TEMPLATES[String(app||'').toLowerCase()];
  if(!t) return null;
  return {app:String(app).toLowerCase(), title:t.title, ...t.make(params||{})};
}
function routeAppApi(prompt){
  const p = String(prompt||''); const low = p.toLowerCase();
  if(/premiere/.test(low) && /script|api|jsx|extendscript/.test(low))
    return {app:'premiere', params:{
      file:(p.match(/([\w.\- ]+\.(?:mp4|mov|mkv|mp3|wav))/i)||[])[1],
      exportPath:/export/.test(low) ? (p.match(/export(?: to)?\s+([\w.\- /]+\.\w+)/i)||[])[1] : null,
      captions:/caption/.test(low)}};
  if(/illustrator/.test(low) && /script|api|jsx|extendscript/.test(low))
    return {app:'illustrator', params:{
      drawing:(p.match(/draw\s+(?:a\s+|the\s+)?([\w ]+?)(?:\s+in\s+|\s+with\s+|$)/i)||[])[1] || 'clock',
      layerMask:/layer mask/.test(low)}};
  if(/gmail/.test(low) && /\bapi\b/.test(low))
    return {app:'gmail', params:{send:/\bsend\b/.test(low)}};
  if(/whatsapp/.test(low) && /\bapi\b/.test(low))
    return {app:'whatsapp', params:{send:/\bsend\b/.test(low)}};
  if(/browser|cdp/.test(low) && /snapshot|cdp|agent-browser/.test(low))
    return {app:'browser_cdp', params:{url:(p.match(/https?:\/\/\S+/)||[])[0]}};
  return null;
}
// Execute only with approval + configured runner; else template result.
async function runAppApi(step, ctx){
  ctx = ctx || {}; const env = ctx.env || process.env;
  const tpl = buildTemplate(step.app, step.params || {});
  if(!tpl) return {ok:false, message:`Unknown app API: ${step.app}. Known: ${Object.keys(TEMPLATES).join(', ')}`};
  if(ctx.approved !== true)
    return {ok:false, verified:false, needsApproval:true, template:tpl,
      message:`${tpl.title} template ready — needs your approval before anything runs.\nVerify after: ${tpl.verify}`};
  // Browser CDP: run agent-browser commands if installed.
  if(tpl.kind === 'cli'){
    const run = ctx.browserRunner || (async (args)=>{
      const found = adapters.which(env.OPENSKY_BROWSER_CMD || 'agent-browser');
      if(!found) return {ok:false, configured:false,
        message:'agent-browser is not installed, so CDP commands were NOT run. Install vercel-labs/agent-browser.'};
      return adapters.runCli(found, args, 60000);
    });
    let last = null;
    for(const args of tpl.commands){
      last = await run(args);
      if(!last || !last.ok)
        return {ok:false, configured:!!(last&&last.configured), template:tpl,
          message:`Browser CDP stopped at [${args.join(' ')}]: ${(last&&last.message)||'failed'}`};
    }
    return {ok:true, proof:'agent-browser-snapshot', template:tpl,
      message:`Browser CDP done via agent-browser. Final snapshot: ${String(last.message||'').slice(0,500)}`};
  }
  // Script/payload: MCP or webhook runner if configured.
  const mcpSpec = env.OPENSKY_APP_API_MCP;
  if(mcpSpec && mcpSpec.includes(':')){
    const [server, tool] = mcpSpec.split(/:(.+)/).filter(Boolean);
    const call = ctx.mcpCallTool || ((s,t,a)=>adapters.mcp.callMcpTool(s,t,a));
    const r = await call(server, tool, {app:tpl.app, template:tpl});
    return r && r.ok
      ? {ok:true, proof:r.proof||`mcp:${server}.${tool}`, template:tpl,
         message:`${tpl.title} ran via MCP ${server}.${tool}. Verify: ${tpl.verify}`}
      : {ok:false, configured:!!(r&&r.configured), template:tpl,
         message:(r&&r.message)||'App API MCP runner failed. Nothing is claimed done.'};
  }
  if(env.OPENSKY_APP_API_WEBHOOK_URL){
    const connectors = require('./connectors');
    const r = await connectors.webhookCall(env.OPENSKY_APP_API_WEBHOOK_URL,
      {action:'app_api', app:tpl.app, template:tpl}, ctx);
    return {...r, template:tpl,
      message:r.ok ? `${tpl.title} accepted by webhook. Verify: ${tpl.verify}` : r.message};
  }
  // No runner: hand back the template honestly (script file content).
  return {ok:true, proof:'template-generated', template:tpl,
    message:`${tpl.title} template generated (no runner configured, so nothing ran in the app). `+
      (tpl.script ? `Save as ${tpl.filename} and run it in the app, or set OPENSKY_APP_API_MCP / OPENSKY_APP_API_WEBHOOK_URL. ` : '')+
      `Verify: ${tpl.verify}`};
}
module.exports = { TEMPLATES, buildTemplate, routeAppApi, runAppApi,
  premiereScript, illustratorScript, gmailPayload, whatsappPayload, browserCdpCommands };
