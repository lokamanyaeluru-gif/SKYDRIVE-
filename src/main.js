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
const ultra = require('./agent/ultra');
performanceMod.mark('main_loaded');
const idleGuard = new performanceMod.IdleCpuGuard({budget:Number(process.env.OPENSKY_IDLE_CPU_BUDGET||0.25)});
performanceMod.registerEvictor('plan-cache', ()=>providers._planCache.clear());
performanceMod.registerEvictor('screen-cache', ()=>screenCache.clear());
let appSettings = settingsMod.DEFAULT_SETTINGS;
let sessionStore = null, restoredSession = null, wakeDetector = null, activePipeline = null;
// Stream fps precedence: explicit OPENSKY_STREAM_FPS env > fps the user
// actually set in the pill/saved settings > ultra adaptive default
// (12fps ceiling, 4-12 motion-based) > normal 8fps. The settings
// DEFAULT (8) must not silently override ultra.
let streamFpsUserSet = false, envStreamFpsExplicit = false;
function applySettings(s, opts){ appSettings = settingsMod.validateSettings(s);
  opts = opts || {};
  if(appSettings.provider && appSettings.provider!=='auto') process.env.OPENSKY_PROVIDER = appSettings.provider;
  if(appSettings.model) process.env.OPENSKY_MODEL = appSettings.model;
  if(opts.patch && 'streamFps' in opts.patch){
    streamFpsUserSet = true; envStreamFpsExplicit = false;
  }
  if(opts.fromLoad &&
     appSettings.streamFps !== settingsMod.DEFAULT_SETTINGS.streamFps)
    streamFpsUserSet = true;
  if(envStreamFpsExplicit){
    // Explicit env wins; loadSettings already merged it for display.
  } else if(streamFpsUserSet){
    process.env.OPENSKY_STREAM_FPS = String(appSettings.streamFps);
  } else {
    delete process.env.OPENSKY_STREAM_FPS;
    appSettings = {...appSettings,
      streamFps: ultra.resolveConfig(process.env).streamFps};
  }
  streamCache.refreshConfig(process.env);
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
  envStreamFpsExplicit = !!(process.env.OPENSKY_STREAM_FPS &&
    String(process.env.OPENSKY_STREAM_FPS).trim() !== '');
  applySettings(settingsMod.loadSettings(ROOT).settings, {fromLoad:true});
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
    const uiAction=(action)=>{ if(!win) createWindow();
      if(win){ win.show(); win.focus();
        win.webContents.send('opensky:ui_action', {action}); } };
    tray.setContextMenu(Menu.buildFromTemplate([
      {label:'Show / hide opensky', click:toggleWindow},
      {label:'Start / stop stream', click:()=>uiAction('stream-toggle')},
      {label:'Run self-test', click:()=>uiAction('self-test')},
      {label:'First-run setup', click:()=>uiAction('firstrun')},
      {label:'Session history', click:()=>uiAction('history')},
      {label:'Settings', click:()=>uiAction('settings')},
      {label:'Keyboard shortcuts', click:()=>uiAction('shortcuts')},
      {label:'Check for updates', click:()=>uiAction('check-updates')},
      {type:'separator'},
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
// OPENSKY_CAPTURE_WIDTH (default 960, ultra 768); JPEG quality
// OPENSKY_JPEG_QUALITY (default 0.6, ultra 0.5); bitmap kept for diff.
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
    dashboard:{stream:streamCache.stats(), latency:latency.last(), speed:speed.latencyStats.stats(), ultra:ultra.status(process.env), brain:providers.configuredProviders(), opencode:r.opencode||null,
      working:safety.isWorking(), queue:queue.size, displays:listDisplays(),
      watch:watcher.stats(), performance:{startup:performanceMod.startupStats(), memory:performanceMod.memoryStats(), idle:idleGuard.stats()}, undo:undoStack.describe(), settings:appSettings, session:restoredSession, pipeline:activePipeline?activePipeline.stats():null}};
});
// Live screen stream: renderer getDisplayMedia video track -> sampled
// frames over IPC -> ScreenStreamCache. Privacy: only while user-started,
// auto-stops on takeover/Stop/quit, frames in memory only.
ipcMain.handle('opensky:stream_start', ()=>{
  const stats = streamCache.start(); // refreshes ultra config first
  audit(ROOT,{event:'stream_start', target_fps:stats.target_fps,
    ultra:stats.ultra, adaptive_fps:stats.adaptive_fps,
    frame_width:stats.frame_width, jpeg_quality:stats.jpeg_quality});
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
  if(!geminiLive.preferred()) return {ok:false,
    message:'Gemini Live off: set GEMINI_API_KEY (ultra prefers Live) or OPENSKY_GEMINI_LIVE=1 + GEMINI_API_KEY in .env, restart.'};
  try{ const c = liveClient(opts && opts.audioReply); await c.connect();
    c.startKeepAlive(ultra.resolveConfig(process.env).keepAliveMs);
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
ipcMain.handle('opensky:live_status', ()=> geminiLive.preferred()
  ? {ok:true, preferred:true, warm:geminiLive.isWarm(), status:liveClient().status()}
  : {ok:false, message:'Gemini Live off (ultra + GEMINI_API_KEY, or OPENSKY_GEMINI_LIVE=1 + GEMINI_API_KEY)'});
ipcMain.handle('opensky:stream_stats', ()=> streamCache.stats());

ipcMain.handle('opensky:settings_get', ()=>({ok:true, settings:appSettings,
  profiles:settingsMod.PROFILES, onboarding:settingsMod.onboardingSteps(appSettings),
  session:restoredSession}));
ipcMain.handle('opensky:settings_set', (_e,patch)=>{
  const saved = settingsMod.saveSettings(ROOT, patch||{});
  applySettings(saved, {patch:patch||{}}); saveSession();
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
// --- v1.0.0 UI wiring: first-run / errors / history / backup / preview /
// autostart. Core modules (src/agent/firstrun.js etc.) are loaded
// defensively: if absent or their API differs, real local fallbacks run
// (env + PATH detection only — LIVE ONLY, no invented state).
function optionalRequire(name){
  try{ return require('./agent/'+name); }
  catch(e){ if(e.code!=='MODULE_NOT_FOUND') console.warn(name+' unavailable:', e.message);
    return null; }
}
const firstrunCore = optionalRequire('firstrun');
const errorsCore = optionalRequire('errors');
const historyCore = optionalRequire('history');
const backupCore = optionalRequire('backup');
const previewCore = optionalRequire('preview');
const autostartCore = optionalRequire('autostart');
const selftestCore = optionalRequire('selftest');
async function callCore(mod, names, args){
  if(!mod) return undefined;
  for(const n of names){
    if(typeof mod[n]==='function'){
      try{ return await mod[n](...(args||[])); }
      catch(e){ console.warn('core '+n+' failed, using fallback:', e.message); return undefined; }
    }
  }
  if(typeof mod==='function' && names.includes('default')){
    try{ return await mod(...(args||[])); }catch(_){ return undefined; }
  }
  return undefined;
}
function onPath(cmd){
  const dirs=String(process.env.PATH||'').split(path.delimiter).filter(Boolean);
  const exts=process.platform==='win32'
    ? String(process.env.PATHEXT||'.EXE;.CMD;.BAT').split(';') : [''];
  for(const d of dirs) for(const ext of exts){
    try{ if(fs.existsSync(path.join(d, cmd+ext.toLowerCase())) ||
            fs.existsSync(path.join(d, cmd+ext))) return true; }catch(_){}
  }
  return false;
}
function portalGuide(){
  if(process.platform==='win32') return 'Windows permissions: Settings → Privacy & security → '+
    'Microphone (allow opensky/Electron) for push-to-talk; screen capture needs no portal, '+
    'but a locked/UAC secure desktop cannot be captured or clicked.';
  if(process.platform==='darwin') return 'macOS permissions: System Settings → Privacy & '+
    'Security → Screen Recording + Accessibility + Microphone — allow opensky, then restart it.';
  return 'Linux/Wayland portal: screen capture goes through xdg-desktop-portal — grant the '+
    'permission prompt and install your compositor backend (e.g. xdg-desktop-portal-hyprland '+
    'on Hyprland, xdg-desktop-portal-gnome on GNOME). X11 needs no portal. Hands need ydotool '+
    '(daemon + /dev/uinput) on Wayland or xdotool on X11.';
}
function brainConfigured(){
  return !!(process.env.GEMINI_API_KEY || process.env.OPENROUTER_API_KEY ||
    process.env.OPENAI_API_KEY || process.env.OPENSKY_LOCAL==='1' || onPath('opencode'));
}
function firstrunFallback(){
  const win=process.platform==='win32', mac=process.platform==='darwin';
  const hands = win||mac ? {ok:true, detail:'built-in OS hands backend'}
    : onPath('ydotool') ? {ok:true, detail:'ydotool found on PATH'}
    : onPath('xdotool') ? {ok:true, detail:'xdotool found (X11/XWayland apps)'}
    : {ok:false, detail:'no ydotool/xdotool on PATH',
       hint:'Install ydotool (Wayland) or xdotool (X11), or cua-driver',
       copy: win?'': 'sudo pacman -S ydotool  # or: sudo apt install ydotool xdotool'};
  const checks=[
    {id:'brain', label:'Brain (live model)', ok:brainConfigured(),
     detail:brainConfigured()?'configured via env/OpenCode/local'
       :'brain not configured — add GEMINI_API_KEY or install OpenCode',
     hint:'Add GEMINI_API_KEY to .env, or install OpenCode CLI and run /connect',
     copy:'GEMINI_API_KEY=your-key-here  # in .env, then restart opensky'},
    {id:'hands', label:'Hands (click/type backend)', ...hands},
    {id:'screen', label:'Screen capture / portal', ok:win, warn:!win,
     detail:win?'desktopCapturer, no portal needed'
       :'portal permission is granted at first capture — run self-test / stream to trigger it',
     hint:portalGuide()},
    {id:'mic', label:'Microphone (push-to-talk)', ok:false, warn:true,
     detail:'permission is granted by the OS at first mic use; typing always works',
     hint:portalGuide()},
    {id:'opencode', label:'OpenCode CLI (free models)', ok:onPath('opencode'),
     detail:onPath('opencode')?'found on PATH':'not on PATH (optional if a key is set)',
     hint:'Install OpenCode CLI, then run: opencode  →  /connect', copy:'opencode'},
    {id:'tesseract', label:'tesseract OCR (optional)', ok:onPath('tesseract'),
     detail:onPath('tesseract')?'found on PATH':'not installed — OCR grounding unavailable',
     hint:'Install tesseract for OCR text grounding',
     copy:win?'winget install UB-Mannheim.TesseractOCR':'sudo pacman -S tesseract  # or: sudo apt install tesseract-ocr'},
    {id:'agent-browser', label:'agent-browser (optional)', ok:onPath('agent-browser'),
     detail:onPath('agent-browser')?'found on PATH':'not installed — browser skill limited',
     hint:'Install agent-browser for full browser control', copy:'npm install -g agent-browser'},
    {id:'live-only', label:'Live-only mode',
     ok:process.env.OPENSKY_ALLOW_MOCK!=='1',
     detail:process.env.OPENSKY_ALLOW_MOCK==='1'
       ?'OPENSKY_ALLOW_MOCK=1 (dev only) — mock planner allowed'
       :'OPENSKY_LIVE_ONLY=1 (default) — real brain or honest error, never invented results'},
  ];
  const passed=checks.filter(c=>c.ok).length;
  return {ok:true, source:'fallback', platform:process.platform,
    brainConfigured:brainConfigured(), checks,
    readiness:Math.round(100*passed/checks.length),
    portalGuide:portalGuide()};
}
ipcMain.handle('opensky:firstrun_status', async ()=>{
  const core=await callCore(firstrunCore,
    ['checkDependencies','status','check','run','getStatus','firstRunStatus','readiness','default'],
    [{root:ROOT, env:process.env, platform:process.platform, settings:appSettings}]);
  if(core && Array.isArray(core.dependencies)) // real firstrun.js shape
    return {ok:true, source:'core', platform:core.platform,
      readiness:core.score, summary:core.summary,
      brainConfigured:!!(core.brain&&core.brain.configured),
      checks:core.dependencies.filter(d=>d.status!=='not-applicable').map(d=>({
        id:d.id, label:d.label, ok:d.status==='found',
        warn:d.status!=='found' && d.level!=='required',
        detail:d.found||d.purpose||'',
        hint:(d.installCommands||[]).join('  ·  '),
        copy:(d.installCommands||[])[0]||''})),
      portalGuide:(core.permissions||[])
        .map(g=>g.title+':\n'+(g.steps||[]).map(x=>'• '+x).join('\n')).join('\n\n')
        || portalGuide()};
  if(core && (core.checks||core.items))
    return {ok:true, source:'core', portalGuide:portalGuide(),
      brainConfigured:brainConfigured(), ...core};
  return firstrunFallback();
});
ipcMain.handle('opensky:self_test', async ()=>{
  const r=await callCore(selftestCore, ['runSelfTest','run','selfTest'],
    [{root:ROOT, env:process.env}]);
  if(r) return {ok:!!r.ok, ...r};
  return {ok:false, overall:'fail',
    message:'Self-test module unavailable in this build. Nothing was checked.'};
});
function explainErrorFallback(message){
  const m=String(message||'');
  if(/429|rate.?limit|quota/i.test(m)) return {title:'The brain is rate-limited',
    hint:'Wait a bit, or add another provider key / install OpenCode, then Retry.'};
  if(/portal|permission|denied|not allowed/i.test(m)) return {title:'Permission needed',
    hint:'Grant the screen/mic permission prompt (see setup 🚀 guide), then Retry.'};
  if(/brain not configured|GEMINI_API_KEY|no.*api.?key/i.test(m))
    return {title:'Brain not configured',
      hint:'Add GEMINI_API_KEY to .env or install OpenCode CLI and /connect, then restart.'};
  if(/network|fetch|ECONN|timeout|timed out/i.test(m)) return {title:'Network problem',
    hint:'Check your connection, then Retry.'};
  if(/not found|no such|missing|ENOENT/i.test(m)) return {title:'Something it needs is missing',
    hint:'Open setup (🚀): the checklist shows the real missing dependency + install hint.'};
  return {title:'That did not work',
    hint:'Nothing was claimed done. Fix the cause, then Retry re-runs your last task.'};
}
ipcMain.handle('opensky:error_explain', async (_e, message)=>{
  const core=await callCore(errorsCore,
    ['translateError','explain','classify','friendly','humanize','describe','default'],
    [String(message||'')]);
  if(core && (core.title||core.hint||core.fix))
    return {ok:true, source:'core', title:core.title||'That did not work',
      hint:core.hint||[core.explanation, core.fix&&('Fix: '+core.fix)]
        .filter(Boolean).join(' '),
      retryable:core.retryable, message:String(message||'')};
  return {ok:true, source:'fallback', ...explainErrorFallback(message),
    message:String(message||'')};
});
// Real session history: core history.js if present, else in-memory real runs.
const historyFallback=[];
let historyStoreCache=null, historyStoreRoot=null;
function historyStore(){
  if(!historyCore || typeof historyCore.createHistoryStore!=='function') return null;
  if(!historyStoreCache || historyStoreRoot!==ROOT){
    historyStoreCache=historyCore.createHistoryStore(ROOT);
    historyStoreRoot=ROOT;
  }
  return historyStoreCache;
}
function recordHistory(prompt, summary, brain){
  const entry={prompt:String(prompt).slice(0,500),
    summary:String(summary||'').slice(0,500), brain:brain||'',
    at:new Date().toISOString()};
  historyFallback.unshift(entry); historyFallback.splice(200);
  try{ const store=historyStore();
    if(store) store.record({...entry, message:entry.summary, ok:true});
  }catch(e){ console.warn('history record failed:', e.message); }
  return entry;
}
ipcMain.handle('opensky:history_list', async (_e, query)=>{
  const q=String(query||'').toLowerCase();
  let coreItems=null;
  try{ const store=historyStore();
    if(store) coreItems=String(query||'').trim()
      ? store.search(String(query), {limit:50}) : store.list({limit:50});
  }catch(e){ console.warn('history list failed:', e.message); }
  if(Array.isArray(coreItems) && coreItems.length)
    return {ok:true, source:'core',
      items:coreItems.map(i=>({...i, summary:i.summary||i.message||''}))};
  const items=historyFallback.filter(i=>!q ||
    (i.prompt+' '+i.summary).toLowerCase().includes(q));
  return {ok:true, source:'fallback', items,
    message:items.length?'':'No sessions yet'};
});
function stripSecrets(obj){
  if(Array.isArray(obj)) return obj.map(stripSecrets);
  if(obj && typeof obj==='object'){
    const out={};
    for(const [k,v] of Object.entries(obj)){
      if(/key|token|secret|password|credential/i.test(k)) continue;
      out[k]=stripSecrets(v);
    }
    return out;
  }
  return obj;
}
ipcMain.handle('opensky:settings_export', async ()=>{
  const core=await callCore(backupCore,
    ['exportBundle','exportSettings','backup','createBackup','export','serialize'],
    [{settings:appSettings, appVersion:app.getVersion()}]);
  const data=stripSecrets(core || {
    app:'opensky', version:app.getVersion(),
    exportedAt:new Date().toISOString(), settings:appSettings});
  audit(ROOT,{event:'settings_export', source:core?'core':'fallback'});
  return {ok:true, source:core?'core':'fallback', data,
    message:'Settings exported (no secrets included).'};
});
ipcMain.handle('opensky:settings_import', async (_e, payload)=>{
  try{
    // Real backup.js bundles carry kind/version; plain settings JSON
    // (older export) goes through the fallback path below.
    const core=(payload && payload.kind)
      ? await callCore(backupCore,
          ['importBundle','importSettings','restore','importBackup','import'],
          [payload, {root:ROOT, currentVersion:app.getVersion()}])
      : undefined;
    if(core){
      if(!core.ok) return {ok:false,
        message:core.message||'Import failed. Nothing changed.'};
      if(core.settings){ applySettings(core.settings); saveSession(); }
      audit(ROOT,{event:'settings_import', source:'core'});
      return {ok:true, source:'core', settings:appSettings,
        message:core.message||'Settings imported.'};
    }
    const incoming=stripSecrets((payload&&payload.settings)||payload||{});
    if(!incoming || typeof incoming!=='object' || !Object.keys(incoming).length)
      return {ok:false, message:'Import failed: no settings found in that file. Nothing changed.'};
    const saved=settingsMod.saveSettings(ROOT, {...appSettings, ...incoming});
    applySettings(saved); saveSession();
    audit(ROOT,{event:'settings_import', source:'fallback',
      keys:Object.keys(incoming)});
    return {ok:true, source:'fallback', settings:appSettings,
      message:'Settings imported (secrets in the file were ignored).'};
  }catch(e){ return {ok:false, message:'Import failed: '+e.message+'. Nothing changed.'}; }
});
function autostartDesktopFile(){
  return path.join(app.getPath('home'), '.config', 'autostart', 'opensky.desktop');
}
function autostartOpts(){
  return {platform:process.platform, home:app.getPath('home'),
    execPath:process.execPath, args:app.isPackaged?[]:[APP_ROOT]};
}
async function autostartState(){
  const core=await callCore(autostartCore, ['status','get','isEnabled','enabled'],
    [autostartOpts()]);
  if(core!==undefined)
    return {ok:true, source:'core',
      enabled:!!(typeof core==='boolean'?core:(core.enabled!==undefined?core.enabled:core.on)),
      message:(core&&core.message)||''};
  if(process.platform==='linux')
    return {ok:true, source:'fallback', enabled:fs.existsSync(autostartDesktopFile()),
      message:'Linux autostart via ~/.config/autostart/opensky.desktop'};
  try{ const s=app.getLoginItemSettings();
    return {ok:true, source:'fallback', enabled:!!s.openAtLogin,
      message:'Login item via OS settings'};
  }catch(e){ return {ok:false, enabled:false, message:'Autostart unavailable: '+e.message}; }
}
ipcMain.handle('opensky:autostart_get', ()=>autostartState());
ipcMain.handle('opensky:autostart_set', async (_e, on)=>{
  const want=!!on;
  const core=await callCore(autostartCore, [want?'enable':'disable'],
    [autostartOpts()]);
  if(core!==undefined){
    if(core.ok===false) return {ok:false, enabled:!want,
      message:core.message||'Autostart change failed.'};
    audit(ROOT,{event:'autostart_set', enabled:want, source:'core'});
    const st=await autostartState();
    return {...st, message:(core&&core.message)||('Autostart '+(want?'on':'off')+'.')};
  }
  try{
    if(process.platform==='linux'){
      const file=autostartDesktopFile();
      if(want){
        fs.mkdirSync(path.dirname(file), {recursive:true});
        const exec=app.isPackaged ? '"'+process.execPath+'"'
          : '"'+process.execPath+'" "'+APP_ROOT+'"';
        fs.writeFileSync(file, '[Desktop Entry]\nType=Application\nName=opensky\n'+
          'Exec='+exec+'\nX-GNOME-Autostart-enabled=true\n');
      } else if(fs.existsSync(file)) fs.unlinkSync(file);
    } else {
      app.setLoginItemSettings({openAtLogin:want,
        path:process.execPath, args:app.isPackaged?[]:[APP_ROOT]});
    }
    audit(ROOT,{event:'autostart_set', enabled:want, source:'fallback'});
    return {ok:true, source:'fallback', enabled:want,
      message:'Autostart '+(want?'on — opensky will start at login':'off')+'.'};
  }catch(e){ return {ok:false, enabled:!want,
    message:'Autostart change failed: '+e.message}; }
});
// Risky preview: classify send/delete/pay/close, ghost marker on screen,
// confirm card in renderer — always before execution, via approval flow.
function previewFallback(step){
  const t=((step&&step.action)||'')+' '+((step&&step.label)||'');
  const kind=/\b(send|post|reply|message)\b/i.test(t)?'send'
    :/\b(delete|trash|remove)\b/i.test(t)?'delete'
    :/\b(pay|buy|checkout|purchase)\b/i.test(t)?'pay'
    :/\b(close|quit|kill)\b/i.test(t)?'close':null;
  if(!kind) return {risky:false, kind:null};
  return {risky:true, kind,
    title:'About to '+kind,
    detail:'opensky is about to '+kind+': '+((step&&step.label)||(step&&step.action)||'')+
      '. Ghost marker shows where; nothing happens until you confirm.',
    confirmLabel:'Yes, '+kind,
    ghost:(typeof (step&&step.x)==='number' && typeof (step&&step.y)==='number')
      ? {x:step.x, y:step.y} : null};
}
async function previewRisky(step){
  const core=await callCore(previewCore,
    ['previewStep','preview','classify','previewAction','describe','assess'],
    [step||{}]);
  const cls=core && (core.classification||core);
  const corePreview=(cls && cls.risky!==undefined)
    ? {source:'core', risky:!!cls.risky, kind:cls.category||cls.kind||null,
       title:cls.category?('About to '+cls.category):'Risky action',
       detail:cls.confirmPrompt||cls.reason||'',
       confirmLabel:cls.category?('Yes, '+cls.category):'Yes, do it'}
    : null;
  const fallback=previewFallback(step);
  const preview=(corePreview && corePreview.risky) ? corePreview
    : fallback.risky ? {source:'fallback', ...fallback}
    : corePreview || {source:'fallback', ...fallback};
  if(preview.risky){
    const g=preview.ghost||{};
    const x=typeof g.x==='number'?g.x:(typeof (step&&step.x)==='number'?step.x:undefined);
    const y=typeof g.y==='number'?g.y:(typeof (step&&step.y)==='number'?step.y:undefined);
    if(process.env.OPENSKY_GHOST_CURSOR!=='off')
      try{ showTeachOverlay(preview.detail||preview.title||'Risky action — confirm in the pill',
        x, y, {shape:'ghost'}); }catch(_){}
    audit(ROOT,{event:'risky_preview', kind:preview.kind||null,
      action:(step&&step.action)||null});
  }
  return preview;
}
ipcMain.handle('opensky:preview_risky', async (_e, step)=>
  ({ok:true, preview:await previewRisky(step||{})}));
ipcMain.handle('opensky:perf_budget', ()=>{
  const stream=streamCache.stats(), sp=speed.latencyStats.stats();
  const mem=performanceMod.memoryStats();
  const u=ultra.status(process.env);
  const fps=stream.active?stream.measured_fps:null;
  const brainMs=sp.last_brain_ms;
  const warn=(fps!=null&&stream.target_fps&&fps<stream.target_fps*0.6)||
             (brainMs!=null&&brainMs>8000)||mem.over_cap;
  const p50=sp.brain_p50_ms, p95=sp.brain_p95_ms;
  return {ok:!warn, warn, fps, targetFps:stream.target_fps||null,
    currentFps:stream.current_fps||null, adaptiveFps:!!stream.adaptive_fps,
    brainMs:brainMs==null?null:brainMs,
    brainP50Ms:p50, brainP95Ms:p95, latencyStatus:sp.latency_status,
    ultra:u, memoryMb:mem.rss_mb, capMb:mem.cap_mb,
    line:'budget '+(warn?'⚠ warn':'✓ ok')+
      ' · ultra '+(u.enabled?'on':'off')+
      ' · fps '+(fps==null?'stream off':fps+'/'+(stream.target_fps||'—')+
        (stream.adaptive_fps?' adaptive '+stream.fps_min+'-'+stream.fps_max:''))+
      ' · brain '+(brainMs==null?'p50/p95 unknown (no task yet)'
        :'p50 '+p50+'ms p95 '+p95+'ms')+
      ' · memory '+mem.rss_mb+'MB / '+mem.cap_mb+'MB cap'};
});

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
    const preview = await previewRisky(step); // ghost + confirm, before anything runs
    return {step, ok:false, verified:false, needsApproval:true, approvalId:id, preview,
      message:'Waiting for your approval.'};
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
    const summary = honestSummary(results);
    recordHistory(String(prompt), summary, brain);
    return { brain, attempts, results, summary, queue: queue.size,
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
    await previewRisky(step); // ghost marker again, right before execution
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
  // Ultra warm-up on start: Gemini Live WS connect + keep-alive and
  // OpenCode serve (when ultra+key / binary present), plus provider
  // prefetch. Background only; failures are audited, never faked.
  providers.warmup().then((r)=>{
    audit(ROOT,{event:'ultra_warmup', ultra:!!r.ultra,
      status:r.warmup && r.warmup.status,
      live:r.warmup && r.warmup.live && r.warmup.live.status,
      opencode:r.warmup && r.warmup.opencode && r.warmup.opencode.status});
  }).catch(()=>{});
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
