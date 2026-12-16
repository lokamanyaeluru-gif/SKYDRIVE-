'use strict';
// Faster voice loop primitives (pure, testable; renderer wires WebAudio
// analyser levels + Web Speech interim results into these):
// - VadDetector: mic-level silence detection -> speech start/end events.
// - Barge-in: speech while TTS/agent is talking => stop speaking/agent.
// - LatencyTracker: STT -> plan -> action timestamps for audit/status.
// - Speculative pre-plan: plan on interim transcript, execute ONLY final.
// Silent by default is preserved by the renderer (no TTS unless ticked).

class VadDetector {
  constructor(opts){
    opts = opts || {};
    this.threshold = opts.threshold == null ? 0.02 : opts.threshold; // RMS 0..1
    this.silenceMs = opts.silenceMs == null ? 550 : opts.silenceMs;
    this.minSpeechMs = opts.minSpeechMs == null ? 120 : opts.minSpeechMs;
    this.speaking = false; this.speechStartedAt = null; this.lastLoudAt = null;
  }
  // Feed one RMS level sample. Returns event or null:
  // {type:'speech_start'|'speech_end', at, durationMs?}
  feed(level, now){
    now = now == null ? Date.now() : now;
    const loud = Number(level) >= this.threshold;
    if(loud){
      this.lastLoudAt = now;
      if(!this.speaking){
        this.speaking = true; this.speechStartedAt = now;
        return {type:'speech_start', at:now};
      }
      return null;
    }
    if(this.speaking && this.lastLoudAt != null && now - this.lastLoudAt >= this.silenceMs){
      const durationMs = this.lastLoudAt - this.speechStartedAt;
      this.speaking = false; this.speechStartedAt = null;
      if(durationMs < this.minSpeechMs) return {type:'noise_ignored', at:now, durationMs};
      return {type:'speech_end', at:now, durationMs};
    }
    return null;
  }
  reset(){ this.speaking=false; this.speechStartedAt=null; this.lastLoudAt=null; }
}
// RMS of a WebAudio time-domain byte array (128 = silence).
function rmsLevel(bytes){
  if(!bytes || !bytes.length) return 0;
  let sum = 0;
  for(let i=0;i<bytes.length;i++){ const v=(bytes[i]-128)/128; sum += v*v; }
  return Math.sqrt(sum/bytes.length);
}

class LatencyTracker {
  constructor(){ this.marks = {}; this.history = []; }
  mark(name, now){ this.marks[name] = now == null ? Date.now() : now; return this.marks[name]; }
  duration(from, to){
    return (this.marks[from]!=null && this.marks[to]!=null)
      ? Math.max(0, this.marks[to]-this.marks[from]) : null;
  }
  summary(){
    return {
      stt_ms: this.duration('stt_start','stt_final'),
      interim_to_final_ms: this.duration('stt_interim','stt_final'),
      plan_ms: this.duration('plan_start','plan_end'),
      final_to_action_ms: this.duration('stt_final','action_start'),
      total_ms: this.duration('stt_start','action_start'),
      marks: {...this.marks}
    };
  }
  finish(now){
    this.mark('action_start', now);
    const s = this.summary(); this.history.push(s);
    if(this.history.length > 20) this.history.shift();
    return s;
  }
  last(){ return this.history[this.history.length-1] || this.summary(); }
}

// Barge-in controller: user speech interrupts TTS and/or a working agent.
function bargeInDecision({vadEvent, ttsSpeaking, agentWorking}){
  if(!vadEvent || vadEvent.type !== 'speech_start')
    return {interrupt:false, stopTts:false, stopAgent:false};
  return {interrupt: !!(ttsSpeaking || agentWorking),
    stopTts: !!ttsSpeaking, stopAgent: !!agentWorking,
    reason:'barge-in: you started talking'};
}

// Speculative pre-plan on interim transcript. The pre-plan is cached and
// NEVER executed; execution always re-plans/confirms on the final text.
// If final matches the interim that was pre-planned, caller may reuse it.
class SpeculativePlanner {
  constructor(planFn){ this.planFn = planFn; this.cached = null; this.pending = null; }
  async prePlan(interim){
    const text = String(interim||'').trim();
    if(text.length < 8) return null;
    if(this.cached && this.cached.text === text) return this.cached;
    const p = (async()=>{
      try{ const plan = await this.planFn(text);
        this.cached = {text, plan, speculative:true, executed:false};
        return this.cached;
      }catch(_){ return null; }
    })();
    this.pending = p; return p;
  }
  // Only final text may execute. Returns reusable plan iff exact match.
  takeForFinal(finalText){
    const text = String(finalText||'').trim();
    if(this.cached && this.cached.text === text){
      const c = this.cached; this.cached = null;
      return {reuse:true, plan:c.plan, speculative:false};
    }
    this.cached = null;
    return {reuse:false, plan:null, speculative:false};
  }
}
module.exports = { VadDetector, rmsLevel, LatencyTracker, bargeInDecision, SpeculativePlanner };
