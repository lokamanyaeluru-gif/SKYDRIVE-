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
  const typing=/^(INPUT|TEXTAREA|SELECT)$/.test(document.activeElement&&document.activeElement.tagName||'');
  if(e.key==='?'&&!typing){e.preventDefault();toggle(true);toggleShortcuts();}
  if(e.key==='/'&&!typing){e.preventDefault();toggle(true);}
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
  if(working && !/^(INPUT|TEXTAREA|SELECT)$/.test(document.activeElement&&document.activeElement.tagName||'')) window.opensky.takeover('keyboard activity');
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
// Frame width / JPEG quality / send interval come from main's ultra
// config (768px q0.5, adaptive 4-12fps in ultra; 960px q0.6, 8fps
// otherwise; explicit env wins) — never hardcoded here.
async function startStreamUi(){
  try{
    const media = await navigator.mediaDevices.getDisplayMedia({video:{frameRate:30}, audio:false});
    streamTrack = media.getVideoTracks()[0];
    const video = document.createElement('video');
    video.srcObject = media; video.muted=true; await video.play();
    const started=await window.opensky.streamStart();
    const st=(started && started.stats) || {};
    let frameWidth=st.frame_width||960, jpegQuality=st.jpeg_quality||0.6;
    let intervalMs=Math.round(1000/(st.current_fps||st.target_fps||8));
    streamOn=true; $('streamBtn').textContent='■ stream'; $('streamBtn').classList.add('on');
    $('streamDot').hidden=false;
    log('● Live screen stream ON (vision only, in memory, auto-stops on takeover/Stop)'+
      (st.ultra?' · ultra '+frameWidth+'px q'+jpegQuality+' adaptive '+
        st.fps_min+'-'+st.fps_max+'fps':'')+'.');
    const canvas=document.createElement('canvas');
    const tick=async()=>{
      if(!streamOn) return;
      if(video.videoWidth!==0){
        const scale=Math.min(1, frameWidth/video.videoWidth);
        canvas.width=Math.round(video.videoWidth*scale);
        canvas.height=Math.round(video.videoHeight*scale);
        canvas.getContext('2d').drawImage(video,0,0,canvas.width,canvas.height);
        const r=await window.opensky.streamFrame({
          dataUrl:canvas.toDataURL('image/jpeg',jpegQuality),
          width:canvas.width, height:canvas.height, capturedAt:Date.now(),
          display:{bounds:{x:0,y:0,width:screen.width,height:screen.height},
                   workArea:{x:0,y:0,width:screen.availWidth,height:screen.availHeight},
                   scaleFactor:window.devicePixelRatio||1}});
        if(r && r.stats){
          // Follow main's adaptive fps / frame config as motion changes.
          if(r.stats.frame_width) frameWidth=r.stats.frame_width;
          if(r.stats.jpeg_quality) jpegQuality=r.stats.jpeg_quality;
          const fps=r.stats.current_fps||r.stats.target_fps;
          if(fps) intervalMs=Math.round(1000/fps);
          $('dash').textContent=
            `stream: ${r.stats.measured_fps}/${r.stats.target_fps} fps`+
            (r.stats.adaptive_fps?' adaptive '+r.stats.fps_min+'-'+r.stats.fps_max:'')+
            (r.stats.ultra?' · ultra on':' · ultra off')+
            ` · frame age ${r.stats.last_frame_age_ms}ms · latency ${r.stats.last_latency_ms}ms`;
        }
        refreshDash();
      }
      if(streamOn) streamTimer=setTimeout(tick, intervalMs);
    };
    streamTimer=setTimeout(tick, intervalMs);
    streamTrack.onended=()=>stopStreamUi();
  }catch(e){ log('Stream could not start: '+e.message+' (portal/permission?). Screenshot vision still works.'); }
}
async function stopStreamUi(){
  streamOn=false; if(streamTimer){ clearTimeout(streamTimer); streamTimer=null; }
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
  $('modalText').textContent = `${item.step.label||item.step.action}\n\nopensky stops and asks before send / delete / pay / close / commands / file access. Nothing has run yet.`;
  showRiskyPreview(item);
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
  lastTask=prompt; hideErrorCard();
  try{
    const {brain, results, summary}=await window.opensky.run(prompt, {sttStart});
    for(const r of results){
      if(r.needsApproval){ approvalQueue.push(r); log('⏸ '+(r.step.label||r.step.action)+' — needs your approval.'); }
      else { log((r.verified?'✓ ':'✗ ')+r.message);
        if(!r.ok && !r.verified) showErrorCard(r.message); }
    }
    if(summary) log(summary);
    try{ const g=await window.opensky.swarmGraph(prompt);
      if(g.tasks && g.tasks.length>1){ $('swarmGraph').hidden=false;
        $('swarmGraph').textContent='Swarm graph:\n'+g.tasks.map(x=>x.id+': '+x.label+(x.deps.length?' ← '+x.deps.join(','):'')).join('\n'); }
    }catch(_){}
    speak(summary||'');
    log(`(brain: ${brain})`);
    recordLocalHistory(prompt, summary||'', brain);
  }catch(e){ log('Error: '+e.message); showErrorCard(e.message);
    recordLocalHistory(prompt, 'Error: '+e.message, ''); }
  working=false; setState('idle'); nextApproval();
}
let dashAt=0;
async function refreshDash(){
  const now=Date.now(); if(now-dashAt<2000) return; dashAt=now;
  try{ const s=await window.opensky.status();
    const sp=s.dashboard && s.dashboard.speed;
    const u=s.dashboard && s.dashboard.ultra;
    if(u) $('dash').textContent += ' · ultra '+(u.enabled?'on':'off');
    if(sp && sp.last_brain_ms!=null)
      $('dash').textContent += ` · brain p50 ${sp.brain_p50_ms}ms p95 ${sp.brain_p95_ms}ms · step ${sp.last_step_ms==null?'—':sp.last_step_ms+'ms'}`;
    else if(sp) $('dash').textContent += ' · brain p50/p95 unknown';
    refreshPerf(s);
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

// --- v1.0.0 UI: first-run, error recovery, risky preview, history,
// settings export/import, autostart, shortcuts, performance budget.
// LIVE ONLY: every value below comes from real IPC/status detection.
// Empty states are honest ("No sessions yet"); no invented metrics.
let lastTask='', localHistory=[];
function toggleShortcuts(force){
  const el=$('shortcutsPanel');
  el.hidden = force!==undefined ? !force : !el.hidden;
}
$('helpBtn').addEventListener('click', ()=>toggleShortcuts());
$('shortcutsClose').addEventListener('click', ()=>toggleShortcuts(false));

// Plain-language error card + Retry (re-runs the last real task).
function localExplain(msg){
  const m=String(msg||'');
  if(/429|rate.?limit|quota/i.test(m)) return {title:'The brain is rate-limited',
    hint:'Wait a bit, or add another provider key / install OpenCode. Retry re-runs your last task.'};
  if(/portal|permission|denied|not allowed/i.test(m)) return {title:'Permission needed',
    hint:'Grant the screen/mic permission prompt, then Retry. See setup (🚀) for the per-OS guide.'};
  if(/brain not configured|no.*(api.?key|brain)|GEMINI_API_KEY/i.test(m))
    return {title:'Brain not configured',
      hint:'Add GEMINI_API_KEY to .env or install OpenCode CLI and /connect, then restart opensky.'};
  if(/network|fetch|ECONN|timeout|timed out/i.test(m)) return {title:'Network problem',
    hint:'Check your connection, then Retry.'};
  if(/not found|no such|missing/i.test(m)) return {title:'Something it needs is missing',
    hint:'Open setup (🚀) — the checklist shows the real missing dependency and its install hint.'};
  return {title:'That did not work', hint:'Nothing was claimed done. Fix the cause above, then Retry.'};
}
async function showErrorCard(message){
  let ex=localExplain(message);
  try{ const r=await window.opensky.errorExplain(String(message||''));
    if(r && (r.title||r.hint)) ex={title:r.title||ex.title, hint:r.hint||r.fix||ex.hint};
  }catch(_){ /* local plain-language fallback */ }
  $('errorTitle').textContent=ex.title;
  $('errorText').textContent=String(message||'Unknown error');
  $('errorHint').textContent='Fix: '+ex.hint;
  $('errorRetry').disabled=!lastTask;
  $('errorCard').hidden=false;
}
function hideErrorCard(){ $('errorCard').hidden=true; }
$('errorDismiss').addEventListener('click', hideErrorCard);
$('errorRetry').addEventListener('click', ()=>{
  if(!lastTask) return; hideErrorCard(); $('input').value=lastTask; run();
});

// Risky action preview: ghost marker (main overlay) + confirm card,
// shown BEFORE execution through the existing approval flow.
function riskyKind(step){
  const t=((step&&step.action)||'')+' '+((step&&step.label)||'');
  if(/\b(send|post|reply|message)\b/i.test(t)) return 'send';
  if(/\b(delete|trash|remove)\b/i.test(t)) return 'delete';
  if(/\b(pay|buy|checkout|purchase)\b/i.test(t)) return 'pay';
  if(/\b(close|quit|kill)\b/i.test(t)) return 'close';
  return null;
}
async function showRiskyPreview(item){
  const step=item.step||{}, kind=riskyKind(step);
  const chip=$('modalRisk'), prev=$('modalPreview');
  let preview=item.preview||null;
  try{ const r=await window.opensky.previewRisky(step);
    if(r && r.preview) preview=r.preview; else if(r && r.risky) preview=r;
  }catch(_){ /* confirm card still shows from local classification */ }
  const k=(preview&&preview.kind)||kind;
  if(!k && !(preview&&preview.risky)){ chip.hidden=true; prev.hidden=true; return; }
  chip.hidden=false; chip.textContent='⚠ risky: '+(k||'action');
  prev.hidden=false;
  prev.textContent='👻 Ghost preview: '+
    ((preview&&(preview.detail||preview.title)) ||
     ('opensky is about to '+(k||'act')+' — '+(step.label||step.action||'')+
      '. The ghost marker shows where; nothing happens until you confirm.'));
  $('allowBtn').textContent='Yes, '+(k||'do it');
}

// First-run panel: real dependency checklist, install-hint copy buttons,
// per-OS portal/permission guide, readiness score, self-test.
async function copyText(text, btn){
  try{ await navigator.clipboard.writeText(text); }
  catch(_){ const ta=document.createElement('textarea'); ta.value=text;
    document.body.appendChild(ta); ta.select();
    try{ document.execCommand('copy'); }catch(__){} ta.remove(); }
  if(btn){ const old=btn.textContent; btn.textContent='copied ✓';
    setTimeout(()=>{ btn.textContent=old; }, 1200); }
}
function normCheck(c){
  return { label:c.label||c.title||c.name||c.id||'check',
    ok: c.ok!==undefined?!!c.ok : c.done!==undefined?!!c.done
        : /^(ok|pass|ready|found|installed)$/i.test(c.status||''),
    warn:/warn/i.test(c.status||''),
    detail:c.detail||c.message||'',
    hint:c.hint||c.installHint||c.fix||'',
    copy:c.copy||c.command||c.installCommand||'' };
}
async function refreshFirstrun(){
  $('readinessScore').textContent='Readiness: checking real dependencies…';
  try{
    const r=await window.opensky.firstrunStatus();
    const items=(r.checks||r.items||r.dependencies||[]).map(normCheck);
    const score = typeof r.readiness==='number' ? Math.round(r.readiness)
      : typeof r.score==='number' ? Math.round(r.score)
      : items.length ? Math.round(100*items.filter(i=>i.ok).length/items.length) : 0;
    $('readinessScore').textContent='Readiness: '+score+'% ('+
      items.filter(i=>i.ok).length+'/'+items.length+' real checks passing)'+
      (r.brainConfigured===false
        ? ' — brain not configured — add GEMINI_API_KEY or install OpenCode' : '');
    const list=$('firstrunList'); list.innerHTML='';
    if(!items.length) list.textContent='No dependency checks reported yet.';
    for(const i of items){
      const row=document.createElement('div'); row.className='checkRow';
      const head=document.createElement('span');
      head.textContent=(i.ok?'✓ ':i.warn?'⚠ ':'✗ ')+i.label+
        (i.detail?' — '+i.detail:'')+(!i.ok&&i.hint?' · '+i.hint:'');
      row.appendChild(head);
      const copy=i.copy||(!i.ok?i.hint:'');
      if(copy){ const b=document.createElement('button');
        b.className='copyHint'; b.textContent='copy install hint';
        b.title=copy; b.addEventListener('click', ()=>copyText(copy,b));
        row.appendChild(b); }
      list.appendChild(row);
    }
    $('portalGuide').textContent=r.portalGuide||r.guide||'';
  }catch(e){
    $('readinessScore').textContent='Readiness: could not check ('+e.message+')';
  }
}
$('firstrunBtn').addEventListener('click', ()=>{
  $('firstrunPanel').hidden=!$('firstrunPanel').hidden;
  if(!$('firstrunPanel').hidden) refreshFirstrun();
});
$('firstrunRefresh').addEventListener('click', refreshFirstrun);
async function runSelfTestUi(){
  $('firstrunPanel').hidden=false;
  $('selfTestResult').textContent='Running self-test on this machine…';
  try{ const r=await window.opensky.selfTest();
    $('selfTestResult').textContent=r.message||
      ('Self-test: '+(r.overall||(r.ok?'ok':'failed'))+
       (r.counts?' ('+r.counts.ok+' ok, '+r.counts.warn+' warn, '+r.counts.fail+' fail)':''));
    log($('selfTestResult').textContent);
  }catch(e){ $('selfTestResult').textContent='Self-test could not run: '+e.message; }
  refreshFirstrun();
}
$('selfTestBtn').addEventListener('click', runSelfTestUi);

// Session history: real sessions via IPC when core history exists,
// else this renderer's real run history. Search filters either source.
function recordLocalHistory(prompt, summary, brain){
  localHistory.unshift({prompt, summary, brain, at:new Date().toISOString()});
  localHistory=localHistory.slice(0,200);
  if(!$('historyPanel').hidden) refreshHistory();
}
function renderHistory(items, query){
  const list=$('historyList'); list.innerHTML='';
  const q=String(query||'').toLowerCase();
  const shown=(items||[]).filter(i=>!q ||
    ((i.prompt||i.title||'')+' '+(i.summary||i.result||'')).toLowerCase().includes(q));
  if(!shown.length){
    list.textContent=q ? 'No sessions match "'+query+'".' : 'No sessions yet';
    return;
  }
  for(const i of shown.slice(0,50)){
    const row=document.createElement('div'); row.className='historyRow';
    const when=i.at||i.time||i.createdAt||'';
    row.textContent=(when?when.slice(0,16).replace('T',' ')+' · ':'')+
      (i.prompt||i.title||'(task)')+
      ((i.summary||i.result)?' → '+String(i.summary||i.result).slice(0,120):'');
    row.title='Click to put this task back in the input';
    row.addEventListener('click', ()=>{ $('input').value=i.prompt||i.title||''; $('input').focus(); });
    list.appendChild(row);
  }
}
async function refreshHistory(){
  const q=$('historySearch').value.trim();
  try{ const r=await window.opensky.historyList(q);
    const items=r.items||r.history||r.sessions||[];
    if(items.length || !localHistory.length){ renderHistory(items,q); return; }
  }catch(_){ /* fall through to local real history */ }
  renderHistory(localHistory,q);
}
$('historyBtn').addEventListener('click', ()=>{
  $('historyPanel').hidden=!$('historyPanel').hidden;
  if(!$('historyPanel').hidden) refreshHistory();
});
$('historyRefresh').addEventListener('click', refreshHistory);
$('historySearch').addEventListener('input', refreshHistory);

// Settings export/import (real settings JSON; secrets never exported —
// main strips key/token/secret fields) + autostart toggle.
$('settingsExportBtn').addEventListener('click', async()=>{
  try{ const r=await window.opensky.settingsExport();
    const data=r.data||r.settings||r;
    const blob=new Blob([JSON.stringify(data,null,2)],{type:'application/json'});
    const a=document.createElement('a'); a.href=URL.createObjectURL(blob);
    a.download='opensky-settings.json'; a.click(); URL.revokeObjectURL(a.href);
    $('settingsIoResult').textContent='Settings exported (no secrets included).';
  }catch(e){ $('settingsIoResult').textContent='Export failed: '+e.message; }
});
$('settingsImportBtn').addEventListener('click', ()=>$('settingsImportFile').click());
$('settingsImportFile').addEventListener('change', async()=>{
  const f=$('settingsImportFile').files[0]; if(!f) return;
  try{ const payload=JSON.parse(await f.text());
    const r=await window.opensky.settingsImport(payload);
    $('settingsIoResult').textContent=r.message||'Settings imported.';
    log($('settingsIoResult').textContent); refreshSettings();
  }catch(e){ $('settingsIoResult').textContent='Import failed: '+e.message; }
  $('settingsImportFile').value='';
});
async function refreshAutostart(){
  try{ const r=await window.opensky.autostartGet();
    $('autostartToggle').checked=!!(r.enabled!==undefined?r.enabled:r.on);
    $('autostartToggle').title=r.message||'Start opensky at login';
  }catch(_){ $('autostartToggle').title='Autostart state unavailable on this OS'; }
}
$('autostartToggle').addEventListener('change', async()=>{
  const on=$('autostartToggle').checked;
  try{ const r=await window.opensky.autostartSet(on);
    $('autostartToggle').checked=!!(r.enabled!==undefined?r.enabled:on);
    log(r.message||('Autostart '+(on?'on':'off')+'.'));
  }catch(e){ $('autostartToggle').checked=!on; showErrorCard(e.message); }
});

// Performance budget line: real fps / brain ms / memory vs budget.
async function refreshPerf(status){
  try{
    let b=null;
    try{ b=await window.opensky.perfBudget(); }catch(_){}
    if(b && b.line){ $('perfLine').textContent=b.line;
      $('perfLine').className=b.ok===false?'warn':'ok'; return; }
    const s=status||await window.opensky.status();
    const d=s.dashboard||{}, stream=d.stream||{}, sp=d.speed||{}, u=d.ultra||{};
    const mem=(d.performance&&d.performance.memory)||{};
    const fps=stream.active?stream.measured_fps:null;
    const brainMs=sp.last_brain_ms;
    const rss=mem.rss_mb, cap=mem.cap_mb;
    const warn=(fps!=null&&stream.target_fps&&fps<stream.target_fps*0.6)||
               (brainMs!=null&&brainMs>8000)||(rss!=null&&cap&&rss>cap);
    $('perfLine').textContent='budget '+(warn?'⚠ warn':'✓ ok')+
      ' · ultra '+(u.enabled?'on':'off')+
      ' · fps '+(fps==null?'stream off':fps+'/'+(stream.target_fps||'—')+
        (stream.adaptive_fps?' adaptive '+stream.fps_min+'-'+stream.fps_max:''))+
      ' · brain '+(brainMs==null?'p50/p95 unknown (no task yet)'
        :'p50 '+sp.brain_p50_ms+'ms p95 '+sp.brain_p95_ms+'ms')+
      ' · memory '+(rss==null?'—':rss+'MB'+(cap?' / '+cap+'MB cap':''));
    $('perfLine').className=warn?'warn':'ok';
  }catch(_){ $('perfLine').textContent='performance: real status unavailable'; }
}
setInterval(()=>{ if(expanded) refreshPerf(); }, 5000);

// Tray menu actions land here (settings/shortcuts/self-test/stream/…).
if(window.opensky.onUiAction) window.opensky.onUiAction(async(a)=>{
  const action=typeof a==='string'?a:(a&&a.action);
  await toggle(true);
  if(action==='settings'){ $('settingsPanel').hidden=false; refreshSettings(); refreshAutostart(); }
  else if(action==='shortcuts') toggleShortcuts(true);
  else if(action==='self-test') runSelfTestUi();
  else if(action==='firstrun'){ $('firstrunPanel').hidden=false; refreshFirstrun(); }
  else if(action==='history'){ $('historyPanel').hidden=false; refreshHistory(); }
  else if(action==='stream-toggle') streamOn?stopStreamUi():startStreamUi();
  else if(action==='check-updates'){ const r=await window.opensky.updateCheck(); log(r.message); }
});
refreshAutostart(); refreshPerf();
