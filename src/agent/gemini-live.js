'use strict';
// Gemini Live streaming vision (optional, env-gated OPENSKY_GEMINI_LIVE=1).
// WebSocket BidiGenerateContent: setup -> setupComplete -> realtimeInput
// frames/text -> serverContent text (action JSON). One persistent socket
// is reused across steps, so there is no per-step connection/CLI spawn.
// Honest limits: sampled JPEG frames (Live video is processed ~1fps
// server-side), model availability varies — set OPENSKY_GEMINI_LIVE_MODEL
// to a current Live model. Any failure throws and providers.js falls
// back to Gemini Flash REST / OpenCode. The API key is only put in the
// wss URL query (Google AI endpoint requirement) and never logged.
const { FrameDeduper } = require('./speed');

const ENDPOINT = 'wss://generativelanguage.googleapis.com/ws/google.ai.generativelanguage.v1beta.GenerativeService.BidiGenerateContent';
function enabled(env){
  env = env || process.env;
  const v = String(env.OPENSKY_GEMINI_LIVE || '').toLowerCase().trim();
  return ['1','on','true','yes'].includes(v) && !!env.GEMINI_API_KEY;
}
function modelName(env){
  env = env || process.env;
  const m = String(env.OPENSKY_GEMINI_LIVE_MODEL || 'gemini-2.5-flash-native-audio-preview-12-2025').trim();
  return m.startsWith('models/') ? m : 'models/'+m;
}
function buildSetup(env, systemText){
  return {setup:{model:modelName(env),
    generationConfig:{responseModalities:['TEXT'], temperature:0},
    ...(systemText ? {systemInstruction:{parts:[{text:systemText}]}} : {})}};
}
function buildFrameMessage(frame, text){
  const m = String((frame && frame.dataUrl) || '').match(/^data:([^;]+);base64,(.+)$/);
  const realtimeInput = {};
  if(m) realtimeInput.video = {mimeType:m[1], data:m[2]};
  if(text) realtimeInput.text = String(text);
  return {realtimeInput};
}
function parseServerMessage(raw){
  let j; try{ j = typeof raw==='string' ? JSON.parse(raw) : JSON.parse(String(raw)); }
  catch(_){ return {type:'unparseable'}; }
  if(j.setupComplete) return {type:'setupComplete'};
  const sc = j.serverContent || j.server_content;
  if(sc){
    const parts = (sc.modelTurn && sc.modelTurn.parts) || [];
    const text = parts.map(p=>p.text||'').join('');
    return {type:'serverContent', text, turnComplete:!!sc.turnComplete, interrupted:!!sc.interrupted};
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
    this.ready = new Promise((resolve, reject)=>{
      let ws;
      try{ ws = factory(url); }catch(e){ this.ready=null; return reject(e); }
      this.ws = ws;
      const timer = setTimeout(()=>{ this.close(); reject(new Error('Gemini Live setup timed out; falling back.')); }, timeoutMs);
      const onMsg = (ev)=>{
        const data = ev && ev.data !== undefined ? ev.data : ev;
        const msg = parseServerMessage(typeof data==='string' ? data : String(data));
        if(msg.type==='setupComplete'){ clearTimeout(timer); resolve(this); return; }
        if(msg.type==='error'){ clearTimeout(timer);
          const err = new Error('Gemini Live error: '+msg.error);
          if(this.pending){ this.pending.reject(err); this.pending=null; }
          else { this.ready=null; reject(err); }
          return; }
        if(msg.type==='serverContent' && this.pending){
          this.pending.text += msg.text || '';
          if(msg.turnComplete || /\}\s*$/.test(this.pending.text.trim())){
            const p = this.pending; this.pending = null; p.resolve(p.text);
          }
        }
      };
      const onErr = (e)=>{ clearTimeout(timer);
        const err = new Error('Gemini Live socket error: '+String((e&&e.message)||'connection failed')+'; falling back.');
        if(this.pending){ this.pending.reject(err); this.pending=null; }
        this.ready = null; reject(err); };
      if(typeof ws.addEventListener === 'function'){
        ws.addEventListener('open', ()=> ws.send(JSON.stringify(buildSetup(env, this.systemText))));
        ws.addEventListener('message', onMsg);
        ws.addEventListener('error', onErr);
        ws.addEventListener('close', ()=>{ this.ready=null; this.ws=null; });
      } else if(typeof ws.on === 'function'){
        ws.on('open', ()=> ws.send(JSON.stringify(buildSetup(env, this.systemText))));
        ws.on('message', onMsg); ws.on('error', onErr);
        ws.on('close', ()=>{ this.ready=null; this.ws=null; });
      } else { clearTimeout(timer); this.ready=null; reject(new Error('WebSocket object has no event API; Gemini Live unavailable.')); }
      // Fake sockets in tests may already be open.
      if(ws.readyState === 1) ws.send(JSON.stringify(buildSetup(env, this.systemText)));
    });
    return this.ready;
  }
  async decide(frame, prompt){
    await this.connect();
    if(this.pending) throw new Error('Gemini Live request already in flight');
    const timeoutMs = Number(this.env.OPENSKY_GEMINI_LIVE_TIMEOUT_MS || 15000);
    const dedupe = this.deduper.shouldSend(frame);
    const result = new Promise((resolve, reject)=>{
      const timer = setTimeout(()=>{ this.pending=null;
        reject(new Error('Gemini Live reply timed out; falling back.')); }, timeoutMs);
      this.pending = {text:'', resolve:(t)=>{clearTimeout(timer);resolve(t);},
        reject:(e)=>{clearTimeout(timer);reject(e);}};
    });
    // Unchanged frame: send text only, the model already saw this screen.
    this.ws.send(JSON.stringify(buildFrameMessage(dedupe.send ? frame : null, prompt)));
    const text = await result;
    if(!text || !text.trim()) throw new Error('Gemini Live returned no text; falling back.');
    return text;
  }
  close(){
    try{ if(this.ws && this.ws.close) this.ws.close(); }catch(_){}
    this.ws = null; this.ready = null; this.pending = null; this.deduper.reset();
  }
}
let singleton = null, singletonKey = null;
async function callVision(frame, prompt, env, opts){
  env = env || process.env; opts = opts || {};
  const key = modelName(env) + '|' + (env.OPENSKY_GEMINI_LIVE_URL || ENDPOINT);
  if(!singleton || singletonKey !== key){
    if(singleton) singleton.close();
    singleton = new GeminiLiveClient(env, opts); singletonKey = key;
  }
  return singleton.decide(frame, prompt);
}
function closeSingleton(){ if(singleton) singleton.close(); singleton=null; singletonKey=null; }
module.exports = { enabled, modelName, buildSetup, buildFrameMessage, parseServerMessage,
  GeminiLiveClient, callVision, closeSingleton, ENDPOINT };
