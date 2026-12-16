'use strict';
const { contextBridge, ipcRenderer } = require('electron');
contextBridge.exposeInMainWorld('opensky', {
  run: (prompt)=>ipcRenderer.invoke('opensky:run', prompt),
  approve: (id, approved)=>ipcRenderer.invoke('opensky:approve', id, approved),
  stop: ()=>ipcRenderer.invoke('opensky:stop'),
  takeover: (reason)=>ipcRenderer.invoke('opensky:takeover', reason),
  status: ()=>ipcRenderer.invoke('opensky:status'),
  observeScreen: ()=>ipcRenderer.invoke('opensky:observe_screen'),
  resize: (expanded)=>ipcRenderer.invoke('opensky:resize', expanded),
  onTakeover: (cb)=>ipcRenderer.on('opensky:takeover', (_e, reason)=>cb(reason))
});
