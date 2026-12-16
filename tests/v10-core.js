'use strict';
// v1.0 core: firstrun / errors / history / backup / preview / autostart /
// performance budgets / Gemini Live model fallback / live-only rule.
// Everything mocked/injected; writes only into a temp dir.
const assert = require('assert');
const fs = require('fs'); const os = require('os'); const path = require('path');
const firstrun = require('../src/agent/firstrun');
const errors = require('../src/agent/errors');
const { HistoryStore } = require('../src/agent/history');
const backup = require('../src/agent/backup');
const preview = require('../src/agent/preview');
const autostart = require('../src/agent/autostart');
const performanceMod = require('../src/agent/performance');
const geminiLive = require('../src/agent/gemini-live');
const liveOnly = require('../src/agent/live-only');
const planner = require('../src/agent/planner');
const providers = require('../src/agent/providers');
const tools = require('../src/agent/tools');
const safety = require('../src/agent/safety');
const settingsMod = require('../src/agent/settings');
const selftest = require('../src/agent/selftest');

(async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'opensky-v10-'));
  fs.mkdirSync(path.join(root, 'workspace-data'), { recursive: true });
  fs.mkdirSync(path.join(root, 'memory'), { recursive: true });

  // ---------- live-only: default setup error, ALLOW_MOCK opt-in ----------
  {
    assert.strictEqual(liveOnly.mockAllowed({}), false);
    assert.strictEqual(liveOnly.liveOnly({}), true);
    assert.strictEqual(liveOnly.mockAllowed({ OPENSKY_ALLOW_MOCK: '1' }), true);
    assert.strictEqual(liveOnly.mockAllowed(
      { OPENSKY_ALLOW_MOCK: '1', OPENSKY_LIVE_ONLY: '1' }), false,
      'explicit LIVE_ONLY=1 wins over ALLOW_MOCK');
    assert.strictEqual(liveOnly.mockAllowed({ OPENSKY_LIVE_ONLY: '0' }), false,
      'LIVE_ONLY=0 alone never enables mock');

    const noBrainEnv = { OPENSKY_OPENCODE: 'off' };
    const r = await planner.plan('write a poem about the moon', { env: noBrainEnv });
    assert.strictEqual(r.brain, null);
    assert.strictEqual(r.ok, false);
    assert.strictEqual(r.steps[0].action, 'setup_error');
    assert.ok(/live-only/.test(r.steps[0].text) && /firstrun check/.test(r.steps[0].text));
    // Exact local commands still route to real tools (live data, not mock).
    const local = await planner.plan('status', { env: noBrainEnv });
    assert.strictEqual(local.brain, 'local-commands');
    assert.strictEqual(local.steps[0].action, 'status');
    const fr = await planner.plan('firstrun check', { env: noBrainEnv });
    assert.strictEqual(fr.steps[0].action, 'firstrun_check');
    // ALLOW_MOCK=1 enables the mock planner explicitly.
    const mocked = await planner.plan('write a poem about the moon',
      { env: { ...noBrainEnv, OPENSKY_ALLOW_MOCK: '1' } });
    assert.strictEqual(mocked.brain, 'mock');
    // Providers failing + live-only => setup error, not mock.
    const failed = await planner.plan('write a poem', {
      env: { GEMINI_API_KEY: 'test-key' },
      fetchFn: async () => ({ status: 503, json: async () => ({}) }),
      retries: 0, sleepFn: async () => {},
    });
    assert.strictEqual(failed.brain, null);
    assert.strictEqual(failed.steps[0].action, 'setup_error');
    assert.ok(failed.attempts.length >= 1);
    // Vision with no brain: honest not-configured, no mock wording.
    const vis = await providers.decideVisionAction(
      { dataUrl: 'data:image/jpeg;base64,AA==' }, 'click x',
      [], { env: noBrainEnv });
    assert.strictEqual(vis.configured, false);
    assert.ok(!/mock/i.test(vis.message));
    // Status reports real detected state, never "brain=mock".
    const st = await tools.execute({ action: 'status' },
      { root, env: noBrainEnv, whichFn: () => null });
    assert.ok(/brain=none configured/.test(st.message), st.message);
    assert.ok(/live-only: ON/.test(st.message));
    assert.ok(!/brain=mock/.test(st.message));
    // Selftest: no mock-planner check, brain warn is honest.
    const self = await selftest.runSelfTest({ root, env: noBrainEnv, whichFn: () => null });
    assert.ok(!/mock planner/.test(self.message), self.message);
    assert.ok(/no live brain configured/.test(self.message));
    assert.ok(/live-only/.test(self.message));
    // Empty chat reply is not fake success; open_url without opener neither.
    assert.strictEqual((await tools.execute({ action: 'chat', text: '' }, { root })).ok, false);
    assert.strictEqual((await tools.execute(
      { action: 'open_url', url: 'https://example.org' }, { root })).ok, false);
  }

  // ---------- firstrun ----------
  {
    const present = new Set(['node', 'opencode', 'git', 'ydotool']);
    const which = (c) => present.has(c) ? '/usr/bin/' + c : null;
    const report = firstrun.checkDependencies({
      platform: 'linux', which, electronVersion: '33.2.0',
      env: { XDG_SESSION_TYPE: 'wayland', HYPRLAND_INSTANCE_SIGNATURE: 'x' },
    });
    const byId = Object.fromEntries(report.dependencies.map(d => [d.id, d]));
    assert.strictEqual(byId.node.status, 'found');
    assert.strictEqual(byId.electron.status, 'found');
    assert.strictEqual(byId.electron.via, 'runtime');
    assert.strictEqual(byId.tesseract.status, 'missing');
    assert.ok(byId.tesseract.installCommands.some(c => /pacman -S tesseract/.test(c.command)));
    assert.ok(byId.tesseract.installCommands.some(c => /apt install tesseract-ocr/.test(c.command)));
    assert.strictEqual(byId['ydotool-xdotool'].status, 'found');
    assert.strictEqual(report.brain.configured, true, 'opencode counts as brain');
    assert.ok(report.score > 0 && report.score < 100);
    assert.strictEqual(report.blockers.length, 0);
    assert.ok(/Ready|Mostly ready/.test(report.summary));
    const portal = report.permissions.find(g => g.id === 'screen-portal');
    assert.ok(portal.applies && portal.steps.some(s => /xdg-desktop-portal-hyprland/.test(s)));
    assert.ok(firstrun.formatReport(report).includes('install (pacman)'));

    // Nothing present + no key => setup-needed with brain blocker.
    const bare = firstrun.checkDependencies({
      platform: 'win32', which: () => null, electronVersion: null, env: {} });
    assert.strictEqual(bare.level, 'setup-needed');
    assert.ok(bare.blockers.includes('brain') && bare.blockers.includes('node'));
    const winTess = bare.dependencies.find(d => d.id === 'tesseract');
    assert.ok(winTess.installCommands.some(c => /winget install/.test(c.command)));
    assert.ok(winTess.installCommands.some(c => /scoop install/.test(c.command)));
    assert.strictEqual(
      bare.dependencies.find(d => d.id === 'ydotool-xdotool').status, 'not-applicable');
    assert.ok(bare.permissions.some(g => g.id === 'microphone' &&
      g.steps.some(s => /ms-settings:privacy-microphone/.test(s))));
    assert.ok(!JSON.stringify(bare).includes('GEMINI_API_KEY='),
      'key values never appear');

    const mac = firstrun.checkDependencies({
      platform: 'darwin', which: () => null, electronVersion: null,
      env: { GEMINI_API_KEY: 'secret-value' } });
    assert.strictEqual(mac.brain.geminiKey, true);
    assert.ok(!JSON.stringify(mac).includes('secret-value'));
    assert.ok(mac.permissions.some(g => g.id === 'screen-recording'));
    assert.ok(mac.permissions.some(g => g.id === 'accessibility'));
    assert.ok(mac.dependencies.find(d => d.id === 'ffmpeg')
      .installCommands.some(c => /brew install ffmpeg/.test(c.command)));
  }

  // ---------- errors ----------
  {
    const cases = [
      [Object.assign(new Error('429 quota'), { status: 429 }), 'quota', true],
      [Object.assign(new Error('403 forbidden'), { status: 403 }), 'auth', false],
      [Object.assign(new Error('spawn opencode ENOENT'), { code: 'ENOENT' }), 'missing-binary', false],
      [new Error('xdg-desktop-portal: permission denied'), 'permission', false],
      [new Error('vision misclick: screen did not change'), 'vision-misclick', true],
      [new Error('request timed out'), 'timeout', true],
      [Object.assign(new Error('fetch failed'), { code: 'ENOTFOUND' }), 'network', true],
      [new Error('something entirely novel'), 'unknown', false],
    ];
    for (const [err, code, retryable] of cases) {
      const t = errors.translateError(err);
      assert.strictEqual(t.code, code, String(err.message));
      assert.strictEqual(t.retryable, retryable, code);
      assert.ok(t.title && t.explanation && t.fix, code);
      assert.strictEqual(!!t.retryLabel, retryable, code);
    }
    const red = errors.translateError(new Error('failed with GEMINI_API_KEY=supersecretvalue'));
    assert.ok(!red.original.includes('supersecretvalue'));
    const pol = errors.retryPolicy(Object.assign(new Error('429'), { status: 429 }), 0);
    assert.ok(pol.retryable && pol.delayMs >= 5000);
    assert.strictEqual(errors.retryPolicy(new Error('403'), 0).retryable, false);
    assert.strictEqual(errors.retryPolicy(new Error('timed out'), 99).retryable, false,
      'retry budget is bounded');
    assert.ok(/Fix:/.test(errors.formatError(new Error('timed out'))));
  }

  // ---------- history ----------
  {
    const dir = path.join(root, 'data');
    const store = new HistoryStore(dir);
    store.record({ sessionId: 's1', prompt: 'open the export dialog',
      action: 'computer_use', ok: true, brain: 'gemini' });
    store.record({ sessionId: 's1', prompt: 'send report with API_KEY=supersecretvalue',
      action: 'send', ok: false });
    store.record({ sessionId: 's2', prompt: 'list files', action: 'list_files', ok: true });
    const raw = fs.readFileSync(store.file, 'utf8');
    assert.ok(!raw.includes('supersecretvalue'), 'secrets redacted before disk');
    assert.strictEqual(store.list().length, 3);
    assert.strictEqual(store.list()[0].prompt, 'list files', 'newest first');
    assert.strictEqual(store.search('export dialog').length, 1);
    assert.strictEqual(store.search('report').length, 1);
    assert.strictEqual(store.list({ sessionId: 's1' }).length, 2);
    assert.strictEqual(store.stats().total, 3);
    // Corrupt lines are skipped, not fatal.
    fs.appendFileSync(store.file, 'not json\n');
    assert.strictEqual(store.stats().corrupt, 1);
    assert.strictEqual(store.clear().removed, 3);
    assert.strictEqual(store.list().length, 0);
  }

  // ---------- backup ----------
  {
    fs.writeFileSync(path.join(root, 'settings.json'), JSON.stringify({
      provider: 'gemini', profile: 'trusted', apiKey: 'supersecretvalue',
      nested: { token: 'also-secret' } }));
    fs.writeFileSync(path.join(root, 'memory', 'MEMORY.md'),
      '# Memory\n- likes dark mode\n- GEMINI_API_KEY=supersecretvalue\n');
    const bundle = backup.exportFromRoot(root, { appVersion: '1.0.0' });
    const text = JSON.stringify(bundle);
    assert.ok(!text.includes('supersecretvalue') && !text.includes('also-secret'),
      'secrets never exported');
    assert.ok(bundle.secretsStripped.includes('apiKey'));
    assert.strictEqual(bundle.settings.provider, 'gemini');
    assert.strictEqual(bundle.memory.files[0].name, 'MEMORY.md');
    assert.ok(backup.validateBundle(bundle, { currentVersion: '1.0.0' }).ok);
    // Future version + unsafe names rejected.
    assert.ok(!backup.validateBundle({ ...bundle, version: 99 }).ok);
    assert.ok(!backup.validateBundle({ ...bundle,
      memory: { files: [{ name: '../evil.md', content: 'x' }] } }).ok);
    assert.ok(!backup.validateBundle({ kind: 'other', version: 1, settings: {} }).ok);
    // Dry import writes nothing; applied import strips secrets again.
    const dest = fs.mkdtempSync(path.join(os.tmpdir(), 'opensky-v10-dest-'));
    const dry = backup.importBundle(bundle, {});
    assert.ok(dry.ok && dry.applied === false);
    const applied = backup.importBundle(
      { ...bundle, settings: { ...bundle.settings, password: 'supersecretvalue' } },
      { root: dest, currentVersion: '1.0.0' });
    assert.ok(applied.ok && applied.applied);
    assert.ok(applied.secretsStripped.includes('password'));
    assert.ok(fs.existsSync(path.join(dest, 'memory', 'MEMORY.md')));
    assert.ok(!fs.readFileSync(path.join(dest, 'settings.json'), 'utf8')
      .includes('supersecretvalue'));
  }

  // ---------- preview ----------
  {
    const risky = [
      ['Send', 'send'], ['Delete file', 'delete'], ['Pay now', 'pay'],
      ['Place order', 'pay'], ['Close window', 'close'],
      ['Overwrite', 'overwrite'], ['Permanently delete all data', 'delete'],
    ];
    for (const [label, cat] of risky) {
      const c = preview.classifyClick({ a11yLabel: label });
      assert.ok(c.risky && c.requiresConfirm, label);
      assert.strictEqual(c.category, cat, label);
      assert.strictEqual(preview.decidePreview(c).decision, 'confirm', label);
      assert.strictEqual(preview.decidePreview(c, { approved: true }).decision, 'allow');
    }
    for (const label of ['Cancel', 'Cancel delete', 'Search', 'Open', 'Back']) {
      assert.strictEqual(preview.classifyClick({ label }).risky, false, label);
    }
    // OCR fallback + unknown destructive dialog confirm.
    assert.strictEqual(preview.classifyClick({ ocrText: 'Delete' }).category, 'delete');
    const unknown = preview.classifyClick(
      { label: 'OK', inDialog: true, context: 'This will permanently erase everything' });
    assert.ok(unknown.risky && unknown.category === 'unknown-destructive');
    assert.ok(preview.classifyClick({ label: '', inDialog: true }).risky);
    assert.strictEqual(preview.classifyClick({ label: 'OK' }).risky, false);
    assert.strictEqual(preview.previewStep({ action: 'pay', label: 'x' }).decision, 'confirm');
    assert.strictEqual(preview.previewStep({ action: 'click', label: 'Search' }).decision, 'allow');
  }

  // ---------- autostart (injected homes only) ----------
  {
    const home = path.join(root, 'home');
    const opts = { platform: 'linux', home, execPath: '/opt/opensky/opensky' };
    assert.strictEqual(autostart.status(opts).enabled, false);
    const on = autostart.enable(opts);
    assert.ok(on.ok && on.enabled && fs.existsSync(on.path));
    assert.ok(fs.readFileSync(on.path, 'utf8').includes('Exec="/opt/opensky/opensky"'));
    assert.strictEqual(autostart.status(opts).enabled, true);
    assert.ok(autostart.disable(opts).removed);
    assert.strictEqual(autostart.status(opts).enabled, false);

    const macHome = path.join(root, 'machome');
    const mac = autostart.enable({ platform: 'darwin', home: macHome,
      execPath: '/Applications/opensky.app/Contents/MacOS/opensky' });
    assert.ok(mac.path.endsWith('io.opensky.app.plist'));
    assert.ok(fs.readFileSync(mac.path, 'utf8').includes('<key>RunAtLoad</key>'));
    assert.ok(/launchctl load/.test(mac.loadCommand));

    const winHome = path.join(root, 'winhome');
    const win = autostart.enable({ platform: 'win32', home: winHome,
      execPath: 'C:\\Program Files\\opensky\\opensky.exe' });
    assert.ok(win.path.endsWith('opensky.cmd'));
    assert.ok(/reg add/.test(win.registry.add) && /CurrentVersion\\Run/.test(win.registry.add));
    assert.ok(!win.registryApplied, 'registry not touched without injected runner');
    assert.strictEqual(autostart.status(
      { platform: 'win32', home: winHome }).enabled, true);
  }

  // ---------- performance budgets ----------
  {
    const b = performanceMod.budgetStatus({ env: {},
      memory: { rss_mb: 200, cap_mb: 1024, over_cap: false, headroom_mb: 824 } });
    assert.strictEqual(b.budgets.memory.status, 'ok');
    assert.strictEqual(b.budgets.fps.status, 'unknown');
    assert.strictEqual(b.budgets.fps.value, null, 'no invented fps');
    assert.strictEqual(b.budgets.brain.status, 'unknown');
    const over = performanceMod.budgetStatus({ env: {},
      idleCpuFraction: 0.9, fps: 2, targetFps: 8, brainMs: 20000,
      memory: { rss_mb: 2000, cap_mb: 1024, over_cap: true, headroom_mb: -976 } });
    assert.strictEqual(over.overall, 'over');
    assert.ok(/Over budget/.test(over.summary));
  }

  // ---------- Gemini Live model fallback ----------
  {
    assert.deepStrictEqual(
      geminiLive.modelList({ OPENSKY_GEMINI_LIVE_MODELS: 'a-model, models/b-model, a-model' }),
      ['models/a-model', 'models/b-model']);
    assert.deepStrictEqual(geminiLive.modelList({}),
      ['models/gemini-2.5-flash-native-audio-preview-12-2025']);
    assert.strictEqual(geminiLive.modelName({ OPENSKY_GEMINI_LIVE_MODEL: 'x' }), 'models/x');
    assert.strictEqual(
      geminiLive.buildSetup({}, 'sys', { model: 'y' }).setup.model, 'models/y');

    class FakeWS {
      constructor() { this.readyState = 0; this.handlers = {}; this.sent = [];
        FakeWS.instances.push(this); }
      addEventListener(ev, fn) { this.handlers[ev] = fn;
        if (ev === 'open') setTimeout(() => { this.readyState = 1; fn(); }, 1); }
      emit(obj) { this.handlers.message({ data: JSON.stringify(obj) }); }
      send(data) {
        const msg = JSON.parse(data); this.sent.push(msg);
        if (msg.setup) setTimeout(() => {
          if (msg.setup.model.includes('bad-model'))
            this.emit({ error: { message: 'model not found: ' + msg.setup.model } });
          else this.emit({ setupComplete: {} });
        }, 1);
      }
      close() { this.readyState = 3; if (this.handlers.close) this.handlers.close(); }
    }
    FakeWS.instances = [];
    const client = new geminiLive.GeminiLiveClient(
      { GEMINI_API_KEY: 'test-key',
        OPENSKY_GEMINI_LIVE_MODELS: 'bad-model,good-model' },
      { wsFactory: () => new FakeWS(), backoffMs: 1 });
    await client.connect();
    assert.strictEqual(client.model, 'models/good-model');
    assert.deepStrictEqual(client.triedModels, ['models/bad-model', 'models/good-model']);
    assert.strictEqual(client.status().models.length, 2);
    assert.strictEqual(FakeWS.instances.length, 2);
    client.close();

    // All models bad => honest failure after trying each once.
    FakeWS.instances = [];
    const badClient = new geminiLive.GeminiLiveClient(
      { GEMINI_API_KEY: 'test-key',
        OPENSKY_GEMINI_LIVE_MODELS: 'bad-model,bad-model-2' },
      { wsFactory: () => new FakeWS(), backoffMs: 1 });
    // second model name also contains bad-model, so it errors too
    await assert.rejects(() => badClient.connect(), /model not found/);
    assert.strictEqual(badClient.triedModels.length, 2);
    badClient.close();
  }

  // ---------- tools wiring + SafetyGate approvals ----------
  {
    for (const action of ['export_settings', 'import_settings', 'autostart_set'])
      assert.ok(safety.needsApproval({ action, risk: 'low' }), action);
    assert.strictEqual(settingsMod.permissionFor(
      { action: 'import_settings' },
      { approvalMode: 'never-send-delete-pay' }).decision, 'ask',
      'import asks even in hands-off mode');
    assert.strictEqual(settingsMod.permissionFor(
      { action: 'firstrun_check' }, { approvalMode: 'ask' }).decision, 'allow');

    const ctx = { root, env: { OPENSKY_OPENCODE: 'off' }, whichFn: () => null,
      platform: 'linux', home: path.join(root, 'toolhome'),
      execPath: '/opt/opensky/opensky', currentVersion: '1.0.0' };
    const fr = await tools.execute({ action: 'firstrun_check' }, ctx);
    assert.ok(fr.ok && fr.proof.startsWith('firstrun-check:') && fr.firstrun);
    // Export/import/autostart blocked without approval, work with it.
    assert.strictEqual((await tools.execute({ action: 'export_settings' }, ctx)).needsApproval, true);
    const exp = await tools.execute({ action: 'export_settings' },
      { ...ctx, approved: true });
    assert.ok(exp.ok && exp.bundle && fs.existsSync(exp.path));
    assert.ok(!JSON.stringify(exp.bundle).includes('supersecretvalue'));
    assert.strictEqual((await tools.execute(
      { action: 'import_settings', bundle: exp.bundle }, ctx)).needsApproval, true);
    const imp = await tools.execute(
      { action: 'import_settings', bundle: exp.bundle }, { ...ctx, approved: true });
    assert.ok(imp.ok && imp.applied);
    assert.strictEqual((await tools.execute(
      { action: 'autostart_set', enabled: true }, ctx)).needsApproval, true);
    const auto = await tools.execute(
      { action: 'autostart_set', enabled: true }, { ...ctx, approved: true });
    assert.ok(auto.ok && auto.enabled);
    const autoStatus = await tools.execute({ action: 'autostart_status' }, ctx);
    assert.ok(autoStatus.enabled);
    // History tool reads the real store.
    const store = new HistoryStore(path.join(root, 'tooldata'));
    store.record({ prompt: 'export the video', action: 'computer_use', ok: true });
    const hist = await tools.execute(
      { action: 'history_search', query: 'export' }, { ...ctx, historyStore: store });
    assert.ok(hist.ok && hist.hits.length === 1);
    const perf = await tools.execute({ action: 'performance_budget' }, ctx);
    assert.ok(perf.ok && perf.budget && perf.budget.budgets.memory);
  }

  console.log('v10-core tests passed');
})().catch(e => { console.error(e); process.exit(1); });
