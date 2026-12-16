'use strict';
// Planner (live-only, v1.0): real providers first (OpenCode CLI free
// models / Gemini / OpenRouter / OpenAI-compatible, 429/503 failover in
// providers.js). Exact local commands (status, selftest, firstrun check,
// history search, settings...) route deterministically to real tools —
// that is live data, not a mock brain. The general mock planner below is
// dev/test only: it runs ONLY with OPENSKY_ALLOW_MOCK=1 (and no explicit
// OPENSKY_LIVE_ONLY=1). Otherwise, with no brain configured or all
// providers failing, plan() returns an honest setup error — never a
// mock reply or fake success.
const safety = require('./safety');
const providers = require('./providers');
const skills = require('./skills');
const appApis = require('./app-apis');
const i18n = require('./i18n');
const liveOnly = require('./live-only');
const ultra = require('./ultra');

function mockOne(p){
  const low = p.toLowerCase(); let m;
  if(/^(next|next step)$/i.test(p)) return {action:'teach_next', risk:'low', label:'Teaching: next step'};
  if(/^(back|previous|previous step)$/i.test(p)) return {action:'teach_back', risk:'low', label:'Teaching: previous step'};
  if(m = p.match(/teach me\s+(?:where\s+)?(.+)/i))
    return {action:'teach_at', instruction:m[1], text:m[1], risk:'medium', label:`Teach: ${m[1]}`};
  if(/^(undo|undo that|undo last( action)?)$/i.test(p.trim()))
    return {action:'undo_last', risk:'medium', label:'Undo last action'};
  if(/^(list displays|displays|monitors|list monitors)$/i.test(low.trim()))
    return {action:'list_displays', risk:'low', label:'List displays'};
  if(/^(selftest|self test|health check|healthcheck|diagnose|run diagnostics)$/i.test(low.trim()))
    return {action:'selftest', risk:'low', label:'Self-test all subsystems'};
  if(/watch mode|watch status/.test(low))
    return {action:'watch_status', risk:'low', label:'Watch mode status'};
  if(/^(settings|show settings|open settings)$/i.test(low.trim())) return {action:'settings_get',risk:'low',label:'Show settings'};
  if(m=p.match(/^set\s+(provider|model|profile|approval mode|stream fps|wake phrase)\s+(?:to\s+)?(.+)$/i)){
    const key={'provider':'provider','model':'model','profile':'profile','approval mode':'approvalMode','stream fps':'streamFps','wake phrase':'wakePhrase'}[m[1].toLowerCase()];
    return {action:'settings_set',patch:{[key]:key==='streamFps'?Number(m[2]):m[2].trim()},risk:'medium',label:'Update settings'}; }
  if(/^(check for updates|update check|check updates)$/i.test(low.trim())) return {action:'update_check',risk:'low',label:'Check for updates'};
  if(/^(export diagnostics|diagnostics)$/i.test(low.trim())) return {action:'diagnostics_export',risk:'medium',label:'Export diagnostics'};
  if(/^(wake word status|wake status)$/i.test(low.trim())) return {action:'wake_status',risk:'low',label:'Wake word status'};
  if(/^(onboarding|setup wizard|first run setup)$/i.test(low.trim())) return {action:'onboarding_status',risk:'low',label:'Onboarding'};
  if(/^(firstrun check|first run check|setup check|check setup|dependency check|check dependencies)$/i.test(low.trim())) return {action:'firstrun_check',risk:'low',label:'First-run check'};
  if(m=p.match(/^(?:history search|search history(?: for)?)\s+(.+)$/i)) return {action:'history_search',query:m[1],risk:'low',label:'Search history'};
  if(/^(history|recent history|show history)$/i.test(low.trim())) return {action:'history_search',query:'',risk:'low',label:'Recent history'};
  if(/^(export settings|backup settings|export backup)$/i.test(low.trim())) return {action:'export_settings',risk:'medium',label:'Export settings + memory'};
  if(/^(import settings|import backup|restore backup)$/i.test(low.trim())) return {action:'import_settings',risk:'high',label:'Import settings + memory'};
  if(m=p.match(/^(enable|disable) autostart$/i)) return {action:'autostart_set',enabled:m[1].toLowerCase()==='enable',risk:'medium',label:'Autostart '+m[1].toLowerCase()};
  if(/^(autostart|autostart status)$/i.test(low.trim())) return {action:'autostart_status',risk:'low',label:'Autostart status'};
  if(/^(performance|performance budget|budget status)$/i.test(low.trim())) return {action:'performance_budget',risk:'low',label:'Performance budget'};
  if(m=p.match(/^(?:search memory for|memory search)\s+(.+)$/i)) return {action:'memory_search',query:m[1],risk:'low',label:'Search memory'};
  if(m=p.match(/^(?:find in home|find home file|locate file)\s+(.+)$/i)) return {action:'find_home_file',query:m[1],risk:'medium',label:'Find file in home'};
  if(/^(index (my )?files|build file index|refresh file index)$/i.test(low.trim())) return {action:'file_index',refresh:true,risk:'medium',label:'Build home file index'};
  if(m=p.match(/^browser\s+open\s+(https?:\/\/\S+)$/i)) return {action:'browser_open',url:m[1],risk:'medium',label:'Browser open'};
  if(/^browser\s+snapshot$/i.test(low.trim())) return {action:'browser_snapshot',risk:'medium',label:'Browser snapshot'};
  if(m=p.match(/^browser\s+click\s+(.+)$/i)) return {action:'browser_click',ref:m[1].trim(),risk:'medium',label:'Browser click'};
  if(m=p.match(/^browser\s+fill\s+(\S+)\s+(.+)$/i)) return {action:'browser_fill',ref:m[1],value:m[2],risk:'medium',label:'Browser fill'};
  if(m=p.match(/^browser\s+press\s+(\S+)$/i)) return {action:'browser_press',key:m[1],risk:'medium',label:'Browser press'};
  if(/^browser\s+(text|get text)$/i.test(low.trim())) return {action:'browser_text',risk:'medium',label:'Browser text'};
  if(m=p.match(/^(?:swarm|plan graph)\s*:\s*(.+)$/i)) return {action:'swarm_decompose',instruction:m[1],risk:'low',label:'Swarm task graph'};
  if(/^(local models|local status|ollama status)$/i.test(low.trim())) return {action:'local_status',risk:'low',label:'Local models'};
  if(/^(read clipboard|clipboard|paste)$/i.test(low.trim())) return {action:'clipboard_read',risk:'medium',label:'Read clipboard'};
  if(m=p.match(/^copy(?: to clipboard)?:?\s+(.+)$/i)) return {action:'clipboard_write',text:m[1],risk:'medium',label:'Copy to clipboard'};
  if(m=p.match(/^(focus|minimize|maximise|maximize) (?:window )?(.+)$/i)) return {action:'window_manage',op:m[1].toLowerCase().replace('maximise','maximize'),title:m[2],risk:'medium',label:'Window '+m[1]};
  if(m=p.match(/^snap (left|right) (.+)$/i)) return {action:'window_manage',op:'snap_'+m[1].toLowerCase(),title:m[2],risk:'medium',label:'Snap window'};
  if(/^list windows$/i.test(low.trim())) return {action:'window_manage',op:'list',risk:'low',label:'List windows'};
  if(m=p.match(/^terminal:\s*(.+)$/i)) return {action:'terminal_agent',command:m[1],risk:'high',label:'Terminal: '+m[1]};
  if(m=p.match(/^code:\s*(.+)$/i)) return {action:'code_agent',instruction:m[1],risk:'high',label:'Code agent'};
  if(m=p.match(/^(?:calendar|my calendar)(?:\s+(.+))?$/i)) return {action:'calendar',op:'list',args:{query:m[1]||''},risk:'medium',label:'Calendar'};
  if(m=p.match(/^(?:search email|email search)\s+(.+)$/i)) return {action:'email_connector',op:'search',args:{query:m[1]},risk:'medium',label:'Search email'};
  if(/^(list macros|macros)$/i.test(low.trim())) return {action:'macro_list',risk:'low',label:'List macros'};
  if(m=p.match(/^(?:replay|run) macro\s+(\S+)$/i)) return {action:'macro_replay',name:m[1],risk:'high',label:'Replay macro '+m[1]};
  if(m=p.match(/^record macro\s+(\S+)$/i)) return {action:'macro_record',name:m[1],risk:'medium',label:'Record macro '+m[1]};
  if(/^stop recording$/i.test(low.trim())) return {action:'macro_stop',risk:'medium',label:'Stop recording macro'};
  if(/^(list plugins|plugins)$/i.test(low.trim())) return {action:'plugin_list',risk:'low',label:'List plugins'};
  if(m=p.match(/^plugin\s+(\S+)\.(\S+)(?:\s+(.+))?$/i)){ let a={}; try{a=m[3]?JSON.parse(m[3]):{};}catch(_){a={text:m[3]};}
    return {action:'plugin_tool',plugin:m[1],tool:m[2],args:a,risk:'high',label:'Plugin '+m[1]+'.'+m[2]}; }
  if(m=p.match(/^(?:ocr|read screen text)(?:\s+find\s+(.+))?$/i)) return {action:'ocr_screen',query:m[1]||'',risk:'medium',label:'OCR screen'};
  if(m=p.match(/^annotate(?: screenshot)?(?:\s+(.+))?$/i)) return {action:'annotate_screen',text:m[1]||'here',risk:'medium',label:'Annotate screenshot'};
  if(/^(telugu phrases|phrasebook)$/i.test(low.trim())) return {action:'phrasebook',risk:'low',label:'Telugu phrasebook'};
  const api = appApis.routeAppApi(p);
  if(api) return {action:'app_api', app:api.app, params:api.params, risk:'high',
    label:`App API: ${api.app}`};
  const routed = skills.routeSkill(p);
  if(routed) return {action:'app_skill', skill:routed.skill, title:routed.title,
    params:routed.params, instruction:routed.instruction,
    approvalPoints:routed.approvalPoints, verify:routed.verify,
    max_steps:20, risk:'high', label:`Skill: ${routed.title}`};
  const danger = safety.classify(p);
  if(danger) return {action:danger, risk:'high', text:p, label:`${danger}: ${p}`};
  if(m = p.match(/open\s+(https?:\/\/\S+)/i)) return {action:'open_url', url:m[1], risk:'low', label:`Open ${m[1]}`};
  if(m = low.match(/open\s+(google chrome|microsoft edge|visual studio code|vs code|file explorer|windows terminal|task manager|control panel|windows settings|notepad|calculator|calc|explorer|terminal|files|browser|chrome|edge|code|opencode|vscode|powershell|settings|paint|cmd)\b/))
    return {action:'open_app', app:m[1], risk:'medium', label:`Open ${m[1]}`};
  if(/^(status|what can you do|check (your )?tools|are you online)\b/.test(low))
    return {action:'status', risk:'low', label:'Check tool status'};
  if(/list (my )?files|show (my )?files/.test(low)) return {action:'list_files', path:'.', risk:'medium', label:'List workspace files'};
  if(m = p.match(/(?:find|search for) (?:file\s+)?([\w.\-]+)/i) && /file/.test(low))
    return {action:'search_files', query:m[1], risk:'medium', label:`Find file ${m[1]}`};
  if(m = p.match(/write\s+(?:file\s+)?([\w.\-\/\\]+)\s*:\s*([\s\S]+)/i))
    return {action:'write_file', path:m[1], content:m[2], risk:'high', label:`Write ${m[1]}`};
  if(m = p.match(/read\s+(?:file\s+)?([\w.\-\/\\]+)/i)) return {action:'read_file', path:m[1], risk:'medium', label:`Read ${m[1]}`};
  if(m = p.match(/run\s+(.+)/i)) return {action:'shell', command:m[1], risk:'high', label:`Run: ${m[1]}`};
  if(m = p.match(/remember\s+(.+)/i)) return {action:'remember', text:m[1], risk:'low', label:'Save to memory'};
  if(/what do you remember|recall/.test(low)) return {action:'recall', risk:'low', label:'Recall memory'};
  if(m = p.match(/(?:youtube search|search youtube(?: for)?)\s+(.+)/i))
    return {action:'youtube_search', query:m[1], risk:'low', label:`YouTube search: ${m[1]}`};
  if(m = p.match(/(?:research|search for|look up)\s+(.+)/i)) return {action:'research', query:m[1], risk:'low', label:`Research: ${m[1]}`};
  if(/^(observe|look at (my )?screen|what('s| is) on (my )?screen|screenshot|see my screen)\b/.test(low))
    return {action:'observe_screen', risk:'medium', label:'Observe screen'};
  if(m = p.match(/teach me\s+(?:where\s+)?(.+)/i))
    return {action:'teach_at', instruction:m[1], text:m[1], risk:'medium', label:`Teach: ${m[1]}`};
  if(/browser|website|gmail|whatsapp/.test(low)) return {action:'browser_act', instruction:p, risk:'medium', label:'Browser task'};
  if(/click|double click|right click|type|press|hotkey|premiere|illustrator|edit (the )?video|draw|scroll|drag|on (my )?screen|in (the|this) app/.test(low)){
    const ms = p.match(/max[_ ]?steps?\s*(\d+)/i);
    return {action:'computer_use', instruction:p, ...(ms?{max_steps:Number(ms[1])}:{}),
      risk:'high', label:'Computer-use task'};
  }
  return {action:'chat', risk:'low', label:'Reply',
    text:`(mock brain — dev/test mode only, OPENSKY_ALLOW_MOCK=1; not a live reply) I heard: "${p}". Install OpenCode CLI (/connect for free models) or set GEMINI_API_KEY / OPENROUTER_API_KEY / OPENAI_API_KEY for a real brain.`};
}
function mockPlan(prompt){
  const p = i18n.normalizeCommand(String(prompt||'').trim()).text;
  // Split chained tasks; "in the meantime / meanwhile / also" => parallel.
  const parts = p.split(/\s+(?:and then|then|;)\s+/i).flatMap(chunk =>
    chunk.split(/\s+(?:in the meantime|meanwhile|also)\s+/i)
      .map((text, idx) => ({text:text.trim(), parallel: idx>0})));
  const steps = parts.filter(x=>x.text).map(x => ({...mockOne(x.text), ...(x.parallel?{parallel:true}:{})}));
  return steps.length ? steps : [mockOne(p)];
}
// Exact local commands: deterministic routing to real tools that report
// detected state (status/selftest/firstrun/history/settings...). These
// need no brain and are NOT mock data, so they work live-only. Anything
// else needs a real provider — or explicit OPENSKY_ALLOW_MOCK=1.
const LOCAL_ACTIONS = new Set(['status', 'selftest', 'firstrun_check',
  'history_search', 'settings_get', 'onboarding_status', 'list_displays',
  'watch_status', 'wake_status', 'local_status', 'update_check',
  'phrasebook', 'memory_search', 'recall', 'export_settings',
  'import_settings', 'autostart_status', 'autostart_set',
  'performance_budget', 'macro_list', 'plugin_list', 'teach_next',
  'teach_back']);
function localPlan(prompt){
  const steps = mockPlan(prompt);
  return steps.length && steps.every(s => LOCAL_ACTIONS.has(s.action))
    ? steps : null;
}
function setupPlan(attempts, env){
  const err = liveOnly.setupError(attempts, env);
  return { ok:false, configured:false, brain:null, attempts:attempts || [],
    setupError:err,
    steps:[{action:'setup_error', risk:'low', label:'Setup needed',
      text:err.message, setupError:err}] };
}
// Speculative pre-plan cache: interim transcript plan is reused only on
// an exact (normalised) final match — never executed from interim alone.
const _speculative = new Map();
async function preplan(prompt, opts){
  const r = await plan(prompt, opts);
  _speculative.set(String(prompt||'').trim().toLowerCase().replace(/\s+/g,' '),
    {steps:r.steps, brain:r.brain, at:Date.now()});
  if(_speculative.size > 20) _speculative.delete(_speculative.keys().next().value);
  return {...r, speculative:true, executed:false};
}
// Ultra preference for the planner: text planning stays on the fastest
// configured text brain (Gemini Flash REST first with a key — Gemini
// Live is the vision/voice duplex, not a text planner); vision prefers
// Gemini Live when ultra+key and the socket is warm (providers.js).
function ultraInfo(env, opts){
  const cfg = ultra.resolveConfig(env || process.env);
  return {enabled:cfg.enabled, source:cfg.source,
    livePreferred:cfg.livePreferred,
    visionChain:providers.visionChain(env || process.env, opts || {}),
    frameWidth:cfg.frameWidth, jpegQuality:cfg.jpegQuality,
    streamFps:cfg.streamFps, adaptiveFps:cfg.adaptiveFps,
    batchMax:cfg.batchMax, prefetch:cfg.prefetch,
    reflex:cfg.reflex, warmup:cfg.warmup};
}
async function warmup(opts){
  opts = opts || {};
  return providers.warmup(opts.env || process.env, opts);
}
async function plan(prompt, opts){
  const r = await planInner(prompt, opts);
  return {...r, ultra:ultraInfo((opts && opts.env) || process.env, opts)};
}
async function planInner(prompt, opts){
  opts = opts || {};
  const env = opts.env || process.env;
  const specKey = String(prompt||'').trim().toLowerCase().replace(/\s+/g,' ');
  const spec = _speculative.get(specKey);
  if(spec && Date.now()-spec.at < 30000 && !opts.noCache &&
     !(String(spec.brain||'').startsWith('mock') && !liveOnly.mockAllowed(env))){
    _speculative.delete(specKey);
    return {steps:JSON.parse(JSON.stringify(spec.steps)), brain:spec.brain,
      attempts:[{provider:spec.brain, ok:true, cached:true, speculative:true}], cached:true};
  }
  const configured = providers.configuredProviders(env, opts);
  if(!configured.length){
    const local = localPlan(prompt);
    if(local) return {steps:local, brain:'local-commands', attempts:[]};
    if(liveOnly.mockAllowed(env))
      return {steps:mockPlan(prompt), brain:'mock', attempts:[]};
    return setupPlan([], env);
  }
  let attempts = [];
  try{
    const r = await providers.planWithProviders(prompt, opts);
    if(r && r.steps) return {steps:r.steps, brain:r.brain, attempts:r.attempts};
    if(r && r.attempts) attempts = r.attempts;
  }catch(e){
    attempts = [{provider:'providers', ok:false, error:String(e.message || e)}];
  }
  // Providers configured but all failed: exact local commands still run
  // on real data; everything else is an honest error unless mock opted in.
  const local = localPlan(prompt);
  if(local) return {steps:local, brain:'local-commands', attempts};
  if(liveOnly.mockAllowed(env))
    return {steps:mockPlan(prompt), attempts,
      brain:'mock (providers failed: '+
        attempts.map(a=>`${a.provider}: ${a.error}`).join('; ')+')'};
  return setupPlan(attempts, env);
}
module.exports = { plan, preplan, mockPlan, mockOne, localPlan, ultraInfo, warmup,
  LOCAL_ACTIONS, _speculative };
