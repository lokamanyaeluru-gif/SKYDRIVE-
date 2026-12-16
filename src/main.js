'use strict';
const { app, BrowserWindow, ipcMain, shell, globalShortcut, screen, Tray, Menu, nativeImage, desktopCapturer, session, clipboard } = require('electron');
const fs = require('fs'); const path = require('path');
const planner = require('./agent/planner');
const providers = require('./agent/providers');
const tools = require('./agent/tools');
const safety = require('./agent/safety');
const { audit } = require('./agent/audit');
const { loadEnv } = require('./agent/config');
const { TaskQueue, runSteps } = require('./agent/queue');
const { verifyResult, honestSummary, visualCheck } = require('./agent/verify');
const vision = require('./agent/vision');
const screenCache = new vision.ScreenCache();
const { ScreenStreamCache } = require('./agent/stream');
const streamCache = new ScreenStreamCache();
const { LatencyTracker } = require('./agent/voice-loop');
const speed = require('./agent/speed');
const opencode = require('./agent/opencode');
const geminiLive = require('./agent/gemini-live');
const displaysMod = require('./agent/displays');
const accessibility = require('./agent/accessibility');
const { ScreenWatcher } = require('./agent/watcher');
const { UndoStack } = require('./agent/undo');
const settingsMod = require('./agent/settings');
const { SessionStore } = require('./agent/session');
const updater = require('./agent/updater');
const { WakeWordDetector } = require('./agent/wakeword');
const { StreamingPipeline } = require('./agent/pipeline');
const swarm = require('./agent/swarm');
const performanceMod = require('./agent/performance');
performanceMod.mark('main_loaded');
const idleGuard = new performanceMod.IdleCpuGuard({budget:Number(process.env.OPENSKY_IDLE_CPU_BUDGET||0.25)});
performanceMod.registerEvictor('plan-cache', ()=>providers._planCache.clear());
performanceMod.registerEvictor('screen-cache', ()=>screenCache.clear());
let appSettings = settingsMod.DEFAULT_SETTINGS;
let sessionStore = null, restoredSession = null, wakeDetector = null, activePipeline = null;
function applySettings(s){ appSettings = settingsMod.validateSettings(s);
  if(appSettings.provider && appSettings.provider!=='auto') process.env.OPENSKY_PROVIDER = appSettings.provider;
  if(appSettings.model) process.env.OPENSKY_MODEL = appSettings.model;
  process.env.OPENSKY_STREAM_FPS = String(appSettings.streamFps);
  wakeDetector = new WakeWordDetector({phrase:appSettings.wakePhrase, enabled:appSettings.wakeWord,
    sidecarCmd:process.env.OPENSKY_WAKEWORD_CMD||''});
  return appSettings; }
function saveSession(extra){ if(sessionStore) try{ sessionStore.save({settings:appSettings,
  display:selectedDisplayId, lastPrompt:(extra&&extra.lastPrompt)||null, queue:queue.size}); }catch(_){} }
const undoStack = new UndoStack();
let selectedDisplayId = process.env.OPENSKY_DISPLAY || null;
const watcher = new ScreenWatcher({onSuggest:(s)=>{
  audit(ROOT,{event:'watch_suggestion', text:s.text.slice(0,200)});
  if(win) win.webContents.send('opensky:suggestion', s);
}});
const latency = new LatencyTracker();
let teachSeq = null; // active TeachingSequence (guidance only)
const APP_ROOT = path.join(__dirname, '..');
// Writable data root: in a packaged install (Program Files on Windows,
// /usr on Linux) the app folder is read-only, so memory/logs/workspace/.env
// live in userData. From source (npm start) they stay in the repo folder.
let ROOT = APP_ROOT;
function initDataRoot(){
  if(process.env.OPENSKY_HOME) ROOT = path.resolve(process.env.OPENSKY_HOME);
  else if(app.isPackaged) ROOT = app.getPath('userData');
  for(const d of ['workspace-data','memory','logs'])
    try{ fs.mkdirSync(path.join(ROOT,d), {recursive:true}); }catch(_){}
  loadEnv(ROOT);            // user .env wins
  if(ROOT !== APP_ROOT) loadEnv(APP_ROOT);
  applySettings(settingsMod.loadSettings(ROOT).settings);
  sessionStore = new SessionStore(ROOT);
  restoredSession = sessionStore.load();
  if(restoredSession && restoredSession.crashed)
    audit(ROOT,{event:'session_crash_recovered', savedAt:restoredSession.savedAt||null});
  saveSession();
}
let win = null, overlay = null, tray = null;
const pending = new Map(); let seq = 0;
const queue = new TaskQueue();
let cursorTimer = null, cursorStart = null, cursorGraceUntil = 0;

function createWindow(){
  const area = screen.getPrimaryDisplay().workArea; // excludes taskbar/dock, any monitor origin
  win = new BrowserWindow({
    width: 440, height: 120, minWidth: 320, minHeight: 96,
    x: area.x + Math.max(0, area.width-470), y: area.y + 24,
    frame:false, transparent:true, alwaysOnTop:true, show:false,
    resizable:true, skipTaskbar:false, hasShadow:false, title:'opensky',
    icon: path.join(APP_ROOT,'build','icon.png'),
    webPreferences:{ preload: path.join(__dirname,'preload.js'), contextIsolation:true, nodeIntegration:false }
  });
  win.setAlwaysOnTop(true, 'screen-saver');
  if(process.platform!=='win32') win.setVisibleOnAllWorkspaces(true, {visibleOnFullScreen:true});
  win.once('ready-to-show', ()=>{ performanceMod.mark('pill_visible'); win.show(); });
  win.on('closed', ()=>{ win=null; });
  win.loadFile(path.join(__dirname,'renderer','index.html'));
}
function toggleWindow(){
  if(!win) return createWindow();
  win.isVisible() ? win.hide() : (win.show(), win.focus());
}
function createTray(){
  // Optional but useful on Windows (pill hidden => tray is the way back).
  try{
    const icon = nativeImage.createFromPath(path.join(APP_ROOT,'build','icon.png'))
      .resize({width:16, height:16});
    tray = new Tray(icon);
    tray.setToolTip('opensky — Ctrl+Alt+Space');
    tray.setContextMenu(Menu.buildFromTemplate([
      {label:'Show / hide opensky', click:toggleWindow},
      {label:'Stop (let go)', click:()=>{ safety.requestStop('tray stop'); pending.clear();
        if(win) win.webContents.send('opensky:takeover', safety.stopReason()); }},
      {type:'separator'},
      {label:'Quit opensky', click:()=>app.quit()}
    ]));
    tray.on('click', toggleWindow);
  }catch(e){ console.warn('Tray unavailable:', e.message); }
}
function listDisplays(){
  const primary = screen.getPrimaryDisplay();
  return displaysMod.normalizeDisplays(screen.getAllDisplays(), primary.id);
}
function chosenDisplay(want){
  return displaysMod.pickDisplay(listDisplays(), want || selectedDisplayId);
}
function showTeachOverlay(text, x, y, extra){
  if(overlay && !overlay.isDestroyed()) overlay.close();
  const disp = chosenDisplay(extra && extra.displayId);
  const b = displaysMod.overlayBounds(disp);
  overlay = new BrowserWindow({width:b.width, height:b.height, x:b.x, y:b.y, frame:false, transparent:true, alwaysOnTop:true, focusable:false, skipTaskbar:true,
    webPreferences:{contextIsolation:true, nodeIntegration:false}});
  overlay.setAlwaysOnTop(true, 'screen-saver');
  overlay.setIgnoreMouseEvents(true, {forward:true});
  overlay.on('closed', ()=>{ overlay=null; });
  const q = {text:String(text||'Look here'), ...(extra||{})};
  if(typeof x==='number') q.x = String(x); if(typeof y==='number') q.y = String(y);
  overlay.loadFile(path.join(__dirname,'renderer','overlay.html'), {query:q});
  if(!teachSeq) setTimeout(()=>{ if(overlay && !overlay.isDestroyed()) overlay.close(); }, 6000);
}
// Live vision capture: primary display via desktopCapturer. Last frame
// cached in memory only (never disk by default). Thumbnail width is
// OPENSKY_CAPTURE_WIDTH (default 960, v0.5); JPEG quality
// OPENSKY_JPEG_QUALITY (default 0.6); bitmap kept for visual diff.
// OPENSKY_CROP_TO_CHANGE=1 sends only the changed region (coords remapped
// back to full display in computer-use.js).
async function captureScreen(displayId){
  const display = chosenDisplay(displayId);
  const scale = display.scaleFactor || 1;
  const targetW = speed.captureWidth(process.env);
  const thumbW = Math.min(targetW, Math.round(display.bounds.width * scale));
  const thumbH = Math.max(1, Math.round(thumbW * display.bounds.height / Math.max(1,display.bounds.width)));
  const sources = await desktopCapturer.getSources({types:['screen'],
    thumbnailSize:{width:thumbW, height:thumbH}, fetchWindowIcons:false});
  if(!sources.length) throw new Error('desktopCapturer returned no screen source (Wayland portal/permission may be needed)');
  const source = displaysMod.matchSource(sources, display);
  const img = source.thumbnail;
  if(!img || img.isEmpty()) throw new Error('Screen thumbnail was empty (capture permission/portal?)');
  const size = img.getSize();
  const jpeg = process.env.OPENSKY_CAPTURE_FORMAT !== 'png'; // jpeg default: smaller/faster
  const quality = Math.round(speed.jpegQuality(process.env) * 100);
  const fullBitmap = img.toBitmap();
  // Change region vs previous full frame (for crop-to-change).
  let diff = null;
  if(screenCache.get() && screenCache.get().bitmap)
    diff = vision.diffFrames(screenCache.get(),
      {width:size.width, height:size.height, bitmap:fullBitmap});
  let outImg = img, cropRegion = null, cropped = false;
  if(process.env.OPENSKY_CROP_TO_CHANGE==='1' && diff && diff.region &&
     diff.diff_ratio != null && diff.diff_ratio < 0.6){
    const r = diff.region.px;
    try{ const c = img.crop({x:r.x, y:r.y, width:r.width, height:r.height});
      if(c && !c.isEmpty()){ outImg = c; cropRegion = diff.region; cropped = true; }
    }catch(_){ /* full frame fallback */ }
  }
  const outSize = outImg.getSize();
  const buf = jpeg ? outImg.toJPEG(quality) : outImg.toPNG();
  const frame = {
    dataUrl: `data:image/${jpeg?'jpeg':'png'};base64,` + buf.toString('base64'),
    width: outSize.width, height: outSize.height,
    fullWidth: size.width, fullHeight: size.height,
    cropped, cropRegion,
    bitmap: fullBitmap, // BGRA raw full frame, for diff; stripped before IPC
    display: {id: display.id, bounds: display.bounds, workArea: display.workArea, scaleFactor: scale},
    sourceName: source.name
  };
  // ScreenCache diff must compare full bitmaps at full dims.
  const stored = screenCache.put({...frame, width:size.width, height:size.height});
  return {...stored, width:outSize.width, height:outSize.height, cropped, cropRegion,
    dataUrl:frame.dataUrl};
}
function publicFrame(frame){
  if(!frame) return null;
  const {bitmap, ...rest} = frame; return rest;
}
const macroState = {};
const ctx = (extra) => ({ root: ROOT, openExternal:(u)=>shell.openExternal(u), showTeachOverlay,
  observe: captureScreen,
  listDisplays,
  undoStack, settings:appSettings, onSettings:(s)=>applySettings(s),
  currentVersion:app.getVersion(), packaged:app.isPackaged,
  diagnosticsExtra:{settings:appSettings, session:restoredSession, stream:streamCache.stats()},
  watchStats: ()=>watcher.stats(),
  a11yProbe: new accessibility.A11yProbe({}),
  a11yStatus: accessibility.enabled() ? 'on (UIA/AT-SPI/AX snap, timeout+backoff, vision-only fallback)' : 'off (OPENSKY_A11Y=off)',
  previewAction: async (a, frame)=>{
    if(process.env.OPENSKY_GHOST_CURSOR === 'off') return;
    showTeachOverlay(a.reason || a.action, a.x, a.y,
      {shape:'ghost', displayId: frame && frame.display && frame.display.id});
  },
  observeStreamFrame: async ()=> streamCache.latest(),
  streamStats: ()=> streamCache.stats(),
  latency: ()=> latency.last(),
  trashItem: (file)=> shell.trashItem(file),
  clipboard:{readText:()=>clipboard.readText(),writeText:(s)=>clipboard.writeText(s)},
  macroState: macroState,
  teachSequence: (seq)=>{ teachSeq = seq; const q = seq.overlayQuery();
    if(q) showTeachOverlay(q.text, Number(q.x), Number(q.y), q); },
  teachNav: (dir)=>{ if(!teachSeq) return null;
    const cur = dir==='next' ? teachSeq.next() : teachSeq.back();
    const q = teachSeq.overlayQuery();
    if(q) showTeachOverlay(q.text, Number(q.x), Number(q.y), q);
    return cur; },
  ...(extra||{}) });

// Human takeover: while a task works, real mouse movement (polled cursor)
// or renderer mouse/key activity aborts it. Electron has no global input
// hook without native modules, so cursor polling is the honest mechanism;
// the pill itself is excluded by a grace period + movement threshold.
function startTakeoverWatch(){
  stopTakeoverWatch();
  cursorStart = screen.getCursorScreenPoint();
  cursorGraceUntil = Date.now() + 1500;
  if(process.env.OPENSKY_TAKEOVER === 'off') return;
  cursorTimer = setInterval(()=>{
    if(!safety.isWorking()) return;
    if(safety.isAgentActing()){ // our hands are moving the cursor
      cursorStart = screen.getCursorScreenPoint();
      cursorGraceUntil = Date.now() + 900; return;
    }
    const p = screen.getCursorScreenPoint();
    const moved = Math.hypot(p.x-cursorStart.x, p.y-cursorStart.y);
    if(Date.now() > cursorGraceUntil && moved > 40){
      safety.takeover('mouse moved — you took over');
      pending.clear(); stopStream('takeover');
      audit(ROOT,{event:'takeover', reason:safety.stopReason()});
      if(win) win.webContents.send('opensky:takeover', safety.stopReason());
      stopTakeoverWatch();
    }
  }, 120);
}
function stopTakeoverWatch(){ if(cursorTimer){ clearInterval(cursorTimer); cursorTimer=null; } }

ipcMain.handle('opensky:resize', (_e, expanded)=>{
  if(!win) return; const [x,y] = win.getPosition();
  win.setSize(440, expanded ? 640 : 120); win.setPosition(x,y);
});
function stopStream(reason){
  if(streamCache.active){ streamCache.stop();
    audit(ROOT,{event:'stream_stop', reason:reason||'stop'});
    if(win) win.webContents.send('opensky:stream', streamCache.stats()); }
}
ipcMain.handle('opensky:stop', ()=>{
  if(activePipeline) activePipeline.interrupt();
  safety.requestStop('stop button / Esc'); pending.clear(); stopStream('stop');
  audit(ROOT,{event:'stop', reason:safety.stopReason()}); return {ok:true};
});
ipcMain.handle('opensky:takeover', (_e, reason)=>{
  const hit = safety.takeover(reason || 'input activity');
  if(hit){ pending.clear(); audit(ROOT,{event:'takeover', reason:safety.stopReason()}); }
  return {ok:true, aborted:safety.isAborted()};
});
ipcMain.handle('opensky:observe_screen', async ()=>{
  try{ const frame = await captureScreen();
    audit(ROOT,{event:'observe_screen',hash:frame.hash,width:frame.width,height:frame.height});
    return {ok:true, proof:'screenshot:'+frame.hash, frame:publicFrame(frame)};
  }catch(e){ return {ok:false, message:String(e.message||e)}; }
});
ipcMain.handle('opensky:status', async ()=>{
  const r = await tools.execute({action:'status'}, ctx());
  return {...r, queue: queue.size, working: safety.isWorking(),
    dashboard:{stream:streamCache.stats(), latency:latency.last(), speed:speed.latencyStats.stats(), brain:providers.configuredProviders(), opencode:r.opencode||null,
      working:safety.isWorking(), queue:queue.size, displays:listDisplays(),
      watch:watcher.stats(), performance:{startup:performanceMod.startupStats(), memory:performanceMod.memoryStats(), idle:idleGuard.stats()}, undo:undoStack.describe(), settings:appSettings, session:restoredSession, pipeline:activePipeline?activePipeline.stats():null}};
});
// Live screen stream: renderer getDisplayMedia video track -> sampled
// frames over IPC -> ScreenStreamCache. Privacy: only while user-started,
// auto-stops on takeover/Stop/quit, frames in memory only.
ipcMain.handle('opensky:stream_start', ()=>{
  const stats = streamCache.start();
  audit(ROOT,{event:'stream_start', target_fps:stats.target_fps});
  return {ok:true, stats};
});
ipcMain.handle('opensky:stream_stop', ()=>{ stopStream('user'); return {ok:true, stats:streamCache.stats()}; });
ipcMain.handle('opensky:stream_frame', async (_e, frame)=>{
  const r = streamCache.ingest(frame||{});
  if(r.accept && r.frame){
    // Continuous watch: advisory suggestions only, never acts alone.
    // Idle-CPU guard: skip watcher ticks if our own CPU is over budget.
    if(idleGuard.allowIdleWork(safety.isWorking()))
      watcher.ingest(r.frame).catch(()=>{});
    performanceMod.enforceMemoryCap(process.env);
  }
  return {accept:r.accept, reason:r.reason, stats:r.stats||streamCache.stats()};
});
ipcMain.handle('opensky:displays', ()=>({ok:true, displays:listDisplays(),
  selected:chosenDisplay().id}));
ipcMain.handle('opensky:display_select', (_e, id)=>{
  selectedDisplayId = id ? String(id) : null;
  audit(ROOT,{event:'display_select', display:selectedDisplayId});
  return {ok:true, selected:chosenDisplay().id, displays:listDisplays()};
});
ipcMain.handle('opensky:watch', (_e, on)=>{
  watcher.setEnabled(on == null ? !watcher.enabled : !!on);
  audit(ROOT,{event:'watch_toggle', enabled:watcher.enabled});
  return {ok:true, stats:watcher.stats()};
});
// Gemini Live full duplex: renderer mic PCM -> Live; Live audio ->
// renderer playback (only if voice reply on); transcript -> pill.
function liveClient(audioReply){
  return geminiLive.getClient(process.env, {
    audioReply: !!audioReply,
    onAudio:(part)=>{ if(win) win.webContents.send('opensky:live_audio', part); },
    onTranscript:(tr)=>{ if(win) win.webContents.send('opensky:live_transcript', tr); },
    onInterrupted:()=>{ if(win) win.webContents.send('opensky:live_interrupted'); }
  });
}
ipcMain.handle('opensky:live_start', async (_e, opts)=>{
  if(!geminiLive.enabled()) return {ok:false,
    message:'Gemini Live off: set OPENSKY_GEMINI_LIVE=1 + GEMINI_API_KEY in .env, restart.'};
  try{ const c = liveClient(opts && opts.audioReply); await c.connect();
    audit(ROOT,{event:'live_start', audio_reply:!!(opts&&opts.audioReply)});
    return {ok:true, status:c.status()};
  }catch(e){ return {ok:false, message:String(e.message||e)}; }
});
ipcMain.handle('opensky:live_audio_chunk', async (_e, part)=>{
  try{ return await liveClient().sendAudio(part||{}); }
  catch(e){ return {ok:false, message:String(e.message||e)}; }
});
ipcMain.handle('opensky:live_barge_in', async ()=>{
  try{ return await liveClient().bargeIn(); }
  catch(e){ return {ok:false, message:String(e.message||e)}; }
});
ipcMain.handle('opensky:live_activity_end', async ()=>{
  try{ return await liveClient().activityEnd(); }
  catch(e){ return {ok:false, message:String(e.message||e)}; }
});
ipcMain.handle('opensky:live_status', ()=> geminiLive.enabled()
  ? {ok:true, status:liveClient().status()}
  : {ok:false, message:'Gemini Live off (OPENSKY_GEMINI_LIVE=1 + GEMINI_API_KEY)'});
ipcMain.handle('opensky:stream_stats', ()=> streamCache.stats());

ipcMain.handle('opensky:settings_get', ()=>({ok:true, settings:appSettings,
  profiles:settingsMod.PROFILES, onboarding:settingsMod.onboardingSteps(appSettings),
  session:restoredSession}));
ipcMain.handle('opensky:settings_set', (_e,patch)=>{
  const saved = settingsMod.saveSettings(ROOT, patch||{}); applySettings(saved); saveSession();
  audit(ROOT,{event:'settings_set', keys:Object.keys(patch||{})});
  return {ok:true, settings:appSettings, onboarding:settingsMod.onboardingSteps(appSettings)}; });
ipcMain.handle('opensky:onboarding_complete', (_e,patch)=>{
  const saved = settingsMod.completeOnboarding(ROOT, patch||{}); applySettings(saved); saveSession();
  return {ok:true, settings:appSettings, onboarding:settingsMod.onboardingSteps(appSettings)}; });
ipcMain.handle('opensky:update_check', async ()=>{
  const r = await updater.checkForUpdates({currentVersion:app.getVersion(), isPackaged:app.isPackaged});
  audit(ROOT,{event:'update_check', ok:!!r.ok, updateAvailable:!!r.updateAvailable});
  return {ok:!!r.ok, update:r, message:r.message||JSON.stringify(r)}; });
ipcMain.handle('opensky:diagnostics_export', async ()=>{
  const r = await tools.execute({action:'diagnostics_export'}, ctx()); return r; });
ipcMain.handle('opensky:wake_transcript', (_e,text)=>{
  if(!wakeDetector) applySettings(appSettings);
  const r = wakeDetector.feedTranscript(String(text||''));
  if(r.detected){ audit(ROOT,{event:'wake_word', score:r.score});
    if(win){ win.show(); win.focus(); win.webContents.send('opensky:wake', r); } }
  return {ok:true, ...r}; });
ipcMain.handle('opensky:swarm_graph', (_e,prompt)=>{
  const tasks = swarm.decompose(String(prompt||''));
  return {ok:true, tasks, graph:swarm.graphFromPrompt(String(prompt||'')).snapshot()}; });
// Speculative pre-plan on interim voice transcript: plan ONLY, never run.
ipcMain.handle('opensky:preplan', async (_e, interim)=>{
  latency.mark('stt_interim');
  const { steps, brain } = await planner.preplan(String(interim||''));
  return {speculative:true, executed:false, brain, actions:steps.map(s=>s.action)};
});

async function executeOne(step){
  const perm = settingsMod.permissionFor(step, appSettings);
  if(perm.decision==='deny')
    return {step, ok:false, verified:false, message:'Blocked by permission profile: '+perm.reason+'. Nothing was done.'};
  if(perm.decision==='ask' && safety.needsApproval(step)){
    const id = String(++seq); pending.set(id, step);
    return {step, ok:false, verified:false, needsApproval:true, approvalId:id, message:'Waiting for your approval.'};
  }
  try{
    const r = verifyResult(step, await tools.execute(step, ctx()));
    const {frame, ...safe} = r;
    audit(ROOT,{event:'tool', action:step.action, ok:r.ok, verified:r.verified});
    return {step, ...safe, ...(frame?{frame:publicFrame(frame)}:{})};
  }catch(err){ return {step, ok:false, verified:false, message:String(err.message||err)}; }
}

// FIFO: tasks queue in order; parallel steps swarm (cursor serialised).
ipcMain.handle('opensky:run', (_e, prompt, meta)=> queue.enqueue(String(prompt), async ()=>{
  latency.mark('stt_final'); latency.mark('plan_start');
  safety.clearStop(); safety.setWorking(true); startTakeoverWatch();
  try{
    const [{ steps, brain, attempts }] = await Promise.all([planner.plan(prompt), providers.prefetch().catch(()=>null)]);
    latency.mark('plan_end'); latency.mark('action_start');
    if(meta && meta.sttStart) latency.marks.stt_start = meta.sttStart;
    audit(ROOT,{event:'latency', ...latency.summary()});
    audit(ROOT,{event:'plan', brain, prompt:String(prompt).slice(0,300), steps:steps.map(s=>s.action)});
    saveSession({lastPrompt:String(prompt).slice(0,300)});
    // Continuous pipeline: plan-next hook overlaps execution (lookahead 1);
    // parallel steps still swarm via runSteps inside each pipeline step.
    const groups = []; let cur=[];
    for(const s of steps){ if(s.parallel) cur.push(s); else { if(cur.length){groups.push(cur);cur=[];} groups.push([s]); } }
    if(cur.length) groups.push(cur);
    const graphTasks = swarm.decompose(String(prompt));
    const pipeline = new StreamingPipeline({lookahead:1, continueOnError:true,
      isAborted:()=>safety.isAborted(),
      planNext:async()=>[], // next-task planning overlaps via preplan cache
      execute:async(group)=>runSteps(group, executeOne, ()=>safety.isAborted())});
    activePipeline = pipeline;
    const piped = await pipeline.run(groups);
    const results = piped.results.flatMap(r=>Array.isArray(r)?r:[r]);
    return { brain, attempts, results, summary: honestSummary(results), queue: queue.size,
      pipeline:pipeline.stats(), swarm:{tasks:graphTasks,
        graph:swarm.graphFromPrompt(String(prompt)).snapshot()} };
  }finally{ safety.setWorking(false); stopTakeoverWatch(); }
}));
ipcMain.handle('opensky:approve', async (_e, id, approved)=>{
  const step = pending.get(String(id)); pending.delete(String(id));
  if(!step) return {ok:false, verified:false, message:'That approval expired (or you took over). Nothing was done.'};
  audit(ROOT,{event:'approval', action:step.action, approved:!!approved});
  if(!approved) return {ok:false, verified:false, message:'You said no. Nothing was done.'};
  if(safety.isAborted()) return {ok:false, verified:false, message:'Stopped by you. I let go.'};
  safety.setWorking(true); startTakeoverWatch();
  try{
    // Approving a computer_use step grants a bounded gesture session.
    const extra = {approved:true, // approval modal was accepted
      ...(['computer_use','app_skill'].includes(step.action)
        ? {approvedSessionSteps: Math.max(1,Math.min(50,Number(step.max_steps||process.env.OPENSKY_CU_MAX_STEPS||12)))}
        : {})};
    const r = verifyResult(step, await tools.execute(step, ctx(extra)));
    const {frame, ...safe} = r;
    audit(ROOT,{event:'tool', action:step.action, ok:r.ok, verified:r.verified, approved:true});
    return {...safe, ...(frame?{frame:publicFrame(frame)}:{})};
  }catch(err){ return {ok:false, verified:false, message:String(err.message||err)}; }
  finally{ safety.setWorking(false); stopTakeoverWatch(); }
});

// One pill only: a second launch (double-click on Windows) focuses the first.
if(!app.requestSingleInstanceLock()) app.quit();
app.on('second-instance', ()=>{ if(win){ win.show(); win.focus(); } });
if(process.platform==='win32') app.setAppUserModelId('io.opensky.app');

app.whenReady().then(()=>{
  performanceMod.mark('electron_ready');
  initDataRoot(); performanceMod.mark('data_root_ready');
  // getDisplayMedia in renderer -> primary screen source (stream).
  try{
    session.defaultSession.setDisplayMediaRequestHandler(async (_req, cb)=>{
      try{
        const sources = await desktopCapturer.getSources({types:['screen']});
        const src = displaysMod.matchSource(sources, chosenDisplay());
        cb(src ? {video:src} : {});
      }catch(_){ cb({}); }
    }, {useSystemPicker:false});
  }catch(e){ console.warn('Display media handler unavailable:', e.message); }
  createWindow(); createTray();
  providers.prefetch().catch(()=>{}); // warm model list/status in background
  if(!globalShortcut.register('CommandOrControl+Alt+Space', toggleWindow))
    console.warn('Ctrl+Alt+Space is taken by another app; use the tray / pill click.');
  if(!globalShortcut.register('CommandOrControl+Alt+Escape', ()=>{
    safety.requestStop('global emergency shortcut'); pending.clear();
    audit(ROOT,{event:'stop', reason:safety.stopReason()});
    if(win) win.webContents.send('opensky:takeover', safety.stopReason());
  })) console.warn('Ctrl+Alt+Esc is taken by another app; Esc in the pill still stops.');
  app.on('activate', ()=>{ if(BrowserWindow.getAllWindows().length===0) createWindow(); });
});
app.on('will-quit', ()=>{ if(sessionStore) try{sessionStore.markCleanExit();}catch(_){} stopStream('quit'); opencode.stopServer(); geminiLive.closeSingleton(); globalShortcut.unregisterAll(); if(tray) tray.destroy(); });
app.on('window-all-closed', ()=>{ if(process.platform!=='darwin') app.quit(); });
