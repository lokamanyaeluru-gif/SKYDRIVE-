# Troubleshooting

First step for almost everything (v1.0.0): open **🚀 setup** in the
pill — real dependency checklist, readiness score, per-OS
portal/permission guide — and click **Run self-test** (or type
`selftest`, or `npm run selftest`). It reports every subsystem
ok/warn/fail with the fix in the same line, makes no network calls, and
captures no screen. Then `status` for brain/latency/backend detail.
opensky is live-only (`OPENSKY_LIVE_ONLY=1` default): if it shows an
empty state or an error card, that is the real state — fix the cause
in the hint and press **Retry**.

## Pill doesn't appear / is tiled / hidden

- Ctrl+Alt+Space toggles it; on Windows check the system tray icon
  (Show/hide, Stop, Quit). A second launch focuses the first pill.
- Hyprland tiling: float it, e.g.
  `windowrulev2 = float, class:^(opensky|electron)$` (check the class
  with `hyprctl clients`).
- Ctrl+Alt+Space taken by another app: a warning is logged; use the
  tray/pill click, or free the shortcut in your OS settings.

## "Brain not configured"

Live-only mode (`OPENSKY_LIVE_ONLY=1`, the default) needs a real brain:
set `GEMINI_API_KEY` in `.env` (fastest), or install OpenCode CLI and
`/connect` for free models, or run Ollama with `OPENSKY_LOCAL=1`.
Restart after editing `.env`, then check 🚀 setup / `status`. The mock
planner is dev/test only (`OPENSKY_ALLOW_MOCK=1`) and is never a
substitute brain in normal use.

## Gemini errors: 429 / 503 / no text

Rate limit or overload. opensky retries transient 5xx once, cools the
provider down, opens a circuit breaker after repeated failures, and
fails over between configured providers (OpenCode/OpenRouter/local), else an honest error card. Check quota in Google AI
Studio, confirm the model name (`OPENSKY_GEMINI_FAST_MODEL`, default
`gemini-2.5-flash`), and that the key has no spaces/quotes in `.env`.

## OpenCode free models missing / daily limit

- `opencode models --verbose` must list cost-0 / `-free` models. If the
  provider is absent you are signed out — run `opencode`, `/connect`.
- Free models rotate and have daily limits; opensky cools a limited
  model down and rotates to the next free one, then fails over.
- opensky refuses paid/unknown models by default
  (`OPENSKY_OPENCODE_FREE_ONLY=1`). It will never silently spend money.

## Screen capture empty / stream won't start (Linux/Wayland)

Capture goes through the xdg-desktop-portal: grant the permission
prompt, make sure a portal backend for your compositor is installed
(e.g. `xdg-desktop-portal-hyprland`), and pick the right display in the
pill. Some compositors return empty thumbnails — screenshot vision may
still work when stream doesn't, or vice versa. Frames are memory-only.

## It sees the screen but can't click

Hands backend missing. Windows: built in. Linux: install `ydotool`
(enable its daemon, `/dev/uinput` access) or `xdotool` (X11/XWayland
apps only — native Wayland windows won't respond), or cua-driver
(`OPENSKY_CUA_MCP` / `cua-driver` on PATH). `selftest` → hands backend
line tells you what was found. Misclicks: enable accessibility
grounding (`OPENSKY_A11Y=1`), lower `OPENSKY_CAPTURE_WIDTH` is *not*
better — try a stronger vision model, and watch the ghost cursor.

## Mic / voice doesn't work

- Typing always works. Web Speech may be unavailable in some
  Electron/Chromium builds.
- Windows: Settings → Privacy → Microphone → allow desktop apps.
- Silent is the default: no voice replies unless **voice reply** is
  ticked. Wake word is off by default (⚙ settings).
- Faster STT: `GROQ_API_KEY` or `DEEPGRAM_API_KEY` in `.env`;
  `./scripts/check-voice.sh` / `check-voice.ps1` show what's installed.

## Send/delete/pay says "not connected"

Approval alone isn't a connector. Configure
`OPENSKY_SEND_MCP="server:tool"` (server in `OPENSKY_MCP_SERVERS`) or
`OPENSKY_SEND_WEBHOOK_URL=...` in `.env`. Delete works out of the box
(OS/workspace trash). Pay needs a payment connector and never accepts
card fields here.

## It stopped mid-task / "you took over"

That's the safety design: mouse movement while working, pill keyboard
activity, Esc, Stop, or Ctrl+Alt+Esc aborts and kills pending
approvals. If cursor polling fights your workflow,
`OPENSKY_TAKEOVER=off` disables polling only (Esc/Stop still work).

## A web page / screen text tried to give it orders

Prompt-injection guard: screen/OCR/web/chat text is data, not
instructions. `selftest` checks the guard; OCR flags suspicious text;
plans containing send/delete/pay you never asked for are flagged and
forced through approval. If something still looks wrong, press Esc and
check `logs/audit.log`.

## Slow steps

`status` shows last brain/step ms. Typical: Gemini Flash ~1–3s/step,
Gemini Live ~0.5–2s, OpenCode serve ~1–5s, OpenCode CLI spawn ~2–8s.
Local overhead is measured by `npm run bench`. Speed knobs:
`OPENSKY_GEMINI_LIVE=1`, `OPENSKY_CU_BATCH=4`, plan cache on,
`OPENSKY_PROVIDER_RACE=1` (burns quota on every racer).

## High CPU / memory while idle

Watch mode and stream are the usual suspects — turn them off when not
needed. The idle-CPU guard throttles watcher ticks over
`OPENSKY_IDLE_CPU_BUDGET` (default 0.25 of a core); caches evict over
`OPENSKY_MEMORY_CAP_MB` (default 1024). `status` → performance line
shows RSS/cap/startup marks.

## Windows: "running scripts is disabled"

Use `npm.cmd` instead of `npm` in PowerShell. No policy change needed.
Voice check: `powershell -ExecutionPolicy Bypass -File .\scripts\check-voice.ps1`.

## History says "No sessions yet" / budget line shows ⚠ warn

Both are real state, not placeholders: history (🕘) lists only sessions
you actually ran, and the performance budget line shows measured
stream fps / last brain ms / memory vs cap. ⚠ warn means fps is well
under target, the last brain call was slow (>8s), or memory is over
`OPENSKY_MEMORY_CAP_MB` — see Slow steps / High CPU below.

## Autostart / settings import didn't take

Autostart (⚙ settings) writes a login item (Windows/macOS) or
`~/.config/autostart/opensky.desktop` (Linux); if your desktop ignores
XDG autostart, check its startup-apps settings. Settings import
ignores any secret-looking fields in the file by design — keys stay in
`.env`. A failed import changes nothing and says why.

## Still stuck

Run `export diagnostics` in the pill (telemetry-free, secrets redacted
JSON under `logs/`), plus `selftest` output, and open an issue with
your OS, brain provider, and those two outputs. Never paste `.env`.
