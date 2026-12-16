'use strict';
// Plain-language error translation (v1.0). Raw provider/OS errors become
// {code,title,explanation,fix,retryable,retryLabel} a non-technical user
// can act on. The original message is kept, secret-redacted and capped,
// for diagnostics — never shown as the headline.
const { redact } = require('./session');

function statusOf(err) {
  const s = Number(err && (err.status || err.statusCode ||
    (err.response && err.response.status)));
  return Number.isFinite(s) && s > 0 ? s : null;
}
function textOf(err) {
  if (err == null) return '';
  if (typeof err === 'string') return err;
  return String(err.message || err.error || err.code || err);
}
function retryAfterMs(err) {
  const v = err && (err.retryAfterMs ||
    (err.headers && (err.headers['retry-after'] || err.headers['Retry-After'])));
  const n = Number(v);
  if (!Number.isFinite(n) || n <= 0) return null;
  return n < 1000 ? Math.round(n * 1000) : Math.round(n); // seconds or ms
}

const KINDS = [
  { code: 'quota', retryable: true, retryLabel: 'Retry in a bit',
    test: (t, s) => s === 429 || /\b429\b|rate.?limit|quota|too many requests|resource_exhausted/i.test(t),
    title: 'The AI service is rate-limited right now',
    explanation: 'The provider said "too many requests" (free-model quota or a burst limit). Nothing was done yet.',
    fix: 'Wait a minute and retry, or opensky will fail over to the next configured provider/model automatically.' },
  { code: 'auth', retryable: false, retryLabel: 'Fix the key, then retry',
    test: (t, s) => s === 401 || s === 403 ||
      /\b(401|403)\b|unauthorized|forbidden|invalid api key|api key not valid|permission denied by (the )?api/i.test(t),
    title: 'The AI service rejected the login/key',
    explanation: 'The API key is missing, wrong, expired, or not allowed to use that model.',
    fix: 'Check the key in .env (GEMINI_API_KEY / OPENROUTER_API_KEY / OPENAI_API_KEY), or run `opencode` and `/connect` again for free models.' },
  { code: 'missing-binary', retryable: false, retryLabel: 'Install it, then retry',
    test: (t, s, e) => (e && e.code === 'ENOENT') ||
      /ENOENT|not installed|not on PATH|command not found|no such file or directory.*(bin|exe|cmd)/i.test(t),
    title: 'A helper program is not installed',
    explanation: 'opensky tried to run an external tool (for example OpenCode, cua-driver, ydotool or tesseract) and it is not on this machine.',
    fix: 'Run "firstrun check" — it lists what is missing with a copyable install command for your OS.' },
  { code: 'permission', retryable: false, retryLabel: 'Grant permission, then retry',
    test: (t) => /xdg-desktop-portal|portal|screen (recording|capture) (permission|denied)|accessibility permission|microphone permission|EACCES|EPERM|operation not permitted|permission denied/i.test(t),
    title: 'The OS blocked screen/mic/input access',
    explanation: 'Wayland portals, macOS Screen Recording/Accessibility, or Windows mic privacy settings refused the request. opensky cannot bypass that.',
    fix: 'Approve the system prompt, or follow the per-OS permission guide in "firstrun check", then retry.' },
  { code: 'vision-misclick', retryable: true, retryLabel: 'Look again and retry',
    test: (t) => /misclick|wrong (element|button|target)|grounding (failed|miss)|verify failed|verification failed|screen did not change|no visible change|clicked but/i.test(t),
    title: 'The click did not land where intended',
    explanation: 'The vision brain picked a spot, but the screen did not change as expected, so the result is unverified — opensky will not claim it worked.',
    fix: 'Retry (it re-screenshots first), zoom the app window, or point at the target with teach mode.' },
  { code: 'timeout', retryable: true, retryLabel: 'Retry',
    test: (t, s, e) => (e && (e.code === 'ETIMEDOUT' || e.name === 'TimeoutError')) ||
      /timed? ?out|deadline exceeded/i.test(t),
    title: 'That took too long and was stopped',
    explanation: 'The provider or helper did not answer in time. The step was not completed.',
    fix: 'Retry once; if it keeps timing out, check your connection or switch provider/model.' },
  { code: 'network', retryable: true, retryLabel: 'Retry',
    test: (t, s, e) => (e && ['ENOTFOUND', 'ECONNREFUSED', 'ECONNRESET', 'EAI_AGAIN', 'ENETUNREACH'].includes(e.code)) ||
      /ENOTFOUND|ECONNREFUSED|ECONNRESET|fetch failed|network|dns|socket hang up|connection (refused|reset|failed)/i.test(t),
    title: 'No connection to the service',
    explanation: 'The machine could not reach the provider (offline, DNS, firewall, or the local server is not running).',
    fix: 'Check internet (or that Ollama/LM Studio is running for local models), then retry.' },
  { code: 'setup-required', retryable: false, retryLabel: 'Finish setup, then retry',
    test: (t, s, e) => (e && e.code === 'setup-required') ||
      /no (live )?brain (is )?configured|no vision brain configured|not configured|no provider/i.test(t),
    title: 'Setup is not finished yet',
    explanation: 'No live brain/backend is configured, and opensky is live-only — it will not fake a reply.',
    fix: 'Install OpenCode CLI (`opencode` then `/connect`), set a provider key, or enable a local model. "firstrun check" shows the gaps.' },
];

function translateError(err, opts) {
  opts = opts || {};
  const text = textOf(err);
  const status = statusOf(err);
  const kind = KINDS.find(k => k.test(text, status, err || {})) || null;
  const base = kind || {
    code: 'unknown', retryable: false, retryLabel: 'Retry',
    title: 'Something went wrong',
    explanation: 'opensky hit an error it does not recognise. The step was not completed and nothing is claimed done.',
    fix: 'Retry once. If it repeats, run "selftest" and "firstrun check" and share the redacted diagnostics export.',
  };
  return {
    code: base.code,
    title: base.title,
    explanation: base.explanation,
    fix: base.fix,
    retryable: !!base.retryable,
    retryLabel: base.retryable ? base.retryLabel : null,
    status,
    context: opts.context || null,
    original: text ? String(redact(text)).slice(0, 500) : '',
  };
}

// How/whether to retry: bounded exponential backoff, quota waits longer,
// auth/permission/missing-binary never auto-retry (a human must fix first).
function retryPolicy(err, attempt) {
  const t = (err && err.code && err.title) ? err : translateError(err);
  const n = Math.max(0, Number(attempt) || 0);
  const maxRetries = t.code === 'quota' ? 2 : t.retryable ? 3 : 0;
  const hinted = retryAfterMs(err);
  const base = t.code === 'quota' ? 5000 : 500;
  const delayMs = t.retryable
    ? Math.min(60000, hinted || base * Math.pow(2, n)) : null;
  return {
    retryable: !!t.retryable && n < maxRetries,
    maxRetries,
    attempt: n,
    delayMs,
    label: t.retryLabel,
    code: t.code,
  };
}

function formatError(err, opts) {
  const t = translateError(err, opts);
  return `${t.title}. ${t.explanation} Fix: ${t.fix}` +
    (t.retryable ? ` (${t.retryLabel}.)` : '');
}

module.exports = { translateError, retryPolicy, formatError, KINDS };
