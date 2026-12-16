'use strict';
// Live screen stream primitives (pure, testable without Electron).
// Renderer captures via getDisplayMedia/desktopCapturer video track and
// sends sampled frames over IPC; main ingests them here. Adaptive sampler:
// target fps from env, unchanged frames skipped by motion diff, frames
// downscaled to a max width. Latest frame + fps/latency metrics are kept
// in memory only. Vision loop consumes latest streamed frame when fresh,
// otherwise falls back to screenshot capture (computer-use.js).
// Ultra mode: adaptive 12fps ceiling decaying to 4fps on a static
// screen (motion-based), 768px frames at JPEG q0.5 — explicit env
// (OPENSKY_STREAM_FPS / OPENSKY_CAPTURE_WIDTH / OPENSKY_JPEG_QUALITY)
// always wins over ultra defaults.
const vision = require('./vision');
const ultra = require('./ultra');
const { jpegQuality, captureWidth } = require('./speed');

function targetFps(env){ return ultra.streamFps(env || process.env); }
function maxWidth(env){ return captureWidth(env); } // 960 normal, 768 ultra
function motionThreshold(env){
  env = env || process.env;
  const n = Number(env.OPENSKY_MOTION_THRESHOLD ?? 0.002);
  return Number.isFinite(n) && n>=0 ? Math.min(0.5,n) : 0.002;
}
// Downscale dimensions preserving aspect; never upscale.
function downscaleDims(width, height, maxW){
  width = Math.max(1, Math.round(Number(width) || 1));
  height = Math.max(1, Math.round(Number(height) || 1));
  maxW = Math.max(1, Math.round(Number(maxW) || width));
  if(width <= maxW) return {width, height, scaled:false};
  return {width:maxW, height:Math.max(1, Math.round(height * maxW / width)), scaled:true};
}

class FrameSampler {
  constructor(opts){
    opts = opts || {};
    this.env = opts.env || process.env;
    this.config = opts.config || ultra.resolveConfig(this.env);
    // An explicit fps option pins a fixed rate (tests / callers);
    // otherwise ultra adaptive fps (motion-based 4-12) drives it.
    this.adaptive = opts.fps ? null
      : (this.config.adaptiveFps ? new ultra.AdaptiveFps(this.config) : null);
    this.fps = opts.fps || targetFps(this.env);
    this.currentFps = this.fps;
    this.minIntervalMs = 1000 / this.currentFps;
    this.motionThreshold = opts.motionThreshold == null ? motionThreshold(this.env) : opts.motionThreshold;
    this.lastSampleAt = 0;
    this.lastFrame = null;
    this.sampled = 0; this.skippedRate = 0; this.skippedUnchanged = 0; this.skippedDuplicate = 0; this.lastHash = null;
  }
  // Re-resolve config after .env/settings load (main constructs the
  // cache before initDataRoot). Explicit env still wins.
  refreshConfig(env){
    if(env) this.env = env;
    this.config = ultra.resolveConfig(this.env);
    this.adaptive = this.config.adaptiveFps
      ? new ultra.AdaptiveFps(this.config) : null;
    this.fps = this.config.streamFps;
    this.currentFps = this.fps;
    this.minIntervalMs = 1000 / this.currentFps;
    this.motionThreshold = motionThreshold(this.env);
    return this.config;
  }
  noteMotion(motion){
    if(!this.adaptive) return this.currentFps;
    this.currentFps = this.adaptive.update(motion);
    this.minIntervalMs = 1000 / this.currentFps;
    return this.currentFps;
  }
  // Returns {accept, reason, diff}. now injectable for tests.
  offer(frame, now){
    now = now == null ? Date.now() : now;
    if(now - this.lastSampleAt < this.minIntervalMs){
      this.skippedRate++; return {accept:false, reason:'rate-limit'};
    }
    // Exact dedupe first (cheap hash): identical frame never goes to a brain.
    const hash = frame ? (frame.hash || vision.hashFrame(frame)) : null;
    if(hash && hash === this.lastHash){
      this.skippedDuplicate++; this.noteMotion(0);
      return {accept:false, reason:'duplicate-frame', hash};
    }
    let diff = null;
    if(this.lastFrame && frame){
      diff = vision.diffFrames(this.lastFrame, frame);
      const ratio = diff.diff_ratio == null ? 1 : diff.diff_ratio;
      this.noteMotion(ratio);
      if(!diff.screen_changed || ratio < this.motionThreshold){
        this.skippedUnchanged++;
        return {accept:false, reason:'unchanged', diff};
      }
    }
    this.lastSampleAt = now; this.lastFrame = frame; this.lastHash = hash; this.sampled++;
    return {accept:true, reason:'sampled', diff};
  }
  stats(){ return {fps:this.fps, current_fps:this.currentFps,
    adaptive:!!this.adaptive,
    fps_min:this.config.streamFpsMin, fps_max:this.config.streamFpsMax,
    sampled:this.sampled,
    skipped_rate:this.skippedRate, skipped_unchanged:this.skippedUnchanged,
      skipped_duplicate:this.skippedDuplicate, motion_threshold:this.motionThreshold}; }
}

class ScreenStreamCache {
  constructor(opts){
    opts = opts || {};
    this.env = opts.env || process.env;
    this.sampler = opts.sampler || new FrameSampler({env:this.env});
    this.latestFrame = null;
    this.active = false;
    this.startedAt = null; this.stoppedAt = null;
    this.framesIngested = 0; this.framesAccepted = 0;
    this.acceptTimes = []; // rolling window for measured fps
    this.lastLatencyMs = null;
  }
  refreshConfig(env){
    if(env) this.env = env;
    if(this.sampler.refreshConfig) this.sampler.refreshConfig(this.env);
    return this.stats();
  }
  start(now){ this.refreshConfig(); this.active = true; this.startedAt = now == null ? Date.now() : now; return this.stats(now); }
  stop(now){
    this.active = false; this.stoppedAt = now == null ? Date.now() : now;
    this.latestFrame = null; this.acceptTimes = [];
    return this.stats(now);
  }
  // Ingest one renderer frame. Frame: {dataUrl,width,height,bitmap?,
  // display?,capturedAt? (ms epoch or ISO)}. Returns accept verdict.
  ingest(frame, now){
    now = now == null ? Date.now() : now;
    if(!this.active) return {accept:false, reason:'stream-not-active'};
    if(!frame || !frame.dataUrl) return {accept:false, reason:'empty-frame'};
    this.framesIngested++;
    const verdict = this.sampler.offer(frame, now);
    if(!verdict.accept) return {...verdict, stats:this.stats(now)};
    const capturedMs = typeof frame.capturedAt === 'number' ? frame.capturedAt
      : (frame.capturedAt ? Date.parse(frame.capturedAt) : now);
    this.lastLatencyMs = Math.max(0, now - (Number.isFinite(capturedMs) ? capturedMs : now));
    const stored = {...frame,
      hash: frame.hash || vision.hashFrame(frame),
      capturedAt: new Date(Number.isFinite(capturedMs) ? capturedMs : now).toISOString(),
      receivedAt: new Date(now).toISOString(),
      source: 'stream',
      cropHint: (this.env.OPENSKY_CROP_TO_CHANGE==='1' && verdict.diff && verdict.diff.region)
        ? verdict.diff.region : (frame.cropHint || null),
      diff: verdict.diff || (this.latestFrame ? vision.diffFrames(this.latestFrame, frame)
        : {screen_changed:false, diff_ratio:0, method:'first-frame'})};
    this.latestFrame = stored;
    this.framesAccepted++;
    this.acceptTimes.push(now);
    this.acceptTimes = this.acceptTimes.filter(t => now - t <= 5000);
    return {accept:true, reason:'sampled', frame:stored, stats:this.stats(now)};
  }
  // Fresh latest frame or null (stale frames must not drive clicks).
  latest(now, maxAgeMs){
    now = now == null ? Date.now() : now;
    maxAgeMs = maxAgeMs == null
      ? Number(this.env.OPENSKY_STREAM_MAX_AGE_MS || 2000) : maxAgeMs;
    if(!this.active || !this.latestFrame) return null;
    const age = now - Date.parse(this.latestFrame.receivedAt);
    return age <= maxAgeMs ? this.latestFrame : null;
  }
  measuredFps(now){
    now = now == null ? Date.now() : now;
    const win = this.acceptTimes.filter(t => now - t <= 5000);
    if(win.length < 2) return 0;
    const span = (win[win.length-1] - win[0]) / 1000;
    return span > 0 ? Math.round((win.length-1) / span * 10) / 10 : 0;
  }
  stats(now){
    now = now == null ? Date.now() : now;
    const f = this.latestFrame;
    const cfg = ultra.resolveConfig(this.env);
    return {active:this.active, target_fps:this.sampler.fps,
      current_fps:this.sampler.currentFps == null ? this.sampler.fps : this.sampler.currentFps,
      adaptive_fps:!!this.sampler.adaptive,
      fps_min:cfg.streamFpsMin, fps_max:cfg.streamFpsMax,
      frame_width:cfg.frameWidth, jpeg_quality:cfg.jpegQuality,
      ultra:cfg.enabled,
      measured_fps:this.measuredFps(now),
      frames_ingested:this.framesIngested, frames_accepted:this.framesAccepted,
      sampler:this.sampler.stats(),
      last_frame_age_ms: f ? Math.max(0, now - Date.parse(f.receivedAt)) : null,
      last_latency_ms:this.lastLatencyMs,
      width:f ? f.width : null, height:f ? f.height : null,
      hash:f ? f.hash : null};
  }
}
module.exports = { FrameSampler, ScreenStreamCache, targetFps, maxWidth, downscaleDims, motionThreshold, jpegQuality };
