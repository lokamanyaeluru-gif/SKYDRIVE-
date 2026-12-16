'use strict';
// Live-only rule (v1.0): everything the user sees must be real, detected
// state — no mock brain, no fake/demo/sample runtime data. The mock
// planner exists only for tests/dev and runs ONLY when explicitly opted
// in with OPENSKY_ALLOW_MOCK=1. OPENSKY_LIVE_ONLY defaults to 1; an
// explicit OPENSKY_LIVE_ONLY=1 wins even over OPENSKY_ALLOW_MOCK=1, and
// OPENSKY_LIVE_ONLY=0 alone never enables the mock (ALLOW_MOCK must say so).
const TRUTHY = ['1', 'on', 'true', 'yes'];
const FALSY = ['0', 'off', 'false', 'no'];

function parseFlag(env, name) {
  const raw = (env || {})[name];
  if (raw === undefined || raw === null || String(raw).trim() === '')
    return { explicit: false, value: null };
  const v = String(raw).trim().toLowerCase();
  if (TRUTHY.includes(v)) return { explicit: true, value: true };
  if (FALSY.includes(v)) return { explicit: true, value: false };
  return { explicit: true, value: null }; // set but unrecognised: not a yes
}

function mode(env) {
  env = env || process.env;
  const live = parseFlag(env, 'OPENSKY_LIVE_ONLY');
  const allow = parseFlag(env, 'OPENSKY_ALLOW_MOCK');
  const mockAllowed = allow.value === true && live.value !== true;
  return {
    liveOnly: !mockAllowed,
    mockAllowed,
    liveOnlyExplicit: live.explicit,
    allowMockExplicit: allow.explicit,
    // What the env literally says, for honest status reporting.
    liveOnlyEnv: live.explicit ? live.value : true, // default 1
    allowMockEnv: allow.explicit ? allow.value : false,
  };
}
function mockAllowed(env) { return mode(env).mockAllowed; }
function liveOnly(env) { return mode(env).liveOnly; }

const SETUP_FIX =
  'Install OpenCode CLI and run `opencode` then `/connect` for free models, ' +
  'or set GEMINI_API_KEY / OPENROUTER_API_KEY / OPENAI_API_KEY, ' +
  'or run a local model (Ollama/LM Studio) with OPENSKY_LOCAL=1. ' +
  'Run "firstrun check" to see exactly what is missing on this machine.';

// Honest setup error used instead of any mock reply / fake success.
function setupError(attempts, env) {
  const tried = (attempts || []).filter(a => a && a.provider);
  const failed = tried.length
    ? ' Configured providers failed: ' +
      tried.map(a => `${a.provider}: ${a.error || 'failed'}`).join('; ') + '.'
    : ' No brain is configured (no provider key, no OpenCode CLI binary, no local model).';
  return {
    ok: false,
    configured: false,
    code: 'setup-required',
    title: 'No live brain configured',
    message: 'opensky is live-only: it will not invent a reply or fake a result.' +
      failed + ' ' + SETUP_FIX,
    fix: SETUP_FIX,
    attempts: tried,
    liveOnly: mode(env),
  };
}

module.exports = { mode, mockAllowed, liveOnly, setupError, parseFlag, SETUP_FIX };
