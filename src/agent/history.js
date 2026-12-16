'use strict';
// Session history store (v1.0): append-only JSONL in an injected data
// dir. Every entry is secret-redacted before it touches disk. Search is
// plain token matching over the real recorded entries — no sample data.
const fs = require('fs'); const path = require('path');
const { redact } = require('./session');

let seq = 0;
class HistoryStore {
  // dirOrFile: a data dir (history.jsonl inside it) or a .jsonl path.
  constructor(dirOrFile, opts) {
    opts = opts || {};
    const p = String(dirOrFile || '.');
    this.file = p.endsWith('.jsonl') ? p : path.join(p, 'history.jsonl');
    this.now = opts.now || (() => new Date());
    this.maxEntries = Math.max(10, Number(opts.maxEntries) || 5000);
  }
  record(entry) {
    const src = (entry && typeof entry === 'object') ? entry : { text: String(entry || '') };
    const clean = redact(src);
    const at = src.at ? new Date(src.at) : this.now();
    const row = {
      id: 'h' + at.getTime().toString(36) + '-' + (++seq).toString(36),
      at: (isNaN(at) ? this.now() : at).toISOString(),
      sessionId: clean.sessionId || null,
      prompt: clean.prompt || clean.text || null,
      action: clean.action || null,
      label: clean.label || null,
      ok: typeof clean.ok === 'boolean' ? clean.ok : null,
      brain: clean.brain || null,
      message: clean.message || null,
      ...Object.fromEntries(Object.entries(clean).filter(([k]) =>
        !['id', 'at', 'sessionId', 'prompt', 'text', 'action', 'label',
          'ok', 'brain', 'message'].includes(k))),
    };
    fs.mkdirSync(path.dirname(this.file), { recursive: true });
    fs.appendFileSync(this.file, JSON.stringify(row) + '\n');
    this._trim();
    return row;
  }
  _readAll() {
    let raw;
    try { raw = fs.readFileSync(this.file, 'utf8'); }
    catch (_) { return { entries: [], corrupt: 0 }; }
    const entries = []; let corrupt = 0;
    for (const line of raw.split('\n')) {
      if (!line.trim()) continue;
      try { entries.push(JSON.parse(line)); } catch (_) { corrupt++; }
    }
    return { entries, corrupt };
  }
  _trim() {
    const { entries } = this._readAll();
    if (entries.length <= this.maxEntries) return;
    const kept = entries.slice(-this.maxEntries);
    const tmp = this.file + '.tmp-' + process.pid;
    fs.writeFileSync(tmp, kept.map(e => JSON.stringify(e)).join('\n') + '\n');
    fs.renameSync(tmp, this.file);
  }
  // Newest first.
  list(opts) {
    opts = opts || {};
    const limit = Math.max(1, Math.min(500, Number(opts.limit) || 50));
    let { entries } = this._readAll();
    if (opts.sessionId) entries = entries.filter(e => e.sessionId === opts.sessionId);
    if (typeof opts.ok === 'boolean') entries = entries.filter(e => e.ok === opts.ok);
    if (opts.action) entries = entries.filter(e => e.action === opts.action);
    return entries.slice(-limit).reverse();
  }
  search(query, opts) {
    opts = opts || {};
    const terms = String(query || '').toLowerCase().split(/\s+/).filter(Boolean);
    if (!terms.length) return [];
    const limit = Math.max(1, Math.min(500, Number(opts.limit) || 50));
    const { entries } = this._readAll();
    return entries
      .filter(e => {
        const hay = JSON.stringify(e).toLowerCase();
        return terms.every(t => hay.includes(t));
      })
      .slice(-limit).reverse();
  }
  clear() {
    const { entries } = this._readAll();
    try { fs.unlinkSync(this.file); } catch (_) { /* already gone */ }
    return { ok: true, removed: entries.length };
  }
  stats() {
    const { entries, corrupt } = this._readAll();
    return { total: entries.length, corrupt, file: this.file,
      sessions: new Set(entries.map(e => e.sessionId).filter(Boolean)).size };
  }
}

function createHistoryStore(dirOrFile, opts) { return new HistoryStore(dirOrFile, opts); }
module.exports = { HistoryStore, createHistoryStore };
