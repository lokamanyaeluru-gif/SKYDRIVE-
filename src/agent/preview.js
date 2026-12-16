'use strict';
// Action preview for risky clicks (v1.0). Before hands click something,
// classify the target label (a11y label first, OCR text as fallback):
// send / delete / pay / close / overwrite / other destructive wording
// requires an explicit human confirm. Unknown/blank labels in a dialog
// also confirm — never guess-click a destructive-looking unknown.
// This is a classifier only; SafetyGate still owns approvals.

const CATEGORIES = [
  { category: 'pay', confidence: 0.95,
    re: /\b(pay|buy now|purchase|checkout|place order|confirm (order|payment|purchase)|complete purchase|transfer|send money|subscribe( now)?|upgrade now)\b/i,
    reason: 'label looks like a payment/purchase action' },
  { category: 'delete', confidence: 0.95,
    re: /\b(delete|remove|trash|erase|wipe|destroy|discard|clear all|empty trash|uninstall|format)\b/i,
    reason: 'label looks like a delete/remove action' },
  { category: 'send', confidence: 0.9,
    re: /\b(send|post|publish|reply|share now|submit|upload)\b/i,
    reason: 'label looks like a send/publish action' },
  { category: 'overwrite', confidence: 0.9,
    re: /\b(overwrite|replace( file| existing)?|save over|replace all)\b/i,
    reason: 'label looks like it overwrites existing data' },
  { category: 'close', confidence: 0.85,
    re: /\b(close (window|tab|app|document|without saving)|quit|exit app|force quit|shut down|restart now|sign out|log ?out)\b/i,
    reason: 'label looks like it closes/quits something' },
  { category: 'destructive', confidence: 0.85,
    re: /\b(permanently|irreversible|cannot be undone|can't be undone|all data will|factory reset|reset (all|everything)|revoke|deactivate account|close account)\b/i,
    reason: 'label warns of an irreversible/destructive effect' },
];
// Generic confirm words are only risky with destructive context nearby.
const GENERIC_CONFIRM = /^(ok|okay|yes|confirm|allow|approve|continue|proceed|apply|done)$/i;
const DESTRUCTIVE_CONTEXT =
  /\b(delete|remove|erase|permanent|undo|overwrite|replace|pay|purchase|send|close|discard|lose|lost|warning)\b/i;
// Explicitly safe labels win over everything ("Cancel delete" is safe).
const SAFE = /^(cancel|no|back|close dialog|dismiss|not now|keep|keep editing|search|open|next|previous|help|view|preview|download)$/i;
const NEGATED = /^(cancel|don'?t|do not|no,?|never)\b/i;

function labelOf(input) {
  if (!input) return '';
  if (typeof input === 'string') return input.trim();
  return String(input.a11yLabel || input.label || input.text ||
    input.ocrText || input.title || '').trim();
}

function classifyClick(input, opts) {
  opts = opts || {};
  const label = labelOf(input);
  const context = String((input && (input.context || input.dialogText ||
    input.nearbyText)) || opts.context || '');
  const inDialog = !!(opts.inDialog || (input && input.inDialog) ||
    (input && /dialog|alert|modal/i.test(String(input.role || ''))));
  const done = (risky, category, confidence, reason) => ({
    risky, category, confidence, reason,
    label: label || null,
    requiresConfirm: risky,
    confirmPrompt: risky
      ? `This looks like "${label || 'an unlabelled control'}" (${category}). ` +
        'Confirm before opensky clicks it?'
      : null,
  });

  if (label && (SAFE.test(label) || NEGATED.test(label)))
    return done(false, null, 0.9, 'label is an explicit safe/cancel action');

  for (const c of CATEGORIES) {
    const m = label.match(c.re);
    if (m) return done(true, c.category, c.confidence,
      `${c.reason} (matched "${m[0]}")`);
  }
  // Plain "Close" on a window/app control is a close; in a dialog it is
  // usually just dismissing — still confirm when context says data loss.
  if (/^close$/i.test(label))
    return inDialog && !DESTRUCTIVE_CONTEXT.test(context)
      ? done(false, null, 0.7, '"Close" dismisses a dialog, no data-loss context')
      : done(true, 'close', 0.75, '"Close" may close a window/app');

  if (label && GENERIC_CONFIRM.test(label)) {
    if (DESTRUCTIVE_CONTEXT.test(context) || inDialog && DESTRUCTIVE_CONTEXT.test(label + ' ' + context))
      return done(true, 'unknown-destructive', 0.7,
        'generic confirm button inside a destructive-looking dialog');
    if (inDialog)
      return done(true, 'unknown-destructive', 0.55,
        'generic confirm button in a dialog; effect is unknown');
    return done(false, null, 0.6, 'generic confirm with no destructive context');
  }
  if (!label) {
    if (inDialog || DESTRUCTIVE_CONTEXT.test(context))
      return done(true, 'unknown-destructive', 0.6,
        'unlabelled control in a dialog/destructive context; effect unknown');
    return done(false, null, 0.4, 'unlabelled control, no destructive context');
  }
  if (DESTRUCTIVE_CONTEXT.test(context) && /\b(confirm|yes|ok|proceed)\b/i.test(label))
    return done(true, 'unknown-destructive', 0.65,
      'confirm-like label with destructive context nearby');
  return done(false, null, 0.8, 'no risky wording in label');
}

// Decide what the caller may do. Risky + not approved => confirm (the UI
// shows confirmPrompt); never auto-allow, never hard-block a human yes.
function decidePreview(classification, opts) {
  opts = opts || {};
  const c = classification && classification.category !== undefined
    ? classification : classifyClick(classification, opts);
  if (!c.risky) return { decision: 'allow', classification: c, reason: c.reason };
  if (opts.approved === true)
    return { decision: 'allow', classification: c, reason: 'human approved the preview' };
  return { decision: 'confirm', classification: c,
    reason: c.reason, confirmPrompt: c.confirmPrompt };
}

// Classify a planned step (action + label) for the preview card.
function previewStep(step, opts) {
  step = step || {};
  const action = String(step.action || '').toLowerCase();
  if (['send', 'delete', 'pay'].includes(action)) {
    const c = { risky: true, category: action, confidence: 1,
      reason: `planned action is "${action}"`, label: step.label || null,
      requiresConfirm: true,
      confirmPrompt: `This will ${action}. Confirm before opensky does it?` };
    return decidePreview(c, opts);
  }
  return decidePreview(classifyClick(
    { label: step.label, a11yLabel: step.a11yLabel, ocrText: step.ocrText,
      context: step.context, role: step.role }, opts), opts);
}

module.exports = { classifyClick, decidePreview, previewStep, CATEGORIES };
