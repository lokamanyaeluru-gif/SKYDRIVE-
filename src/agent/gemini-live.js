'use strict';
// Gemini Live full duplex (optional, env-gated OPENSKY_GEMINI_LIVE=1).
// WebSocket BidiGenerateContent: setup -> setupComplete -> realtimeInput
// audio (16k PCM mic) + video frames + text together -> serverContent
// text (action JSON / transcript) + audio (24k PCM, playback only when
// voice reply is enabled — silent by default). Session resumption:
// server sessionResumptionUpdate handle is stored and replayed on
// reconnect (goAway / socket drop) with backoff. Barge-in: client sends
// activityStart / stops playback queue; server interrupted flag clears
// pending audio. Any failure throws and providers.js falls back to
// Gemini Flash REST / OpenCode. API key only in wss URL, never logged.
const { FrameDeduper } = require('./speed');
const audio = require('./audio');
const ultra = require('./ultra');

const ENDPOINT = 'wss://generativelanguage.googleapis.com/ws/google.ai.generativelanguage.v1beta.GenerativeService.BidiGenerateContent';
function enabled(env){
  env = env || process.env;
  const v = String(env.OPENSKY_GEMINI_LIVE || '').toLowerCase().trim();
  return ['1','on','true','yes'].includes(v) && !!env.GEMINI_API_KEY;
}
// Ultra preference: ultra on (default with GEMINI_API_KEY) prefers
// Gemini Live for vision, unless OPENSKY_GEMINI_LIVE=0 explicitly.
// enabled() above stays the explicit-flag check; preferred() is the
// ultra-aware one providers/main consult.
function preferred(env){
  env = env || process.env;
  return enabled(env) || ultra.livePreferred(env);
}
function audioReplyEnabled(env){
  env = env || process.env;
  return ['1','on','true','yes'].includes(
    String(env.OPENSKY_LIVE_AUDIO_REPLY || '').toLowerCase().trim());
}
const DEFAULT_MODEL = 'gemini-2.5-flash-native-audio-preview-12-2025';
function normalizeModel(m){
  m = String(m || '').trim();
  return m.startsWith('models/') ? m : 'models/'+m;
}
// Model fallback list (v1.0): OPENSKY_GEMINI_LIVE_MODELS is a comma list
// tried in order on setup/model errors; else the single
// OPENSKY_GEMINI_LIVE_MODEL (or the default). Deduped, order preserved.
function modelList(env){
  env = env || process.env;
  const raw = String(env.OPENSKY_GEMINI_LIVE_MODELS || '').trim();
  const items = raw ? raw.split(',') : [env.OPENSKY_GEMINI_LIVE_MODEL || DEFAULT_MODEL];
  const out = [];
  for(const item of items){
    const m = normalizeModel(item);
    if(String(item).trim() && !out.includes(m)) out.push(m);
  }
  return out.length ? out : [normalizeModel(DEFAULT_MODEL)];
}
function modelName(env, index){
  const list = modelList(env);
  return list[Math.min(Math.max(0, index || 0), list.length - 1)];
}
function isModelSetupError(err){
  const t = String((err && err.message) || err || '');
  return /setup|model|not found|unsupported|invalid|404|400|permission.*model/i.test(t);
}
function buildSetup(env, systemText, opts){
  env = env || process.env; opts = opts || {};
  const wantAudio = opts.audioReply != null ? !!opts.audioReply : audioReplyEnabled(env);
  const setup = {model:opts.model ? normalizeModel(opts.model) : modelName(env),
    generationConfig:{responseModalities: wantAudio ? ['AUDIO'] : ['TEXT'], temperature:0},
    inputAudioTranscription:{},
    outputAudioTranscription:{},
    sessionResumption: opts.resumeHandle ? {handle:opts.resumeHandle} : {},
    contextWindowCompression:{slidingWindow:{}}};
  if(systemText) setup.systemInstruction = {parts:[{text:systemText}]};
  if(wantAudio && env.OPENSKY_LIVE_VOICE)
    setup.generationConfig.speechConfig = {voiceConfig:{prebuiltVoiceConfig:{voiceName:env.OPENSKY_LIVE_VOICE}}};
  return {setup};
}
function buildFrameMessage(frame, text, audioPart){
  const realtimeInput = {};
  const m = String((frame && frame.dataUrl) || '').match(/^data:([^;]+);base64,(.+)$/);
  if(m) realtimeInput.video = {mimeType:m[1], data:m[2]};
  if(audioPart && audioPart.data)
    realtimeInput.audio = {mimeType:audioPart.mimeType || `audio/pcm;rate=${audio.INPUT_RATE}`,
      data:audioPart.data};
  if(text) realtimeInput.text = String(text);
  return {realtimeInput};
}
function buildAudioMessage(audioPart){
  return {realtimeInput:{audio:{mimeType:audioPart.mimeType || `audio/pcm;rate=${audio.INPUT_RATE}`,
    data:audioPart.data}}};
}
function buildActivityMessage(kind){
  // Manual activity signals for barge-in / push-to-talk boundaries.
  return kind === 'end'
    ? {realtimeInput:{activityEnd:{}}}
    : {realtimeInput:{activityStart:{}}};
}
function parseServerMessage(raw){
  let j; try{ j = typeof raw==='string' ? JSON.parse(raw) : JSON.parse(String(raw)); }
  catch(_){ return {type:'unparseable'}; }
  if(j.setupComplete) return {type:'setupComplete'};
  if(j.sessionResumptionUpdate){
    const u = j.sessionResumptionUpdate;
    return {type:'sessionResumptionUpdate', handle:u.newHandle || u.handle || null,
      resumable:u.resumable !== false};
  }
  if(j.goAway) return {type:'goAway', timeLeft:j.goAway.timeLeft || null};
  const sc = j.serverContent || j.server_content;
  if(sc){
    const parts = (sc.modelTurn && sc.modelTurn.parts) || [];
    const text = parts.map(p=>p.text||'').join('');
    const audioParts = parts
      .filter(p=>p.inlineData && /^audio\//.test(p.inlineData.mimeType||''))
      .map(p=>({mimeType:p.inlineData.mimeType, data:p.inlineData.data}));
    return {type:'serverContent', text, audioParts,
      inputTranscript:(sc.inputTranscription && sc.inputTranscription.text) || '',
      outputTranscript:(sc.outputTranscription && sc.outputTranscription.text) || '',
      turnComplete:!!sc.turnComplete, interrupted:!!sc.interrupted,
      generationComplete:!!sc.generationComplete};
  }
  if(j.error) return {type:'error', error:String(j.error.message || JSON.stringify(j.error)).slice(0,300)};
  return {type:Object.keys(j)[0] || 'unknown'};
}

class GeminiLiveClient {
  constructor(env, opts){
    this.env = env || process.env; this.opts = opts || {};
    this.ws = null; this.ready = null; this.pending = null;
    this.deduper = new FrameDeduper();
    this.systemText = this.opts.systemText || null;
    this.resumeHandle = this.opts.resumeHandle || null;
    this.reconnects = 0;
    this.maxReconnects = this.opts.maxReconnects == null
      ? Number(this.env.OPENSKY_LIVE_MAX_RECONNECTS || 3) : this.opts.maxReconnects;
    this.backoffMs = this.opts.backoffMs == null ? 500 : this.opts.backoffMs;
    this.onAudio = this.opts.onAudio || null;         // (audioPart)=>{}
    this.onTranscript = this.opts.onTranscript || null; // ({input,output})=>{}
    this.onInterrupted = this.opts.onInterrupted || null;
    this.audioReply = this.opts.audioReply; // undefined = env decides
    this.closedByUser = false;
    this.models = this.opts.models && this.opts.models.length
      ? this.opts.models.map(normalizeModel) : modelList(this.env);
    this.modelIndex = 0;
    this.triedModels = [];
    this.stats = {audioChunksSent:0, framesSent:0, audioPartsReceived:0, interrupts:0};
    this.keepAliveTimer = null;
    this.keepAlive = {running:false, intervalMs:null, pings:0, checks:0, lastPingAt:null};
  }
  get model(){ return this.models[this.modelIndex]; }
  // Try models in order: a setup/model error (bad/retired model name,
  // unsupported modality) advances to the next OPENSKY_GEMINI_LIVE_MODELS
  // entry instead of failing the whole Live path. Other errors throw.
  async connect(){
    if(this.ready) return this.ready;
    let lastErr = null;
    while(this.modelIndex < this.models.length){
      const model = this.model;
      if(!this.triedModels.includes(model)) this.triedModels.push(model);
      try{ return await this._connectOnce(model); }
      catch(e){
        lastErr = e; this.ready = null;
        const hasNext = this.modelIndex < this.models.length - 1;
        if(!hasNext || !isModelSetupError(e)) throw e;
        this.modelIndex++;
        this.resumeHandle = null; // resumption handles are per-model
        try{ if(this.ws && this.ws.close) this.ws.close(); }catch(_){}
        this.ws = null;
      }
    }
    throw lastErr || new Error('Gemini Live: no model configured.');
  }
  _connectOnce(model){
    if(this.ready) return this.ready;
    const env = this.env;
    if(!env.GEMINI_API_KEY) return Promise.reject(new Error('GEMINI_API_KEY not set; Gemini Live not used.'));
    const factory = this.opts.wsFactory ||
      ((url)=>{ if(typeof WebSocket==='undefined')
          throw new Error('No WebSocket implementation in this runtime; Gemini Live unavailable, falling back.');
        return new WebSocket(url); });
    const url = (env.OPENSKY_GEMINI_LIVE_URL || ENDPOINT) + '?key=' + encodeURIComponent(env.GEMINI_API_KEY);
    const timeoutMs = Number(env.OPENSKY_GEMINI_LIVE_TIMEOUT_MS || 15000);
    this.closedByUser = false;
    this._setupComplete = false;
    this.ready = new Promise((resolve, reject)=>{
      let ws, settled = false;
      try{ ws = factory(url); }catch(e){ this.ready=null; return reject(e); }
      this.ws = ws;
      const timer = setTimeout(()=>{ if(!settled){ settled=true; this.close();
        reject(new Error('Gemini Live setup timed out; falling back.')); } }, timeoutMs);
      const sendSetup = ()=> ws.send(JSON.stringify(
        buildSetup(env, this.systemText,
          {resumeHandle:this.resumeHandle, audioReply:this.audioReply, model})));
      const onMsg = (ev)=>{
        const data = ev && ev.data !== undefined ? ev.data : ev;
        const msg = parseServerMessage(typeof data==='string' ? data : String(data));
        if(msg.type==='setupComplete'){ clearTimeout(timer); this._setupComplete = true;
          if(!settled){ settled=true; resolve(this); } return; }
        if(msg.type==='sessionResumptionUpdate'){
          if(msg.handle) this.resumeHandle = msg.handle; return; }
        if(msg.type==='goAway'){ this.reconnectSoon(); return; }
        if(msg.type==='error'){ clearTimeout(timer);
          const err = new Error('Gemini Live error: '+msg.error);
          if(this.pending){ this.pending.reject(err); this.pending=null; }
          else if(!settled){ settled=true; this.ready=null; reject(err); }
          return; }
        if(msg.type==='serverContent'){
          if(msg.interrupted){ this.stats.interrupts++;
            if(this.onInterrupted) try{ this.onInterrupted(); }catch(_){} }
          if((msg.inputTranscript || msg.outputTranscript) && this.onTranscript)
            try{ this.onTranscript({input:msg.inputTranscript, output:msg.outputTranscript}); }catch(_){}
          for(const part of (msg.audioParts||[])){
            this.stats.audioPartsReceived++;
            if(this.onAudio) try{ this.onAudio(part); }catch(_){}
            if(this.pending) this.pending.audioParts.push(part);
          }
          const text = msg.text || msg.outputTranscript || '';
          if(this.pending){
            this.pending.text += text;
            if(msg.turnComplete || /\}\s*$/.test(this.pending.text.trim())){
              const p = this.pending; this.pending = null; p.resolve(p.text);
            }
          }
        }
      };
      const onErr = (e)=>{ clearTimeout(timer);
        const err = new Error('Gemini Live socket error: '+String((e&&e.message)||'connection failed')+'; falling back.');
        if(this.pending){ this.pending.reject(err); this.pending=null; }
        if(!settled){ settled=true; this.ready=null; reject(err); } };
      const onClose = ()=>{ this.ready=null; this.ws=null;
        if(this._setupComplete && !this.closedByUser && !this._reconnectTimer && this.reconnects < this.maxReconnects && this.resumeHandle)
          this.reconnectSoon(); };
      if(typeof ws.addEventListener === 'function'){
        ws.addEventListener('open', sendSetup);
        ws.addEventListener('message', onMsg);
        ws.addEventListener('error', onErr);
        ws.addEventListener('close', onClose);
      } else if(typeof ws.on === 'function'){
        ws.on('open', sendSetup);
        ws.on('message', onMsg); ws.on('error', onErr);
        ws.on('close', onClose);
      } else { clearTimeout(timer); this.ready=null;
        reject(new Error('WebSocket object has no event API; Gemini Live unavailable.')); return; }
      if(ws.readyState === 1) sendSetup();
    });
    return this.ready;
  }
  // Reconnect with session resumption handle + exponential backoff.
  reconnectSoon(){
    if(this.closedByUser || this._reconnectTimer) return null;
    if(this.reconnects >= this.maxReconnects) return null;
    this.reconnects++;
    const delay = this.backoffMs * Math.pow(2, this.reconnects-1);
    const old = this.ws; this.ws = null; this.ready = null;
    this._reconnectTimer = setTimeout(()=>{
      this._reconnectTimer = null;
      this.connect().catch(()=>{});
    }, delay);
    try{ if(old && old.close) old.close(); }catch(_){}
    if(this._reconnectTimer.unref) this._reconnectTimer.unref();
    return delay;
  }
  sendRaw(obj){
    if(!this.ws || this.ws.readyState !== 1)
      throw new Error('Gemini Live socket not open');
    this.ws.send(JSON.stringify(obj));
  }
  // Mic PCM chunk (base64 part from audio.micChunkToLivePart or renderer).
  async sendAudio(audioPart){
    await this.connect();
    this.sendRaw(buildAudioMessage(audioPart));
    this.stats.audioChunksSent++;
    return {ok:true, proof:'live-audio-chunk', chunks:this.stats.audioChunksSent};
  }
  async sendFrame(frame, text){
    await this.connect();
    const dedupe = this.deduper.shouldSend(frame);
    this.sendRaw(buildFrameMessage(dedupe.send ? frame : null, text));
    if(dedupe.send) this.stats.framesSent++;
    return {ok:true, sent:dedupe.send, reason:dedupe.reason};
  }
  // Barge-in: tell Live the user started talking; caller flushes playback.
  async bargeIn(){
    if(this.onInterrupted) try{ this.onInterrupted(); }catch(_){}
    if(!this.ws || this.ws.readyState !== 1) return {ok:false, reason:'not-connected'};
    this.sendRaw(buildActivityMessage('start'));
    this.stats.interrupts++;
    return {ok:true, proof:'live-activity-start'};
  }
  async activityEnd(){
    if(!this.ws || this.ws.readyState !== 1) return {ok:false, reason:'not-connected'};
    this.sendRaw(buildActivityMessage('end'));
    return {ok:true, proof:'live-activity-end'};
  }
  async decide(frame, prompt, audioPart){
    await this.connect();
    if(this.pending) throw new Error('Gemini Live request already in flight');
    const timeoutMs = Number(this.env.OPENSKY_GEMINI_LIVE_TIMEOUT_MS || 15000);
    const dedupe = this.deduper.shouldSend(frame);
    const result = new Promise((resolve, reject)=>{
      const timer = setTimeout(()=>{ this.pending=null;
        reject(new Error('Gemini Live reply timed out; falling back.')); }, timeoutMs);
      this.pending = {text:'', audioParts:[],
        resolve:(t)=>{clearTimeout(timer);resolve(t);},
        reject:(e)=>{clearTimeout(timer);reject(e);}};
    });
    // Frame + audio + text together in one realtimeInput (full duplex).
    this.sendRaw(buildFrameMessage(dedupe.send ? frame : null, prompt, audioPart));
    if(dedupe.send) this.stats.framesSent++;
    if(audioPart) this.stats.audioChunksSent++;
    const text = await result;
    if(!text || !text.trim()) throw new Error('Gemini Live returned no text; falling back.');
    return text;
  }
  // Keep-alive: WS ping when the socket supports it (node `ws`);
  // browser/Electron WebSocket has no ping API, so the timer then
  // just verifies the socket is still open and reconnects (with the
  // resumption handle) if it dropped. Holding the socket open is
  // itself the warm path — no fake traffic is invented.
  ping(){
    if(!this.ws || this.ws.readyState !== 1)
      return {ok:false, reason:'not-connected'};
    this.keepAlive.checks++;
    if(typeof this.ws.ping === 'function'){
      try{ this.ws.ping(); }catch(e){ return {ok:false, reason:String(e.message||e)}; }
      this.keepAlive.pings++;
      this.keepAlive.lastPingAt = new Date().toISOString();
      return {ok:true, proof:'live-ws-ping', pings:this.keepAlive.pings};
    }
    this.keepAlive.lastPingAt = new Date().toISOString();
    return {ok:true, proof:'live-socket-open', pings:this.keepAlive.pings};
  }
  startKeepAlive(intervalMs){
    const ms = Math.max(1000, Number(intervalMs) ||
      ultra.resolveConfig(this.env).keepAliveMs);
    this.stopKeepAlive();
    this.keepAlive = {...this.keepAlive, running:true, intervalMs:ms};
    this.keepAliveTimer = setInterval(()=>{
      if(this.closedByUser){ this.stopKeepAlive(); return; }
      const r = this.ping();
      if(!r.ok && !this._reconnectTimer && this.resumeHandle)
        this.reconnectSoon();
    }, ms);
    if(this.keepAliveTimer.unref) this.keepAliveTimer.unref();
    return {ok:true, intervalMs:ms};
  }
  stopKeepAlive(){
    if(this.keepAliveTimer){ clearInterval(this.keepAliveTimer); this.keepAliveTimer = null; }
    this.keepAlive.running = false;
  }
  status(){
    return {connected:!!(this.ws && this.ws.readyState===1),
      keepAlive:{...this.keepAlive},
      audioReply:this.audioReply != null ? !!this.audioReply : audioReplyEnabled(this.env),
      resumable:!!this.resumeHandle, reconnects:this.reconnects,
      model:this.model, models:[...this.models], modelIndex:this.modelIndex,
      triedModels:[...this.triedModels], stats:{...this.stats}};
  }
  close(){
    this.closedByUser = true;
    this.stopKeepAlive();
    if(this._reconnectTimer){ clearTimeout(this._reconnectTimer); this._reconnectTimer=null; }
    try{ if(this.ws && this.ws.close) this.ws.close(); }catch(_){}
    this.ws = null; this.ready = null; this.pending = null; this.deduper.reset();
  }
}
let singleton = null, singletonKey = null;
function getClient(env, opts){
  env = env || process.env; opts = opts || {};
  const key = modelList(env).join(',') + '|' + (env.OPENSKY_GEMINI_LIVE_URL || ENDPOINT);
  if(!singleton || singletonKey !== key){
    if(singleton) singleton.close();
    singleton = new GeminiLiveClient(env, opts); singletonKey = key;
  } else {
    // Refresh callbacks so main can wire audio/transcript forwarding.
    if(opts.onAudio) singleton.onAudio = opts.onAudio;
    if(opts.onTranscript) singleton.onTranscript = opts.onTranscript;
    if(opts.onInterrupted) singleton.onInterrupted = opts.onInterrupted;
    if(opts.audioReply != null) singleton.audioReply = opts.audioReply;
  }
  return singleton;
}
async function callVision(frame, prompt, env, opts){
  return getClient(env, opts).decide(frame, prompt, opts && opts.audioPart);
}
function closeSingleton(){ if(singleton) singleton.close(); singleton=null; singletonKey=null; }
// True when the singleton Live socket is already connected (warmed at
// startup in ultra mode). Providers prefer Live then without paying a
// cold connect in the critical path; explicit OPENSKY_GEMINI_LIVE=1
// attempts Live even cold. Never creates a client just to check.
function isWarm(){
  return !!(singleton && singleton.ws && singleton.ws.readyState === 1 &&
    singleton._setupComplete);
}
async function warmup(env, opts){
  env = env || process.env; opts = opts || {};
  if(!preferred(env))
    return {ok:false, status:'skipped',
      reason: !env.GEMINI_API_KEY ? 'no GEMINI_API_KEY'
        : 'Gemini Live not preferred (ultra off or OPENSKY_GEMINI_LIVE=0)'};
  const client = getClient(env, opts);
  await client.connect();
  client.startKeepAlive(opts.keepAliveMs);
  return {ok:true, status:'warm', proof:'live-ws-connected',
    clientStatus:client.status()};
}
module.exports = { enabled, preferred, isWarm, warmup,
  audioReplyEnabled, modelName, modelList,
  isModelSetupError, buildSetup, buildFrameMessage,
  buildAudioMessage, buildActivityMessage, parseServerMessage,
  GeminiLiveClient, getClient, callVision, closeSingleton, ENDPOINT };
