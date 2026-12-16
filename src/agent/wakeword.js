'use strict';
// Wake word: transcript keyword spotting + an audio-level VAD gate, plus an
// optional openWakeWord sidecar interface.
//
// Honest limits: this module does NOT bundle a wake-word model. Audio level
// alone can only say "someone is speaking" (VAD), never which words. Real
// always-listening detection needs either a transcript stream fed to
// feedTranscript(), or an external openWakeWord sidecar command configured
// via OPENSKY_WAKEWORD_CMD (see sidecarStatus). Disabled by default.
const fs = require('fs'); const path = require('path');

function normalizeText(text) {
  return String(text == null ? '' : text).toLowerCase()
    .replace(/['’]/g, '')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim().replace(/\s+/g, ' ');
}
function tokensOf(text) {
  const n = normalizeText(text);
  return n ? n.split(' ') : [];
}
// Small edit distance, capped: only used to forgive one typo / ASR slip in
// longer words ('openski' ~ 'opensky'), never to match short words loosely.
function editDistance(a, b) {
  if (Math.abs(a.length - b.length) > 2) return 99;
  const dp = Array.from({ length: a.length + 1 }, (_, i) => [i]);
  for (let j = 1; j <= b.length; j++) dp[0][j] = j;
  for (let i = 1; i <= a.length; i++) {
    for (let j = 1; j <= b.length; j++) {
      dp[i][j] = Math.min(dp[i - 1][j] + 1, dp[i][j - 1] + 1,
        dp[i - 1][j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    }
  }
  return dp[a.length][b.length];
}
function tokenMatch(want, got) {
  if (want === got) return true;
  if (want.length >= 5 && got.length >= 4 && editDistance(want, got) <= 1) return true;
  return false;
}

// Score a transcript against the phrase by token overlap: slide a window the
// size of the phrase over the transcript, best fraction of phrase tokens
// matched wins. Also tries windows one token wider, so "hey open sky" still
// matches "hey opensky" (joined comparison). Returns {score, start, end}
// where [start,end) is the matched window in transcript tokens.
function scoreTranscript(phrase, text) {
  const want = tokensOf(phrase);
  const got = tokensOf(text);
  if (!want.length || !got.length) return { score: 0, start: -1, end: -1, tokens: got };
  let best = { score: 0, start: -1, end: -1, tokens: got };
  for (const width of [want.length, want.length + 1]) {
    for (let i = 0; i + 1 <= got.length; i++) {
      const window = got.slice(i, i + width);
      if (!window.length) continue;
      let matched = 0;
      if (width === want.length) {
        for (let k = 0; k < want.length && k < window.length; k++) {
          if (tokenMatch(want[k], window[k])) matched++;
        }
      } else if (tokenMatch(want.join(''), window.join(''))) {
        matched = want.length; // "heyopensky" / "hey open sky" style joins
      }
      const score = matched / want.length;
      if (score > best.score) best = { score, start: i, end: i + window.length, tokens: got };
      if (best.score === 1 && width === want.length) return best;
    }
  }
  return best;
}

class WakeWordDetector {
  constructor(opts) {
    const o = opts || {};
    this.phrase = normalizeText(o.phrase || 'hey opensky') || 'hey opensky';
    const t = Number(o.threshold);
    this.threshold = Number.isFinite(t) ? Math.max(0, Math.min(1, t)) : 0.6;
    this.enabled = !!o.enabled; // off unless explicitly turned on
    this.sidecarCmd = String(o.sidecarCmd || '').trim();
    this.execFn = typeof o.execFn === 'function' ? o.execFn : null;
    this.now = typeof o.now === 'function' ? o.now : () => Date.now();
    this.onDetect = typeof o.onDetect === 'function' ? o.onDetect : null;
    this.cooldownMs = Math.max(0, Number(o.cooldownMs) || 0);
    const vad = Number(o.vadThreshold);
    this.vadThreshold = Number.isFinite(vad) && vad > 0 ? vad : 0.02;
    this.noiseFloor = 0;
    this.lastDetectedAt = -Infinity; // first detection is never cooled down
    this.child = null;
    this._lineBuffer = '';
  }

  setEnabled(v) { this.enabled = !!v; return this.enabled; }

  // Feed one ASR transcript. Returns {detected, command, score, phrase};
  // command is whatever followed the wake phrase ('' if nothing did).
  feedTranscript(text) {
    const base = { detected: false, command: '', score: 0, phrase: this.phrase };
    if (!this.enabled) return { ...base, reason: 'disabled' };
    const scored = scoreTranscript(this.phrase, text);
    base.score = Math.round(scored.score * 1000) / 1000;
    if (scored.score < this.threshold || scored.start < 0) {
      return { ...base, reason: 'below-threshold' };
    }
    const at = this.now();
    if (this.cooldownMs && at - this.lastDetectedAt < this.cooldownMs) {
      return { ...base, reason: 'cooldown' };
    }
    this.lastDetectedAt = at;
    const command = scored.tokens.slice(scored.end).join(' ');
    const result = { detected: true, command, score: base.score, phrase: this.phrase };
    if (this.onDetect) { try { this.onDetect(result); } catch (_) { /* listener errors stay theirs */ } }
    return result;
  }

  // VAD gate over an RMS level (0..1 float, or int16 scale if > 1), with an
  // adaptive noise floor. With a transcript, detection is transcript-based
  // but only while voice is actually present; without one, this can only
  // report voice activity — it never claims a keyword was heard.
  feedAudioLevel(rms, transcript) {
    let level = Number(rms && typeof rms === 'object' ? rms.rms : rms);
    if (transcript === undefined && rms && typeof rms === 'object') transcript = rms.transcript;
    if (!Number.isFinite(level) || level < 0) level = 0;
    if (level > 1) level = Math.min(1, level / 32768);
    const gate = Math.max(this.vadThreshold, this.noiseFloor * 3);
    const voice = level >= gate;
    if (!voice) {
      // Track the room's quiet level so a noisy room raises the gate.
      this.noiseFloor = this.noiseFloor === 0 ? level
        : this.noiseFloor * 0.9 + level * 0.1;
      return { detected: false, command: '', score: 0, voice: false,
        rms: level, gate, reason: 'below-vad' };
    }
    if (transcript === undefined || transcript === null || transcript === '') {
      return { detected: false, command: '', score: 0, voice: true,
        rms: level, gate, reason: 'voice-no-transcript' };
    }
    const result = this.feedTranscript(transcript);
    return { ...result, voice: true, rms: level, gate };
  }

  // Optional openWakeWord sidecar: a long-running command that prints one
  // line per detection (JSON or text, see parseSidecarLine). execFn is
  // injectable for tests: execFn(cmd, {onLine, onExit}) may return a
  // child-like {kill()} and/or emit lines via onLine / stdout 'data'.
  startSidecar() {
    if (!this.enabled) return { ok: false, reason: 'disabled' };
    if (!this.sidecarCmd) {
      return { ok: false, reason: 'not-configured',
        message: 'No wake-word sidecar configured. Set OPENSKY_WAKEWORD_CMD to an openWakeWord command; opensky does not bundle one.' };
    }
    if (this.child) return { ok: true, reason: 'already-running' };
    const onLine = (line) => {
      const parsed = parseSidecarLine(line);
      if (parsed.detected && this.onDetect) {
        try { this.onDetect({ detected: true, command: parsed.command || '',
          score: parsed.score, phrase: parsed.phrase || this.phrase, source: 'sidecar' }); }
        catch (_) { /* ignore listener errors */ }
      }
      return parsed;
    };
    const onData = (chunk) => {
      this._lineBuffer += String(chunk);
      let idx;
      while ((idx = this._lineBuffer.indexOf('\n')) >= 0) {
        const line = this._lineBuffer.slice(0, idx).trim();
        this._lineBuffer = this._lineBuffer.slice(idx + 1);
        if (line) onLine(line);
      }
    };
    try {
      if (this.execFn) {
        this.child = this.execFn(this.sidecarCmd, { onLine, onData }) || { kill() {} };
      } else {
        const { spawn } = require('child_process');
        const parts = splitCommand(this.sidecarCmd);
        this.child = spawn(parts[0], parts.slice(1), { shell: false, windowsHide: true });
        if (this.child.stdout) this.child.stdout.on('data', onData);
        this.child.on('error', () => { this.child = null; });
        this.child.on('exit', () => { this.child = null; });
      }
    } catch (err) {
      this.child = null;
      return { ok: false, reason: 'sidecar-start-failed', message: String(err && err.message || err) };
    }
    if (this.child && this.child.stdout && typeof this.child.stdout.on === 'function' && this.execFn) {
      this.child.stdout.on('data', onData);
    }
    return { ok: true, reason: 'started', cmd: this.sidecarCmd };
  }

  stopSidecar() {
    if (this.child && typeof this.child.kill === 'function') {
      try { this.child.kill(); } catch (_) { /* already gone */ }
    }
    this.child = null;
    return { ok: true, reason: 'stopped' };
  }
}

function splitCommand(cmd) {
  const parts = []; let cur = ''; let quote = null;
  for (const ch of String(cmd)) {
    if (quote) { if (ch === quote) quote = null; else cur += ch; }
    else if (ch === '"' || ch === "'") quote = ch;
    else if (/\s/.test(ch)) { if (cur) { parts.push(cur); cur = ''; } }
    else cur += ch;
  }
  if (cur) parts.push(cur);
  return parts;
}

function defaultWhich(name, env) {
  if (!name) return null;
  if (name.includes('/') || name.includes('\\')) {
    return fs.existsSync(name) ? name : null;
  }
  const dirs = String((env && env.PATH) || process.env.PATH || '').split(path.delimiter).filter(Boolean);
  const exts = process.platform === 'win32'
    ? String((env && env.PATHEXT) || '.EXE;.CMD;.BAT').split(';') : [''];
  for (const dir of dirs) {
    for (const ext of exts) {
      const candidate = path.join(dir, name + ext.toLowerCase());
      if (fs.existsSync(candidate)) return candidate;
      const upper = path.join(dir, name + ext.toUpperCase());
      if (upper !== candidate && fs.existsSync(upper)) return upper;
    }
  }
  return null;
}

// Is an openWakeWord sidecar configured and plausibly present? Never claims
// more than it checked: a configured command whose binary exists is
// 'configured-unverified' until it actually runs and prints a detection.
function sidecarStatus(env, whichFn) {
  const e = env || process.env;
  const cmd = String(e.OPENSKY_WAKEWORD_CMD || '').trim();
  const base = { provider: 'openWakeWord', cmd, verified: false };
  if (!cmd) {
    return { ...base, available: false, installed: false, enabled: false,
      reason: 'not-configured',
      message: 'openWakeWord sidecar is not installed or configured. Set OPENSKY_WAKEWORD_CMD to its command to enable always-listening wake word; transcript spotting works without it.' };
  }
  const bin = splitCommand(cmd)[0] || '';
  const found = typeof whichFn === 'function' ? whichFn(bin) : defaultWhich(bin, e);
  if (!found) {
    return { ...base, available: false, installed: false, enabled: false,
      reason: 'command-not-found',
      message: 'OPENSKY_WAKEWORD_CMD is set but "' + bin + '" was not found on PATH.' };
  }
  return { ...base, available: true, installed: true, enabled: true,
    reason: 'configured-unverified', binary: String(found),
    message: 'Sidecar command found; it is verified only once it runs and reports a detection.' };
}

// One sidecar stdout line -> {detected, phrase, score, command, raw}.
// Accepts JSON ({event:'wake'|'detected', phrase|keyword, score|confidence,
// command}) and text ('WAKE hey opensky 0.92', 'detected: hey opensky').
function parseSidecarLine(line) {
  const raw = String(line == null ? '' : line).trim();
  const miss = { detected: false, phrase: '', score: 0, command: '', raw };
  if (!raw) return miss;
  if (raw.startsWith('{')) {
    try {
      const obj = JSON.parse(raw);
      const event = String(obj.event || obj.type || '').toLowerCase();
      const detected = obj.detected === true || obj.wake === true ||
        event === 'wake' || event === 'wakeword' || event === 'detected' ||
        event === 'detection';
      const score = Number(obj.score !== undefined ? obj.score : obj.confidence);
      return {
        detected,
        phrase: normalizeText(obj.phrase || obj.keyword || obj.model || ''),
        score: Number.isFinite(score) ? Math.max(0, Math.min(1, score)) : (detected ? 1 : 0),
        command: String(obj.command || obj.transcript || '').trim(),
        raw,
      };
    } catch (_) { return miss; }
  }
  const m = raw.match(/^(?:wake(?:word)?|detected|detection)\b[:\s-]*(.*)$/i);
  if (!m) return miss;
  let rest = m[1].trim();
  let score = 1;
  const scoreMatch = rest.match(/(?:score|confidence)?[:=]?\s*(0?\.\d+|1(?:\.0+)?)\s*$/i);
  if (scoreMatch) { score = Math.min(1, Number(scoreMatch[1])); rest = rest.slice(0, scoreMatch.index).trim(); }
  return { detected: true, phrase: normalizeText(rest), score, command: '', raw };
}

module.exports = {
  WakeWordDetector, sidecarStatus, parseSidecarLine,
  normalizeText, scoreTranscript, splitCommand,
};
