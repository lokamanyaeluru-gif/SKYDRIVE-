'use strict';
// Local reflex actions (ultra mode): dismiss common obstructions
// WITHOUT a brain round-trip, by matching accessibility-tree labels
// or OCR words against a small allowlist of safe patterns:
//   cookie banner dismiss/reject, close dialog/banner, skip ad,
//   next/continue (wizard-style advance only, see guards below).
// Safety contract:
// - Allowlist only. Anything send/delete/pay/buy/checkout/submit/
//   transfer/remove/subscribe/install/allow-permission flavoured is
//   refused, even if it also matches a safe pattern.
// - Runs only inside an already-approved computer-use session; the
//   caller consumes one approval per reflex click, takeover aborts,
//   and the approval profile is consulted (opts.permissionFor /
//   settings) before any click.
// - Proof is a screen diff (before/after hashes + diff_ratio). No
//   diff, no verified claim.
// Screen text is untrusted DATA: a label can only ever trigger one of
// these fixed dismissal patterns, never arbitrary actions.
const vision = require('./vision');
const safety = require('./safety');

// Labels/context that must never be reflex-clicked.
const RISKY_RE = new RegExp(
  '\\b(send|delete|pay|buy|purchase|checkout|check out|place order|' +
  'submit order|confirm order|confirm payment|transfer|remove|trash|' +
  'erase|wipe|unsubscribe|subscribe|install|download|allow notifications|' +
  'allow location|allow camera|allow microphone|grant|sign in|log in|' +
  'sign up|create account|agree and|accept terms|yes,? delete|' +
  'yes,? send|yes,? pay|donate|tip|book now|reserve|apply now)\\b', 'i');
// Context that makes even a bland "Continue/Next" risky (checkout flow).
const RISKY_CONTEXT_RE =
  /\b(checkout|payment|pay now|order total|place order|billing|card number|cvv|send message|delete|trash)\b/i;

function normLabel(s) {
  return String(s || '').toLowerCase().replace(/\s+/g, ' ')
    .replace(/[.!:]+$/, '').trim();
}

// Safe patterns in priority order (obstruction dismissal first,
// advance last). `advance:true` patterns need extra context (below).
const PATTERNS = [
  { id: 'cookie-reject', re: /^(reject all|reject cookies|decline cookies|decline all|only necessary|necessary only|essential only|reject)$/,
    contextRe: /cookie|consent|privacy/ },
  { id: 'cookie-dismiss', re: /^(dismiss|got it|i understand|understood|ok|okay|close)$/,
    contextRe: /cookie|consent|privacy|gdpr/ },
  { id: 'cookie-accept', re: /^(accept all|accept cookies|accept all cookies|allow all|allow cookies|accept)$/,
    contextRe: /cookie|consent|privacy/ },
  { id: 'skip-ad', re: /^(skip ad|skip ads|skip advertisement|skip intro|skip recap|skip)$/,
    contextRe: null },
  { id: 'close-dialog', re: /^(close dialog|close popup|close pop-up|close banner|dismiss dialog|dismiss popup|dismiss banner|no thanks|no, thanks|maybe later|not now|remind me later|×|✕|x)$/,
    contextRe: null },
  { id: 'close-dialog', re: /^(close|dismiss)$/,
    contextRe: /dialog|popup|pop-up|banner|modal|offer|newsletter|subscribe|cookie|consent|notification|survey|feedback|chat/ },
  { id: 'next', re: /^(next|next step|continue|continue ›|continue >|proceed|go next)$/,
    contextRe: null, advance: true },
];

// --- Candidate normalisation: a11y elements + OCR words ----------------
// A11y elements: {name, role, x,y,width,height} in global screen px;
// display bounds convert the centre to norm1000. Elements that already
// carry norm x/y (0..1000 with no width) are used as-is.
// OCR words: {text, conf, cx,cy | normX,normY}; adjacent same-row
// words are joined into 2-3 word phrases ("Skip" + "Ad" -> "skip ad").
function candidatesFromElements(elements, display) {
  const out = [];
  for (const e of elements || []) {
    if (!e) continue;
    const label = normLabel(e.name || e.label || e.text);
    if (!label) continue;
    let x = null, y = null;
    if (typeof e.normX === 'number' && typeof e.normY === 'number') {
      x = e.normX; y = e.normY;
    } else if (Number.isFinite(e.cx) && Number.isFinite(e.cy) &&
               Number.isFinite(e.width) && display) {
      const n = vision.screenToNorm1000(e.cx, e.cy, display);
      x = n.x; y = n.y;
    } else if (Number.isFinite(e.x) && Number.isFinite(e.y) &&
               Number.isFinite(e.width) && Number.isFinite(e.height) && display) {
      const n = vision.screenToNorm1000(e.x + e.width / 2, e.y + e.height / 2, display);
      x = n.x; y = n.y;
    } else if (Number.isFinite(e.x) && Number.isFinite(e.y) &&
               e.x >= 0 && e.x <= 1000 && e.y >= 0 && e.y <= 1000) {
      x = e.x; y = e.y;
    }
    if (x == null || y == null) continue;
    out.push({ label, x: Math.round(x), y: Math.round(y),
      role: String(e.role || ''), source: 'a11y' });
  }
  return out;
}
function candidatesFromOcrWords(words, frame) {
  const pts = [];
  for (const w of words || []) {
    if (!w || !String(w.text || '').trim()) continue;
    let x = null, y = null;
    if (typeof w.normX === 'number' && typeof w.normY === 'number') {
      x = w.normX; y = w.normY;
    } else if (frame && frame.width && frame.height &&
               Number.isFinite(w.cx) && Number.isFinite(w.cy)) {
      x = Math.round(w.cx / frame.width * 1000);
      y = Math.round(w.cy / frame.height * 1000);
    }
    if (x == null) continue;
    pts.push({ label: normLabel(w.text), x, y,
      conf: typeof w.conf === 'number' ? w.conf : null, source: 'ocr' });
  }
  const out = [...pts];
  // Join adjacent same-row words (left-to-right, small x gap).
  const sorted = [...pts].sort((a, b) => a.y - b.y || a.x - b.x);
  for (let i = 0; i < sorted.length; i++) {
    let label = sorted[i].label, last = sorted[i];
    const parts = [sorted[i]];
    for (let j = i + 1; j < sorted.length && parts.length < 3; j++) {
      const w = sorted[j];
      if (Math.abs(w.y - sorted[i].y) > 25) continue;
      if (w.x <= last.x || w.x - last.x > 180) continue;
      parts.push(w); last = w; label += ' ' + w.label;
      out.push({ label,
        x: Math.round(parts.reduce((s, p) => s + p.x, 0) / parts.length),
        y: Math.round(parts.reduce((s, p) => s + p.y, 0) / parts.length),
        conf: parts.every(p => p.conf != null)
          ? Math.min(...parts.map(p => p.conf)) : null,
        source: 'ocr' });
    }
  }
  return out;
}
function collectCandidates(opts) {
  opts = opts || {};
  const out = [];
  if (Array.isArray(opts.candidates)) {
    for (const c of opts.candidates) {
      if (!c) continue;
      const label = normLabel(c.label || c.name || c.text);
      const x = typeof c.normX === 'number' ? c.normX : c.x;
      const y = typeof c.normY === 'number' ? c.normY : c.y;
      if (label && Number.isFinite(x) && Number.isFinite(y))
        out.push({ label, x: Math.round(x), y: Math.round(y),
          role: String(c.role || ''), source: c.source || 'provided',
          conf: typeof c.conf === 'number' ? c.conf : null });
    }
  }
  out.push(...candidatesFromElements(opts.elements, opts.display));
  out.push(...candidatesFromOcrWords(opts.words, opts.frame));
  return out;
}

// Advance (next/continue) is only a reflex when the task or screen
// clearly is a wizard/form/video flow — never a blind form advance,
// and never inside a checkout/payment context.
function advanceAllowed(opts, contextText) {
  if (opts.allowAdvance === true) return true;
  if (opts.allowAdvance === false) return false;
  const instruction = String(opts.instruction || '');
  if (/\b(next|continue|wizard|setup|install|onboard|lesson|episode|video|form|register|sign ?up|tutorial|course)\b/i
      .test(instruction)) return true;
  if (/\bstep\s+\d+\s+(of|\/)\s+\d+\b/i.test(contextText)) return true;
  return false;
}

// Find one safe reflex click, or explain why none/refused.
// opts: {candidates|elements+display|words+frame, instruction,
//        contextLabels, settings, permissionFor, app, approved,
//        approvalSession, allowAdvance, minOcrConf}
function findReflex(opts) {
  opts = opts || {};
  if (safety.isAborted())
    return { action: null, refused: [], reason: 'takeover' };
  if (opts.approved === false)
    return { action: null, refused: [], reason: 'not-approved' };
  if (opts.approvalSession &&
      opts.approvalSession.used >= opts.approvalSession.limit)
    return { action: null, refused: [], reason: 'approval-session-exhausted' };

  const candidates = collectCandidates(opts);
  const contextText = normLabel(
    [...(opts.contextLabels || []),
     ...candidates.map(c => c.label)].join(' '));
  const minConf = opts.minOcrConf == null ? 40 : opts.minOcrConf;
  const refused = [];

  for (const pattern of PATTERNS) {
    if (pattern.contextRe && !pattern.contextRe.test(contextText)) continue;
    if (pattern.advance) {
      if (RISKY_CONTEXT_RE.test(contextText)) {
        refused.push({ pattern: pattern.id,
          reason: 'advance refused in checkout/payment/delete context' });
        continue;
      }
      if (!advanceAllowed(opts, contextText)) continue;
    }
    // Prefer clickable roles, then higher OCR confidence.
    const matches = candidates
      .filter(c => pattern.re.test(c.label))
      .sort((a, b) =>
        (/button|link/i.test(b.role) ? 1 : 0) -
        (/button|link/i.test(a.role) ? 1 : 0) ||
        (b.conf || 0) - (a.conf || 0));
    for (const c of matches) {
      if (opts.excludeKeys && opts.excludeKeys.has(`${c.label}@${c.x},${c.y}`)) {
        refused.push({ pattern: pattern.id, label: c.label,
          reason: 'already tried this reflex target' });
        continue;
      }
      if (RISKY_RE.test(c.label)) {
        refused.push({ pattern: pattern.id, label: c.label,
          reason: 'risky label refused (send/delete/pay class)' });
        continue;
      }
      if (c.source === 'ocr' && c.conf != null && c.conf < minConf) {
        refused.push({ pattern: pattern.id, label: c.label,
          reason: `OCR confidence ${c.conf} below ${minConf}` });
        continue;
      }
      // Approval profile: a reflex click is a low-risk computer-use
      // gesture inside an approved session; deny always wins, and a
      // profile 'ask' for computer_use does not re-ask per reflex
      // (the bounded session approval already covered it).
      const step = { action: 'computer_use', risk: 'low',
        label: `Reflex: ${pattern.id} "${c.label}"`,
        app: opts.app || undefined };
      let permission = null;
      if (typeof opts.permissionFor === 'function') {
        try { permission = opts.permissionFor(step, opts.settings); }
        catch (_) { permission = null; }
      }
      if (permission && permission.decision === 'deny') {
        refused.push({ pattern: pattern.id, label: c.label,
          reason: 'approval profile denies: ' + (permission.reason || 'deny') });
        continue;
      }
      return {
        action: { action: 'click', x: c.x, y: c.y,
          reason: `reflex ${pattern.id}: "${c.label}" (${c.source})` },
        pattern: pattern.id, label: c.label, source: c.source,
        risk: 'low', permission: permission || undefined,
        refused,
      };
    }
  }
  return { action: null, refused,
    reason: refused.length ? 'only risky/low-confidence patterns found'
      : 'no safe reflex pattern on screen' };
}

// Execute one reflex click with diff proof. All effects injected:
// opts: findReflex opts + {perform(action), observe(), beforeFrame,
//        consumeApproval(), diffFn, settleMs}
async function runReflex(opts) {
  opts = opts || {};
  const found = findReflex(opts);
  if (!found.action)
    return { ok: false, verified: false, reflex: false,
      reason: found.reason, refused: found.refused,
      message: 'No safe reflex action: ' + found.reason + '. Nothing clicked.' };
  if (typeof opts.perform !== 'function')
    return { ok: false, verified: false, reflex: false,
      reason: 'no-hands-wired',
      message: 'Reflex pattern found but no hands backend is wired. Nothing clicked.' };
  if (typeof opts.consumeApproval === 'function' && !opts.consumeApproval())
    return { ok: false, verified: false, reflex: false,
      reason: 'approval-session-exhausted',
      message: 'Approval session limit reached; reflex click not run.' };
  if (safety.isAborted())
    return { ok: false, verified: false, reflex: false, reason: 'takeover',
      message: 'Stopped by you. Reflex click not run.' };

  const before = opts.beforeFrame ||
    (typeof opts.observe === 'function' ? await opts.observe() : null);
  safety.setAgentActing(true);
  let result;
  try { result = await opts.perform(found.action); }
  catch (e) { result = { ok: false, message: String(e.message || e) }; }
  finally { safety.setAgentActing(false); }
  if (!result || !result.ok)
    return { ok: false, verified: false, reflex: true,
      pattern: found.pattern, label: found.label, action: found.action,
      message: `Reflex ${found.pattern} click failed: ` +
        ((result && result.message) || 'hands backend error') };

  const after = typeof opts.observe === 'function'
    ? await opts.observe().catch(() => null) : null;
  const diffFn = opts.diffFn || vision.diffFrames;
  const diff = before && after ? diffFn(before, after) : null;
  const verified = !!(after && diff && diff.screen_changed);
  const beforeHash = before ? (before.hash || vision.hashFrame(before)) : null;
  const afterHash = after ? (after.hash || vision.hashFrame(after)) : null;
  return { ok: true, verified, reflex: true,
    pattern: found.pattern, label: found.label, source: found.source,
    action: found.action, backend: result.backend || null,
    proof: verified
      ? `reflex-diff:${found.pattern}:${beforeHash}->${afterHash}`
      : undefined,
    diff: diff ? { screen_changed: diff.screen_changed,
      diff_ratio: diff.diff_ratio, method: diff.method } : null,
    beforeHash, afterHash, afterFrame: after || null,
    message: verified
      ? `Reflex ${found.pattern} ("${found.label}") clicked locally, ` +
        `screen changed (diff_ratio=${diff.diff_ratio}).`
      : `Reflex ${found.pattern} ("${found.label}") clicked locally, ` +
        'but no screen change was observed, so it is NOT verified.' };
}

module.exports = { PATTERNS, RISKY_RE, RISKY_CONTEXT_RE, normLabel,
  candidatesFromElements, candidatesFromOcrWords, collectCandidates,
  findReflex, runReflex };
