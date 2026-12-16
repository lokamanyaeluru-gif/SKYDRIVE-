'use strict';
// Ultra-low-latency mode (v1.0). Honest scope: ultra cuts LOCAL overhead
// and frame size (768px JPEG q0.5, adaptive 4-12fps stream, bigger safe
// action batches, predictive next-action prefetch, local reflex clicks
// for obstruction patterns, warm Gemini Live / OpenCode connections).
// It cannot remove the model round-trip floor: every brain decision
// still costs network + model time, measured for real in the latency
// tracker below (p50/p95 are 'unknown' until real samples exist —
// live-only, never invented numbers).
//
// Enablement: OPENSKY_ULTRA=1 is the DEFAULT when GEMINI_API_KEY is
// present. OPENSKY_ULTRA=0 always turns it off; OPENSKY_ULTRA=1 turns
// it on even without a key (local overhead cuts still apply; Gemini
// Live preference/warm-up then simply have no key to use). Explicit
// per-knob env (OPENSKY_CAPTURE_WIDTH, OPENSKY_JPEG_QUALITY,
// OPENSKY_STREAM_FPS, OPENSKY_CU_BATCH, OPENSKY_GEMINI_LIVE=0, ...)
// always wins over ultra defaults.
const liveOnly = require('./live-only');

const ULTRA_DEFAULTS = Object.freeze({
  frameWidth: 768, jpegQuality: 0.5,
  streamFps: 12, streamFpsMin: 4, streamFpsMax: 12,
  batchMax: 8,
});
const NORMAL_DEFAULTS = Object.freeze({
  frameWidth: 960, jpegQuality: 0.6,
  streamFps: 8, streamFpsMin: 8, streamFpsMax: 8,
  batchMax: 4,
});

function hasGeminiKey(env) {
  return !!(env && String(env.GEMINI_API_KEY || '').trim());
}
// {enabled, explicit, source} — source explains WHY, for honest status.
function mode(env) {
  env = env || process.env;
  const flag = liveOnly.parseFlag(env, 'OPENSKY_ULTRA');
  if (flag.explicit) {
    // Set but unrecognised is not a yes (same rule as live-only flags).
    return { enabled: flag.value === true, explicit: true,
      source: flag.value === true ? 'env-on' : 'env-off' };
  }
  if (hasGeminiKey(env))
    return { enabled: true, explicit: false, source: 'gemini-key-default' };
  return { enabled: false, explicit: false, source: 'no-gemini-key' };
}
function enabled(env) { return mode(env).enabled; }

function numEnv(env, names) {
  for (const name of names) {
    const raw = env ? env[name] : undefined;
    if (raw !== undefined && raw !== null && String(raw).trim() !== '') {
      const n = Number(raw);
      if (Number.isFinite(n)) return { value: n, name };
      return { value: null, name }; // explicit but unparseable: caller defaults
    }
  }
  return null;
}
function subFlag(env, name, fallback) {
  const flag = liveOnly.parseFlag(env, name);
  return flag.explicit ? flag.value === true : fallback;
}
function clamp(v, lo, hi) { return Math.min(hi, Math.max(lo, v)); }

// Resolve every ultra-affected knob in one place. Explicit env wins;
// ultra defaults next; normal defaults last. `overrides` names which
// knobs the user pinned explicitly (for status/docs honesty).
function resolveConfig(env) {
  env = env || process.env;
  const m = mode(env);
  const d = m.enabled ? ULTRA_DEFAULTS : NORMAL_DEFAULTS;
  const overrides = {};

  const widthEnv = numEnv(env,
    ['OPENSKY_CAPTURE_WIDTH', 'OPENSKY_STREAM_WIDTH', 'OPENSKY_ULTRA_FRAME_WIDTH']);
  let frameWidth = d.frameWidth;
  if (widthEnv && widthEnv.value > 0) {
    frameWidth = Math.round(clamp(widthEnv.value, 320, 3840));
    overrides.frameWidth = widthEnv.name;
  }

  const qualityEnv = numEnv(env,
    ['OPENSKY_JPEG_QUALITY', 'OPENSKY_STREAM_JPEG_QUALITY', 'OPENSKY_ULTRA_JPEG_QUALITY']);
  let jpegQuality = d.jpegQuality;
  if (qualityEnv && qualityEnv.value > 0) {
    let q = qualityEnv.value;
    if (q > 1) q = q / 100; // accept 50 or 0.5
    jpegQuality = clamp(q, 0.3, 0.95);
    overrides.jpegQuality = qualityEnv.name;
  }

  const fpsEnv = numEnv(env, ['OPENSKY_STREAM_FPS', 'OPENSKY_ULTRA_STREAM_FPS']);
  let streamFps = d.streamFps;
  let streamFpsMin = d.streamFpsMin;
  let streamFpsMax = d.streamFpsMax;
  if (fpsEnv && fpsEnv.value > 0) {
    // Explicit fps is the target/ceiling. Ultra still adapts down to
    // 4fps on a static screen (never above the explicit ceiling);
    // without ultra the explicit value is a fixed rate.
    streamFps = clamp(Math.round(fpsEnv.value), 1, 30);
    streamFpsMax = streamFps;
    streamFpsMin = m.enabled ? Math.min(ULTRA_DEFAULTS.streamFpsMin, streamFps)
      : streamFps;
    overrides.streamFps = fpsEnv.name;
  }
  const adaptiveFps = m.enabled && streamFpsMax > streamFpsMin &&
    subFlag(env, 'OPENSKY_ULTRA_ADAPTIVE_FPS', true);

  const batchEnv = numEnv(env, ['OPENSKY_CU_BATCH', 'OPENSKY_ULTRA_BATCH_MAX']);
  let batchMax = d.batchMax;
  let batchEnabled = true;
  const batchRaw = String(env.OPENSKY_CU_BATCH ?? '').trim().toLowerCase();
  if (['0', 'off', 'false', 'no'].includes(batchRaw)) {
    batchMax = 1; batchEnabled = false; overrides.batchMax = 'OPENSKY_CU_BATCH';
  } else if (batchEnv && batchEnv.value > 0) {
    batchMax = Math.round(clamp(batchEnv.value, 1, 8));
    overrides.batchMax = batchEnv.name;
  }

  // Gemini Live preference: ultra + key, unless the user explicitly
  // turned Live off (OPENSKY_GEMINI_LIVE=0 wins over ultra).
  const liveFlag = liveOnly.parseFlag(env, 'OPENSKY_GEMINI_LIVE');
  const livePreferred = m.enabled && hasGeminiKey(env) && liveFlag.value !== false;
  if (liveFlag.explicit) overrides.livePreferred = 'OPENSKY_GEMINI_LIVE';

  const keepAliveEnv = numEnv(env, ['OPENSKY_ULTRA_KEEPALIVE_MS']);
  return {
    enabled: m.enabled, explicit: m.explicit, source: m.source,
    livePreferred,
    liveExplicit: liveFlag.explicit ? liveFlag.value === true : false,
    frameWidth, jpegQuality,
    streamFps, streamFpsMin, streamFpsMax, adaptiveFps,
    batchMax, batchEnabled,
    prefetch: m.enabled && subFlag(env, 'OPENSKY_ULTRA_PREFETCH', true),
    reflex: m.enabled && subFlag(env, 'OPENSKY_ULTRA_REFLEX', true),
    warmup: m.enabled && subFlag(env, 'OPENSKY_ULTRA_WARMUP', true),
    keepAliveMs: keepAliveEnv && keepAliveEnv.value > 0
      ? Math.round(clamp(keepAliveEnv.value, 1000, 300000)) : 30000,
    prefetchMaxDiff: (() => {
      const e = numEnv(env, ['OPENSKY_ULTRA_PREFETCH_MAX_DIFF']);
      return e && e.value >= 0 ? clamp(e.value, 0, 1) : 0.35;
    })(),
    overrides,
  };
}

// Convenience accessors used by speed/stream/vision defaults.
function frameWidth(env) { return resolveConfig(env).frameWidth; }
function jpegQuality(env, fallback) {
  const cfg = resolveConfig(env);
  if (cfg.overrides.jpegQuality || cfg.enabled) return cfg.jpegQuality;
  if (fallback == null) return cfg.jpegQuality;
  let q = Number(fallback);
  if (!Number.isFinite(q) || q <= 0) return cfg.jpegQuality;
  if (q > 1) q = q / 100;
  return clamp(q, 0.3, 0.95);
}
function streamFps(env) { return resolveConfig(env).streamFps; }
function batchMax(env) { return resolveConfig(env).batchMax; }
function livePreferred(env) { return resolveConfig(env).livePreferred; }

// --- Adaptive fps: motion -> fps within [min, max] ---------------------
// Pure mapping. diff_ratio ~0 (static) -> min; >=0.05 (busy screen)
// -> max; log-interpolated between so small changes still lift fps.
function adaptiveFpsForMotion(motion, cfg) {
  cfg = cfg || resolveConfig();
  const min = cfg.streamFpsMin, max = cfg.streamFpsMax;
  if (!cfg.adaptiveFps || max <= min) return cfg.streamFps;
  let ratio = typeof motion === 'number' ? motion
    : motion && typeof motion.diff_ratio === 'number' ? motion.diff_ratio
    : motion && motion.screen_changed ? 0.05 : 0;
  if (!Number.isFinite(ratio) || ratio < 0) ratio = 0;
  if (ratio <= 0.002) return min;
  if (ratio >= 0.05) return max;
  const t = (Math.log(ratio) - Math.log(0.002)) /
    (Math.log(0.05) - Math.log(0.002));
  return Math.round(min + t * (max - min));
}
// Stateful controller: rises immediately on motion, decays gradually
// on a static screen (hysteresis, so fps does not flap every frame).
class AdaptiveFps {
  constructor(cfg) {
    this.cfg = cfg || resolveConfig();
    this.fps = this.cfg.streamFps; // start at target/max, decay if static
    this.samples = 0;
  }
  update(motion) {
    this.samples++;
    const want = adaptiveFpsForMotion(motion, this.cfg);
    if (want >= this.fps) this.fps = want;
    else this.fps = Math.max(want, Math.round(this.fps * 0.7));
    return this.fps;
  }
  reset(cfg) { if (cfg) this.cfg = cfg; this.fps = this.cfg.streamFps; }
  stats() {
    return { fps: this.fps, min: this.cfg.streamFpsMin,
      max: this.cfg.streamFpsMax, adaptive: !!this.cfg.adaptiveFps,
      samples: this.samples };
  }
}

// --- Latency budget tracker: real measured samples only ----------------
function percentile(sorted, p) {
  if (!sorted.length) return null;
  const idx = Math.min(sorted.length - 1,
    Math.max(0, Math.ceil(p / 100 * sorted.length) - 1));
  return sorted[idx];
}
class LatencyBudget {
  constructor(max) { this.max = max || 100; this.kinds = new Map(); }
  record(kind, ms) {
    // Only real, finite, non-negative measurements count. Anything
    // else is ignored rather than turned into an invented number.
    if (!Number.isFinite(ms) || ms < 0) return false;
    const k = String(kind || 'brain');
    if (!this.kinds.has(k)) this.kinds.set(k, []);
    const arr = this.kinds.get(k);
    arr.push(Math.round(ms));
    if (arr.length > this.max) arr.shift();
    return true;
  }
  summary(kind) {
    const arr = this.kinds.get(String(kind || 'brain')) || [];
    if (!arr.length)
      return { status: 'unknown', n: 0, p50Ms: null, p95Ms: null,
        lastMs: null, avgMs: null };
    const sorted = [...arr].sort((a, b) => a - b);
    return { status: 'measured', n: arr.length,
      p50Ms: percentile(sorted, 50), p95Ms: percentile(sorted, 95),
      lastMs: arr[arr.length - 1],
      avgMs: Math.round(arr.reduce((a, b) => a + b, 0) / arr.length) };
  }
  stats() {
    const out = {};
    for (const kind of ['brain', 'step', 'total', 'frame'])
      out[kind] = this.summary(kind);
    for (const kind of this.kinds.keys())
      if (!out[kind]) out[kind] = this.summary(kind);
    return out;
  }
  clear() { this.kinds.clear(); }
}
const latency = new LatencyBudget();
function recordLatency(kind, ms) { return latency.record(kind, ms); }
function latencyStats() { return latency.stats(); }

// --- Predictive next-action prefetch slot ------------------------------
// Holds ONE in-flight speculative decision. It never executes anything:
// the caller must re-observe the fresh screen, validate against it
// (divergence / takeover / risky-action checks) and still consume the
// normal approval session before any prefetched action may run.
// cancel() (takeover, divergence, failure) makes a late result
// unusable even if the underlying promise later resolves.
class NextActionPrefetch {
  constructor(opts) {
    opts = opts || {};
    this.enabled = opts.enabled !== false;
    this.isAborted = typeof opts.isAborted === 'function'
      ? opts.isAborted : () => false;
    this.onCancel = typeof opts.onCancel === 'function' ? opts.onCancel : null;
    this.current = null; // {key, promise, cancelled, reason, startedAt, baseHash}
    this.statsData = { started: 0, cancelled: 0, discarded: 0, used: 0, failed: 0 };
  }
  start(key, fn, meta) {
    if (!this.enabled || typeof fn !== 'function') return null;
    if (this.current && !this.current.settled) this.cancel('superseded');
    const entry = { key: String(key || ''), cancelled: false, settled: false,
      reason: null, startedAt: Date.now(), meta: meta || {},
      baseHash: (meta && meta.baseHash) || null };
    this.statsData.started++;
    // Start immediately: the whole point is overlapping the brain
    // round-trip with execution of the current batch.
    let started;
    try { started = fn(); } catch (e) { started = Promise.reject(e); }
    entry.promise = Promise.resolve(started)
      .then((value) => { entry.settled = true; entry.value = value; return value; },
        (err) => { entry.settled = true; entry.error = err;
          this.statsData.failed++; throw err; });
    // A cancelled/never-taken prefetch must not crash the process with
    // an unhandled rejection; take() still observes the real outcome.
    entry.promise.catch(() => {});
    this.current = entry;
    return entry;
  }
  cancel(reason) {
    const entry = this.current;
    if (!entry || entry.cancelled) return false;
    entry.cancelled = true;
    entry.reason = reason || 'cancelled';
    this.statsData.cancelled++;
    if (this.onCancel) try { this.onCancel(entry.reason); } catch (_) {}
    return true;
  }
  // Returns the prefetched value, or null when cancelled / aborted /
  // key mismatch / failed. Awaiting a still-running prefetch is the
  // caller's choice; validation against a fresh observation is too.
  async take(key) {
    const entry = this.current;
    if (!entry) return null;
    if (key != null && String(key) !== entry.key) {
      this.cancel('key-mismatch'); this.current = null;
      this.statsData.discarded++;
      return null;
    }
    this.current = null;
    if (entry.cancelled || this.isAborted()) {
      this.statsData.discarded++;
      return null;
    }
    try {
      const value = await entry.promise;
      if (entry.cancelled || this.isAborted()) {
        this.statsData.discarded++;
        return null;
      }
      this.statsData.used++;
      return value;
    } catch (_) {
      this.statsData.discarded++;
      return null;
    }
  }
  // Caller took the value but fresh-observation validation rejected
  // it (divergence / terminal / risky): reclassify used -> discarded.
  discardTaken() {
    if (this.statsData.used > 0) this.statsData.used--;
    this.statsData.discarded++;
  }
  peek() {
    const e = this.current;
    return e ? { key: e.key, cancelled: e.cancelled, settled: e.settled,
      reason: e.reason, baseHash: e.baseHash } : null;
  }
  stats() { return { ...this.statsData, pending: !!this.current }; }
}

// Validate a prefetched decision against a FRESH observation before it
// may be used. Divergent screen (large diff vs the frame the
// prediction was based on), takeover, a terminal done/fail (done must
// be confirmed on a fresh frame by a fresh decision), or any
// send/delete/pay-flavoured action all force a fresh decision.
const RISKY_PREFETCH_RE =
  /\b(send|delete|pay|buy|purchase|checkout|transfer|remove|trash|erase|submit order|place order)\b/i;
function validatePrefetched(decision, freshFrame, opts) {
  opts = opts || {};
  if (!decision || !decision.action)
    return { usable: false, reason: 'no-prefetched-decision' };
  if (opts.aborted) return { usable: false, reason: 'takeover' };
  if (!freshFrame || !freshFrame.dataUrl)
    return { usable: false, reason: 'no-fresh-observation' };
  const actions = Array.isArray(decision.actions) && decision.actions.length
    ? decision.actions : [decision.action];
  if (actions.some(a => a.action === 'done' || a.action === 'fail' || a.done))
    return { usable: false, reason: 'terminal-needs-fresh-decision' };
  if (actions.some(a => RISKY_PREFETCH_RE.test(
      String(a.reason || '') + ' ' + String(a.text || ''))))
    return { usable: false, reason: 'risky-action-needs-fresh-decision' };
  const diff = opts.diff || null;
  const maxDiff = opts.maxDiff == null ? 0.35 : opts.maxDiff;
  if (diff && typeof diff.diff_ratio === 'number' && diff.diff_ratio > maxDiff)
    return { usable: false, reason: 'screen-diverged', diffRatio: diff.diff_ratio };
  return { usable: true, reason: 'fresh-observation-validated',
    diffRatio: diff ? diff.diff_ratio : null };
}

// --- Connection warm-up (deps injected; never throws) ------------------
// deps: {connectLive, keepAliveLive, ensureOpenCode, discoverOpenCode,
//        prefetchProviders} — any may be absent (then that leg is
// reported 'skipped' with the reason, not faked as warm).
let lastWarmup = null;
async function warmup(env, deps) {
  env = env || process.env; deps = deps || {};
  const cfg = resolveConfig(env);
  const t0 = Date.now();
  const result = { status: 'skipped', ultra: cfg.enabled,
    live: { status: 'skipped', reason: null },
    opencode: { status: 'skipped', reason: null },
    providers: { status: 'skipped', reason: null },
    ms: 0, at: new Date().toISOString() };
  if (!cfg.enabled) {
    result.live.reason = result.opencode.reason =
      result.providers.reason = 'ultra off';
    result.ms = Date.now() - t0; lastWarmup = result; return result;
  }
  if (!cfg.warmup) {
    result.live.reason = result.opencode.reason =
      result.providers.reason = 'OPENSKY_ULTRA_WARMUP=0';
    result.ms = Date.now() - t0; lastWarmup = result; return result;
  }
  const jobs = [];
  if (cfg.livePreferred && typeof deps.connectLive === 'function') {
    jobs.push((async () => {
      try {
        await deps.connectLive();
        if (typeof deps.keepAliveLive === 'function')
          await deps.keepAliveLive(cfg.keepAliveMs);
        result.live = { status: 'warm', reason: null };
      } catch (e) {
        result.live = { status: 'failed',
          reason: String((e && e.message) || e).slice(0, 300) };
      }
    })());
  } else {
    result.live.reason = !hasGeminiKey(env) ? 'no GEMINI_API_KEY'
      : !cfg.livePreferred ? 'Gemini Live not preferred (explicitly off)'
      : 'no Live connector wired';
  }
  if (typeof deps.ensureOpenCode === 'function' ||
      typeof deps.discoverOpenCode === 'function') {
    jobs.push((async () => {
      try {
        let server = null;
        if (typeof deps.ensureOpenCode === 'function')
          server = await deps.ensureOpenCode();
        if (typeof deps.discoverOpenCode === 'function')
          await deps.discoverOpenCode();
        result.opencode = server
          ? { status: 'warm', reason: null, serve: true }
          : { status: 'warm', reason: null, serve: false };
      } catch (e) {
        // No binary / no models is an honest skip, not a failure of
        // the whole warm-up: the CLI-spawn / other-brain path remains.
        result.opencode = { status: 'skipped',
          reason: String((e && e.message) || e).slice(0, 300) };
      }
    })());
  } else {
    result.opencode.reason = 'no OpenCode connector wired';
  }
  if (typeof deps.prefetchProviders === 'function') {
    jobs.push((async () => {
      try {
        await deps.prefetchProviders();
        result.providers = { status: 'warm', reason: null };
      } catch (e) {
        result.providers = { status: 'failed',
          reason: String((e && e.message) || e).slice(0, 300) };
      }
    })());
  } else {
    result.providers.reason = 'no provider prefetch wired';
  }
  await Promise.all(jobs);
  result.status = [result.live, result.opencode, result.providers]
    .some(x => x.status === 'warm') ? 'warm' : 'skipped';
  result.ms = Date.now() - t0;
  lastWarmup = result;
  return result;
}
function warmupStatus() {
  return lastWarmup || { status: 'unknown', live: { status: 'unknown' },
    opencode: { status: 'unknown' }, providers: { status: 'unknown' } };
}
function _resetWarmupForTests() { lastWarmup = null; }

// --- Status for dashboard / `status` command ---------------------------
function status(env) {
  const cfg = resolveConfig(env);
  const lat = latencyStats();
  return { ...cfg, latency: lat, warmup: warmupStatus(),
    summary: formatStatus(cfg, lat) };
}
function fmtMs(v) { return v == null ? 'unknown' : v + 'ms'; }
function formatStatus(cfg, lat) {
  cfg = cfg || resolveConfig();
  lat = lat || latencyStats();
  const brain = lat.brain || { status: 'unknown', n: 0 };
  const latencyPart = brain.status === 'measured'
    ? `brain p50 ${fmtMs(brain.p50Ms)} / p95 ${fmtMs(brain.p95Ms)} (n=${brain.n}, measured)`
    : 'brain p50/p95 unknown (no measured brain calls yet)';
  if (!cfg.enabled)
    return `ultra: off (${cfg.source}) · frame ${cfg.frameWidth}px q${cfg.jpegQuality}` +
      ` · stream ${cfg.streamFps}fps · batch≤${cfg.batchMax} · ${latencyPart}`;
  const why = cfg.source === 'gemini-key-default'
    ? 'default with GEMINI_API_KEY' : 'OPENSKY_ULTRA=1';
  return `ultra: on (${why})` +
    (cfg.livePreferred ? ' · Gemini Live preferred' : ' · Gemini Live not preferred') +
    ` · frame ${cfg.frameWidth}px q${cfg.jpegQuality}` +
    (cfg.adaptiveFps
      ? ` · stream adaptive ${cfg.streamFpsMin}-${cfg.streamFpsMax}fps`
      : ` · stream ${cfg.streamFps}fps`) +
    ` · batch≤${cfg.batchMax}` +
    ` · prefetch ${cfg.prefetch ? 'on' : 'off'}` +
    ` · reflex ${cfg.reflex ? 'on' : 'off'}` +
    ` · warmup ${cfg.warmup ? 'on' : 'off'}` +
    ` · ${latencyPart}`;
}

module.exports = {
  ULTRA_DEFAULTS, NORMAL_DEFAULTS,
  mode, enabled, hasGeminiKey, resolveConfig,
  frameWidth, jpegQuality, streamFps, batchMax, livePreferred,
  adaptiveFpsForMotion, AdaptiveFps,
  LatencyBudget, latency, recordLatency, latencyStats,
  NextActionPrefetch, validatePrefetched,
  warmup, warmupStatus, _resetWarmupForTests,
  status, formatStatus,
};
