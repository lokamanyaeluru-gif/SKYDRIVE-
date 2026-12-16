'use strict';
const $ = (id)=>document.getElementById(id);
let expanded=false, approvalQueue=[], working=false, recognizer=null;
let streamOn=false, streamTrack=null, streamTimer=null, vadStream=null, vadTimer=null, sttStart=0, preplanTimer=null;
function setState(s){ $('state').textContent=s; $('pillLabel').textContent='opensky';
  if($('pillState')) $('pillState').textContent=s;
  document.body.dataset.state=s; $('dot').className=s;
  $('micBtn').classList.toggle('listening', s==='listening'); }
function log(text, me){ const d=document.createElement('div'); d.className='msg'+(me?' me':''); d.textContent=text; $('log').appendChild(d); $('log').scrollTop=1e9; }
// Silent by default: only speak if the user ticked "voice reply".
function speak(text){ if(!$('tts').checked || !window.speechSynthesis) return;
  speechSynthesis.cancel(); speechSynthesis.speak(new SpeechSynthesisUtterance(String(text).slice(0,300))); }
async function toggle(force){
  expanded = force!==undefined ? force : !expanded;
  $('panel').hidden=!expanded; document.body.classList.toggle('expanded',expanded);
  $('pill').setAttribute('aria-expanded',String(expanded)); $('chev').textContent='▾';
  await window.opensky.resize(expanded); if(expanded) $('input').focus();
}
$('pill').addEventListener('click', ()=>toggle());
$('pill').addEventListener('keydown',(e)=>{ if(e.key==='Enter'||e.key===' '){e.preventDefault();toggle();} });
document.addEventListener('keydown',(e)=>{
  if((e.ctrlKey||e.metaKey)&&e.key.toLowerCase()==='k'){e.preventDefault();toggle(true);}
  if(e.key==='/'&&document.activeElement!==$('input')){e.preventDefault();toggle(true);}
});
async function stopAll(reason){
  working=false; approvalQueue=[]; $('modal').hidden=true;
  if(streamOn) stopStreamUi(); // auto-stop stream on takeover/stop
  await window.opensky.stop(); setState('stopped');
  log('■ Stopped'+(reason?' ('+reason+')':'')+'. I let go.');
  if(window.speechSynthesis) speechSynthesis.cancel();
  setTimeout(()=>{ if($('state').textContent==='stopped') setState('idle'); }, 1500);
}
$('stopBtn').addEventListener('click', ()=>stopAll());
window.opensky.onTakeover((reason)=>{ if(working) stopAll(reason); });
// Human takeover inside the pill: typing/mousing over it while a task runs
// (and it is not the approval modal) means the human wants control back.
document.addEventListener('keydown', (e)=>{
  if(e.key==='Escape') return stopAll();
  if(e.key==='Enter' && document.activeElement===$('input')) return run();
  if(working && document.activeElement!==$('input')) window.opensky.takeover('keyboard activity');
});
let lastMouse=0;
document.addEventListener('mousemove', ()=>{
  const now=Date.now(); if(now-lastMouse<400) return; lastMouse=now;
  if(working && $('modal').hidden) window.opensky.takeover('mouse activity in pill');
});
$('sendBtn').addEventListener('click', run);

// Push-to-talk: hold mic, release to send. Web Speech API where available;
// interim transcript shows live; text fallback always. Local Whisper is the
// sidecar upgrade (src/voice/sidecar.js, scripts/check-voice.*).
function startMic(){
  const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
  if(!SR){ log('Voice input is not available in this Electron/Chromium build. Type instead — or wire local Whisper (README).'); return; }
  recognizer = new SR(); recognizer.lang='en-IN'; recognizer.interimResults=true;
  sttStart = Date.now(); startVad();
  setState('listening');
  recognizer.onresult=(e)=>{
    let final='', interim='';
    for(const r of e.results){ if(r.isFinal) final+=r[0].transcript; else interim+=r[0].transcript; }
    $('input').value=(final||interim).trim();
    if(interim && interim.trim().length>=8){ // speculative pre-plan, never executed
      clearTimeout(preplanTimer);
      preplanTimer=setTimeout(async()=>{
        try{ const pre=await window.opensky.preplan(interim.trim());
          log('(pre-planned on interim, not executed: '+(pre.actions||[]).join(', ')+')');
        }catch(_){}
      }, 400);
    }
    if(final){ setState('idle'); run(); }
  };
  recognizer.onerror=()=>{ setState('idle'); log('Mic error — check microphone permission, or type instead.'); };
  recognizer.onend=()=>{ if($('state').textContent==='listening') setState('idle'); recognizer=null; };
  recognizer.start();
}
function stopMic(){ stopVad(); if(recognizer){ try{recognizer.stop();}catch(_){} } }
// VAD + barge-in: WebAudio analyser RMS; speech while TTS/agent works
// interrupts it. Push-to-talk and silent-by-default are unchanged.
async function startVad(){
  try{
    vadStream = await navigator.mediaDevices.getUserMedia({audio:true});
    const ac = new (window.AudioContext||window.webkitAudioContext)();
    const src = ac.createMediaStreamSource(vadStream);
    const analyser = ac.createAnalyser(); analyser.fftSize=512; src.connect(analyser);
    const bytes = new Uint8Array(analyser.fftSize);
    let speaking=false, lastLoud=0;
    vadTimer=setInterval(()=>{
      analyser.getByteTimeDomainData(bytes);
      let sum=0; for(const b of bytes){ const v=(b-128)/128; sum+=v*v; }
      const rms=Math.sqrt(sum/bytes.length), now=Date.now();
      if(rms>=0.02){ lastLoud=now;
        if(!speaking){ speaking=true;
          if(window.speechSynthesis && speechSynthesis.speaking) speechSynthesis.cancel();
          if(working) stopAll('barge-in: you started talking');
        }
      } else if(speaking && now-lastLoud>=550){ speaking=false; }
    }, 50);
  }catch(_){ /* VAD optional; push-to-talk still works */ }
}
function stopVad(){
  if(vadTimer){ clearInterval(vadTimer); vadTimer=null; }
  if(vadStream){ vadStream.getTracks().forEach(tr=>tr.stop()); vadStream=null; }
}
// Live screen stream: getDisplayMedia video -> canvas downscale ->
// sampled frames to main (sampler skips unchanged/over-rate frames).
async function startStreamUi(){
  try{
    const media = await navigator.mediaDevices.getDisplayMedia({video:{frameRate:30}, audio:false});
    streamTrack = media.getVideoTracks()[0];
    const video = document.createElement('video');
    video.srcObject = media; video.muted=true; await video.play();
    await window.opensky.streamStart();
    streamOn=true; $('streamBtn').textContent='■ stream'; $('streamBtn').classList.add('on');
    $('streamDot').hidden=false;
    log('● Live screen stream ON (vision only, in memory, auto-stops on takeover/Stop).');
    const canvas=document.createElement('canvas');
    streamTimer=setInterval(async()=>{
      if(!streamOn || video.videoWidth===0) return;
      const maxW=960, scale=Math.min(1, maxW/video.videoWidth); // v0.5 smaller frames
      canvas.width=Math.round(video.videoWidth*scale);
      canvas.height=Math.round(video.videoHeight*scale);
      canvas.getContext('2d').drawImage(video,0,0,canvas.width,canvas.height);
      const r=await window.opensky.streamFrame({
        dataUrl:canvas.toDataURL('image/jpeg',0.6),
        width:canvas.width, height:canvas.height, capturedAt:Date.now(),
        display:{bounds:{x:0,y:0,width:screen.width,height:screen.height},
                 workArea:{x:0,y:0,width:screen.availWidth,height:screen.availHeight},
                 scaleFactor:window.devicePixelRatio||1}});
      if(r && r.stats) $('dash').textContent=
        `stream: ${r.stats.measured_fps}/${r.stats.target_fps} fps · frame age ${r.stats.last_frame_age_ms}ms · latency ${r.stats.last_latency_ms}ms`;
      refreshDash();
    }, 125);
    streamTrack.onended=()=>stopStreamUi();
  }catch(e){ log('Stream could not start: '+e.message+' (portal/permission?). Screenshot vision still works.'); }
}
async function stopStreamUi(){
  streamOn=false; if(streamTimer){ clearInterval(streamTimer); streamTimer=null; }
  if(streamTrack){ try{streamTrack.stop();}catch(_){} streamTrack=null; }
  $('streamBtn').textContent='▶ stream'; $('streamBtn').classList.remove('on');
  $('streamDot').hidden=true; $('dash').textContent='stream: off · latency: —';
  try{ await window.opensky.streamStop(); }catch(_){}
}
$('streamBtn').addEventListener('click', ()=> streamOn ? stopStreamUi() : startStreamUi());
window.opensky.onStream((stats)=>{ if(!stats.active && streamOn) stopStreamUi(); });
$('micBtn').addEventListener('mousedown', startMic);
$('micBtn').addEventListener('mouseup', stopMic);
$('micBtn').addEventListener('mouseleave', stopMic);
$('micBtn').addEventListener('touchstart', (e)=>{e.preventDefault(); startMic();});
$('micBtn').addEventListener('touchend', (e)=>{e.preventDefault(); stopMic();});

function nextApproval(){
  const item = approvalQueue.shift();
  if(!item){ $('modal').hidden=true; if(!working) setState('idle'); return; }
  setState('approval');
  $('modalText').textContent = `${item.step.label||item.step.action}\n\nopensky stops and asks before send / delete / pay / commands / file access.`;
  $('modal').hidden=false;
  $('allowBtn').onclick=async()=>{ $('modal').hidden=true; working=true; setState('working');
    const r=await window.opensky.approve(item.approvalId,true); working=false;
    log((r.verified?'✓ ':'✗ ')+r.message); speak(r.message); nextApproval(); };
  $('denyBtn').onclick=async()=>{ $('modal').hidden=true;
    const r=await window.opensky.approve(item.approvalId,false); log(r.message); nextApproval(); };
}
async function run(){
  const prompt=$('input').value.trim(); if(!prompt) return;
  if(!expanded) await toggle(true);
  $('input').value=''; log(prompt,true); working=true; setState('working');
  try{
    const {brain, results, summary}=await window.opensky.run(prompt, {sttStart});
    for(const r of results){
      if(r.needsApproval){ approvalQueue.push(r); log('⏸ '+(r.step.label||r.step.action)+' — needs your approval.'); }
      else log((r.verified?'✓ ':'✗ ')+r.message);
    }
    if(summary) log(summary);
    try{ const g=await window.opensky.swarmGraph(prompt);
      if(g.tasks && g.tasks.length>1){ $('swarmGraph').hidden=false;
        $('swarmGraph').textContent='Swarm graph:\n'+g.tasks.map(x=>x.id+': '+x.label+(x.deps.length?' ← '+x.deps.join(','):'')).join('\n'); }
    }catch(_){}
    speak(summary||'');
    log(`(brain: ${brain})`);
  }catch(e){ log('Error: '+e.message); }
  working=false; setState('idle'); nextApproval();
}
let dashAt=0;
async function refreshDash(){
  const now=Date.now(); if(now-dashAt<2000) return; dashAt=now;
  try{ const s=await window.opensky.status();
    const sp=s.dashboard && s.dashboard.speed;
    if(sp && sp.last_brain_ms!=null)
      $('dash').textContent += ` · brain ${sp.last_brain_ms}ms · step ${sp.last_step_ms==null?'—':sp.last_step_ms+'ms'}`;
  }catch(_){}
}
log('Hey, I\'m opensky. Say the word — I\'ll do it, ask before sending/deleting/paying, and let go the moment you move the mouse or press Esc. Silent by default; tick "voice reply" if you want me to talk.');

// --- v0.6: displays, watch suggestions, undo, Gemini Live duplex ---
async function refreshDisplays(){
  try{ const r=await window.opensky.displays(); const sel=$('displaySel');
    sel.innerHTML='';
    for(const d of (r.displays||[])){ const o=document.createElement('option');
      o.value=d.id; o.textContent=d.label+(d.primary?' (primary)':'')+` ${d.bounds.width}x${d.bounds.height}`;
      if(String(d.id)===String(r.selected)) o.selected=true; sel.appendChild(o); }
  }catch(_){}
}
$('displaySel').addEventListener('change', async()=>{
  const r=await window.opensky.displaySelect($('displaySel').value);
  log('Display selected: '+(r.selected||$('displaySel').value)+' (capture/stream/overlay use it)');
});
refreshDisplays();
let watchOn=false;
$('watchBtn').addEventListener('click', async()=>{
  const r=await window.opensky.watch(!watchOn); watchOn=!!(r.stats&&r.stats.enabled);
  $('watchBtn').classList.toggle('on',watchOn);
  log(watchOn?'👁 Watch mode ON — I will suggest on relevant changes, never act alone. Start stream too.'
             :'Watch mode off.');
});
window.opensky.onSuggestion((s)=>{ log('👁 Suggestion: '+s.text); });
$('undoBtn').addEventListener('click', ()=>{ $('input').value='undo'; run(); });

// Gemini Live: mic -> 16k PCM chunks -> main -> Live WS; Live 24k PCM
// -> playback queue ONLY when voice reply ticked (silent by default).
let liveOn=false, liveStream=null, liveCtx=null, liveNode=null;
let playCtx=null, playNextAt=0, playGeneration=0;
function floatToPcm16Base64(samples, fromRate){
  const ratio=fromRate/16000, outLen=Math.max(1,Math.round(samples.length/ratio));
  const buf=new ArrayBuffer(outLen*2), view=new DataView(buf);
  for(let i=0;i<outLen;i++){ const pos=i*ratio, lo=Math.floor(pos),
      hi=Math.min(samples.length-1,lo+1), frac=pos-lo;
    let s=samples[lo]*(1-frac)+samples[hi]*frac; s=Math.max(-1,Math.min(1,s));
    view.setInt16(i*2, s<0?Math.round(s*32768):Math.round(s*32767), true); }
  let bin=''; const bytes=new Uint8Array(buf);
  for(let i=0;i<bytes.length;i+=8192) bin+=String.fromCharCode(...bytes.subarray(i,i+8192));
  return btoa(bin);
}
async function startLive(){
  const r=await window.opensky.liveStart({audioReply:$('tts').checked});
  if(!r.ok){ log('Live not started: '+r.message); return; }
  try{
    liveStream=await navigator.mediaDevices.getUserMedia({audio:true});
    liveCtx=new (window.AudioContext||window.webkitAudioContext)();
    const src=liveCtx.createMediaStreamSource(liveStream);
    liveNode=liveCtx.createScriptProcessor(4096,1,1);
    let speaking=false,lastLoud=0;
    liveNode.onaudioprocess=(e)=>{
      const samples=e.inputBuffer.getChannelData(0);
      let sum=0; for(const v of samples) sum+=v*v;
      const rms=Math.sqrt(sum/samples.length), now=Date.now();
      if(rms>=0.02){ lastLoud=now;
        if(!speaking){ speaking=true; flushPlayback(); // barge-in
          window.opensky.liveBargeIn().catch(()=>{});
          if(working) stopAll('barge-in: you started talking'); } }
      else if(speaking && now-lastLoud>=550){ speaking=false;
        window.opensky.liveActivityEnd().catch(()=>{}); }
      window.opensky.liveAudioChunk({mimeType:'audio/pcm;rate=16000',
        data:floatToPcm16Base64(samples, liveCtx.sampleRate)}).catch(()=>{});
    };
    src.connect(liveNode); liveNode.connect(liveCtx.destination);
    liveOn=true; $('liveBtn').classList.add('on'); setState('listening');
    log('🎧 Gemini Live ON (mic streaming'+($('tts').checked?', voice reply on':', silent reply')+').');
  }catch(e){ log('Live mic failed: '+e.message); }
}
function stopLive(){
  liveOn=false; $('liveBtn').classList.remove('on'); flushPlayback();
  if(liveNode){ try{liveNode.disconnect();}catch(_){} liveNode=null; }
  if(liveStream){ liveStream.getTracks().forEach(tr=>tr.stop()); liveStream=null; }
  if(liveCtx){ liveCtx.close().catch(()=>{}); liveCtx=null; }
  setState('idle'); log('Gemini Live mic off.');
}
$('liveBtn').addEventListener('click', ()=> liveOn?stopLive():startLive());
function flushPlayback(){ playGeneration++; playNextAt=0;
  if(window.speechSynthesis) speechSynthesis.cancel(); }
window.opensky.onLiveInterrupted(()=>flushPlayback());
window.opensky.onLiveTranscript((tr)=>{
  const text=[tr.input?('you: '+tr.input):'', tr.output?('opensky: '+tr.output):'']
    .filter(Boolean).join('\n');
  if(text) $('transcript').textContent=text;
});
window.opensky.onLiveAudio((part)=>{
  if(!$('tts').checked) return; // silent by default
  try{
    playCtx=playCtx||new (window.AudioContext||window.webkitAudioContext)({sampleRate:24000});
    const bin=atob(part.data), bytes=new Uint8Array(bin.length);
    for(let i=0;i<bin.length;i++) bytes[i]=bin.charCodeAt(i);
    const n=Math.floor(bytes.length/2), buf=playCtx.createBuffer(1,n,24000);
    const ch=buf.getChannelData(0), view=new DataView(bytes.buffer);
    for(let i=0;i<n;i++){ const v=view.getInt16(i*2,true); ch[i]=v<0?v/32768:v/32767; }
    const src=playCtx.createBufferSource(); src.buffer=buf; src.connect(playCtx.destination);
    const gen=playGeneration, startAt=Math.max(playCtx.currentTime, playNextAt);
    playNextAt=startAt+buf.duration;
    src.start(startAt);
    if(gen!==playGeneration) try{src.stop();}catch(_){}
  }catch(_){}
});

// --- v0.7: settings UI, onboarding wizard, wake word, updates/diagnostics ---
let appSettings=null, wakeRecognizer=null;
async function refreshSettings(){
  try{ const r=await window.opensky.settingsGet(); appSettings=r.settings;
    $('setProvider').value=appSettings.provider; $('setModel').value=appSettings.model||'';
    $('setFps').value=appSettings.streamFps; $('setProfile').value=appSettings.profile;
    $('setApproval').value=appSettings.approvalMode; $('setSilent').checked=!!appSettings.silent;
    $('tts').checked=!appSettings.silent;
    $('setWake').checked=!!appSettings.wakeWord; $('setWakePhrase').value=appSettings.wakePhrase;
    $('onboarding').hidden=!!appSettings.onboarded;
    $('onboardSteps').textContent=(r.onboarding||[]).map(s=>(s.done?'✓ ':'○ ')+s.title).join('\n');
    if(r.session && r.session.crashed) log('Recovered from a previous crash/unclean exit. Session restored; nothing was re-run automatically.');
    if(appSettings.wakeWord) startWakeListener(); else stopWakeListener();
  }catch(e){ log('Settings load failed: '+e.message); }
}
$('settingsBtn').addEventListener('click', ()=>{ $('settingsPanel').hidden=!$('settingsPanel').hidden; refreshSettings(); });
$('settingsSave').addEventListener('click', async()=>{
  const r=await window.opensky.settingsSet({provider:$('setProvider').value,model:$('setModel').value,
    streamFps:Number($('setFps').value),profile:$('setProfile').value,approvalMode:$('setApproval').value,
    silent:$('setSilent').checked,wakeWord:$('setWake').checked,wakePhrase:$('setWakePhrase').value});
  log('Settings saved: '+JSON.stringify(r.settings)); refreshSettings(); });
$('onboardDone').addEventListener('click', async()=>{
  await window.opensky.onboardingComplete({provider:$('setProvider').value,profile:$('setProfile').value,
    approvalMode:$('setApproval').value,silent:$('setSilent').checked,wakeWord:$('setWake').checked});
  log('Setup finished. Send/delete/pay will always ask first.'); refreshSettings(); });
$('updateBtn').addEventListener('click', async()=>{ const r=await window.opensky.updateCheck(); log(r.message); });
$('diagBtn').addEventListener('click', async()=>{ const r=await window.opensky.diagnosticsExport(); log(r.message); });
function startWakeListener(){
  const SR=window.SpeechRecognition||window.webkitSpeechRecognition;
  if(!SR || wakeRecognizer) { if(!SR) log('Wake word on, but Web Speech unavailable here; sidecar/transcript path only.'); return; }
  wakeRecognizer=new SR(); wakeRecognizer.lang='en-IN'; wakeRecognizer.continuous=true; wakeRecognizer.interimResults=false;
  wakeRecognizer.onresult=async(e)=>{ const text=[...e.results].map(r=>r[0].transcript).join(' ');
    const r=await window.opensky.wakeTranscript(text);
    if(r.detected){ await toggle(true); log('Wake word heard: '+r.phrase);
      if(r.command){ $('input').value=r.command; run(); } } };
  wakeRecognizer.onerror=()=>{}; wakeRecognizer.onend=()=>{ wakeRecognizer=null;
    if(appSettings && appSettings.wakeWord) setTimeout(startWakeListener,1000); };
  try{ wakeRecognizer.start(); log('Wake word listening (local transcript match; off by default): "'+appSettings.wakePhrase+'"'); }catch(_){}
}
function stopWakeListener(){ if(wakeRecognizer){ try{wakeRecognizer.stop();}catch(_){} wakeRecognizer=null; } }
window.opensky.onWake((r)=>{ log('Wake word: '+r.phrase+(r.command?' → '+r.command:'')); });
refreshSettings();
