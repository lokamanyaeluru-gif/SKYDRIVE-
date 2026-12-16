'use strict';
const $ = (id)=>document.getElementById(id);
let expanded=false, approvalQueue=[], working=false, recognizer=null;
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
  setState('listening');
  recognizer.onresult=(e)=>{
    let final='', interim='';
    for(const r of e.results){ if(r.isFinal) final+=r[0].transcript; else interim+=r[0].transcript; }
    $('input').value=(final||interim).trim();
    if(final){ setState('idle'); run(); }
  };
  recognizer.onerror=()=>{ setState('idle'); log('Mic error — check microphone permission, or type instead.'); };
  recognizer.onend=()=>{ if($('state').textContent==='listening') setState('idle'); recognizer=null; };
  recognizer.start();
}
function stopMic(){ if(recognizer){ try{recognizer.stop();}catch(_){} } }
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
    const {brain, results, summary}=await window.opensky.run(prompt);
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
log('Hey, I\'m opensky. Say the word — I\'ll do it, ask before sending/deleting/paying, and let go the moment you move the mouse or press Esc. Silent by default; tick "voice reply" if you want me to talk.');
