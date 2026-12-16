# Changelog

All notable changes to opensky. Versions are feature phases toward
Skydive parity; every phase is tested with mocked screen/brain/hands
(real-hardware proof is called out honestly in README).

## [1.0.0] — release candidate

- **Minimal pill:** matte black (dark) / white (light), one small
  status dot, clean text, thin border, subtle shadow, one accent
  colour, calm animations, neutral panel. Replaces the overdone v0.9
  pill; all functions/ARIA/keyboard/reduced-motion kept.
- **Live only:** `OPENSKY_LIVE_ONLY=1` by default — real detected
  state only in dashboard/history/status, honest empty states
  ("No sessions yet", "brain not configured — add GEMINI_API_KEY or
  install OpenCode"), no placeholder metrics. Mock planner only behind
  `OPENSKY_ALLOW_MOCK=1` (dev/tests).
- **First-run setup:** dependency checklist with install-hint copy
  buttons, per-OS portal/permission guide, readiness score,
  **Run self-test** button.
- **Error recovery:** plain-language error card + fix hint + **Retry**
  (re-runs the last task).
- **Risky preview:** ghost marker + confirm card for
  send/delete/pay/close before execution, via the approval flow.
- **Session history** (searchable, real sessions only), **settings
  export/import** (secrets stripped), **autostart toggle**,
  **shortcuts help** (`?`), **performance budget line** (real fps /
  brain ms / memory, ok/warn), complete **tray menu** (show/hide,
  stream, self-test, setup, history, settings, shortcuts, check
  updates, stop, quit).
- Core modules are wired defensively (firstrun/errors/history/backup/
  preview/autostart): the UI works with real fallbacks if a module is
  absent. Release candidate = feature-complete in code; real-hardware
  proof (GUI/mic/portal/hands on Linux+Windows) is still the open gap.

## [0.9.0] — final polish

- **Beautiful pill redesign:** Dynamic Island style floating pill,
  glassmorphism blur, spring expand/collapse, gradient-glow
  listening/working states, animated waveform, minimal idle pill
  (dot + opensky + mic), elegant expanded panel, rounded cards,
  dark/light auto. All functions, ARIA, and keyboard behaviour kept.
- **Simulated Skydive scenarios:** end-to-end mocked test suite
  (`tests/v09-scenarios.js`) — edit video + WhatsApp draft + YouTube
  comment draft + email compose/bold, Premiere export, Illustrator
  clock + layer-mask teaching, safety send/delete/pay, human takeover,
  on-screen injection ignored.
- **Reliability:** retry with exponential backoff+jitter (never 429),
  per-provider circuit breakers, timeouts, health-check registry.
- **`selftest` command:** every subsystem ok/warn/fail in the pill or
  `npm run selftest`; no network, no capture, no secrets printed.
- **Security audit:** prompt-injection guard — screen/OCR/web/chat text
  is fenced as untrusted data in planner/vision prompts, history
  sanitised, OCR flagged, brain plans audited for high-risk steps the
  user never asked for.
- **Performance:** startup marks, idle-CPU guard for watcher ticks,
  memory cap with cache eviction, timing stats in `status`/dashboard.
- **Docs:** QUICKSTART, TROUBLESHOOTING, CONTRIBUTING, this changelog.

## [0.8.0]

- Local models (Ollama/LM Studio auto-discover, vision-gated), fast
  voice sidecars (Groq/Deepgram STT, Kokoro/Piper TTS), OCR + template
  grounding, calendar/email/files MCP templates, clipboard/window/
  terminal/code tools, macros, sandboxed plugins, Telugu/English
  phrases, pill accessibility.

## [0.7.0]

- Wake word (off default), permission profiles + per-app allow/deny,
  auto-update wiring, continuous pipeline + swarm task graph, long-term
  memory search, browser agent, home file index, settings/onboarding,
  crash recovery + redacted diagnostics.

## [0.6.0]

- Gemini Live full duplex (mic PCM + frames, barge-in, resume),
  watch mode suggestions, accessibility grounding (UIA/AT-SPI/AX),
  multi-monitor, app API templates, undo, ghost cursor, CI builds.

## [0.5.0]

- Speed: Gemini-first fast path, Gemini Live streaming vision,
  OpenCode serve reuse, batched actions, adaptive settle, plan cache,
  provider race, latency bench/dashboard.

## [0.4.1]

- OpenCode CLI brain with free-models-only default, daily-limit
  rotation, vision via screenshot attach.

## [0.4.0]

- Live screen stream, VAD/barge-in voice, app skills, send/delete/pay
  connectors with approval proof, teaching sequences.

## [0.3.0]

- Live vision loop + real computer-use hands (cua-driver, ydotool/
  xdotool, PowerShell+user32), visual-diff proof, takeover abort.

## [0.2.1]

- Windows parity: tray, single instance, win32 app map, shell
  built-ins, file-jail hardening, installer config.

## [0.2.0]

- Complete pill agent: silent voice, hands-off loop, SafetyGate,
  human takeover, teaching overlay, adapters/MCP, provider failover.

## [0.1.0]

- Initial Electron pill skeleton: chat, mock planner, jailed files,
  allowlisted shell, markdown memory, audit log.
