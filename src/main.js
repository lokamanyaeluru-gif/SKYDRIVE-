'use strict';
const { app, BrowserWindow, ipcMain, shell, globalShortcut, screen, Tray, Menu, nativeImage } = require('electron');
const fs = require('fs'); const path = require('path');
const planner = require('./agent/planner');
const tools = require('./agent/tools');
const safety = require('./agent/safety');
const { audit } = require('./agent/audit');
const { loadEnv } = require('./agent/config');
const { TaskQueue, runSteps } = require('./agent/queue');
const { verifyResult, honestSummary, visualCheck } = require('./agent/verify');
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
  win.once('ready-to-show', ()=>win.show());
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
function showTeachOverlay(text, x, y){
  if(overlay && !overlay.isDestroyed()) overlay.close();
  const b = screen.getPrimaryDisplay().bounds;
  overlay = new BrowserWindow({width:b.width, height:b.height, x:b.x, y:b.y, frame:false, transparent:true, alwaysOnTop:true, focusable:false, skipTaskbar:true,
    webPreferences:{contextIsolation:true, nodeIntegration:false}});
  overlay.setAlwaysOnTop(true, 'screen-saver');
  overlay.setIgnoreMouseEvents(true, {forward:true});
  overlay.on('closed', ()=>{ overlay=null; });
  const q = {text:String(text||'Look here')};
  if(typeof x==='number') q.x = String(x); if(typeof y==='number') q.y = String(y);
  overlay.loadFile(path.join(__dirname,'renderer','overlay.html'), {query:q});
  setTimeout(()=>{ if(overlay && !overlay.isDestroyed()) overlay.close(); }, 6000);
}
const ctx = () => ({ root: ROOT, openExternal:(u)=>shell.openExternal(u), showTeachOverlay });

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
    const p = screen.getCursorScreenPoint();
    const moved = Math.hypot(p.x-cursorStart.x, p.y-cursorStart.y);
    if(Date.now() > cursorGraceUntil && moved > 40){
      safety.takeover('mouse moved — you took over');
      pending.clear();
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
ipcMain.handle('opensky:stop', ()=>{
  safety.requestStop('stop button / Esc'); pending.clear();
  audit(ROOT,{event:'stop', reason:safety.stopReason()}); return {ok:true};
});
ipcMain.handle('opensky:takeover', (_e, reason)=>{
  const hit = safety.takeover(reason || 'input activity');
  if(hit){ pending.clear(); audit(ROOT,{event:'takeover', reason:safety.stopReason()}); }
  return {ok:true, aborted:safety.isAborted()};
});
ipcMain.handle('opensky:status', async ()=>{
  const r = await tools.execute({action:'status'}, ctx());
  return {...r, queue: queue.size, working: safety.isWorking()};
});

async function executeOne(step){
  if(safety.needsApproval(step)){
    const id = String(++seq); pending.set(id, step);
    return {step, ok:false, verified:false, needsApproval:true, approvalId:id, message:'Waiting for your approval.'};
  }
  try{
    const before = null; // live-vision observer plugs in here (ctx.observe)
    const r = verifyResult(step, await tools.execute(step, ctx()));
    const visual = await visualCheck(ctx(), before);
    audit(ROOT,{event:'tool', action:step.action, ok:r.ok, verified:r.verified});
    return {step, ...r, visual};
  }catch(err){ return {step, ok:false, verified:false, message:String(err.message||err)}; }
}

// FIFO: tasks queue in order; parallel steps swarm (cursor serialised).
ipcMain.handle('opensky:run', (_e, prompt)=> queue.enqueue(String(prompt), async ()=>{
  safety.clearStop(); safety.setWorking(true); startTakeoverWatch();
  try{
    const { steps, brain, attempts } = await planner.plan(prompt);
    audit(ROOT,{event:'plan', brain, prompt:String(prompt).slice(0,300), steps:steps.map(s=>s.action)});
    const results = await runSteps(steps, executeOne, ()=>safety.isAborted());
    return { brain, attempts, results, summary: honestSummary(results), queue: queue.size };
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
    const r = verifyResult(step, await tools.execute(step, ctx()));
    audit(ROOT,{event:'tool', action:step.action, ok:r.ok, verified:r.verified, approved:true});
    return r;
  }catch(err){ return {ok:false, verified:false, message:String(err.message||err)}; }
  finally{ safety.setWorking(false); stopTakeoverWatch(); }
});

// One pill only: a second launch (double-click on Windows) focuses the first.
if(!app.requestSingleInstanceLock()) app.quit();
app.on('second-instance', ()=>{ if(win){ win.show(); win.focus(); } });
if(process.platform==='win32') app.setAppUserModelId('com.lokamanya.opensky');

app.whenReady().then(()=>{
  initDataRoot();
  createWindow(); createTray();
  if(!globalShortcut.register('CommandOrControl+Alt+Space', toggleWindow))
    console.warn('Ctrl+Alt+Space is taken by another app; use the tray / pill click.');
  if(!globalShortcut.register('CommandOrControl+Alt+Escape', ()=>{
    safety.requestStop('global emergency shortcut'); pending.clear();
    audit(ROOT,{event:'stop', reason:safety.stopReason()});
    if(win) win.webContents.send('opensky:takeover', safety.stopReason());
  })) console.warn('Ctrl+Alt+Esc is taken by another app; Esc in the pill still stops.');
  app.on('activate', ()=>{ if(BrowserWindow.getAllWindows().length===0) createWindow(); });
});
app.on('will-quit', ()=>{ globalShortcut.unregisterAll(); if(tray) tray.destroy(); });
app.on('window-all-closed', ()=>{ if(process.platform!=='darwin') app.quit(); });
