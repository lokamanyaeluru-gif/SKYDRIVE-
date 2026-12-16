'use strict';
const { contextBridge, ipcRenderer } = require('electron');
contextBridge.exposeInMainWorld('opensky', {
  run: (prompt, meta)=>ipcRenderer.invoke('opensky:run', prompt, meta),
  preplan: (interim)=>ipcRenderer.invoke('opensky:preplan', interim),
  approve: (id, approved)=>ipcRenderer.invoke('opensky:approve', id, approved),
  stop: ()=>ipcRenderer.invoke('opensky:stop'),
  takeover: (reason)=>ipcRenderer.invoke('opensky:takeover', reason),
  status: ()=>ipcRenderer.invoke('opensky:status'),
  observeScreen: ()=>ipcRenderer.invoke('opensky:observe_screen'),
  streamStart: ()=>ipcRenderer.invoke('opensky:stream_start'),
  streamStop: ()=>ipcRenderer.invoke('opensky:stream_stop'),
  streamFrame: (frame)=>ipcRenderer.invoke('opensky:stream_frame', frame),
  streamStats: ()=>ipcRenderer.invoke('opensky:stream_stats'),
  resize: (expanded)=>ipcRenderer.invoke('opensky:resize', expanded),
  onTakeover: (cb)=>ipcRenderer.on('opensky:takeover', (_e, reason)=>cb(reason)),
  onStream: (cb)=>ipcRenderer.on('opensky:stream', (_e, stats)=>cb(stats))
});
