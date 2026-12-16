'use strict';
// Session persistence with crash detection, plus redacted diagnostics export.
//
// Lifecycle: save(state) writes session.json with cleanExit:false while the
// app runs; markCleanExit() flips it on a graceful quit. On next launch,
// load() reports crashed:true when the previous file still says
// cleanExit:false, so the UI can offer to restore instead of guessing.
const fs = require('fs'); const path = require('path');

function writeAtomic(file, text) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = file + '.tmp-' + process.pid + '-' + Date.now() + '-' +
    Math.random().toString(36).slice(2, 8);
  fs.writeFileSync(tmp, text);
  fs.renameSync(tmp, file);
}

class SessionStore {
  constructor(root, opts) {
    const r = String(root || '.');
    this.root = r.endsWith('.json') ? path.dirname(r) : r;
    this.file = r.endsWith('.json') ? r : path.join(r, 'session.json');
    this.now = opts && typeof opts.now === 'function' ? opts.now : () => new Date();
  }

  _stamp() {
    const d = this.now();
    return (d instanceof Date ? d : new Date(d)).toISOString();
  }
  _readRaw() {
    if (!fs.existsSync(this.file)) return { exists: false, data: null, corrupt: false };
    try {
      const data = JSON.parse(fs.readFileSync(this.file, 'utf8'));
      if (!data || typeof data !== 'object' || Array.isArray(data)) {
        return { exists: true, data: null, corrupt: true };
      }
      return { exists: true, data, corrupt: false };
    } catch (_) {
      return { exists: true, data: null, corrupt: true };
    }
  }

  // Persist state (spread at top level) marked as not-cleanly-exited.
  save(state) {
    const clean = (state && typeof state === 'object' && !Array.isArray(state)) ? state : {};
    const record = { ...clean, version: 1, savedAt: this._stamp(), cleanExit: false };
    delete record.exitedAt;
    writeAtomic(this.file, JSON.stringify(record, null, 2) + '\n');
    return record;
  }

  markCleanExit() {
    const { data } = this._readRaw();
    const record = { ...(data || {}), version: 1,
      savedAt: (data && data.savedAt) || this._stamp(),
      cleanExit: true, exitedAt: this._stamp() };
    writeAtomic(this.file, JSON.stringify(record, null, 2) + '\n');
    return record;
  }

  // -> {state, crashed, savedAt?}. state is what save() was given (meta keys
  // stripped), or null when there is nothing to restore.
  load() {
    const { exists, data, corrupt } = this._readRaw();
    if (!exists) return { state: null, crashed: false };
    if (corrupt) return { state: null, crashed: true, reason: 'corrupt-session' };
    const { version, savedAt, cleanExit, exitedAt, ...state } = data;
    return {
      state,
      crashed: cleanExit === false,
      savedAt: savedAt || '',
      cleanExit: cleanExit === true,
    };
  }

  clear() {
    try { fs.unlinkSync(this.file); } catch (_) { /* already gone */ }
    return { ok: true };
  }
}

// ---- redaction -----------------------------------------------------------
const SENSITIVE_KEY = /(^|[_-])(api[_-]?key|access[_-]?key|private[_-]?key|auth|token|secret|password|passwd|cookie|credential|credentials|bearer|webhook)([_-]|$)|(^|[_-])key$|token$|secret$|password$/i;
const SECRET_PATTERNS = [
  [/\bBearer\s+[A-Za-z0-9._~+/=-]+/gi, 'Bearer [redacted]'],
  [/\bsk-[A-Za-z0-9_-]{8,}\b/g, '[redacted]'],
  [/\bgh[pousr]_[A-Za-z0-9]{8,}\b/g, '[redacted]'],
  [/\bAKIA[A-Z0-9]{12,}\b/g, '[redacted]'],
  [/\bxox[baprs]-[A-Za-z0-9-]{8,}\b/g, '[redacted]'],
  // KEY=value pairs inside free text, when the key looks secret-bearing.
  [/\b([A-Za-z0-9_]*(?:KEY|TOKEN|SECRET|PASSWORD|AUTH)[A-Za-z0-9_]*)\s*=\s*\S+/gi, '$1=[redacted]'],
  [/\b(api[_-]?key|access[_-]?token|key|token|secret|password)\s+(?:is|:)\s*\S+/gi, '$1 [redacted]'],
  // URL query secrets: ?token=...&key=...
  [/([?&](?:token|key|secret|password|auth|access_token)=)[^&\s]+/gi, '$1[redacted]'],
];
function redactString(s) {
  let out = s;
  for (let i = 0; i < SECRET_PATTERNS.length; i++) {
    const [pattern, replacement] = SECRET_PATTERNS[i];
    out = out.replace(pattern, replacement || '$1[redacted]');
  }
  // Absolute paths leak usernames/layout; keep only the basename. URLs are
  // left alone (the query-secret pass above already handled their secrets).
  if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(out)) {
    // Only slash-led paths at a word boundary count, so phrases like
    // 'send/delete/pay' survive untouched.
    out = out.replace(/(^|[\s"'(])((?:~|[A-Za-z]:)?(?:[\\/][^\s\\/:*?"<>|]+){2,}[\\/]?)/g,
      (m, prefix, p) => {
        const parts = p.split(/[\\/]+/).filter(Boolean);
        return prefix + (parts.length > 1 ? parts[parts.length - 1] : p);
      });
  }
  return out.length > 2000 ? out.slice(0, 2000) + '…' : out;
}

// Deep-clone with secrets stripped: sensitive keys, known token shapes,
// KEY=value text, URL query secrets, and absolute paths (basename only).
// Circular refs, depth and breadth are capped so diagnostics never explode.
function redact(value, depth, seen) {
  const d = depth || 0;
  if (value === null || value === undefined) return value;
  if (typeof value === 'string') return redactString(value);
  if (typeof value === 'number' || typeof value === 'boolean') return value;
  if (typeof value !== 'object') return String(value);
  if (d >= 6) return '[truncated]';
  const seenSet = seen || new WeakSet();
  if (seenSet.has(value)) return '[circular]';
  seenSet.add(value);
  let out;
  if (Array.isArray(value)) {
    out = value.slice(0, 100).map((v) => redact(v, d + 1, seenSet));
  } else {
    out = {};
    for (const [k, v] of Object.entries(value).slice(0, 100)) {
      out[k] = SENSITIVE_KEY.test(k) ? '[redacted]' : redact(v, d + 1, seenSet);
    }
  }
  seenSet.delete(value);
  return out;
}

// ---- diagnostics ---------------------------------------------------------
function safeJson(file) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch (_) { return null; }
}
function countFiles(dir, ext) {
  try {
    return fs.readdirSync(dir).filter((f) => !ext || f.toLowerCase().endsWith(ext)).length;
  } catch (_) { return 0; }
}

// Redacted snapshot safe to attach to a bug report: versions, platform,
// settings, session meta, OPENSKY_* env (secret-looking values redacted),
// file counts, and whatever redacted `extra` the caller adds. The root path
// itself is reduced to its basename.
function diagnostics(root, extra) {
  const r = String(root || '.');
  const pkg = safeJson(path.join(r, 'package.json')) || {};
  const settings = safeJson(path.join(r, 'settings.json'));
  const store = new SessionStore(r);
  const loaded = store.load();
  const env = {};
  for (const [k, v] of Object.entries(process.env)) {
    if (k.startsWith('OPENSKY_') || k === 'NODE_ENV') env[k] = v;
  }
  return {
    generatedAt: new Date().toISOString(),
    app: { name: String(pkg.name || 'opensky'), version: String(pkg.version || '') },
    runtime: { platform: process.platform, arch: process.arch, node: process.version },
    root: path.basename(path.resolve(r)),
    settings: settings ? redact(settings) : null,
    session: {
      present: loaded.state !== null || !!loaded.reason,
      crashed: loaded.crashed,
      savedAt: loaded.savedAt || '',
      stateKeys: loaded.state ? Object.keys(loaded.state).slice(0, 50) : [],
    },
    files: {
      memoryMarkdown: countFiles(path.join(r, 'memory'), '.md'),
      logs: countFiles(path.join(r, 'logs')),
    },
    env: redact(env),
    extra: extra === undefined ? null : redact(extra),
    redacted: true,
  };
}

// Write diagnostics-<timestamp>.json under <root>/logs; return {path, summary}.
function exportDiagnostics(root, extra) {
  const r = String(root || '.');
  const report = diagnostics(r, extra);
  const stamp = report.generatedAt.replace(/[:.]/g, '-');
  const file = path.join(r, 'logs', 'diagnostics-' + stamp + '.json');
  writeAtomic(file, JSON.stringify(report, null, 2) + '\n');
  return {
    path: file,
    summary: {
      generatedAt: report.generatedAt,
      appVersion: report.app.version,
      platform: report.runtime.platform,
      crashed: report.session.crashed,
      redacted: true,
      keys: Object.keys(report),
    },
  };
}

module.exports = { SessionStore, diagnostics, exportDiagnostics, redact };
