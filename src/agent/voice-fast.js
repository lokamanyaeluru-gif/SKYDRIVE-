'use strict';
// Fast voice: Groq Whisper + Deepgram STT (cloud, key in env, never logged),
// Kokoro/Piper local TTS via sidecar. Silent default preserved by caller.
const fs=require('fs'); const path=require('path');
const sidecar=require('../voice/sidecar');
function sttProvider(env){
  env=env||process.env;
  const want=String(env.OPENSKY_STT||'auto').toLowerCase();
  if(want==='groq') return env.GROQ_API_KEY?'groq':null;
  if(want==='deepgram') return env.DEEPGRAM_API_KEY?'deepgram':null;
  if(want==='local'||want==='whisper') return 'local';
  if(env.GROQ_API_KEY) return 'groq';
  if(env.DEEPGRAM_API_KEY) return 'deepgram';
  return 'local';
}
async function transcribeGroq(file,env,opts){
  const fetchFn=(opts&&opts.fetchFn)||globalThis.fetch;
  const form=new FormData();
  form.append('file',new Blob([fs.readFileSync(file)]),path.basename(file));
  form.append('model',env.OPENSKY_GROQ_STT_MODEL||'whisper-large-v3-turbo');
  if(env.OPENSKY_LANGUAGE) form.append('language',env.OPENSKY_LANGUAGE);
  const r=await fetchFn('https://api.groq.com/openai/v1/audio/transcriptions',
    {method:'POST',headers:{Authorization:'Bearer '+env.GROQ_API_KEY},body:form});
  const j=await r.json().catch(()=>({}));
  if(r.status>=400||!j.text) return {ok:false,configured:true,provider:'groq',
    message:'Groq STT failed (HTTP '+r.status+'). Nothing transcribed.'};
  return {ok:true,configured:true,provider:'groq',proof:'groq-stt',message:j.text.trim()};
}
async function transcribeDeepgram(file,env,opts){
  const fetchFn=(opts&&opts.fetchFn)||globalThis.fetch;
  const model=env.OPENSKY_DEEPGRAM_MODEL||'nova-2';
  const lang=env.OPENSKY_LANGUAGE?('&language='+encodeURIComponent(env.OPENSKY_LANGUAGE)):'&detect_language=true';
  const r=await fetchFn(`https://api.deepgram.com/v1/listen?model=${model}&smart_format=true${lang}`,
    {method:'POST',headers:{Authorization:'Token '+env.DEEPGRAM_API_KEY,'Content-Type':'audio/wav'},
     body:fs.readFileSync(file)});
  const j=await r.json().catch(()=>({}));
  const text=j?.results?.channels?.[0]?.alternatives?.[0]?.transcript;
  if(r.status>=400||!text) return {ok:false,configured:true,provider:'deepgram',
    message:'Deepgram STT failed (HTTP '+r.status+'). Nothing transcribed.'};
  return {ok:true,configured:true,provider:'deepgram',proof:'deepgram-stt',message:text.trim()};
}
async function transcribe(file,env,opts){
  env=env||process.env; opts=opts||{};
  if(!file||!fs.existsSync(file)) return {ok:false,message:'Audio file not found: '+file};
  const p=opts.provider||sttProvider(env); const t0=Date.now();
  const r=p==='groq'?await transcribeGroq(file,env,opts)
        :p==='deepgram'?await transcribeDeepgram(file,env,opts)
        :await sidecar.transcribe(file,env);
  return {...r,provider:r.provider||p,ms:Date.now()-t0};
}
function ttsStatus(env,opts){
  env=env||process.env; const d=sidecar.detect(env,opts);
  return {kokoroOrPiper:d.tts||null,silentDefault:true,
    message:'local TTS (Kokoro/Piper): '+(d.tts||'not installed; silent default, speechSynthesis optional')};
}
async function synthesize(text,outFile,env){ return sidecar.synthesize(text,outFile,env||process.env); }
module.exports={sttProvider,transcribe,transcribeGroq,transcribeDeepgram,ttsStatus,synthesize};
