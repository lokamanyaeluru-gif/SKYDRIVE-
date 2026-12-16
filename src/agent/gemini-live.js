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

const ENDPOINT = 'wss://generativelanguage.googleapis.com/ws/google.ai.generativelanguage.v1beta.GenerativeService.BidiGenerateContent';
function enabled(env){
  env = env || process.env;
  const v = String(env.OPENSKY_GEMINI_LIVE || '').toLowerCase().trim();
  return ['1','on','true','yes'].includes(v) && !!env.GEMINI_API_KEY;
}
function audioReplyEnabled(env){
  env = env || process.env;
  return ['1','on','true','yes'].includes(
    String(env.OPENSKY_LIVE_AUDIO_REPLY || '').toLowerCase().trim());
}
function modelName(env){
  env = env || process.env;
  const m = String(env.OPENSKY_GEMINI_LIVE_MODEL || 'gemini-2.5-flash-native-audio-preview-12-2025').trim();
  return m.startsWith('models/') ? m : 'models/'+m;
}
function buildSetup(env, systemText, opts){
  env = env || process.env; opts = opts || {};
  const wantAudio = opts.audioReply != null ? !!opts.audioReply : audioReplyEnabled(env);
  const setup = {model:modelName(env),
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
    this.stats = {audioChunksSent:0, framesSent:0, audioPartsReceived:0, interrupts:0};
  }
  connect(){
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
    this.ready = new Promise((resolve, reject)=>{
      let ws, settled = false;
      try{ ws = factory(url); }catch(e){ this.ready=null; return reject(e); }
      this.ws = ws;
      const timer = setTimeout(()=>{ if(!settled){ settled=true; this.close();
        reject(new Error('Gemini Live setup timed out; falling back.')); } }, timeoutMs);
      const sendSetup = ()=> ws.send(JSON.stringify(
        buildSetup(env, this.systemText,
          {resumeHandle:this.resumeHandle, audioReply:this.audioReply})));
      const onMsg = (ev)=>{
        const data = ev && ev.data !== undefined ? ev.data : ev;
        const msg = parseServerMessage(typeof data==='string' ? data : String(data));
        if(msg.type==='setupComplete'){ clearTimeout(timer);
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
        if(!this.closedByUser && !this._reconnectTimer && this.reconnects < this.maxReconnects && this.resumeHandle)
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
  status(){
    return {connected:!!(this.ws && this.ws.readyState===1),
      audioReply:this.audioReply != null ? !!this.audioReply : audioReplyEnabled(this.env),
      resumable:!!this.resumeHandle, reconnects:this.reconnects, stats:{...this.stats}};
  }
  close(){
    this.closedByUser = true;
    if(this._reconnectTimer){ clearTimeout(this._reconnectTimer); this._reconnectTimer=null; }
    try{ if(this.ws && this.ws.close) this.ws.close(); }catch(_){}
    this.ws = null; this.ready = null; this.pending = null; this.deduper.reset();
  }
}
let singleton = null, singletonKey = null;
function getClient(env, opts){
  env = env || process.env; opts = opts || {};
  const key = modelName(env) + '|' + (env.OPENSKY_GEMINI_LIVE_URL || ENDPOINT);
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
module.exports = { enabled, audioReplyEnabled, modelName, buildSetup, buildFrameMessage,
  buildAudioMessage, buildActivityMessage, parseServerMessage,
  GeminiLiveClient, getClient, callVision, closeSingleton, ENDPOINT };
