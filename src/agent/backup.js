'use strict';
// Settings + memory backup bundle (v1.0). Export/import as one JSON
// bundle with validation and version checks. Secrets are NEVER exported
// or imported: sensitive keys are dropped (names reported, values never
// echoed) and secret-looking text inside memory is redacted in place.
// Applying an import is the caller's SafetyGate-approved decision.
const fs = require('fs'); const path = require('path');
const settingsMod = require('./settings');

const BUNDLE_KIND = 'opensky-backup';
const BUNDLE_VERSION = 1;
const MAX_MEMORY_FILES = 200;
const MAX_MEMORY_BYTES = 5 * 1024 * 1024;
const SENSITIVE_KEY =
  /(^|[_-])(api[_-]?key|access[_-]?key|private[_-]?key|auth|token|secret|password|passwd|cookie|credential|credentials|bearer|webhook)([_-]|$)|(^|[_-])key$|token$|secret$|password$/i;
const SECRET_TEXT = [
  [/\bBearer\s+[A-Za-z0-9._~+/=-]+/gi, 'Bearer [redacted]'],
  [/\bsk-[A-Za-z0-9_-]{8,}\b/g, '[redacted]'],
  [/\bgh[pousr]_[A-Za-z0-9]{8,}\b/g, '[redacted]'],
  [/\bAKIA[A-Z0-9]{12,}\b/g, '[redacted]'],
  [/\bxox[baprs]-[A-Za-z0-9-]{8,}\b/g, '[redacted]'],
  [/\bAIza[A-Za-z0-9_-]{10,}\b/g, '[redacted]'],
  [/\b([A-Za-z0-9_]*(?:KEY|TOKEN|SECRET|PASSWORD|AUTH)[A-Za-z0-9_]*)\s*=\s*\S+/gi, '$1=[redacted]'],
  [/([?&](?:token|key|secret|password|auth|access_token)=)[^&\s]+/gi, '$1[redacted]'],
];

function stripSecretText(text) {
  let out = String(text == null ? '' : text);
  for (const [re, rep] of SECRET_TEXT) out = out.replace(re, rep);
  return out;
}
// Deep copy with sensitive keys dropped entirely. Returns {value, stripped}
// where stripped lists key NAMES only (never values).
function stripSecrets(value, prefix, stripped, depth) {
  stripped = stripped || []; depth = depth || 0;
  if (value === null || typeof value !== 'object') return { value, stripped };
  if (depth > 8) return { value: null, stripped };
  if (Array.isArray(value))
    return { value: value.map(v => stripSecrets(v, prefix, stripped, depth + 1).value),
      stripped };
  const out = {};
  for (const [k, v] of Object.entries(value)) {
    if (SENSITIVE_KEY.test(k)) { stripped.push((prefix ? prefix + '.' : '') + k); continue; }
    out[k] = typeof v === 'string' ? stripSecretText(v)
      : stripSecrets(v, (prefix ? prefix + '.' : '') + k, stripped, depth + 1).value;
  }
  return { value: out, stripped };
}

function safeMemoryName(name) {
  const raw = String(name || '');
  if (raw.includes('/') || raw.includes('\\') || raw.includes('..')) return null;
  return /^[A-Za-z0-9][A-Za-z0-9._-]*\.md$/i.test(raw) ? raw : null;
}

function exportBundle(input) {
  input = input || {};
  // {root} reads saved settings + memory/*.md from disk (UI export path).
  if (input.root && !input.settings && !input.memory && !input.memoryFiles)
    return exportFromRoot(input.root, input);
  const strippedSettings = stripSecrets(input.settings || {});
  const files = [];
  const rawFiles = (input.memory && input.memory.files) || input.memoryFiles || [];
  for (const f of rawFiles.slice(0, MAX_MEMORY_FILES)) {
    const name = safeMemoryName(f && f.name);
    if (!name) continue;
    files.push({ name, content: stripSecretText(String((f && f.content) || '')) });
  }
  return {
    kind: BUNDLE_KIND,
    version: BUNDLE_VERSION,
    appVersion: input.appVersion || null,
    exportedAt: (input.now ? new Date(input.now) : new Date()).toISOString(),
    settings: settingsMod.validateSettings(strippedSettings.value),
    memory: { files },
    secretsStripped: strippedSettings.stripped,
  };
}

function compareVersions(a, b) {
  const pa = String(a || '0').split('.').map(n => Number(n) || 0);
  const pb = String(b || '0').split('.').map(n => Number(n) || 0);
  for (let i = 0; i < 3; i++) {
    if ((pa[i] || 0) !== (pb[i] || 0)) return (pa[i] || 0) > (pb[i] || 0) ? 1 : -1;
  }
  return 0;
}

function validateBundle(bundle, opts) {
  opts = opts || {};
  const errors = [], warnings = [];
  if (!bundle || typeof bundle !== 'object' || Array.isArray(bundle))
    return { ok: false, errors: ['bundle is not a JSON object'], warnings };
  if (bundle.kind !== BUNDLE_KIND)
    errors.push(`kind must be "${BUNDLE_KIND}" (got ${JSON.stringify(bundle.kind || null)})`);
  const version = Number(bundle.version);
  if (!Number.isInteger(version) || version < 1)
    errors.push('version is missing or invalid');
  else if (version > BUNDLE_VERSION)
    errors.push(`bundle version ${version} is newer than supported ${BUNDLE_VERSION}; update opensky first`);
  if (opts.currentVersion && bundle.appVersion &&
      compareVersions(bundle.appVersion, opts.currentVersion) > 0)
    warnings.push(`bundle was exported by opensky ${bundle.appVersion}, newer than this ${opts.currentVersion}; unknown settings will be dropped`);
  if (!bundle.settings || typeof bundle.settings !== 'object' || Array.isArray(bundle.settings))
    errors.push('settings must be an object');
  const files = bundle.memory && bundle.memory.files;
  if (files !== undefined && !Array.isArray(files))
    errors.push('memory.files must be an array');
  if (Array.isArray(files)) {
    if (files.length > MAX_MEMORY_FILES)
      errors.push(`too many memory files (${files.length} > ${MAX_MEMORY_FILES})`);
    let bytes = 0;
    for (const f of files) {
      if (!f || typeof f !== 'object' || !safeMemoryName(f.name))
        errors.push(`unsafe memory file name: ${JSON.stringify(f && f.name)}`);
      else if (typeof f.content !== 'string')
        errors.push(`memory file ${f.name} content must be text`);
      else bytes += Buffer.byteLength(f.content, 'utf8');
    }
    if (bytes > MAX_MEMORY_BYTES)
      errors.push(`memory payload too large (${bytes} bytes > ${MAX_MEMORY_BYTES})`);
  }
  return { ok: errors.length === 0, errors, warnings };
}

// Validate + strip secrets; write only when opts.root is given (caller
// must have approval). Without root this is an honest dry check:
// applied:false, nothing written.
function importBundle(bundle, opts) {
  opts = opts || {};
  const check = validateBundle(bundle, opts);
  if (!check.ok)
    return { ok: false, applied: false, errors: check.errors,
      warnings: check.warnings,
      message: 'Backup bundle rejected: ' + check.errors.join('; ') + '. Nothing was changed.' };
  const stripped = stripSecrets(bundle.settings || {});
  const settings = settingsMod.validateSettings(stripped.value);
  const files = ((bundle.memory && bundle.memory.files) || []).map(f => ({
    name: safeMemoryName(f.name), content: stripSecretText(f.content),
  }));
  if (!opts.root)
    return { ok: true, applied: false, settings, memory: { files },
      secretsStripped: stripped.stripped, warnings: check.warnings,
      message: 'Bundle is valid (dry check, nothing written). ' +
        `${files.length} memory file(s); secrets stripped: ${stripped.stripped.join(', ') || 'none'}.` };
  const root = String(opts.root);
  const saved = settingsMod.saveSettings(root, settings);
  const memDir = path.join(root, 'memory');
  fs.mkdirSync(memDir, { recursive: true });
  for (const f of files) {
    const target = path.join(memDir, f.name);
    const tmp = target + '.tmp-' + process.pid;
    fs.writeFileSync(tmp, f.content);
    fs.renameSync(tmp, target);
  }
  return { ok: true, applied: true, settings: saved,
    memory: { files: files.map(f => ({ name: f.name, bytes: Buffer.byteLength(f.content) })) },
    secretsStripped: stripped.stripped, warnings: check.warnings,
    message: `Imported settings + ${files.length} memory file(s). ` +
      'API keys are never imported — set them again in .env if needed.' };
}

function exportFromRoot(root, opts) {
  opts = opts || {};
  const r = String(root || '.');
  let saved = {};
  try { saved = JSON.parse(fs.readFileSync(settingsMod.settingsPath(r), 'utf8')); }
  catch (_) { saved = {}; }
  const memDir = path.join(r, 'memory');
  let names = [];
  try { names = fs.readdirSync(memDir).sort(); } catch (_) { names = []; }
  const files = names.filter(n => safeMemoryName(n)).map(name => ({
    name, content: fs.readFileSync(path.join(memDir, name), 'utf8'),
  }));
  return exportBundle({ settings: saved, memory: { files },
    appVersion: opts.appVersion, now: opts.now });
}

module.exports = { BUNDLE_KIND, BUNDLE_VERSION, exportBundle, importBundle,
  validateBundle, exportFromRoot, stripSecrets, stripSecretText,
  safeMemoryName, compareVersions };
