'use strict';
// PCM audio primitives for Gemini Live full duplex (pure, testable).
// Live input: 16-bit PCM, 16 kHz, mono. Live output: 16-bit PCM, 24 kHz.
// Renderer captures mic via WebAudio, downsamples with these rules (the
// renderer copy is small and mirrors floatToPcm16/resampleLinear), sends
// base64 chunks over IPC; main forwards to the Live WebSocket. Playback
// is OFF unless the user enables voice reply (silent by default).
const INPUT_RATE = 16000, OUTPUT_RATE = 24000;
function clampSample(v){ v = Number(v); return Number.isFinite(v) ? Math.max(-1, Math.min(1, v)) : 0; }
function floatToPcm16(samples){
  const out = new Int16Array(samples.length);
  for(let i=0;i<samples.length;i++){
    const s = clampSample(samples[i]);
    out[i] = s < 0 ? Math.round(s*32768) : Math.round(s*32767);
  }
  return out;
}
function pcm16ToFloat(int16){
  const out = new Float32Array(int16.length);
  for(let i=0;i<int16.length;i++) out[i] = int16[i] < 0 ? int16[i]/32768 : int16[i]/32767;
  return out;
}
// Linear resample (good enough for speech; no dependency).
function resampleLinear(samples, fromRate, toRate){
  fromRate = Number(fromRate); toRate = Number(toRate);
  if(!samples || !samples.length || !(fromRate>0) || !(toRate>0)) return new Float32Array(0);
  if(fromRate === toRate) return Float32Array.from(samples, clampSample);
  const outLen = Math.max(1, Math.round(samples.length * toRate / fromRate));
  const out = new Float32Array(outLen);
  const ratio = fromRate / toRate;
  for(let i=0;i<outLen;i++){
    const pos = i * ratio, lo = Math.floor(pos), hi = Math.min(samples.length-1, lo+1);
    const frac = pos - lo;
    out[i] = clampSample(samples[lo]*(1-frac) + samples[hi]*frac);
  }
  return out;
}
function pcm16ToBase64(int16){
  return Buffer.from(int16.buffer, int16.byteOffset, int16.byteLength).toString('base64');
}
function base64ToPcm16(b64){
  const buf = Buffer.from(String(b64||''), 'base64');
  const even = buf.length - (buf.length % 2);
  const out = new Int16Array(even/2);
  for(let i=0;i<out.length;i++) out[i] = buf.readInt16LE(i*2);
  return out;
}
// Mic Float32 chunk (any rate) -> Live realtimeInput audio part.
function micChunkToLivePart(samples, sampleRate){
  const pcm = floatToPcm16(resampleLinear(samples, sampleRate || 48000, INPUT_RATE));
  return {mimeType:`audio/pcm;rate=${INPUT_RATE}`, data:pcm16ToBase64(pcm),
    samples:pcm.length, durationMs:Math.round(pcm.length/INPUT_RATE*1000)};
}
function rmsFloat(samples){
  if(!samples || !samples.length) return 0;
  let sum=0; for(let i=0;i<samples.length;i++){ const v=clampSample(samples[i]); sum+=v*v; }
  return Math.sqrt(sum/samples.length);
}
// Ordered playback queue bookkeeping (renderer does actual WebAudio;
// this decides scheduling offsets and drops stale audio on barge-in).
class PlaybackQueue {
  constructor(opts){
    opts = opts || {};
    this.sampleRate = opts.sampleRate || OUTPUT_RATE;
    this.maxQueuedMs = opts.maxQueuedMs || 4000;
    this.nextStartAt = 0; this.queuedMs = 0; this.generation = 0;
  }
  enqueue(durationMs, nowMs){
    nowMs = nowMs == null ? Date.now() : nowMs;
    if(this.nextStartAt < nowMs){ this.nextStartAt = nowMs; this.queuedMs = 0; }
    if(this.queuedMs + durationMs > this.maxQueuedMs)
      return {accept:false, reason:'queue-full', generation:this.generation};
    const startAt = this.nextStartAt;
    this.nextStartAt += durationMs; this.queuedMs += durationMs;
    return {accept:true, startAt, delayMs:Math.max(0, startAt-nowMs), generation:this.generation};
  }
  // Barge-in / stop: everything queued so far is stale.
  flush(){ this.generation++; this.nextStartAt = 0; this.queuedMs = 0; return this.generation; }
}
module.exports = { INPUT_RATE, OUTPUT_RATE, clampSample, floatToPcm16, pcm16ToFloat,
  resampleLinear, pcm16ToBase64, base64ToPcm16, micChunkToLivePart, rmsFloat, PlaybackQueue };
