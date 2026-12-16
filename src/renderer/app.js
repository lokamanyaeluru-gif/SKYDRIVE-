'use strict';
const $ = (id)=>document.getElementById(id);
let expanded=false, approvalQueue=[], working=false, recognizer=null;
let streamOn=false, streamTrack=null, streamTimer=null, vadStream=null, vadTimer=null, sttStart=0, preplanTimer=null;
function setState(s){ $('state').textContent=s; $('pillLabel').textContent='opensky · '+s; $('dot').className=s; }
function log(text, me){ const d=document.createElement('div'); d.className='msg'+(me?' me':''); d.textContent=text; $('log').appendChild(d); $('log').scrollTop=1e9; }
// Silent by default: only speak if the user ticked "voice reply".
function speak(text){ if(!$('tts').checked || !window.speechSynthesis) return;
  speechSynthesis.cancel(); speechSynthesis.speak(new SpeechSynthesisUtterance(String(text).slice(0,300))); }
async function toggle(force){
  expanded = force!==undefined ? force : !expanded;
  $('panel').hidden=!expanded; $('chev').textContent=expanded?'▴':'▾';
  await window.opensky.resize(expanded); if(expanded) $('input').focus();
}
$('pill').addEventListener('click', ()=>toggle());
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
