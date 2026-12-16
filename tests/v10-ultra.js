'use strict';
// v1.0 ultra-low-latency mode: config resolver defaults/overrides,
// adaptive fps, reflex safe-vs-risky, predictive prefetch cancel /
// divergence, warm-up fakes, latency p50/p95 from real samples only.
// Everything mocked/injected; no network, no real keys, no fake data
// presented as measured (unknown stays unknown).
const assert = require('assert');
const fs = require('fs'); const os = require('os'); const path = require('path');
const ultra = require('../src/agent/ultra');
const reflex = require('../src/agent/reflex');
const speed = require('../src/agent/speed');
const vision = require('../src/agent/vision');
const stream = require('../src/agent/stream');
const providers = require('../src/agent/providers');
const planner = require('../src/agent/planner');
const geminiLive = require('../src/agent/gemini-live');
const performanceMod = require('../src/agent/performance');
const safety = require('../src/agent/safety');
const { runComputerUse } = require('../src/agent/computer-use');
const { StreamingPipeline } = require('../src/agent/pipeline');

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'opensky-ultra-'));
fs.mkdirSync(path.join(root, 'workspace-data'), { recursive: true });
fs.mkdirSync(path.join(root, 'memory'), { recursive: true });
const KEY = { GEMINI_API_KEY: 'test-key-not-real' };

// Frame with a controllable changed-pixel fraction (bitmap diff).
function frame(changedFraction, hash) {
  const W = 100, H = 100;
  const bitmap = Buffer.alloc(W * H * 4, 0);
  const n = Math.round(W * H * (changedFraction || 0));
  for (let i = 0; i < n; i++) bitmap[i * 4] = 255;
  return { dataUrl: 'data:image/jpeg;base64,' +
      Buffer.from(hash || 'f').toString('base64'),
    width: W, height: H, bitmap, hash: hash || 'f',
    display: { bounds: { x: 0, y: 0, width: 1000, height: 1000 },
      scaleFactor: 1 } };
}

(async () => {
  safety.clearStop();
  speed.latencyStats.clear();
  ultra._resetWarmupForTests();

  // ---------- config resolver: defaults ----------
  {
    const off = ultra.resolveConfig({});
    assert.strictEqual(off.enabled, false);
    assert.strictEqual(off.source, 'no-gemini-key');
    assert.strictEqual(off.frameWidth, 960);
    assert.strictEqual(off.jpegQuality, 0.6);
    assert.strictEqual(off.streamFps, 8);
    assert.strictEqual(off.adaptiveFps, false);
    assert.strictEqual(off.batchMax, 4);
    assert.strictEqual(off.livePreferred, false);
    assert.strictEqual(off.prefetch, false);
    assert.strictEqual(off.reflex, false);
    assert.strictEqual(off.warmup, false);

    const on = ultra.resolveConfig(KEY);
    assert.strictEqual(on.enabled, true, 'ultra default on with GEMINI_API_KEY');
    assert.strictEqual(on.source, 'gemini-key-default');
    assert.strictEqual(on.livePreferred, true);
    assert.strictEqual(on.frameWidth, 768);
    assert.strictEqual(on.jpegQuality, 0.5);
    assert.strictEqual(on.streamFps, 12);
    assert.strictEqual(on.streamFpsMin, 4);
    assert.strictEqual(on.streamFpsMax, 12);
    assert.strictEqual(on.adaptiveFps, true);
    assert.strictEqual(on.batchMax, 8);
    assert.strictEqual(on.prefetch, true);
    assert.strictEqual(on.reflex, true);
    assert.strictEqual(on.warmup, true);

    // Env override 0/1.
    assert.strictEqual(ultra.resolveConfig({ ...KEY, OPENSKY_ULTRA: '0' }).enabled, false);
    assert.strictEqual(ultra.resolveConfig({ ...KEY, OPENSKY_ULTRA: '0' }).frameWidth, 960);
    const forced = ultra.resolveConfig({ OPENSKY_ULTRA: '1' });
    assert.strictEqual(forced.enabled, true, 'OPENSKY_ULTRA=1 without key still cuts local overhead');
    assert.strictEqual(forced.livePreferred, false, 'no key = no Live preference');
    assert.strictEqual(forced.frameWidth, 768);
    assert.strictEqual(ultra.enabled({ ...KEY, OPENSKY_ULTRA: 'banana' }), false,
      'unrecognised flag is not a yes');
  }

  // ---------- config resolver: explicit env wins ----------
  {
    const cfg = ultra.resolveConfig({ ...KEY,
      OPENSKY_CAPTURE_WIDTH: '1280', OPENSKY_JPEG_QUALITY: '80',
      OPENSKY_STREAM_FPS: '20', OPENSKY_CU_BATCH: '3',
      OPENSKY_GEMINI_LIVE: '0', OPENSKY_ULTRA_PREFETCH: '0',
      OPENSKY_ULTRA_REFLEX: '0', OPENSKY_ULTRA_WARMUP: '0' });
    assert.strictEqual(cfg.enabled, true);
    assert.strictEqual(cfg.frameWidth, 1280);
    assert.strictEqual(cfg.jpegQuality, 0.8);
    assert.strictEqual(cfg.streamFps, 20);
    assert.strictEqual(cfg.streamFpsMax, 20);
    assert.strictEqual(cfg.streamFpsMin, 4, 'adaptive floor under explicit ceiling');
    assert.strictEqual(cfg.batchMax, 3);
    assert.strictEqual(cfg.livePreferred, false, 'OPENSKY_GEMINI_LIVE=0 wins over ultra');
    assert.strictEqual(cfg.prefetch, false);
    assert.strictEqual(cfg.reflex, false);
    assert.strictEqual(cfg.warmup, false);
    assert.strictEqual(cfg.overrides.frameWidth, 'OPENSKY_CAPTURE_WIDTH');

    const batchOff = ultra.resolveConfig({ ...KEY, OPENSKY_CU_BATCH: '0' });
    assert.strictEqual(batchOff.batchEnabled, false);
    assert.strictEqual(batchOff.batchMax, 1);

    // Wired defaults: speed / stream / vision / config.
    assert.strictEqual(speed.captureWidth({}), 960);
    assert.strictEqual(speed.captureWidth(KEY), 768);
    assert.strictEqual(speed.captureWidth({ ...KEY, OPENSKY_CAPTURE_WIDTH: '1024' }), 1024);
    assert.strictEqual(speed.jpegQuality({}), 0.6);
    assert.strictEqual(speed.jpegQuality(KEY), 0.5);
    assert.strictEqual(speed.jpegQuality({ ...KEY, OPENSKY_JPEG_QUALITY: '0.9' }), 0.9);
    assert.strictEqual(stream.targetFps({}), 8);
    assert.strictEqual(stream.targetFps(KEY), 12);
    assert.strictEqual(stream.maxWidth(KEY), 768);
    const many = JSON.stringify({ actions:
      Array.from({ length: 10 }, () => ({ action: 'click', x: 1, y: 2 })) });
    assert.strictEqual(vision.parseVisionActions(many, null, {}).length, 4);
    assert.strictEqual(vision.parseVisionActions(many, null, KEY).length, 8);
    assert.strictEqual(vision.parseVisionActions(many, 2, KEY).length, 2,
      'explicit maxBatch wins');
    assert.ok(vision.visionSystem(KEY).includes('up to 8'));
    const { ultraConfig } = require('../src/agent/config');
    assert.strictEqual(ultraConfig(KEY).frameWidth, 768);
  }

  // ---------- adaptive fps ----------
  {
    const cfg = ultra.resolveConfig(KEY);
    assert.strictEqual(ultra.adaptiveFpsForMotion(0, cfg), 4);
    assert.strictEqual(ultra.adaptiveFpsForMotion(0.002, cfg), 4);
    assert.strictEqual(ultra.adaptiveFpsForMotion(0.05, cfg), 12);
    assert.strictEqual(ultra.adaptiveFpsForMotion(0.5, cfg), 12);
    const mid = ultra.adaptiveFpsForMotion(0.01, cfg);
    assert.ok(mid > 4 && mid < 12, 'mid motion = mid fps, got ' + mid);
    assert.strictEqual(ultra.adaptiveFpsForMotion(0.5, ultra.resolveConfig({})), 8,
      'no adaptive fps without ultra');

    const ctl = new ultra.AdaptiveFps(cfg);
    assert.strictEqual(ctl.fps, 12, 'starts at ceiling');
    assert.strictEqual(ctl.update(0), 8, 'decays gradually when static');
    ctl.update(0); ctl.update(0);
    assert.strictEqual(ctl.fps, 4, 'decays to floor');
    assert.strictEqual(ctl.update(0.2), 12, 'rises immediately on motion');

    // Sampler integration: static frames decay, busy frames rise.
    const sampler = new stream.FrameSampler({ env: KEY });
    assert.strictEqual(sampler.currentFps, 12);
    assert.strictEqual(sampler.offer(frame(0, 'a'), 1000).accept, true);
    sampler.offer(frame(0, 'a'), 2000); // duplicate = no motion
    assert.ok(sampler.currentFps < 12, 'duplicate decays fps');
    sampler.offer(frame(0.5, 'b'), 3000); // big change
    assert.strictEqual(sampler.currentFps, 12);
    assert.strictEqual(sampler.stats().adaptive, true);
    assert.strictEqual(sampler.stats().fps_min, 4);
    assert.strictEqual(sampler.stats().fps_max, 12);

    const cache = new stream.ScreenStreamCache({ env: KEY });
    const st = cache.start(1000);
    assert.strictEqual(st.ultra, true);
    assert.strictEqual(st.frame_width, 768);
    assert.strictEqual(st.jpeg_quality, 0.5);
    assert.strictEqual(st.adaptive_fps, true);
    cache.stop(2000);
  }

  // ---------- reflex: safe patterns ----------
  {
    const cookie = reflex.findReflex({ candidates: [
      { label: 'We use cookies to improve your experience', x: 500, y: 900 },
      { label: 'Accept all', x: 700, y: 900 },
      { label: 'Reject all', x: 300, y: 900 }] });
    assert.strictEqual(cookie.pattern, 'cookie-reject',
      'reject preferred over accept');
    assert.strictEqual(cookie.action.x, 300);

    const close = reflex.findReflex({ candidates: [
      { label: 'Close dialog', x: 950, y: 50 }] });
    assert.strictEqual(close.pattern, 'close-dialog');

    const bareCloseNoCtx = reflex.findReflex({ candidates: [
      { label: 'Close', x: 950, y: 50 }] });
    assert.strictEqual(bareCloseNoCtx.action, null,
      'bare Close without dialog context is not a reflex');

    // OCR words joined into a phrase.
    const skip = reflex.findReflex({
      words: [{ text: 'Skip', normX: 880, normY: 900, conf: 90 },
              { text: 'Ad', normX: 930, normY: 900, conf: 88 }],
      frame: frame(0, 'x') });
    assert.strictEqual(skip.pattern, 'skip-ad');
    assert.strictEqual(skip.source, 'ocr');

    // A11y elements: global px -> norm1000 centre.
    const a11y = reflex.findReflex({
      elements: [{ name: 'No thanks', role: 'button',
        x: 400, y: 500, width: 200, height: 40 }],
      display: { bounds: { x: 0, y: 0, width: 1000, height: 1000 } } });
    assert.strictEqual(a11y.pattern, 'close-dialog');
    assert.strictEqual(a11y.action.x, 500);
    assert.strictEqual(a11y.action.y, 520);

    const next = reflex.findReflex({ instruction: 'finish the setup wizard',
      candidates: [{ label: 'Continue', x: 800, y: 900 }] });
    assert.strictEqual(next.pattern, 'next');
  }

  // ---------- reflex: risky refusal ----------
  {
    for (const label of ['Send', 'Delete', 'Pay now', 'Buy now',
        'Checkout', 'Place order', 'Accept terms', 'Subscribe',
        'Allow notifications', 'Remove', 'Sign in']) {
      const r = reflex.findReflex({ instruction: 'continue the wizard',
        candidates: [{ label, x: 500, y: 500 },
                     { label: 'cookie consent', x: 100, y: 100 }] });
      assert.strictEqual(r.action, null, label + ' must never reflex-click');
    }
    // Continue inside a checkout context is refused.
    const checkout = reflex.findReflex({ instruction: 'continue',
      candidates: [{ label: 'Continue', x: 800, y: 900 },
                   { label: 'Checkout', x: 500, y: 100 },
                   { label: 'Order total', x: 500, y: 200 }] });
    assert.strictEqual(checkout.action, null);
    assert.ok(checkout.refused.some(x => /checkout/.test(x.reason)));

    // Continue with no wizard/task context is not a reflex.
    const noCtx = reflex.findReflex({ instruction: 'read this page',
      candidates: [{ label: 'Continue', x: 800, y: 900 }] });
    assert.strictEqual(noCtx.action, null);

    // Low-confidence OCR is refused.
    const lowConf = reflex.findReflex({
      words: [{ text: 'Skip', normX: 880, normY: 900, conf: 10 },
              { text: 'Ad', normX: 930, normY: 900, conf: 10 }],
      frame: frame(0, 'x') });
    assert.strictEqual(lowConf.action, null);

    // Approval profile deny + exhausted session are respected.
    const denied = reflex.findReflex({
      candidates: [{ label: 'Skip ad', x: 900, y: 900 }],
      permissionFor: () => ({ decision: 'deny', reason: 'app-denied:test' }) });
    assert.strictEqual(denied.action, null);
    const exhausted = reflex.findReflex({
      candidates: [{ label: 'Skip ad', x: 900, y: 900 }],
      approvalSession: { used: 3, limit: 3 } });
    assert.strictEqual(exhausted.action, null);
    assert.strictEqual(exhausted.reason, 'approval-session-exhausted');
  }

  // ---------- reflex execution: diff proof ----------
  {
    const performed = [];
    const frames = [frame(0, 'before'), frame(0.2, 'after')];
    const r = await reflex.runReflex({
      candidates: [{ label: 'Skip ad', x: 900, y: 900 }],
      beforeFrame: frames[0],
      observe: async () => frames[1],
      perform: async (a) => { performed.push(a); return { ok: true, backend: 'fake' }; },
      consumeApproval: () => true });
    assert.strictEqual(r.ok, true);
    assert.strictEqual(r.verified, true, 'diff proof verifies reflex');
    assert.ok(r.proof.startsWith('reflex-diff:skip-ad:'));
    assert.strictEqual(performed.length, 1);

    const noDiff = await reflex.runReflex({
      candidates: [{ label: 'Skip ad', x: 900, y: 900 }],
      beforeFrame: frame(0, 'same'),
      observe: async () => frame(0, 'same'),
      perform: async () => ({ ok: true, backend: 'fake' }),
      consumeApproval: () => true });
    assert.strictEqual(noDiff.ok, true);
    assert.strictEqual(noDiff.verified, false, 'no diff = not verified, honest');

    let clicks = 0;
    const risky = await reflex.runReflex({
      instruction: 'continue',
      candidates: [{ label: 'Continue', x: 800, y: 900 },
                   { label: 'Checkout', x: 500, y: 100 }],
      perform: async () => { clicks++; return { ok: true }; },
      consumeApproval: () => true });
    assert.strictEqual(risky.ok, false);
    assert.strictEqual(clicks, 0, 'risky reflex never clicks');
  }

  // ---------- prefetch slot: cancel / take / validate ----------
  {
    const slot = new ultra.NextActionPrefetch({});
    let resolveIt;
    slot.start('round-2', () => new Promise(r => { resolveIt = r; }));
    assert.strictEqual(slot.cancel('takeover'), true);
    resolveIt({ action: { action: 'click', x: 1, y: 1 } });
    assert.strictEqual(await slot.take('round-2'), null,
      'cancelled prefetch is unusable even after it resolves');
    assert.strictEqual(slot.stats().cancelled, 1);
    assert.strictEqual(slot.stats().discarded, 1);

    const slot2 = new ultra.NextActionPrefetch({});
    slot2.start('round-2', async () => ({ action: { action: 'click', x: 2, y: 2 } }));
    const taken = await slot2.take('round-2');
    assert.strictEqual(taken.action.x, 2);
    assert.strictEqual(slot2.stats().used, 1);

    const slot3 = new ultra.NextActionPrefetch({});
    slot3.start('round-2', async () => ({ action: { action: 'click' } }));
    assert.strictEqual(await slot3.take('round-9'), null, 'key mismatch discarded');

    const slot4 = new ultra.NextActionPrefetch({});
    slot4.start('round-2', async () => { throw new Error('brain down'); });
    assert.strictEqual(await slot4.take('round-2'), null, 'failed prefetch discarded');

    const fresh = frame(0.01, 'fresh');
    const click = { action: { action: 'click', x: 5, y: 5, reason: 'button' } };
    assert.strictEqual(ultra.validatePrefetched(click, fresh,
      { diff: { diff_ratio: 0.01 } }).usable, true);
    assert.strictEqual(ultra.validatePrefetched(click, fresh,
      { diff: { diff_ratio: 0.9 } }).reason, 'screen-diverged');
    assert.strictEqual(ultra.validatePrefetched(
      { action: { action: 'done' } }, fresh, {}).usable, false,
      'prefetched done needs a fresh decision');
    assert.strictEqual(ultra.validatePrefetched(
      { action: { action: 'click', x: 1, y: 1, reason: 'click Send' } },
      fresh, {}).usable, false, 'risky prefetched action refused');
    assert.strictEqual(ultra.validatePrefetched(click, null, {}).usable, false,
      'no fresh observation = never execute prefetched');
    assert.strictEqual(ultra.validatePrefetched(click, fresh,
      { aborted: true }).reason, 'takeover');
  }

  // ---------- computer-use: prefetch used after fresh validation ----------
  {
    safety.clearStop();
    const performed = [];
    let decideCalls = 0;
    const frames = [frame(0, 'a'), frame(0.01, 'b'), frame(0.01, 'b'),
      frame(0.02, 'c'), frame(0.02, 'c')];
    let fi = 0;
    const r = await runComputerUse({ instruction: 'click through the wizard' }, {
      root, env: { OPENSKY_ULTRA: '1' }, approvedSessionSteps: 10, settleMs: 0,
      observe: async () => frames[Math.min(fi++, frames.length - 1)],
      decideVision: async (f, history) => {
        decideCalls++;
        const predicted = history.some(h => h.predicted);
        if (decideCalls === 1)
          return { action: { action: 'click', x: 100, y: 100 },
            actions: [{ action: 'click', x: 100, y: 100 }], brain: 'fake', brainMs: 5 };
        if (predicted && decideCalls === 2)
          return { action: { action: 'click', x: 200, y: 200 },
            actions: [{ action: 'click', x: 200, y: 200 }], brain: 'fake', brainMs: 5 };
        if (predicted)
          return { action: { action: 'done', reason: 'predicted done' },
            brain: 'fake', brainMs: 5 };
        return { action: { action: 'done', reason: 'visible done' },
          brain: 'fake', brainMs: 5 };
      },
      performGesture: async (g) => { performed.push(g.x); return { ok: true, backend: 'fake' }; } });
    assert.strictEqual(r.ok, true, r.message);
    assert.deepStrictEqual(performed, [100, 200],
      'prefetched click ran only after fresh-frame validation + approval');
    assert.strictEqual(decideCalls, 4,
      'round1 fresh + prefetch + prefetch(done, discarded) + fresh done');
    assert.ok(r.ultra.prefetch.used >= 1);
    assert.ok(r.ultra.prefetch.discarded >= 1, 'prefetched done discarded');
  }

  // ---------- computer-use: divergence discards prefetch ----------
  {
    safety.clearStop();
    const performed = [];
    let decideCalls = 0;
    const frames = [frame(0, 'a'), frame(0.9, 'wild'), frame(0.9, 'wild')];
    let fi = 0;
    const r = await runComputerUse({ instruction: 'click the button' }, {
      root, env: { OPENSKY_ULTRA: '1' }, approvedSessionSteps: 10, settleMs: 0,
      observe: async () => frames[Math.min(fi++, frames.length - 1)],
      decideVision: async (f, history) => {
        decideCalls++;
        if (history.some(h => h.predicted))
          return { action: { action: 'click', x: 999, y: 999 }, brain: 'fake', brainMs: 1 };
        if (decideCalls === 1)
          return { action: { action: 'click', x: 100, y: 100 }, brain: 'fake', brainMs: 1 };
        return { action: { action: 'done', reason: 'fresh done' }, brain: 'fake', brainMs: 1 };
      },
      performGesture: async (g) => { performed.push(g.x); return { ok: true, backend: 'fake' }; } });
    assert.strictEqual(r.ok, true, r.message);
    assert.deepStrictEqual(performed, [100],
      'divergent prefetched click (999) never executed');
  }

  // ---------- computer-use: takeover cancels prefetch ----------
  {
    safety.clearStop();
    const performed = [];
    const frames = [frame(0, 'a'), frame(0.01, 'b')];
    let fi = 0;
    const r = await runComputerUse({ instruction: 'click the button' }, {
      root, env: { OPENSKY_ULTRA: '1' }, approvedSessionSteps: 10, settleMs: 0,
      observe: async () => frames[Math.min(fi++, frames.length - 1)],
      decideVision: async (f, history) => history.some(h => h.predicted)
        ? { action: { action: 'click', x: 999, y: 999 }, brain: 'fake', brainMs: 1 }
        : { action: { action: 'click', x: 100, y: 100 }, brain: 'fake', brainMs: 1 },
      performGesture: async (g) => {
        performed.push(g.x);
        safety.requestStop('mouse moved — you took over');
        return { ok: true, backend: 'fake' };
      } });
    assert.strictEqual(r.ok, false);
    assert.deepStrictEqual(performed, [100]);
    assert.ok(r.ultra.prefetch.cancelled >= 1, 'takeover cancelled prefetch');
    safety.clearStop();
  }

  // ---------- computer-use: reflex before brain, risky refused ----------
  {
    safety.clearStop();
    const performed = [];
    let decideCalls = 0;
    const frames = [frame(0, 'a'), frame(0.2, 'b'), frame(0.2, 'b')];
    let fi = 0;
    const session = safety.createApprovalSession(5, 'test');
    const r = await runComputerUse({ instruction: 'read the article' }, {
      root, env: { OPENSKY_ULTRA: '1' }, approvalSession: session, settleMs: 0,
      reflexCandidates: [
        { label: 'We use cookies', x: 500, y: 900 },
        { label: 'Reject all', x: 300, y: 900 }],
      observe: async () => frames[Math.min(fi++, frames.length - 1)],
      decideVision: async () => { decideCalls++;
        return { action: { action: 'done', reason: 'article visible' },
          brain: 'fake', brainMs: 1 }; },
      performGesture: async (g) => { performed.push(g); return { ok: true, backend: 'fake' }; } });
    assert.strictEqual(r.ok, true, r.message);
    assert.strictEqual(performed.length, 1);
    assert.strictEqual(performed[0].x, 300, 'reflex clicked Reject all locally');
    assert.strictEqual(decideCalls, 1, 'reflex needed no brain call');
    assert.strictEqual(r.history[0].action, 'reflex_click');
    assert.strictEqual(r.history[0].verified, true);
    assert.strictEqual(session.used, 1, 'reflex consumed approval session');

    // Risky screen: Continue in checkout must go to the brain, not reflex.
    safety.clearStop();
    const performed2 = [];
    const r2 = await runComputerUse({ instruction: 'continue checkout' }, {
      root, env: { OPENSKY_ULTRA: '1' }, approvedSessionSteps: 5, settleMs: 0,
      reflexCandidates: [
        { label: 'Continue', x: 800, y: 900 },
        { label: 'Checkout', x: 500, y: 100 }],
      observe: async () => frame(0, 'a'),
      decideVision: async () => ({ action: { action: 'done', reason: 'stopping at checkout' },
        brain: 'fake', brainMs: 1 }),
      performGesture: async (g) => { performed2.push(g); return { ok: true, backend: 'fake' }; } });
    assert.strictEqual(r2.ok, true, r2.message);
    assert.strictEqual(performed2.length, 0, 'no reflex click in checkout');
  }

  // ---------- pipeline prefetch cancel ----------
  {
    let executed = [];
    const pipe = new StreamingPipeline({
      lookahead: 1,
      execute: async (step) => { executed.push(step);
        await new Promise(r => setTimeout(r, 20)); return { ok: true }; },
      planNext: async () => { await new Promise(r => setTimeout(r, 30));
        return [{ action: 'prefetched-step' }]; } });
    const runP = pipe.run([{ action: 'first' }]);
    setTimeout(() => pipe.interrupt(), 5);
    const r = await runP;
    assert.strictEqual(r.interrupted, true);
    assert.deepStrictEqual(executed.map(s => s.action), ['first'],
      'prefetched steps never execute after interrupt');
    assert.ok(pipe.stats().prefetchCancelled >= 1);
    await new Promise(res => setTimeout(res, 50));
    assert.ok(pipe.stats().prefetchDiscarded >= 1,
      'late prefetch result discarded, counted honestly');
  }

  // ---------- warm-up fakes ----------
  {
    ultra._resetWarmupForTests();
    const skipped = await ultra.warmup({}, {
      connectLive: async () => { throw new Error('must not run'); } });
    assert.strictEqual(skipped.status, 'skipped');
    assert.strictEqual(skipped.live.reason, 'ultra off');

    let liveConnected = false, keepAliveMs = null, ocServed = false;
    const warm = await ultra.warmup(KEY, {
      connectLive: async () => { liveConnected = true; },
      keepAliveLive: async (ms) => { keepAliveMs = ms; },
      ensureOpenCode: async () => { ocServed = true; return { url: 'http://127.0.0.1:4096' }; },
      discoverOpenCode: async () => ({ models: [] }),
      prefetchProviders: async () => {} });
    assert.strictEqual(warm.status, 'warm');
    assert.strictEqual(warm.live.status, 'warm');
    assert.strictEqual(warm.opencode.status, 'warm');
    assert.strictEqual(warm.opencode.serve, true);
    assert.strictEqual(liveConnected, true);
    assert.strictEqual(keepAliveMs, 30000);
    assert.strictEqual(ocServed, true);
    assert.strictEqual(ultra.warmupStatus().status, 'warm');

    const failed = await ultra.warmup(KEY, {
      connectLive: async () => { throw new Error('socket refused'); },
      ensureOpenCode: async () => { throw new Error('OpenCode CLI not on PATH'); } });
    assert.strictEqual(failed.live.status, 'failed');
    assert.ok(/socket refused/.test(failed.live.reason));
    assert.strictEqual(failed.opencode.status, 'skipped',
      'missing OpenCode is an honest skip, not fake warm');
  }

  // ---------- Gemini Live preference + warm socket + keep-alive ----------
  {
    assert.strictEqual(geminiLive.enabled(KEY), false,
      'explicit flag semantics unchanged');
    assert.strictEqual(geminiLive.preferred(KEY), true,
      'ultra+key prefers Live');
    assert.strictEqual(geminiLive.preferred({ ...KEY, OPENSKY_ULTRA: '0' }), false);
    assert.strictEqual(geminiLive.preferred({ ...KEY, OPENSKY_GEMINI_LIVE: '0' }), false);
    assert.deepStrictEqual(providers.visionChain(KEY), ['gemini'],
      'cold Live socket: REST Gemini first (no surprise cold connect)');
    assert.deepStrictEqual(
      providers.visionChain(KEY, { wsFactory: () => {} }),
      ['gemini-live', 'gemini']);
    assert.strictEqual(planner.ultraInfo(KEY).livePreferred, true);

    const sent = [];
    class FakeWS {
      constructor() { this.readyState = 0; this.handlers = {}; this.pings = 0; }
      addEventListener(ev, fn) { this.handlers[ev] = fn;
        if (ev === 'open') setTimeout(() => { this.readyState = 1; fn(); }, 1); }
      ping() { this.pings++; }
      send(data) {
        const msg = JSON.parse(data); sent.push(msg);
        if (msg.setup) setTimeout(() => this.handlers.message(
          { data: JSON.stringify({ setupComplete: {} }) }), 1);
        if (msg.realtimeInput) setTimeout(() => this.handlers.message(
          { data: JSON.stringify({ serverContent: {
            modelTurn: { parts: [{ text: '{"action":"click","x":10,"y":20}' }] },
            turnComplete: true } }) }), 1);
      }
      close() { this.readyState = 3; }
    }
    geminiLive.closeSingleton();
    const warmed = await providers.warmup(
      { ...KEY, OPENSKY_OPENCODE: 'off' },
      { wsFactory: () => new FakeWS() });
    assert.strictEqual(warmed.ultra, true);
    assert.strictEqual(warmed.warmup.live.status, 'warm',
      JSON.stringify(warmed.warmup));
    assert.strictEqual(warmed.warmup.opencode.status, 'skipped');
    assert.strictEqual(geminiLive.isWarm(), true, 'Live socket warm after warmup');
    assert.deepStrictEqual(providers.visionChain(KEY), ['gemini-live', 'gemini'],
      'warm Live socket is preferred for vision');

    const client = geminiLive.getClient(KEY, {});
    const ping = client.ping();
    assert.strictEqual(ping.ok, true);
    assert.strictEqual(ping.proof, 'live-ws-ping');
    assert.strictEqual(client.status().keepAlive.running, true);

    const dec = await providers.decideVisionAction(frame(0, 'a'),
      'click the button', [], { env: KEY });
    assert.strictEqual(dec.brain, 'gemini-live');
    assert.strictEqual(dec.action.x, 10);
    geminiLive.closeSingleton();
    assert.strictEqual(geminiLive.isWarm(), false);
  }

  // ---------- latency p50/p95: real samples only ----------
  {
    const budget = new ultra.LatencyBudget();
    assert.deepStrictEqual(budget.summary('brain'),
      { status: 'unknown', n: 0, p50Ms: null, p95Ms: null,
        lastMs: null, avgMs: null },
      'no samples = unknown, never invented');
    assert.strictEqual(budget.record('brain', NaN), false);
    assert.strictEqual(budget.record('brain', -5), false);
    assert.strictEqual(budget.record('brain', 'fast'), false);
    assert.strictEqual(budget.summary('brain').status, 'unknown',
      'invalid samples do not become numbers');
    for (const ms of [100, 200, 300, 400, 1000]) budget.record('brain', ms);
    const s = budget.summary('brain');
    assert.strictEqual(s.status, 'measured');
    assert.strictEqual(s.n, 5);
    assert.strictEqual(s.p50Ms, 300);
    assert.strictEqual(s.p95Ms, 1000);
    assert.strictEqual(s.lastMs, 1000);

    speed.latencyStats.clear();
    assert.strictEqual(ultra.status(KEY).latency.brain.status, 'unknown');
    assert.ok(/p50\/p95 unknown/.test(ultra.status(KEY).summary));
    for (const ms of [100, 200, 300, 400, 1000])
      speed.latencyStats.record('brain', ms);
    const st = speed.latencyStats.stats();
    assert.strictEqual(st.brain_p50_ms, 300);
    assert.strictEqual(st.brain_p95_ms, 1000);
    assert.strictEqual(st.latency_status, 'measured');
    const ultraSt = ultra.status(KEY);
    assert.strictEqual(ultraSt.latency.brain.p50Ms, 300);
    assert.ok(/ultra: on/.test(ultraSt.summary));
    assert.ok(/p50 300ms \/ p95 1000ms/.test(ultraSt.summary));
    assert.ok(/ultra: off/.test(ultra.status({}).summary));

    const perfUnknown = performanceMod.budgetStatus({ env: KEY,
      memory: { rss_mb: 100, cap_mb: 1024, over_cap: false, headroom_mb: 924 } });
    assert.strictEqual(perfUnknown.ultra.enabled, true);
    assert.strictEqual(perfUnknown.budgets.latency.status, 'unknown');
    assert.strictEqual(perfUnknown.budgets.latency.p50Ms, null);
    const perfMeasured = performanceMod.budgetStatus({ env: KEY, ultra: true,
      memory: { rss_mb: 100, cap_mb: 1024, over_cap: false, headroom_mb: 924 } });
    assert.strictEqual(perfMeasured.budgets.latency.p50Ms, 300);
    assert.strictEqual(perfMeasured.budgets.latency.p95Ms, 1000);
    speed.latencyStats.clear();
  }

  // ---------- docs honesty ----------
  {
    const readme = fs.readFileSync(path.join(__dirname, '..', 'README.md'), 'utf8');
    const quick = fs.readFileSync(path.join(__dirname, '..', 'QUICKSTART.md'), 'utf8');
    const envExample = fs.readFileSync(path.join(__dirname, '..', '.env.example'), 'utf8');
    for (const [name, text] of [['README', readme], ['QUICKSTART', quick],
        ['.env.example', envExample]]) {
      assert.ok(text.includes('OPENSKY_ULTRA'), name + ' documents OPENSKY_ULTRA');
      assert.ok(/round-trip/i.test(text),
        name + ' is honest about the model round-trip floor');
    }
    assert.ok(!/runs with NO key \(mock planner\)/.test(envExample),
      '.env.example must not claim mock-by-default (live-only)');
  }

  safety.clearStop();
  geminiLive.closeSingleton();
  console.log('v10-ultra tests passed');
})().catch(e => { console.error(e); process.exit(1); });
