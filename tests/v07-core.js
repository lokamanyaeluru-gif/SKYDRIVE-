'use strict';
// v0.7 core: settings/profiles, wake word, updater, session/diagnostics,
// long-term memory. Everything mocked or in temp dirs; no network, no
// sidecar process, no electron-updater install required.
const assert = require('assert');
const fs = require('fs'); const os = require('os'); const path = require('path');
const settings = require('../src/agent/settings');
const wake = require('../src/agent/wakeword');
const updater = require('../src/agent/updater');
const session = require('../src/agent/session');
const longMemory = require('../src/agent/long-memory');

function tempRoot(label) {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'opensky-v07-' + label + '-'));
}

(async () => {
  // ---------- settings: defaults, validation ----------
  assert.deepStrictEqual({ ...settings.DEFAULT_SETTINGS }, {
    provider: 'auto', model: '', streamFps: 8, silent: true,
    approvalMode: 'ask', wakeWord: false, wakePhrase: 'hey opensky',
    profile: 'balanced', onboarded: false,
  });
  for (const name of ['strict', 'balanced', 'trusted']) {
    const p = settings.PROFILES[name];
    assert.ok(p.label && Array.isArray(p.allowApps) && Array.isArray(p.denyApps), name);
    assert.deepStrictEqual([...p.alwaysAsk], ['send', 'delete', 'pay'], name);
    assert.ok(!p.autoApprove.includes('send') && !p.autoApprove.includes('delete') &&
      !p.autoApprove.includes('pay') && !p.autoApprove.includes('shell'), name);
  }
  assert.ok(settings.PROFILES.trusted.autoApprove.length >
    settings.PROFILES.balanced.autoApprove.length);
  assert.ok(settings.PROFILES.balanced.autoApprove.length >
    settings.PROFILES.strict.autoApprove.length);

  const cleaned = settings.validateSettings({
    provider: ' OpenCode ', model: '  some-model ', streamFps: 99,
    silent: 'off', approvalMode: 'never', wakeWord: 'yes',
    wakePhrase: '  hey   there ', profile: 'TRUSTED', onboarded: 1,
    allowApps: ['Chrome', 'chrome', ''], denyApps: ['Banking'],
    apiKey: 'must-not-survive', bogus: true,
  });
  assert.strictEqual(cleaned.provider, 'opencode');
  assert.strictEqual(cleaned.model, 'some-model');
  assert.strictEqual(cleaned.streamFps, 30); // clamped
  assert.strictEqual(cleaned.silent, false);
  assert.strictEqual(cleaned.approvalMode, 'never-send-delete-pay');
  assert.strictEqual(cleaned.wakeWord, true);
  assert.strictEqual(cleaned.wakePhrase, 'hey there');
  assert.strictEqual(cleaned.profile, 'trusted');
  assert.strictEqual(cleaned.onboarded, true);
  assert.deepStrictEqual(cleaned.allowApps, ['chrome']);
  assert.deepStrictEqual(cleaned.denyApps, ['banking']);
  assert.ok(!('apiKey' in cleaned) && !('bogus' in cleaned), 'unknown keys dropped');
  assert.strictEqual(settings.validateSettings(null).provider, 'auto');
  assert.strictEqual(settings.validateSettings('junk').approvalMode, 'ask');
  assert.strictEqual(settings.validateSettings({ streamFps: 0 }).streamFps, 1);
  assert.strictEqual(settings.validateSettings({ streamFps: 'x' }).streamFps, 8);
  assert.strictEqual(settings.validateSettings({ profile: 'nope' }).profile, 'balanced');
  assert.strictEqual(settings.validateSettings({ approvalMode: 'yolo' }).approvalMode, 'ask');
  assert.ok(!('allowApps' in settings.validateSettings({})), 'optional lists stay absent');

  // ---------- settings: load / save / env overrides ----------
  const root = tempRoot('settings');
  let loaded = settings.loadSettings(root, {});
  assert.strictEqual(loaded.source, 'default');
  assert.strictEqual(loaded.settings.provider, 'auto');
  assert.deepStrictEqual(loaded.envOverrides, []);

  const saved = settings.saveSettings(root, { provider: 'opencode', allowApps: ['Chrome'] });
  assert.strictEqual(saved.provider, 'opencode');
  const onDisk = JSON.parse(fs.readFileSync(path.join(root, 'settings.json'), 'utf8'));
  assert.strictEqual(onDisk.provider, 'opencode');
  assert.deepStrictEqual(onDisk.allowApps, ['chrome']);
  assert.ok(!fs.readdirSync(root).some((f) => f.includes('.tmp-')), 'atomic write leaves no tmp');

  // Patch merges over saved values and preserves the allowlist.
  const saved2 = settings.saveSettings(root, { streamFps: 12 });
  assert.strictEqual(saved2.provider, 'opencode');
  assert.strictEqual(saved2.streamFps, 12);
  assert.deepStrictEqual(saved2.allowApps, ['chrome']);

  loaded = settings.loadSettings(root, {
    OPENSKY_PROVIDER: 'gemini', OPENSKY_STREAM_FPS: '4', OPENSKY_SILENT: '0',
    OPENSKY_WAKE_WORD: '1', OPENSKY_WAKE_PHRASE: 'ok opensky',
    OPENSKY_PROFILE: 'strict', OPENSKY_APPROVAL_MODE: 'profile',
    OPENSKY_MODEL: 'env-model',
  });
  assert.strictEqual(loaded.source, 'file');
  assert.strictEqual(loaded.settings.provider, 'gemini');
  assert.strictEqual(loaded.settings.streamFps, 4);
  assert.strictEqual(loaded.settings.silent, false);
  assert.strictEqual(loaded.settings.wakeWord, true);
  assert.strictEqual(loaded.settings.wakePhrase, 'ok opensky');
  assert.strictEqual(loaded.settings.profile, 'strict');
  assert.strictEqual(loaded.settings.approvalMode, 'profile');
  assert.strictEqual(loaded.settings.model, 'env-model');
  assert.ok(loaded.envOverrides.includes('provider'));
  // Env overrides are load-only: saving afterwards must not persist them.
  settings.saveSettings(root, { model: 'saved-model' });
  const afterEnv = JSON.parse(fs.readFileSync(path.join(root, 'settings.json'), 'utf8'));
  assert.strictEqual(afterEnv.provider, 'opencode', 'env provider not saved');
  assert.strictEqual(afterEnv.streamFps, 12, 'env fps not saved');
  assert.strictEqual(afterEnv.model, 'saved-model');
  // OPENSKY_TTS convention: off => silent, on => speak.
  assert.strictEqual(settings.loadSettings(root, { OPENSKY_TTS: 'off' }).settings.silent, true);
  assert.strictEqual(settings.loadSettings(root, { OPENSKY_TTS: 'on' }).settings.silent, false);

  // Corrupt settings file falls back to defaults, honestly labelled.
  fs.writeFileSync(path.join(root, 'settings.json'), '{not json');
  loaded = settings.loadSettings(root, {});
  assert.strictEqual(loaded.source, 'default-corrupt');
  assert.strictEqual(loaded.settings.provider, 'auto');

  // ---------- settings: permissionFor ----------
  const ask = settings.validateSettings({});
  assert.strictEqual(settings.permissionFor({ action: 'send' }, ask).decision, 'ask');
  assert.strictEqual(settings.permissionFor({ action: 'delete_file' }, ask).decision, 'ask');
  assert.strictEqual(settings.permissionFor({ action: 'checkout' }, ask).decision, 'ask');
  assert.strictEqual(settings.permissionFor({ action: 'write_file' }, ask).decision, 'ask');
  assert.strictEqual(settings.permissionFor({ action: 'shell' }, ask).decision, 'ask');
  assert.strictEqual(settings.permissionFor({ action: 'status' }, ask).decision, 'allow');
  assert.strictEqual(settings.permissionFor({ action: 'chat', risk: 'high' }, ask).decision, 'ask');

  const handsOff = settings.validateSettings({ approvalMode: 'never-send-delete-pay' });
  assert.strictEqual(settings.permissionFor({ action: 'write_file' }, handsOff).decision, 'allow');
  assert.strictEqual(settings.permissionFor({ action: 'shell' }, handsOff).decision, 'allow');
  assert.strictEqual(settings.permissionFor({ action: 'send' }, handsOff).decision, 'ask');
  assert.strictEqual(settings.permissionFor({ action: 'pay' }, handsOff).decision, 'ask');

  const strict = settings.validateSettings({ approvalMode: 'profile', profile: 'strict' });
  const balanced = settings.validateSettings({ approvalMode: 'profile', profile: 'balanced' });
  const trusted = settings.validateSettings({ approvalMode: 'profile', profile: 'trusted' });
  assert.strictEqual(settings.permissionFor({ action: 'read_file' }, strict).decision, 'ask');
  assert.strictEqual(settings.permissionFor({ action: 'read_file' }, balanced).decision, 'allow');
  assert.strictEqual(settings.permissionFor({ action: 'write_file' }, balanced).decision, 'ask');
  assert.strictEqual(settings.permissionFor({ action: 'write_file' }, trusted).decision, 'allow');
  assert.strictEqual(settings.permissionFor({ action: 'shell' }, trusted).decision, 'ask');
  assert.strictEqual(settings.permissionFor({ action: 'send' }, trusted).decision, 'ask');

  // Per-app allowlist: deny beats allow; allow never overrides send/delete/pay.
  const listed = settings.validateSettings({
    approvalMode: 'profile', profile: 'strict',
    allowApps: ['chrome'], denyApps: ['banking', 'chrome-remote'],
  });
  assert.strictEqual(settings.permissionFor(
    { action: 'computer_use', app: 'Google Chrome' }, listed).decision, 'allow');
  assert.strictEqual(settings.permissionFor(
    { action: 'computer_use', skill: 'banking' }, listed).decision, 'deny');
  assert.strictEqual(settings.permissionFor(
    { action: 'computer_use', app: 'chrome-remote' }, listed).decision, 'deny');
  assert.strictEqual(settings.permissionFor(
    { action: 'send', app: 'Google Chrome' }, listed).decision, 'ask');
  assert.strictEqual(settings.permissionFor(
    { action: 'computer_use', app: 'notes' }, listed).decision, 'ask',
    'app outside a non-empty allowlist asks');
  assert.strictEqual(settings.permissionFor(
    { action: 'app_skill', params: { app: 'banking' } }, listed).decision, 'deny');
  const denyAll = settings.validateSettings({ denyApps: ['*'] });
  assert.strictEqual(settings.permissionFor({ action: 'send', app: 'mail' }, denyAll).decision, 'deny');
  assert.ok(settings.permissionFor({ action: 'send' }, ask).reason.includes('send'));

  // ---------- settings: onboarding ----------
  let steps = settings.onboardingSteps({});
  assert.ok(steps.length >= 4);
  for (const s of steps) {
    assert.ok(s.id && s.title && typeof s.done === 'boolean' && s.hint, JSON.stringify(s));
  }
  assert.strictEqual(steps.find((s) => s.id === 'finish').done, false);
  steps = settings.onboardingSteps({ provider: 'opencode', wakeWord: true });
  assert.strictEqual(steps.find((s) => s.id === 'provider').done, true);
  assert.strictEqual(steps.find((s) => s.id === 'wake-word').done, true);
  const onboardRoot = tempRoot('onboard');
  const completed = settings.completeOnboarding(onboardRoot, { profile: 'trusted' });
  assert.strictEqual(completed.onboarded, true);
  assert.strictEqual(completed.profile, 'trusted');
  assert.ok(settings.onboardingSteps(completed).every((s) => s.done));
  assert.strictEqual(settings.loadSettings(onboardRoot, {}).settings.onboarded, true);

  // ---------- wake word: transcript spotting ----------
  const off = new wake.WakeWordDetector();
  assert.strictEqual(off.enabled, false, 'disabled by default');
  assert.deepStrictEqual(
    (({ detected, command }) => ({ detected, command }))(off.feedTranscript('hey opensky open notes')),
    { detected: false, command: '' });

  const det = new wake.WakeWordDetector({ enabled: true });
  let hit = det.feedTranscript('Hey Opensky, open my notes');
  assert.strictEqual(hit.detected, true);
  assert.strictEqual(hit.command, 'open my notes');
  assert.strictEqual(hit.score, 1);
  hit = det.feedTranscript('hey opensky');
  assert.strictEqual(hit.detected, true);
  assert.strictEqual(hit.command, '');
  hit = det.feedTranscript('please say hey open sky and check mail');
  assert.strictEqual(hit.detected, true, 'split "open sky" still matches');
  assert.strictEqual(hit.command, 'and check mail');
  hit = det.feedTranscript('hey openski open notes'); // one ASR slip forgiven
  assert.strictEqual(hit.detected, true);
  assert.strictEqual(det.feedTranscript('hey there, open notes').detected, false);
  assert.strictEqual(det.feedTranscript('opensky open notes').detected, false,
    'half the phrase is below the default threshold');
  assert.strictEqual(det.feedTranscript('').detected, false);
  assert.strictEqual(det.feedTranscript(null).detected, false);
  const custom = new wake.WakeWordDetector({ enabled: true, phrase: 'ok computer', threshold: 0.5 });
  assert.strictEqual(custom.feedTranscript('ok computer play music').command, 'play music');
  let clock = 1000;
  const cooled = new wake.WakeWordDetector(
    { enabled: true, cooldownMs: 5000, now: () => clock });
  assert.strictEqual(cooled.feedTranscript('hey opensky hi').detected, true);
  assert.strictEqual(cooled.feedTranscript('hey opensky hi').detected, false, 'cooldown');
  clock += 6000;
  assert.strictEqual(cooled.feedTranscript('hey opensky hi').detected, true);

  // ---------- wake word: VAD gate ----------
  const vad = new wake.WakeWordDetector({ enabled: true, vadThreshold: 0.02 });
  let level = vad.feedAudioLevel(0.001, 'hey opensky open notes');
  assert.strictEqual(level.detected, false, 'quiet audio cannot trigger');
  assert.strictEqual(level.voice, false);
  assert.strictEqual(level.reason, 'below-vad');
  level = vad.feedAudioLevel(0.2);
  assert.strictEqual(level.voice, true);
  assert.strictEqual(level.detected, false, 'level alone never claims a keyword');
  assert.strictEqual(level.reason, 'voice-no-transcript');
  level = vad.feedAudioLevel(0.2, 'hey opensky open notes');
  assert.strictEqual(level.detected, true);
  assert.strictEqual(level.command, 'open notes');
  level = vad.feedAudioLevel(9000, 'hey opensky status'); // int16-scale RMS
  assert.strictEqual(level.detected, true);
  assert.ok(level.rms > 0 && level.rms <= 1);
  // Adaptive noise floor: a loud room raises the gate above a murmur.
  const noisy = new wake.WakeWordDetector({ enabled: true, vadThreshold: 0.01 });
  for (let i = 0; i < 30; i++) noisy.feedAudioLevel(0.008); // steady room noise
  assert.ok(noisy.noiseFloor > 0.005, 'noise floor learned: ' + noisy.noiseFloor);
  assert.strictEqual(noisy.feedAudioLevel(0.02, 'hey opensky hi').voice, false,
    'murmur just above the raw threshold stays gated in a noisy room');
  assert.strictEqual(noisy.feedAudioLevel(0.2, 'hey opensky hi').detected, true);

  // ---------- wake word: sidecar status + line parsing ----------
  let status = wake.sidecarStatus({});
  assert.strictEqual(status.available, false);
  assert.strictEqual(status.installed, false);
  assert.strictEqual(status.reason, 'not-configured');
  assert.ok(/not installed/.test(status.message), 'honest about missing sidecar');
  status = wake.sidecarStatus(
    { OPENSKY_WAKEWORD_CMD: 'openwakeword --model hey_opensky' }, () => null);
  assert.strictEqual(status.available, false);
  assert.strictEqual(status.reason, 'command-not-found');
  status = wake.sidecarStatus(
    { OPENSKY_WAKEWORD_CMD: 'openwakeword --model hey_opensky' },
    (bin) => (bin === 'openwakeword' ? '/usr/bin/openwakeword' : null));
  assert.strictEqual(status.available, true);
  assert.strictEqual(status.verified, false, 'not verified until it runs');
  assert.strictEqual(status.reason, 'configured-unverified');

  assert.deepStrictEqual(
    (({ detected, phrase, score, command }) => ({ detected, phrase, score, command }))(
      wake.parseSidecarLine('{"event":"wake","phrase":"hey opensky","score":0.93,"command":"open notes"}')),
    { detected: true, phrase: 'hey opensky', score: 0.93, command: 'open notes' });
  assert.strictEqual(wake.parseSidecarLine('{"keyword":"hey_opensky","confidence":0.8,"detected":true}').detected, true);
  const textLine = wake.parseSidecarLine('WAKE hey opensky 0.92');
  assert.strictEqual(textLine.detected, true);
  assert.strictEqual(textLine.phrase, 'hey opensky');
  assert.strictEqual(textLine.score, 0.92);
  assert.strictEqual(wake.parseSidecarLine('detected: hey opensky').detected, true);
  assert.strictEqual(wake.parseSidecarLine('listening...').detected, false);
  assert.strictEqual(wake.parseSidecarLine('').detected, false);
  assert.strictEqual(wake.parseSidecarLine('{broken').detected, false);

  // Sidecar start/stop with a mocked exec: no real process is spawned.
  const detections = [];
  let killed = false; let execCmd = '';
  const sidecar = new wake.WakeWordDetector({
    enabled: true, sidecarCmd: 'openwakeword --model hey_opensky',
    onDetect: (d) => detections.push(d),
    execFn: (cmd, hooks) => {
      execCmd = cmd;
      hooks.onLine('{"event":"wake","phrase":"hey opensky","score":0.9}');
      hooks.onData('WAKE hey opensky 0.88\npartial');
      return { kill() { killed = true; } };
    },
  });
  assert.strictEqual(sidecar.startSidecar().ok, true);
  assert.ok(execCmd.includes('openwakeword'));
  assert.strictEqual(detections.length, 2);
  assert.strictEqual(detections[0].source, 'sidecar');
  sidecar.stopSidecar();
  assert.strictEqual(killed, true);
  assert.strictEqual(new wake.WakeWordDetector({ enabled: true }).startSidecar().reason,
    'not-configured');
  assert.strictEqual(new wake.WakeWordDetector({ sidecarCmd: 'x' }).startSidecar().reason,
    'disabled');

  // ---------- updater: config + semver ----------
  let config = updater.updateConfig({}, {
    version: '0.6.0', repository: { url: 'https://github.com/example-org/opensky.git' },
  });
  assert.strictEqual(config.enabled, true);
  assert.strictEqual(config.provider, 'github');
  assert.strictEqual(config.owner, 'example-org');
  assert.strictEqual(config.repo, 'opensky');
  assert.strictEqual(config.channel, 'latest');
  assert.strictEqual(config.autoDownload, false);
  assert.strictEqual(config.unsigned, true, 'no certs configured => unsigned');
  assert.deepStrictEqual(config.signing, { windows: false, mac: false });
  config = updater.updateConfig(
    { CSC_LINK: 'cert-ref', APPLE_ID: 'dev@example.com', APPLE_APP_SPECIFIC_PASSWORD: 'x',
      OPENSKY_UPDATE_CHANNEL: 'beta', OPENSKY_UPDATE_REPO: 'other-org/other-repo' },
    { version: '1.0.0' });
  assert.deepStrictEqual(config.signing, { windows: true, mac: true });
  assert.strictEqual(config.unsigned, false);
  assert.strictEqual(config.channel, 'beta');
  assert.strictEqual(config.allowPrerelease, true);
  assert.strictEqual(config.owner, 'other-org');
  assert.strictEqual(updater.updateConfig({ OPENSKY_UPDATES: 'off' },
    { repository: 'example-org/opensky' }).enabled, false);
  assert.strictEqual(updater.updateConfig({}, {}).enabled, false, 'no repo => not enabled');
  assert.strictEqual(updater.updateConfig({ OPENSKY_UPDATE_CHANNEL: 'nightly' }, {}).channel, 'latest');

  assert.strictEqual(updater.compareSemver('1.0.0', '1.0.0'), 0);
  assert.strictEqual(updater.compareSemver('v1.2.0', '1.10.0'), -1);
  assert.strictEqual(updater.compareSemver('2.0.0', '1.9.9'), 1);
  assert.strictEqual(updater.compareSemver('1.0.0-beta', '1.0.0'), -1);
  assert.strictEqual(updater.compareSemver('1.0.0', '1.0.0-beta'), 1);
  assert.strictEqual(updater.compareSemver('1.0.0-alpha', '1.0.0-beta'), -1);
  assert.strictEqual(updater.compareSemver('1.0.0-beta.2', '1.0.0-beta.10'), -1);
  assert.strictEqual(updater.compareSemver('0.7', '0.7.0'), 0);

  // ---------- updater: checks (mocked) ----------
  const pkg = { version: '0.6.0', repository: 'example-org/opensky' };
  let check = await updater.checkForUpdates({ env: {}, packageJson: pkg });
  assert.strictEqual(check.ok, false);
  assert.strictEqual(check.enabled, false);
  assert.strictEqual(check.reason, 'not-packaged', 'dev/unpackaged is honestly disabled');
  assert.strictEqual(check.updateAvailable, false);

  check = await updater.checkForUpdates({ env: { OPENSKY_UPDATES: 'off' }, packageJson: pkg,
    fetchFn: async () => { throw new Error('must not be called'); } });
  assert.strictEqual(check.reason, 'disabled-by-env');

  check = await updater.checkForUpdates({ env: {}, packageJson: { version: '0.6.0' },
    fetchFn: async () => ({ tag_name: 'v9.9.9' }) });
  assert.strictEqual(check.reason, 'not-configured');

  const seenUrls = [];
  check = await updater.checkForUpdates({ env: {}, packageJson: pkg,
    fetchFn: async (url) => {
      seenUrls.push(url);
      return { ok: true, status: 200, json: async () => ({
        tag_name: 'v0.7.0', html_url: 'https://github.com/example-org/opensky/releases/v0.7.0',
        published_at: '2026-12-20T00:00:00Z', prerelease: false }) };
    } });
  assert.strictEqual(check.ok, true);
  assert.strictEqual(check.source, 'github-api');
  assert.strictEqual(check.latestVersion, '0.7.0');
  assert.strictEqual(check.updateAvailable, true);
  assert.strictEqual(check.autoDownload, false);
  assert.strictEqual(check.unsigned, true);
  assert.ok(seenUrls[0].includes('/repos/example-org/opensky/releases/latest'));

  check = await updater.checkForUpdates({ env: {}, packageJson: pkg,
    fetchFn: async () => ({ tag_name: 'v0.6.0' }) }); // plain-object mock
  assert.strictEqual(check.updateAvailable, false);
  assert.ok(/latest/.test(check.message));

  check = await updater.checkForUpdates({ env: { OPENSKY_UPDATE_CHANNEL: 'beta' },
    packageJson: pkg,
    fetchFn: async () => ([
      { tag_name: 'v0.7.0', prerelease: false },
      { tag_name: 'v0.8.0-beta.1', prerelease: true },
      { tag_name: 'v0.9.0', draft: true },
    ]) });
  assert.strictEqual(check.latestVersion, '0.8.0-beta.1', 'beta channel sees prereleases, not drafts');
  assert.strictEqual(check.updateAvailable, true);

  check = await updater.checkForUpdates({ env: {}, packageJson: pkg,
    fetchFn: async () => ({ ok: false, status: 404, json: async () => ({}) }) });
  assert.strictEqual(check.ok, false);
  assert.strictEqual(check.reason, 'github-http-404');
  check = await updater.checkForUpdates({ env: {}, packageJson: pkg,
    fetchFn: async () => { throw new Error('offline'); } });
  assert.strictEqual(check.ok, false);
  assert.strictEqual(check.reason, 'check-failed');

  // Injected electron-updater shape: autoDownload forced off, feed set.
  const fakeUpdater = {
    autoDownload: true, allowPrerelease: false, feed: null,
    setFeedURL(feed) { this.feed = feed; },
    async checkForUpdates() {
      return { updateInfo: { version: '0.7.1', releaseDate: '2026-12-21', releaseNotes: 'notes' } };
    },
  };
  check = await updater.checkForUpdates({ env: {}, packageJson: pkg, updaterImpl: fakeUpdater });
  assert.strictEqual(check.ok, true);
  assert.strictEqual(check.source, 'electron-updater');
  assert.strictEqual(check.latestVersion, '0.7.1');
  assert.strictEqual(check.updateAvailable, true);
  assert.strictEqual(fakeUpdater.autoDownload, false, 'never auto-download');
  assert.deepStrictEqual(fakeUpdater.feed,
    { provider: 'github', owner: 'example-org', repo: 'opensky', channel: 'latest' });
  check = await updater.checkForUpdates({ env: {}, packageJson: pkg,
    updaterImpl: { autoUpdater: { async checkForUpdates() { return null; } } } });
  assert.strictEqual(check.ok, true);
  assert.strictEqual(check.updateAvailable, false);

  // ---------- session: save / crash / clean exit ----------
  const sessionRoot = tempRoot('session');
  const store = new session.SessionStore(sessionRoot);
  assert.deepStrictEqual(store.load(), { state: null, crashed: false });
  const record = store.save({ task: 'draft email', step: 3 });
  assert.strictEqual(record.cleanExit, false);
  assert.ok(record.savedAt);
  const onDiskSession = JSON.parse(
    fs.readFileSync(path.join(sessionRoot, 'session.json'), 'utf8'));
  assert.strictEqual(onDiskSession.task, 'draft email');
  assert.strictEqual(onDiskSession.cleanExit, false);
  let loadedSession = new session.SessionStore(sessionRoot).load();
  assert.strictEqual(loadedSession.crashed, true, 'previous run never marked clean exit');
  assert.deepStrictEqual(loadedSession.state, { task: 'draft email', step: 3 });
  store.markCleanExit();
  loadedSession = store.load();
  assert.strictEqual(loadedSession.crashed, false);
  assert.deepStrictEqual(loadedSession.state, { task: 'draft email', step: 3 });
  // Saving again re-arms crash detection.
  store.save({ task: 'next' });
  assert.strictEqual(store.load().crashed, true);
  fs.writeFileSync(path.join(sessionRoot, 'session.json'), 'garbage{');
  loadedSession = store.load();
  assert.strictEqual(loadedSession.state, null);
  assert.strictEqual(loadedSession.crashed, true);
  assert.strictEqual(loadedSession.reason, 'corrupt-session');
  store.clear();
  assert.deepStrictEqual(store.load(), { state: null, crashed: false });

  // ---------- session: redaction + diagnostics ----------
  const redacted = session.redact({
    apiKey: 'fake-key-value', nested: { access_token: 'fake-token', keep: 'visible' },
    author: 'kept, not a secret', webhookUrl: 'https://example.com/hook?token=fake-token',
    note: 'Authorization: Bearer fake-bearer-value and OPENAI_API_KEY=fake-key-value',
    path: '/home/someone/project/settings.json',
    windowsPath: 'C:\\Users\\someone\\project\\session.json',
    phrase: 'send/delete/pay stays readable',
    list: [{ password: 'fake-password' }, 'plain'],
  });
  const redactedText = JSON.stringify(redacted);
  for (const secret of ['fake-key-value', 'fake-token', 'fake-bearer-value', 'fake-password']) {
    assert.ok(!redactedText.includes(secret), 'leaked: ' + secret);
  }
  assert.strictEqual(redacted.apiKey, '[redacted]');
  assert.strictEqual(redacted.nested.keep, 'visible');
  assert.strictEqual(redacted.author, 'kept, not a secret');
  assert.strictEqual(redacted.path, 'settings.json', 'paths reduced to basename');
  assert.strictEqual(redacted.windowsPath, 'session.json');
  assert.strictEqual(redacted.phrase, 'send/delete/pay stays readable');
  const circular = { a: 1 }; circular.self = circular;
  assert.strictEqual(session.redact(circular).self, '[circular]');

  const diagRoot = tempRoot('diag');
  fs.mkdirSync(path.join(diagRoot, 'memory'), { recursive: true });
  fs.writeFileSync(path.join(diagRoot, 'package.json'),
    JSON.stringify({ name: 'opensky', version: '0.6.0' }));
  fs.writeFileSync(path.join(diagRoot, 'settings.json'),
    JSON.stringify({ provider: 'opencode', apiKey: 'fake-key-value' }));
  fs.writeFileSync(path.join(diagRoot, 'memory', 'MEMORY.md'), '# memory\n');
  new session.SessionStore(diagRoot).save({ task: 'x', token: 'fake-token' });
  process.env.OPENSKY_WEBHOOK_TOKEN = 'fake-webhook-token';
  process.env.OPENSKY_PROVIDER = 'opencode';
  try {
    const report = session.diagnostics(diagRoot, { note: 'key is fake-key-value', api_key: 'fake-key-value' });
    const reportText = JSON.stringify(report);
    assert.ok(!reportText.includes('fake-key-value'), 'diagnostics leak key');
    assert.ok(!reportText.includes('fake-webhook-token'), 'diagnostics leak env token');
    assert.ok(!reportText.includes(diagRoot), 'diagnostics leak absolute root path');
    assert.strictEqual(report.app.version, '0.6.0');
    assert.strictEqual(report.session.crashed, true);
    assert.deepStrictEqual(report.session.stateKeys.sort(), ['task', 'token'],
      'state keys listed, values not included');
    assert.strictEqual(report.env.OPENSKY_PROVIDER, 'opencode');
    assert.strictEqual(report.env.OPENSKY_WEBHOOK_TOKEN, '[redacted]');
    assert.strictEqual(report.redacted, true);

    const exported = session.exportDiagnostics(diagRoot, { hello: 'world' });
    assert.ok(exported.path.includes(path.join('logs', 'diagnostics-')));
    assert.ok(fs.existsSync(exported.path));
    assert.strictEqual(exported.summary.redacted, true);
    assert.strictEqual(exported.summary.appVersion, '0.6.0');
    assert.strictEqual(exported.summary.crashed, true);
    const written = JSON.parse(fs.readFileSync(exported.path, 'utf8'));
    assert.strictEqual(written.extra.hello, 'world');
    assert.ok(!JSON.stringify(written).includes('fake-webhook-token'));
  } finally {
    delete process.env.OPENSKY_WEBHOOK_TOKEN;
    delete process.env.OPENSKY_PROVIDER;
  }

  // ---------- long memory ----------
  assert.deepStrictEqual(longMemory.tokenize('The Quick, brown FOX! a I'),
    ['quick', 'brown', 'fox']);
  assert.deepStrictEqual(longMemory.tokenize(''), []);
  const index = longMemory.buildIndex([
    { id: 'a', source: 'memory/a.md', text: 'the deploy script uses docker and docker compose' },
    { id: 'b', source: 'memory/b.md', text: 'banana bread recipe with walnuts' },
    { id: 'c', source: 'memory/c.md', text: 'docker networking notes for the deploy pipeline' },
  ]);
  assert.strictEqual(index.size, 3);
  assert.ok(index.idf.docker > 0 && index.idf.banana > index.idf.docker,
    'rare terms weigh more');
  let hits = longMemory.searchIndex(index, 'docker deploy', 2);
  assert.strictEqual(hits.length, 2);
  assert.ok(hits[0].score >= hits[1].score);
  assert.ok(['memory/a.md', 'memory/c.md'].includes(hits[0].source));
  assert.deepStrictEqual(longMemory.searchIndex(index, 'zzzqqq'), []);
  assert.deepStrictEqual(longMemory.searchIndex(index, ''), []);

  const memRoot = tempRoot('memory');
  fs.mkdirSync(path.join(memRoot, 'memory'), { recursive: true });
  fs.writeFileSync(path.join(memRoot, 'memory', 'projects.md'),
    '# Projects\n\nThe billing dashboard ships on Fridays after the payment ' +
    'tests pass.\n\nGarden notes: tomatoes need full sun and weekly watering.\n');
  fs.writeFileSync(path.join(memRoot, 'MEMORY.md'),
    'Prefers concise step-by-step answers with one clear next step.\n');
  const remembered = longMemory.rememberLong(memRoot,
    'Deploy window moved to Tuesday mornings', ['Work', 'deploy', 'work']);
  assert.strictEqual(remembered.ok, true);
  assert.strictEqual(remembered.source, 'memory/long-term.md');
  const longTerm = fs.readFileSync(path.join(memRoot, 'memory', 'long-term.md'), 'utf8');
  assert.ok(longTerm.includes('# Long-term memory'));
  assert.ok(/- \d{4}-\d{2}-\d{2} \[work, deploy\] Deploy window moved/.test(longTerm),
    longTerm);
  longMemory.rememberLong(memRoot, 'Second note about Tuesday deploy checks', 'deploy');
  assert.throws(() => longMemory.rememberLong(memRoot, '   '), /text is required/);

  hits = longMemory.searchMemory(memRoot, 'when is the deploy window', 5);
  assert.ok(hits.length >= 1);
  assert.strictEqual(hits[0].source, 'memory/long-term.md');
  assert.ok(hits[0].text.includes('Deploy window'));
  assert.ok(hits[0].score > 0);
  hits = longMemory.searchMemory(memRoot, 'tomatoes watering', 5);
  assert.strictEqual(hits[0].source, 'memory/projects.md');
  hits = longMemory.searchMemory(memRoot, 'concise step-by-step answers', 5);
  assert.strictEqual(hits[0].source, 'MEMORY.md');
  assert.deepStrictEqual(longMemory.searchMemory(memRoot, ''), []);
  assert.deepStrictEqual(longMemory.searchMemory(tempRoot('empty'), 'anything'), []);
  assert.ok(longMemory.searchMemory(memRoot, 'deploy', 1).length === 1, 'limit respected');

  const context = longMemory.contextFor(memRoot, 'deploy window Tuesday', 400);
  assert.ok(context.startsWith('Relevant memory:'));
  assert.ok(context.includes('memory/long-term.md'));
  assert.ok(context.length <= 400);
  const tiny = longMemory.contextFor(memRoot, 'deploy window Tuesday', 80);
  assert.ok(tiny.length <= 80, 'hard cap respected: ' + tiny.length);
  assert.strictEqual(longMemory.contextFor(memRoot, 'zzzqqq nothing'), '');
  assert.strictEqual(longMemory.contextFor(memRoot, 'deploy', 0), '');

  for (const dir of [root, onboardRoot, sessionRoot, diagRoot, memRoot]) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
  console.log('v0.7 core tests passed');
})().catch((e) => { console.error(e); process.exit(1); });
