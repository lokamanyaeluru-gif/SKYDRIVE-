'use strict';
// User settings + approval profiles + onboarding checklist.
// Persisted to <root>/settings.json (atomic write). Environment variables
// override on load only; they are never written back to disk, so a one-off
// OPENSKY_PROVIDER=... run cannot silently become the saved default.
// Unknown keys are dropped on validate: settings.json is not a secret store.
const fs = require('fs'); const path = require('path');

const APPROVAL_MODES = ['ask', 'profile', 'never-send-delete-pay'];
// Actions that always need a human yes, in every mode and profile, even for
// an allowlisted app. Aliases are folded onto these three in classifyAction.
const ALWAYS_ASK = ['send', 'delete', 'pay'];
// Actions that need approval in 'ask' mode (mirrors safety.js gate).
const SENSITIVE_ACTIONS = new Set(['send', 'delete', 'pay', 'shell', 'open_app',
  'read_file', 'write_file', 'list_files', 'search_files', 'computer_use',
  'browser_act', 'observe_screen', 'teach_at', 'app_skill', 'teach_sequence',
  'find_file', 'app_api', 'undo_last']);
const READ_ONLY = ['status', 'chat', 'recall', 'list_displays', 'watch_status',
  'firstrun_check', 'history_search', 'autostart_status', 'performance_budget'];
// Backup/autostart changes always ask, in every mode (v1.0 SafetyGate).
const ALWAYS_ASK_ACTIONS = ['export_settings', 'import_settings',
  'autostart_set', 'history_clear'];

const DEFAULT_SETTINGS = Object.freeze({
  provider: 'auto',          // 'auto' = first configured provider wins
  model: '',                 // '' = provider default model
  streamFps: 8,
  silent: true,              // no spoken replies unless turned off
  // 'ask': ask before every sensitive action.
  // 'profile': the profile below decides what auto-approves.
  // 'never-send-delete-pay': hands-off for everything EXCEPT send/delete/pay,
  //   which still always ask (the name means "never auto-approve those").
  approvalMode: 'ask',
  wakeWord: false,
  wakePhrase: 'hey opensky',
  profile: 'balanced',
  onboarded: false,
});

const PROFILES = Object.freeze({
  strict: Object.freeze({
    label: 'Strict',
    allowApps: Object.freeze([]), denyApps: Object.freeze([]),
    autoApprove: Object.freeze([...READ_ONLY]),
    alwaysAsk: Object.freeze([...ALWAYS_ASK]),
  }),
  balanced: Object.freeze({
    label: 'Balanced',
    allowApps: Object.freeze([]), denyApps: Object.freeze([]),
    autoApprove: Object.freeze([...READ_ONLY, 'read_file', 'list_files',
      'search_files', 'observe_screen', 'open_url', 'research',
      'youtube_search', 'remember']),
    alwaysAsk: Object.freeze([...ALWAYS_ASK]),
  }),
  trusted: Object.freeze({
    label: 'Trusted',
    allowApps: Object.freeze([]), denyApps: Object.freeze([]),
    // Still no shell and no send/delete/pay: trusted is not unguarded.
    autoApprove: Object.freeze([...READ_ONLY, 'read_file', 'list_files',
      'search_files', 'observe_screen', 'open_url', 'research',
      'youtube_search', 'remember', 'open_app', 'write_file', 'computer_use',
      'browser_act', 'app_skill', 'app_api', 'teach_at', 'teach_sequence',
      'find_file', 'undo_last']),
    alwaysAsk: Object.freeze([...ALWAYS_ASK]),
  }),
});

function toBool(v, fallback) {
  if (typeof v === 'boolean') return v;
  if (typeof v === 'number') return v !== 0;
  if (typeof v === 'string') {
    const s = v.trim().toLowerCase();
    if (['1', 'true', 'yes', 'on'].includes(s)) return true;
    if (['0', 'false', 'no', 'off', ''].includes(s)) return false;
  }
  return fallback;
}
function cleanList(v, max) {
  if (!Array.isArray(v)) return undefined;
  const out = [];
  for (const item of v) {
    const s = String(item == null ? '' : item).trim().toLowerCase().slice(0, 80);
    if (s && !out.includes(s)) out.push(s);
    if (out.length >= (max || 100)) break;
  }
  return out;
}

// Sanitize arbitrary input into a complete settings object. Optional
// allowApps / denyApps / autoApprove / onboarding keys are kept only when
// present, so DEFAULT_SETTINGS stays exactly the documented shape.
function validateSettings(input) {
  const src = (input && typeof input === 'object' && !Array.isArray(input)) ? input : {};
  const out = { ...DEFAULT_SETTINGS };

  if (typeof src.provider === 'string') {
    const p = src.provider.trim().toLowerCase().slice(0, 64);
    if (/^[a-z0-9][a-z0-9._-]*$/.test(p)) out.provider = p;
  }
  if (typeof src.model === 'string') out.model = src.model.trim().slice(0, 200);
  if (src.streamFps !== undefined && src.streamFps !== null && src.streamFps !== '') {
    const n = Number(src.streamFps);
    if (Number.isFinite(n)) out.streamFps = Math.max(1, Math.min(30, Math.round(n)));
  }
  out.silent = toBool(src.silent, DEFAULT_SETTINGS.silent);
  if (typeof src.approvalMode === 'string') {
    let m = src.approvalMode.trim().toLowerCase();
    if (m === 'never' || m === 'always-ask-send-delete-pay') m = 'never-send-delete-pay';
    if (APPROVAL_MODES.includes(m)) out.approvalMode = m;
  }
  out.wakeWord = toBool(src.wakeWord, DEFAULT_SETTINGS.wakeWord);
  if (typeof src.wakePhrase === 'string') {
    const phrase = src.wakePhrase.trim().replace(/\s+/g, ' ').slice(0, 64);
    if (phrase) out.wakePhrase = phrase;
  }
  // profile may arrive as a name or as an object carrying per-user lists.
  let profileObj = null;
  if (typeof src.profile === 'string' && PROFILES[src.profile.trim().toLowerCase()]) {
    out.profile = src.profile.trim().toLowerCase();
  } else if (src.profile && typeof src.profile === 'object') {
    profileObj = src.profile;
    const name = String(src.profile.name || src.profile.id || '').trim().toLowerCase();
    if (PROFILES[name]) out.profile = name;
  }
  out.onboarded = toBool(src.onboarded, DEFAULT_SETTINGS.onboarded);

  const allowApps = cleanList(src.allowApps) || (profileObj && cleanList(profileObj.allowApps));
  const denyApps = cleanList(src.denyApps) || (profileObj && cleanList(profileObj.denyApps));
  const autoApprove = cleanList(src.autoApprove) || (profileObj && cleanList(profileObj.autoApprove));
  if (allowApps) out.allowApps = allowApps;
  if (denyApps) out.denyApps = denyApps;
  if (autoApprove) out.autoApprove = autoApprove;
  if (src.onboarding && typeof src.onboarding === 'object' && !Array.isArray(src.onboarding)) {
    const steps = {};
    for (const [k, v] of Object.entries(src.onboarding)) {
      if (/^[a-z][a-z0-9-]{0,40}$/.test(k)) steps[k] = toBool(v, false);
    }
    if (Object.keys(steps).length) out.onboarding = steps;
  }
  return out;
}

function settingsPath(root) {
  const r = String(root || '.');
  return r.endsWith('.json') ? r : path.join(r, 'settings.json');
}
function readSaved(root) {
  const file = settingsPath(root);
  if (!fs.existsSync(file)) return { settings: validateSettings(null), source: 'default', file };
  try {
    const parsed = JSON.parse(fs.readFileSync(file, 'utf8'));
    return { settings: validateSettings(parsed), source: 'file', file };
  } catch (_) {
    // A corrupt settings file must not brick startup; fall back to defaults
    // and say so in `source` so the UI can warn instead of guessing.
    return { settings: validateSettings(null), source: 'default-corrupt', file };
  }
}

// Env overrides, applied on load only. Returns the setting keys overridden.
function applyEnv(settings, env) {
  const e = env || {};
  const overridden = [];
  const set = (key, value) => { settings[key] = value; overridden.push(key); };
  if (e.OPENSKY_PROVIDER) set('provider', e.OPENSKY_PROVIDER);
  if (e.OPENSKY_MODEL) set('model', e.OPENSKY_MODEL);
  if (e.OPENSKY_STREAM_FPS) set('streamFps', e.OPENSKY_STREAM_FPS);
  if (e.OPENSKY_SILENT !== undefined && e.OPENSKY_SILENT !== '') {
    set('silent', e.OPENSKY_SILENT);
  } else if (e.OPENSKY_TTS !== undefined && e.OPENSKY_TTS !== '') {
    // Existing convention: OPENSKY_TTS=off means silent, on means speak.
    set('silent', !toBool(e.OPENSKY_TTS, false));
  }
  if (e.OPENSKY_APPROVAL_MODE) set('approvalMode', e.OPENSKY_APPROVAL_MODE);
  const wake = e.OPENSKY_WAKE_WORD !== undefined ? e.OPENSKY_WAKE_WORD : e.OPENSKY_WAKEWORD;
  if (wake !== undefined && wake !== '') set('wakeWord', wake);
  if (e.OPENSKY_WAKE_PHRASE) set('wakePhrase', e.OPENSKY_WAKE_PHRASE);
  if (e.OPENSKY_PROFILE) set('profile', e.OPENSKY_PROFILE);
  if (e.OPENSKY_ONBOARDED !== undefined && e.OPENSKY_ONBOARDED !== '') {
    set('onboarded', e.OPENSKY_ONBOARDED);
  }
  return overridden;
}

function loadSettings(root, env) {
  const { settings, source, file } = readSaved(root);
  const merged = { ...settings };
  const envOverrides = applyEnv(merged, env === undefined ? process.env : env);
  return { settings: validateSettings(merged), source, path: file, envOverrides };
}

function writeAtomic(file, text) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = file + '.tmp-' + process.pid + '-' + Date.now() + '-' +
    Math.random().toString(36).slice(2, 8);
  fs.writeFileSync(tmp, text);
  fs.renameSync(tmp, file);
}

// Merge patch over the SAVED settings (never over env-overridden values),
// persist atomically, return the persisted settings.
function saveSettings(root, patch) {
  const { settings: saved, file } = readSaved(root);
  const next = validateSettings({ ...saved, ...(patch || {}) });
  writeAtomic(file, JSON.stringify(next, null, 2) + '\n');
  return next;
}

// Fold action aliases onto send/delete/pay; returns null for anything else.
function classifyAction(step) {
  if (!step || typeof step !== 'object') return null;
  const raw = String(step.action || step.kind || step.type || step.category || '')
    .trim().toLowerCase();
  if (ALWAYS_ASK.includes(raw)) return raw;
  if (/^(send|message|email|mail|post|publish|reply)(_|$)/.test(raw)) return 'send';
  if (/^(delete|remove|trash|erase|wipe)(_|$)/.test(raw)) return 'delete';
  if (/^(pay|buy|purchase|checkout|transfer)(_|$)/.test(raw)) return 'pay';
  return null;
}
function stepApps(step) {
  const names = [];
  const push = (v) => {
    const s = String(v == null ? '' : v).trim().toLowerCase();
    if (s && !names.includes(s)) names.push(s);
  };
  push(step.app); push(step.skill); push(step.appName); push(step.targetApp);
  if (step.params && typeof step.params === 'object') push(step.params.app);
  if (step.args && typeof step.args === 'object') push(step.args.app);
  return names;
}
function appMatches(list, apps) {
  for (const entry of list || []) {
    if (entry === '*') return entry;
    for (const app of apps) {
      // 'chrome' should match 'Google Chrome' and vice versa.
      if (app === entry || (entry.length >= 2 && app.includes(entry)) ||
          (app.length >= 2 && entry.includes(app))) return entry;
    }
  }
  return null;
}

// Decide allow / ask / deny for one planned step.
// Order: deny list > send/delete/pay (always ask) > allow list >
// allowlist-miss (ask) > approval mode / profile.
function permissionFor(step, settings) {
  const s = validateSettings(settings);
  const profile = PROFILES[s.profile];
  const action = String((step && step.action) || '').trim().toLowerCase();
  const apps = step ? stepApps(step) : [];
  const denyApps = [...(profile.denyApps || []), ...(s.denyApps || [])];
  const allowApps = [...(profile.allowApps || []), ...(s.allowApps || [])];

  const denied = apps.length && appMatches(denyApps, apps);
  if (denied) return { decision: 'deny', reason: 'app-denied:' + denied };

  const gated = classifyAction(step);
  if (gated) return { decision: 'ask', reason: 'always-ask:' + gated };
  if (ALWAYS_ASK_ACTIONS.includes(action))
    return { decision: 'ask', reason: 'always-ask:' + action };

  const allowed = apps.length && appMatches(allowApps, apps);
  if (allowed) return { decision: 'allow', reason: 'app-allowed:' + allowed };
  if (apps.length && allowApps.length) {
    return { decision: 'ask', reason: 'app-not-in-allowlist:' + apps[0] };
  }

  if (s.approvalMode === 'never-send-delete-pay') {
    return { decision: 'allow', reason: 'hands-off-except-send-delete-pay' };
  }
  const risk = String((step && step.risk) || '').trim().toLowerCase();
  const sensitive = SENSITIVE_ACTIONS.has(action) || risk === 'medium' || risk === 'high';
  if (s.approvalMode === 'profile') {
    const auto = [...(profile.autoApprove || []), ...(s.autoApprove || [])];
    if (auto.includes(action)) return { decision: 'allow', reason: 'profile-auto-approve:' + s.profile };
    if (sensitive) return { decision: 'ask', reason: 'profile-asks:' + s.profile };
    return { decision: 'allow', reason: 'low-risk' };
  }
  // 'ask' mode
  if (sensitive) return { decision: 'ask', reason: 'approval-mode:ask' };
  return { decision: 'allow', reason: 'low-risk' };
}

function onboardingSteps(settings) {
  const s = validateSettings(settings);
  const marked = s.onboarding || {};
  const done = (id, heuristic) => !!(s.onboarded || marked[id] || heuristic);
  return [
    { id: 'provider', title: 'Choose a model provider',
      done: done('provider', s.provider !== 'auto' || !!s.model),
      hint: "'auto' uses the first configured provider (free OpenCode models when available); set provider/model to pin one." },
    { id: 'approvals', title: 'Pick an approval profile',
      done: done('approvals', s.approvalMode === 'profile' || s.profile !== 'balanced'),
      hint: 'Send, delete and pay always ask first, in every profile.' },
    { id: 'wake-word', title: 'Wake word (optional)',
      done: done('wake-word', s.wakeWord),
      hint: "Off by default. Turn it on to start hands-free with '" + s.wakePhrase + "'." },
    { id: 'voice', title: 'Voice replies',
      done: done('voice', s.silent),
      hint: 'Silent by default: replies stay on screen unless you turn speech on.' },
    { id: 'finish', title: 'Finish setup',
      done: !!s.onboarded,
      hint: 'You can change all of this later in settings.' },
  ];
}

function completeOnboarding(root, patch) {
  return saveSettings(root, { ...(patch || {}), onboarded: true });
}

module.exports = {
  DEFAULT_SETTINGS, PROFILES, APPROVAL_MODES, ALWAYS_ASK, ALWAYS_ASK_ACTIONS,
  validateSettings, loadSettings, saveSettings, settingsPath,
  permissionFor, classifyAction, onboardingSteps, completeOnboarding,
};
