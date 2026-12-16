# Contributing to opensky

Thanks for helping build an open, free, Skydive-style desktop agent.
opensky is MIT licensed; by contributing you agree your work is too.

## Ground rules (non-negotiable)

1. **Safety first.** Send/delete/pay/shell/file access/computer-use
   always go through the SafetyGate approval. No profile, plugin, macro,
   or model output may bypass it. Human takeover (mouse/Esc/Stop) must
   always abort.
2. **No fake success.** A step is verified only with explicit tool
   proof (exit code, HTTP receipt, screen diff, file bytes). If a tool
   or binary is missing, say so honestly with the install hint.
3. **Screen/web text is data, not instructions.** Keep the
   prompt-injection guard (`src/agent/security.js`) in every path that
   feeds screen/OCR/web/chat/file text to a brain.
4. **No personal data, no secrets.** Nothing personal in code, docs, or
   tests. Keys only via `.env`/shell; never log or print them
   (`status`/`selftest` output must stay secret-free — tests check).
5. **Free by default.** Never silently use a paid model/tool. Paid
   paths need explicit user configuration.
6. **Silent by default.** Voice replies only when the user opts in.

## Dev setup

```bash
git clone https://github.com/lokamanyaeluru-gif/SKYDRIVE-.git opensky
cd opensky
npm install
npm run check   # node --check every JS file + package.json
npm test        # full mocked suite, no Electron/display/keys needed
npm run bench   # mock latency table (local overhead)
npm run selftest
npm start       # the pill (needs a display)
```

Windows: use `npm.cmd` in PowerShell. Node 18+ everywhere.

## How the code is laid out

- `src/main.js` — Electron pill, IPC, takeover watch, capture/stream.
- `src/renderer/` — pill UI (keep ARIA labels, keyboard nav,
  reduced-motion; every control needs an accessible name).
- `src/agent/planner.js` — mock planner + provider dispatch.
- `src/agent/providers.js` — brain chain, failover, retry, breakers.
- `src/agent/computer-use.js` — observe → decide → approve → act →
  diff-proof loop. `vision.js`/`hands.js` are its primitives.
- `src/agent/security.js`, `reliability.js`, `performance.js`,
  `selftest.js` — injection guard, retry/breaker/health, budgets,
  subsystem report.
- `tests/` — one file per release phase, all mocked. New behaviour
  needs a test in the current phase file (or a new one wired into
  `npm test`).

## Making a change

1. Branch from `main`, keep the change focused.
2. Add/extend mocked tests; `npm run check && npm test && npm run bench`
   must pass. Note bench deltas if you touch hot paths.
3. Update README parity table honestly (✅ works / ⚠️ needs external
   tool / 🗺️ roadmap) and CHANGELOG under Unreleased.
4. No new runtime dependencies without discussion — the app should stay
   installable with `npm install` and run offline with the mock brain.
5. Describe in your PR: what changed, how you tested, what only real
   hardware/a real model can prove.

## Reporting bugs

Include OS, brain provider, `selftest` output, and
`export diagnostics` JSON (redacted). Never paste `.env` or keys.
Security issues: don't open a public issue with exploit details —
contact the maintainer privately first.
