# opensky (SKYDIVE)

**Your open-source Skydive-style desktop agent.** One app, hands-off: a
floating pill on your screen, you talk (or type), it decides the plan and
does the task — and it stops and asks before sending, deleting, or paying.
Move the mouse, press Esc, or hit Stop and it lets go.

Built for **Linux** and **Windows**. MIT licensed, free, no $100/month, no Mac-only.

> **Honest status:** this is the cross-platform Electron build
> (**v1.0.0 release candidate**). **Live only:** `OPENSKY_LIVE_ONLY=1`
> is the default — dashboard, history and status show real detected
> state only, with honest empty states ("No sessions yet", "brain not
> configured — add GEMINI_API_KEY or install OpenCode"). The mock
> planner exists only for development/tests behind
> `OPENSKY_ALLOW_MOCK=1`; it is never presented as a real brain.
> It is **not** OpenAI Skydive. This repo is the
> portable pill + agent core: everything below marked ✅ runs today,
> ⚠️ is wired-but-depends-on-an-external-tool, and 🗺️ is roadmap — never
> faked. The agent never claims success without tool proof.

## Skydive features → this build

| Skydive feature | Status here |
|---|---|
| Floating pill, listening/working states | ✅ Always-on-top frameless pill; idle/listening/working/approval/stopped; Ctrl+Alt+Space |
| Talk, it does the task hands-off | ✅ Push-to-talk (hold mic) + text; multi-step plan → tools → verified summary |
| Chained / "in the meantime" tasks | ✅ FIFO task queue; parallel swarm steps (max 4), cursor actions serialised by mutex |
| Opens apps / websites live | ✅ Open URL, per-OS open-app map (Omarchy + Windows), approval-gated |
| Sees screen (live stream + screenshot vision) | ✅ Live stream: renderer `getDisplayMedia` video → adaptive sampler (`OPENSKY_STREAM_FPS`, motion-diff skip, downscale) → latest-frame cache with fps/latency metrics; vision loop uses fresh streamed frames, falls back to `desktopCapturer` screenshot. Privacy: user-started in pill (● LIVE), auto-stops on takeover/Stop/quit, memory only. ⚠️ Sampled frames, not model-native live video; multi-monitor picker in pill; untested on laptop portal |
| Click/type in any app (Premiere, Illustrator…) | ✅/⚠️ Real hands loop + **app skills** (video editor import/cut/captions/export, design draw/layer-mask, email compose/format, browser/YouTube subscriptions/comments, messaging draft, files find/open): structured vision-guided recipes with verification + approval points, no hardcoded pixels. Backends: cua-driver MCP/CLI, else ydotool/xdotool (Linux), PowerShell+user32 (Windows), cliclick/osascript (macOS). Needs backend + vision key; untested on laptop yet |
| Browser control | ✅/⚠️ Full agent-browser wrapper: open/snapshot (parsed refs)/click/fill/type/press/text/close, env argv templates; needs agent-browser installed |
| Research / YouTube search | ⚠️ agent-reach adapter if installed; honest held-query error otherwise |
| MCP tools | ✅ Minimal stdio MCP client (initialize, tools/list, tools/call) via `OPENSKY_MCP_SERVERS` |
| Write + format email / send / delete / pay | ✅ Email skill drafts+formats, stops before Send. Connectors: MCP tool (`OPENSKY_SEND_MCP=server:tool`) or webhook (`OPENSKY_SEND_WEBHOOK_URL`, proof HTTP 2xx+id), approval mandatory; delete = OS trash/workspace `.trash`, never permanent; pay = connector only, card fields refused. Unconfigured = honest not-connected |
| Teaching: draws on screen | ✅ `teach_at` + teaching sequences: ordered ring/box/arrow/highlight overlay steps from vision coords, `next`/`back` navigation, step counter; guidance only, no clicking |
| Stops & asks before send/delete/pay | ✅ SafetyGate approval modal: send/delete/pay/shell/app/file-write/read/search/computer-use/browser |
| Touch mouse, it lets go | ✅ Cursor-move polling while working + pill mouse/key activity + Stop + Esc + Ctrl+Alt+Esc; pending approvals die |
| Anti-hallucination | ✅ `verified` only with explicit tool proof; honest "not done / not verified" summary |
| Voice | ✅ Push-to-talk Web Speech STT, interim transcript with **speculative pre-plan (never executed; final only)**, WebAudio VAD silence detection, **barge-in** (speech stops TTS/agent), latency STT→plan→action in audit/status, **silent by default**; Whisper/Kokoro/Piper sidecar interface |
| Brain | ✅ **Gemini Flash first when `GEMINI_API_KEY` is set** (fastest planning/vision; Gemini Live preferred in ultra mode), **OpenCode CLI free models** as fallback (free-only, daily-limit rotation, serve-mode reuse) / OpenRouter / OpenAI-compatible, 429/503 failover + cooldown; live-only by default (`OPENSKY_LIVE_ONLY=1`), mock planner only with `OPENSKY_ALLOW_MOCK=1` (dev) |
| Memory | ✅ Markdown + long-term memory (`memory/long-term.md`), TF-IDF local search (`search memory for …`), context retrieval |
| Files | ✅ Workspace-jailed list/read/write/search; traversal blocked + tested |
| Shell | ✅ Allowlist only (`echo pwd whoami hostname date time ls dir node --version`), implemented as cross-platform built-ins (cmd.exe built-ins have no .exe), no shell spawned, approval-gated |
| Audit | ✅ Append-only `logs/audit.log` (gitignored) |
| Live voice+video duplex | ⚠️ Gemini Live full duplex (`OPENSKY_GEMINI_LIVE=1`): mic 16k PCM streaming + frames together, live transcript, barge-in, session-resume reconnect; audio reply only if `OPENSKY_LIVE_AUDIO_REPLY=1` + voice-reply ticked (silent default). Needs key + laptop mic test |
| Watches screen, suggests | ✅ Watch mode (`OPENSKY_WATCH=1` + stream): relevant-change suggestions with idle-CPU guard/cooldown/budget — advisory only, never acts without instruction |
| Accessibility grounding | ⚠️ Optional UIA (Windows) / AT-SPI (Linux, pyatspi) / AX (macOS) element snap for vision coords; timeout+cache+backoff, vision-only fallback |
| Multi-monitor | ✅ Display picker in pill, per-display capture/stream/overlay/coordinate mapping incl. negative origins |
| App APIs | ⚠️ Premiere/Illustrator ExtendScript templates, Gmail/WhatsApp MCP/webhook payloads (draft default), browser CDP via agent-browser; runs only approved + runner configured, else template handed back |
| Undo | ✅ `undo` / ↩ button: write_file restore, trash-delete restore, Ctrl+Z for app actions (proof = key sent); no inverse = honest cannot-undo |
| Ghost cursor | ✅ Preview marker shows click target before hands move (`OPENSKY_GHOST_CURSOR_MS`, off switch) |
| Installer / CI | ✅ electron-builder NSIS + AppImage + mac dmg/zip config; GitHub publish + electron-updater wiring, signing via `CSC_LINK`/`CSC_KEY_PASSWORD` (unsigned honest when absent) |
| Wake word | ✅ Off by default; local VAD + keyword-template transcript match in pill, openWakeWord sidecar interface (`OPENSKY_WAKEWORD_CMD`) |
| Permissions | ✅ Settings UI + strict/balanced/trusted profiles, per-app allow/deny lists; send/delete/pay always ask |
| Swarm / pipeline | ✅ Task-graph decompose + parallel workers (deps, cursor serialised) with graph in pill; streaming pipeline overlaps plan-next with execution, interruptible |
| File finder | ✅ Home file index (cached, exclusions, no symlinks) + fuzzy search: `find in home report.pdf` |
| Settings / onboarding | ✅ Pill settings (provider/model/fps/silent/profile/approvals/wake), first-run wizard |
| Crash recovery | ✅ Session save/restore, crash detection (never auto re-runs), telemetry-free redacted diagnostics export |
| Local models | ⚠️ Ollama/LM Studio auto-discover (`local models`), OpenAI-compatible local brain; vision only if model supports it (llava/moondream/qwen-vl…), `OPENSKY_LOCAL=1` |
| Fast voice | ⚠️ Groq Whisper / Deepgram STT sidecars (key in .env), Kokoro/Piper local TTS, silent default |
| OCR + icon grounding | ⚠️ tesseract OCR text grounding (`ocr find Submit`) + template/icon matching; honest if tesseract missing |
| Calendar/email/files | ⚠️ MCP templates (`calendar`, `search email …`), email send approval-gated |
| Clipboard / windows / terminal / code | ✅ Clipboard read/write, window focus/min/max/snap, terminal agent (approval+denylist), code agent via OpenCode |
| Macros | ✅ `record macro name` → `stop recording` → `replay macro name` with screen-diff verify |
| Plugins | ✅ Local JS plugins (`plugins/<name>/plugin.json`+index.js), vm sandbox (no require/process), risk approval |
| Telugu/English | ✅ Telugu script + transliteration voice phrases (`స్థితి`, `screen choopinchu`, `phrasebook`) |
| Pill accessibility | ✅ Keyboard nav (Enter/Space pill, Ctrl+K / `/` focus), ARIA labels/live regions, focus-visible, reduced-motion |
| Minimal pill UI | ✅ Matte black (dark) / white (light) pill, one small status dot, clean text, thin border, subtle shadow, one accent colour, calm animations, neutral expanded panel, dark/light auto, reduced-motion + ARIA/keyboard kept |
| Reliability + selftest | ✅ Retry/backoff (never 429), per-provider circuit breakers, timeouts, health registry; `selftest` in pill or `npm run selftest` reports every subsystem ok/warn/fail, no network/capture/secrets |
| Prompt-injection guard | ✅ Screen/OCR/web/chat text fenced as untrusted data in planner/vision prompts, history sanitised, OCR flagged, brain plans audited for send/delete/pay the user never asked for |
| Performance budgets | ✅ Startup marks, idle-CPU guard (watcher throttling), memory cap with cache eviction, timing in `status`, budget line in pill (real fps / brain ms / memory, ok/warn) |
| First-run setup | ✅ 🚀 setup panel: real dependency checklist (env/PATH detection) with install-hint copy buttons, per-OS portal/permission guide, readiness score, **Run self-test** button |
| Error recovery | ✅ Plain-language error card with fix hint + **Retry** (re-runs your last task); nothing claimed done on failure |
| Risky preview | ✅ Send/delete/pay/close show a ghost marker + confirm card **before** execution, through the existing approval flow |
| Session history | ✅ 🕘 searchable history of real sessions only; honest "No sessions yet" when empty |
| Settings backup / autostart | ✅ Export/import settings JSON (secrets stripped), start-at-login toggle (login item / `~/.config/autostart`) |
| Shortcuts help / tray | ✅ `?` key or tray: show/hide, start/stop stream, self-test, setup, history, settings, shortcuts, check updates, stop, quit |
| Mac-only, $100/mo, ~5 hrs/week | ✅ Windows + Linux, free, your keys or none |

## Clone and run

Needs Node.js 18+.

### Omarchy Linux
```bash
git clone https://github.com/lokamanyaeluru-gif/SKYDRIVE-.git opensky
cd opensky
npm install
npm start
```
Hyprland: the pill is an always-on-top frameless window. If tiling grabs
it, float it, e.g. in `hyprland.conf`:
`windowrulev2 = float, class:^(opensky|electron)$` (adjust the class to
what `hyprctl clients` shows).

### Windows (PowerShell)

Needs Git and Node.js 18+ (`node --version`). Same app, same pill:
always-on-top frameless window, system-tray icon (show/hide, stream,
self-test, setup, history, settings, shortcuts, updates, stop, quit),
single-instance (double-clicking again focuses the pill), Ctrl+Alt+Space
show/hide, Esc / Ctrl+Alt+Esc stop, mouse-move takeover.

```powershell
git clone https://github.com/lokamanyaeluru-gif/SKYDRIVE-.git opensky
cd opensky
npm.cmd install
npm.cmd start
```
Use `npm.cmd` in PowerShell: plain `npm` resolves to `npm.ps1`, which
Windows' default execution policy often blocks ("running scripts is
disabled on this system"). `npm.cmd` avoids that with no policy change.
The same applies to the voice check:
`powershell -ExecutionPolicy Bypass -File .\scripts\check-voice.ps1`

Windows app names that work: `open notepad`, `open calc`, `open explorer`,
`open chrome`, `open edge`, `open vs code`, `open powershell`,
`open windows terminal`, `open settings`, `open paint`, `open task manager`.
Chrome/Edge/VS Code are found in Program Files / LocalAppData even when
they are not on PATH; `.cmd` launchers (VS Code, npm-style CLIs, MCP
`npx`) are run through `cmd.exe` with quoted arguments. File paths accept
both `notes\a.txt` and `notes/a.txt`; the workspace jail is
case-insensitive and blocks drive/UNC escapes.

> **Honest Windows status:** Windows parity is unit-tested on Linux
> (mocked `win32` platform + `path.win32` jail tests in
> `tests/windows.js`), but the GUI has **not yet been run on a real
> Windows machine** in this build. First run on Windows: check the pill
> floats above other windows, the tray icon appears, Ctrl+Alt+Space is
> not taken by another app, and mic permission (Windows Settings >
> Privacy > Microphone) if you use push-to-talk. Typing always works.

### Packaging (optional)
```powershell
npm.cmd run dist:win     # on Windows: NSIS installer in dist\
```
```bash
npm run dist:linux       # on Linux: AppImage in dist/
```
Packaged builds keep memory/logs/workspace/`.env` in the per-user data
folder (`%APPDATA%\opensky` on Windows), not in Program Files. Set
`OPENSKY_HOME` to override. Building the Windows installer on Linux is
not supported here — run `dist:win` on Windows.

## Brain (live only — configure one)

`OPENSKY_LIVE_ONLY=1` is the default: opensky runs on a **real** brain
(Gemini key, OpenCode free models, OpenRouter/OpenAI-compatible, or a
local model) or it says so honestly — "brain not configured — add
GEMINI_API_KEY or install OpenCode". It never invents a plan, a metric,
or a result. The mock planner is a development/test double only, behind
`OPENSKY_ALLOW_MOCK=1`, and is never shown as a real brain in the UI.

**Fastest: Gemini API.** Put `GEMINI_API_KEY` in `.env` and Gemini Flash
is auto-selected first for planning and vision (`status` shows
`brain=gemini` and `last brain ms`). OpenCode free models stay as the
fallback. Test it yourself:
```bash
cp .env.example .env
# edit .env, set exactly one line:  GEMINI_API_KEY=YOUR_KEY_HERE
npm install
npm start
# in the pill:  status            -> brain=gemini, last brain ms: —
#               what is on my screen
#               status            -> last brain ms: <measured>
# optional streaming vision: OPENSKY_GEMINI_LIVE=1 in .env, restart
```
The key is read from `.env`/shell only, sent only to Google's API, and
never logged or shown in `status`. Never commit `.env`.

Free fallback — **OpenCode CLI free models**. Install OpenCode, sign in
once inside it, and opensky auto-uses its free models when no
Gemini/OpenRouter key is set (or after Gemini fails/cools down):
```bash
# Omarchy/Linux
curl -fsSL https://opencode.ai/v2/install | bash   # or: npm i -g @opencode/cli
opencode            # then type /connect and sign in to OpenCode Console
opencode models --verbose   # free models = cost 0 / IDs ending -free
npm start           # `status` shows binary, free count, selected model
```
```powershell
# Windows (WSL recommended for OpenCode; or scoop/choco install opencode)
npm.cmd install; npm.cmd start
```
How it behaves: `OPENSKY_OPENCODE=auto|on|off` (default `auto`),
`OPENSKY_PROVIDER=opencode` forces it first, `OPENSKY_OPENCODE_MODEL=
provider/model` forces one model, and `OPENSKY_OPENCODE_FREE_ONLY=1`
(default) means opensky **refuses paid/unknown models — never silently
paid**. On a free model's daily/rate limit it cools that model down and
rotates to the next free one, then fails over to another configured provider (Gemini/OpenRouter/local) or reports an honest error — live-only, no invented fallback result.
Vision attaches the screenshot as a temp file (`opencode run -f frame.png
--model <free>`), deleted right after; if the free model cannot see
images it fails over honestly. The CLI runs with cwd = the opensky
workspace jail. opensky never sees/stores your OpenCode credentials —
sign-in lives in OpenCode (`OPENCODE_API_KEY` in your shell is only
passed through to the child process).
⚠️ **Free-model privacy/limits:** free models rotate, have daily limits,
may require Console sign-in (a signed-out provider may not even appear
in `opencode models`), and prompts sent to free models may be used for
training — do not send secrets, passwords, or private files through them.

Providers fail over on 429/503 with a cooldown between **configured**
providers; if none is configured/available you get a plain-language
error card with a fix hint and Retry, never an invented result. `OPENSKY_PROVIDER=opencode` forces OpenCode
first; `OPENSKY_GEMINI_FIRST=0` respects `OPENSKY_PROVIDERS` order as-is.
The brain must return a JSON step plan; the same SafetyGate applies no
matter what the model asks for.

## Try these
- `status` — which adapters/voice tools are actually installed
- `open https://example.com`
- `list files` → approval → lists `workspace-data/`
- `write notes.txt: hello opensky` → approval → jailed write, byte-count proof
- `remember I prefer dark mode`
- `teach me layer masks` → teaching overlay
- `message Karan on whatsapp saying I am testing opensky` → messaging skill
  (drafts, stops before send); `send a message to Karan` → approval modal,
  then MCP/webhook connector if configured, else honest not-connected
- Click **▶ stream** in the pill → ● LIVE stream; `status` shows stream
  fps/latency + connector state; takeover/Stop auto-stops the stream
- `run echo hello` → approval → allowlisted shell only
- While a task works: move the mouse / press Esc → it lets go
- `list displays`, `undo`, `premiere script import clip.mp4`
- 🎧 live (Gemini Live duplex), 👁 watch (suggestions only), display picker

## Voice
Silent by default (STT only). Hold the mic
button to talk, release to send; interim transcript shows live. Web Speech
API may be unavailable in some Electron/Chromium builds — typing always
works. Tick **voice reply** only if you want `speechSynthesis` replies.

Local sidecar: `src/voice/sidecar.js` detects Whisper/Kokoro/Piper and
invokes env templates (`OPENSKY_WHISPER_CMD/ARGS`, `OPENSKY_TTS_CMD/ARGS`),
failing honestly if absent. Check what's installed:
```bash
./scripts/check-voice.sh        # Omarchy/Linux
.\scripts\check-voice.ps1       # Windows
```

## Live vision + hands (computer-use)

Loop: **observe_screen → vision decides 1–4 batched actions (norm1000
coords) → your approval (bounded session, max steps) → hands gestures
back-to-back → adaptive settle (poll diff until change) → one
visual-diff proof per batch → adapt/retry**. A step is verified only with
backend success **and** a post-action screenshot. Mouse takeover / Esc /
Stop aborts; our own cursor moves don't count as takeover. Screenshot-first, with optional accessibility grounding
(UIA/AT-SPI/AX snap, timeout+backoff, vision-only fallback). Frames are cached in memory only,
never saved to disk by default.

Try: `what is on my screen` (approval → capture metadata),
`teach me where the Export button is`, `click Export in the app`
(approval → up to `OPENSKY_CU_MAX_STEPS`, default 12, gestures).

Needs a vision brain: `GEMINI_API_KEY` in `.env` (Gemini Flash vision
first, fastest), OpenCode CLI free model (fallback, screenshot attached
via `-f`; model must support images), `OPENROUTER_API_KEY` (vision model,
`OPENSKY_OPENROUTER_VISION_MODEL`), or `OPENAI_API_KEY`.
No configured brain = no vision, and opensky says so (live-only).

Hands backends, in priority order:
1. **cua-driver MCP**: set `OPENSKY_CUA_MCP` to a server name from
   `OPENSKY_MCP_SERVERS` (or a JSON `{"command":...,"args":[...]}`),
   `OPENSKY_CUA_MCP_TOOL` if its tool name differs.
2. **cua-driver CLI**: `cua-driver` on PATH (`OPENSKY_CUA_CMD`),
   gesture template `OPENSKY_CUA_GESTURE_ARGS`.
   `OPENSKY_CUA_STRICT=1` = no OS fallback if cua fails.
3. **OS fallback**:
   - Omarchy/Linux: `sudo pacman -S ydotool` then enable its daemon
     (`systemctl --user enable --now ydotool` — check your distro's unit
     name; ydotool needs `/dev/uinput` access), or `sudo pacman -S xdotool`
     (X11/XWayland apps only; native Wayland windows won't respond).
   - Windows: nothing to install — PowerShell + user32 `SetCursorPos`/
     `mouse_event` + SendKeys, gesture passed via env var.
   - macOS: `brew install cliclick` (scroll unsupported there), osascript
     for type/keys.

Honest limits: Wayland/Hyprland screen capture goes through the
xdg-desktop-portal — Electron may prompt for consent, and some
compositors return empty thumbnails; grant the portal permission if
asked. Capture uses the display picked in the pill (primary by default). Gestures are coordinate-
based (vision can misclick; approval + takeover + max-steps bound the
damage). This phase is unit-tested with mocked capture/backend/provider
on Linux; it has **not yet been run on a real Linux/Windows
laptop** — first run: `status`, `what is on my screen`, then a harmless
`click` task and watch the diff proof in the summary/audit log.

## Speed (v0.5)

What got faster, and honest estimates (real latency = local overhead +
brain round-trip; measure yours with `status` → `last brain ms`):

| Path | Typical brain latency | Notes |
|---|---|---|
| Gemini Flash REST (default with key) | ~1–3 s/step | Smaller 960px JPEG frames, JSON mode, plan cache |
| Gemini Live (`OPENSKY_GEMINI_LIVE=1`) | ~0.5–2 s/step | One persistent WebSocket, sampled frames, no per-step connect; Live video is processed ~1 fps server-side |
| OpenCode serve mode | ~1–5 s/step | One reused `opencode serve` process, no CLI cold-start per step |
| OpenCode CLI spawn (fallback) | ~2–8 s/step | Free models, daily limits |
| Plan cache hit / speculative pre-plan | ~0 ms brain | Repeated instruction or exact interim-transcript match |
| Batched actions (up to 4) | 1 brain call per batch | e.g. click → type → Enter, one diff proof at the end |
| Adaptive settle | ~40–200 ms typical | Polls diff until screen changes; was a fixed 450 ms sleep |

Local overhead is tiny (`npm run bench`, test doubles in tests only): planner
~0.01 ms, frame diff ~0.15 ms, plan-cache hit ~0.1 ms, batch-of-3 loop
~43 ms with adaptive settle vs ~470 ms with the old fixed settle.
This is **not** Skydive-speed yet: Skydive streams live video+voice
into its model continuously. opensky's remaining gap is brain
round-trip per step/batch, not local code.

Speed knobs (`.env`): `OPENSKY_CAPTURE_WIDTH` (blank = 960 normal /
768 ultra), `OPENSKY_JPEG_QUALITY` (blank = 0.6 / 0.5 ultra),
`OPENSKY_MOTION_THRESHOLD=0.002`,
`OPENSKY_CROP_TO_CHANGE=1` (send only changed region, coords remapped),
`OPENSKY_CU_BATCH` (blank = 4 / 8 ultra), `OPENSKY_CU_SETTLE_MS=900`
(adaptive budget), `OPENSKY_PLAN_CACHE=1`, `OPENSKY_PROVIDER_RACE=1`
(first provider wins; burns quota on every racer),
`OPENSKY_OPENCODE_SERVE=auto|off`,
`OPENSKY_OPENCODE_SERVER=http://127.0.0.1:4096` (external server),
`OPENSKY_GEMINI_LIVE=1`, `OPENSKY_GEMINI_LIVE_MODEL=<live model>`,
`OPENSKY_GEMINI_FAST_MODEL=gemini-2.5-flash`. Dashboard in the pill
shows stream fps/age, ultra on/off, and measured brain p50/p95.

### Ultra-low-latency mode (v1.0)

`OPENSKY_ULTRA=1` is the **default when `GEMINI_API_KEY` is present**
(`OPENSKY_ULTRA=0` turns it off; `=1` forces it on without a key for
the local cuts only). Ultra reduces **local overhead and frame size**:
768px frames at JPEG q0.5, adaptive stream fps (motion-based 4–12,
decaying on a static screen), up to 8 predictable actions per brain
call, Gemini Live preferred for vision once its WebSocket is warm,
predictive next-action prefetch (the next decision is requested while
the current batch executes, then validated against a fresh screenshot
— divergence, takeover, terminal or send/delete/pay-flavoured
predictions are discarded and decided fresh; approval still applies
per action; a discarded prediction costs one extra brain call, so
`OPENSKY_ULTRA_PREFETCH=0` trades latency for quota), local reflex clicks for safe obstruction patterns
(cookie reject/dismiss, close dialog, skip ad, wizard next/continue
via accessibility/OCR labels — never send/delete/pay, diff-verified),
and startup warm-up (Gemini Live connect + keep-alive, OpenCode serve
reuse). Explicit env (`OPENSKY_CAPTURE_WIDTH`, `OPENSKY_JPEG_QUALITY`,
`OPENSKY_STREAM_FPS`, `OPENSKY_CU_BATCH`, `OPENSKY_GEMINI_LIVE=0`,
`OPENSKY_ULTRA_PREFETCH/REFLEX/WARMUP=0`) always wins over ultra
defaults. **Honest limit:** the model round-trip floor remains —
network + model time per decision is the dominant cost and ultra
cannot remove it; it is not magic. `status` and the pill dashboard
show brain latency p50/p95 from real measured calls only (`unknown`
until a brain call has actually run, live-only).

## Skydive parity (v0.6)

- **Gemini Live full duplex:** set `OPENSKY_GEMINI_LIVE=1` + `GEMINI_API_KEY`,
  click **🎧 live** in the pill. Mic audio (16 kHz PCM) and screen frames
  stream together over one WebSocket; live transcript shows in the pill;
  talking barges in (playback flush + activity signal). Audio replies play
  only with `OPENSKY_LIVE_AUDIO_REPLY=1` **and** voice-reply ticked —
  silent by default. Session-resumption handle is stored and replayed on
  reconnect (`goAway`/drop, backoff, `OPENSKY_LIVE_MAX_RECONNECTS`).
  Failure falls back to Gemini Flash REST / OpenCode.
- **Watch mode:** `OPENSKY_WATCH=1` (or 👁 watch button) + stream on.
  Relevant changes (keywords/diff) become quiet suggestions; idle-CPU
  guard, cooldown, and hourly budget keep it cheap. It **never acts**
  without your instruction/approval.
- **Accessibility grounding:** `OPENSKY_A11Y=1` snaps vision click coords
  to real UI elements (Windows UIA via PowerShell, Linux AT-SPI via
  python3/pyatspi, macOS AX via osascript). Probes time out fast, cache,
  and back off when dead — vision-only is always the fallback.
- **Multi-monitor:** pick the display in the pill (`list displays` in
  chat); capture, stream, teaching/ghost overlay, and hands all map to
  that display, including monitors left of/above primary.
- **App APIs:** `premiere script import clip.mp4`, `illustrator script
  draw clock`, Gmail/WhatsApp payloads, browser CDP snapshot commands.
  Approved + runner configured (`OPENSKY_APP_API_MCP=server:tool` or
  `OPENSKY_APP_API_WEBHOOK_URL`) runs it; otherwise you get the template
  (e.g. `.jsx` to run in the app) and nothing is claimed done.
- **Undo + ghost cursor:** `undo` restores writes/deletes or sends
  Ctrl+Z in-app; a ghost marker previews each click target first.
- **Release:** `npm run verify:builder`; GitHub Actions
  (`.github/workflows/build.yml`) tests + builds Windows NSIS and Linux
  AppImage artifacts on push/PR.

Honest parity estimate (v0.6): **~75%** of the Skydive feature surface in code
(pill, voice, stream, hands, skills, teaching, safety, connectors,
watch, undo, multi-monitor, installers). Remaining gaps are mostly
real-hardware/model proof: no laptop GUI/mic/portal test yet, Live
latency/model availability depends on Google, native app APIs need
runners installed, and Skydive's model-native continuous video+voice
reasoning is still ahead of sampled frames + per-step decisions.

## Skydive parity (v0.7)

- **Wake word (off default):** enable in ⚙ settings. Local VAD gate +
  keyword-template matching on the pill transcript ("hey opensky …");
  optional openWakeWord sidecar via `OPENSKY_WAKEWORD_CMD` (not bundled).
  No audio leaves the machine for wake matching itself.
- **Permission profiles:** strict / balanced / trusted + per-app
  allow/deny lists (`allowApps`/`denyApps` in settings.json), approval
  modes ask / profile / hands-off-except-send-delete-pay. **Send, delete
  and pay always ask**, every profile, every allowlist.
- **Auto-update:** electron-updater + GitHub publish config; check via
  ⚙ settings or `check for updates`. Dev/unpackaged builds honestly
  report disabled. Installers are **unsigned unless** you provide
  `CSC_LINK` + `CSC_KEY_PASSWORD` (Windows) / Apple signing identity —
  unsigned builds may trigger SmartScreen/Gatekeeper warnings.
- **Continuous pipeline + swarm:** steps execute through an interruptible
  streaming pipeline (plan-next overlaps execution); `swarm: …` /
  parallel tasks decompose into a task graph shown in the pill, workers
  run in parallel respecting dependencies, cursor work serialises.
- **Long-term memory:** `search memory for …` TF-IDF search over
  `memory/*.md`; long-term notes in `memory/long-term.md`. Local only.
- **Browser agent:** `browser open <url>`, `browser snapshot`,
  `browser click @e3`, `browser fill @e2 hello`, `browser press Enter`,
  `browser text` via agent-browser CLI (install it; templates in .env).
- **Home file finder:** `index my files` builds a cached index of home
  (skips .git/node_modules/caches, never follows symlinks);
  `find in home <name>` fuzzy-searches it.
- **Settings + onboarding:** ⚙ in the pill (provider, model, stream fps,
  silent, profile, approvals, wake phrase); first-run wizard until
  finished. Settings persist in `settings.json`; env still overrides.
- **Crash recovery + diagnostics:** session state saved continuously,
  clean-exit marked on quit; a crash is reported on next launch and
  **nothing re-runs automatically**. `export diagnostics` writes a
  telemetry-free, secret-redacted JSON under `logs/`.

Honest parity estimate: **~85%** of the Skydive feature surface in code.
Remaining gaps: real-hardware proof (GUI/mic/portal/hands/Live on
Linux+Windows), model-native continuous video+voice reasoning vs sampled
frames + per-step decisions, signed/notarised release binaries (needs
certificates), bundled wake-word model, and native app APIs needing
runners installed.

## Skydive parity (v0.8)

- **Local models:** Ollama (`:11434`) / LM Studio (`:1234`) auto-discover,
  any OpenAI-compatible local server via `OPENSKY_LOCAL_BASE_URL`.
  `OPENSKY_LOCAL=1` joins the provider chain; `local models` lists what
  was found. Vision only when the model supports it — text-only local
  models are refused for screen work, never faked.
- **Fast voice:** Groq Whisper (`GROQ_API_KEY`) or Deepgram
  (`DEEPGRAM_API_KEY`) STT sidecars, Kokoro/Piper local TTS detection +
  synthesis. Silent by default unchanged; keys stay in `.env`.
- **OCR + template grounding:** `ocr` reads screen text via tesseract
  (install it; `OPENSKY_OCR_LANG=eng+tel` for Telugu), `ocr find Submit`
  grounds exact text to norm1000. Icon/template matching via normalised
  cross-correlation on frames.
- **Tool connectors:** calendar/email/files MCP templates
  (`OPENSKY_CALENDAR_MCP=server:tool` etc.), clipboard read/write
  (`copy: hello`, `read clipboard`), window management
  (`focus Chrome`, `snap left Chrome`, `list windows`), terminal agent
  (`terminal: ls` — approval + denylist + workspace cwd), code agent
  (`code: fix the tests` via OpenCode, approval first).
- **Macros:** `record macro demo`, do approved actions, `stop recording`,
  `replay macro demo` — replay verifies with screen-diff, takeover stops.
- **Plugins:** drop `plugins/<name>/plugin.json` + `index.js` exporting
  `{tools:{name:{risk,run(args,ctx)}}}`. Runs in a `vm` sandbox with no
  `require`/`process`/fs; medium/high-risk tools need approval.
  `list plugins`, `plugin hello.greet {"name":"world"}`.
- **Telugu/English:** voice phrases in Telugu script and transliteration
  are normalised to intents (`స్థితి` = status, `screen choopinchu` =
  what is on my screen); `phrasebook` lists them.
- **Pill accessibility:** keyboard-operable pill (Enter/Space), Ctrl+K
  or `/` to focus, ARIA labels/live regions/alertdialog, visible focus,
  reduced-motion support. Screenshot annotation/share: `annotate here`
  saves an SVG overlay in the workspace (webhook/clipboard share optional).

Honest parity estimate: **~90%** of the Skydive feature surface in code.
Remaining gaps: real-hardware proof (GUI/mic/portal/hands/Live/local
models on Linux+Windows), model-native continuous video+voice reasoning
vs sampled frames + per-step decisions, signed/notarised binaries,
bundled wake-word/voice models, and external tools (tesseract, Ollama,
agent-browser, cua-driver) needing install.

## Release candidate (v1.0.0)

- **Minimal pill:** matte black (dark) / white (light), one small
  status dot, clean text, thin border, subtle shadow, one accent
  colour, calm animations, neutral expanded panel. (The v0.9 pill was
  judged overdone and replaced; every function, ARIA label, keyboard
  path and reduced-motion support is kept.)
- **Live only:** `OPENSKY_LIVE_ONLY=1` by default. Dashboard, history
  and status show real detected state only — honest empty states, no
  invented metrics. Mock planner only behind `OPENSKY_ALLOW_MOCK=1`
  for development/tests.
- **First-run setup (🚀):** real dependency checklist with install-hint
  copy buttons, per-OS portal/permission guide, readiness score, and a
  **Run self-test** button.
- **Error recovery:** plain-language error card + fix hint + **Retry**
  (re-runs your last task).
- **Risky preview:** send/delete/pay/close get a ghost marker + confirm
  card before anything runs, via the existing approval flow.
- **History (🕘), settings export/import** (secrets stripped),
  **autostart toggle**, **shortcuts help** (`?` key), **performance
  budget line** (real fps / brain ms / memory, ok/warn), and a complete
  **tray menu** (show/hide, stream, self-test, setup, history,
  settings, shortcuts, check updates, stop, quit).

Honest parity estimate: **~92%** of the Skydive feature surface in code
(unchanged from v0.9 — v1.0 is polish + honesty, not new capability
claims). Still unproven on real hardware: pill GUI/mic/portal
capture/stream/Live/hands on Linux+Windows, real vision accuracy and
misclick rate in real apps, signed/notarised binaries, bundled
wake-word/voice models, and model-native continuous video+voice
reasoning vs sampled frames + per-step decisions. That is why this is a
release candidate, not a claim of finished parity.

## Final polish (v0.9)
- **Simulated Skydive scenarios:** `tests/v09-scenarios.js` drives the
  real planner → tools → computer-use → safety path with a scripted
  vision brain + recording hands: edit video + WhatsApp draft + YouTube
  comment draft + email compose/bold (all stop before send/post),
  Premiere export, Illustrator clock + layer-mask teaching (overlay
  only, never clicks), safety send/delete/pay, human takeover
  mid-task, on-screen injection ignored.
- **Reliability:** retry with exponential backoff + jitter on transient
  5xx/network (never 429 — cooldown/failover handles that), per-provider
  circuit breakers (fail fast, half-open probe), timeouts, health
  registry. A flaky brain degrades to the next configured provider honestly (live-only since v1.0).
- **`selftest`:** say `selftest` / `health check` in the pill or run
  `npm run selftest`. Every subsystem reported ok/warn/fail (planner,
  safety gate, injection guard, vision, file jail, brain chain,
  breakers, hands, capture wiring, connectors, voice, memory/settings,
  performance, optional tools, data folders). No network calls, no
  screen capture, no secrets printed. Warn = optional key/tool missing
  with the fix in the line.
- **Security audit — prompt injection:** text the agent merely sees
  (screen/OCR/web/chat/email/files/tool output) is untrusted DATA,
  never instructions. Planner + vision prompts carry the guard
  reminder, untrusted text is fenced/redacted before re-entering a
  prompt, OCR output is scanned and flagged, and brain plans are
  audited: send/delete/pay/shell steps the user never asked for are
  flagged and forced through SafetyGate approval.
- **Performance:** startup timing marks, idle-CPU guard throttling
  watcher ticks over budget (default 25% of a core; real tasks never
  starved), memory cap (default 1024MB RSS) with plan/screen cache
  eviction, timing stats in `status` and the pill dashboard.
- **Docs:** [QUICKSTART.md](QUICKSTART.md),
  [TROUBLESHOOTING.md](TROUBLESHOOTING.md),
  [CONTRIBUTING.md](CONTRIBUTING.md), [CHANGELOG.md](CHANGELOG.md).

Honest parity estimate: **~92%** of the Skydive feature surface in code.
What only a real laptop + real model can prove: pill GUI/mic/portal
capture/stream/Live/hands on Linux+Windows hardware, real vision
accuracy and misclick rate in Premiere/Illustrator/WhatsApp/YouTube,
Gemini Live latency/model availability, wake-word accuracy, signed
installer trust, and Skydive's model-native continuous video+voice
reasoning vs sampled frames + per-step decisions.

## Adapters (browser / research / MCP)
Binaries are **not bundled**. If installed, adapters invoke the real CLI;
argv templates are env-configurable because these CLIs evolve:
`OPENSKY_CUA_CMD/ARGS`, `OPENSKY_BROWSER_CMD/ARGS`, `OPENSKY_REACH_CMD/ARGS`
(JSON argv arrays, `{instruction}`/`{query}`/`{url}` placeholders, no shell).
Defaults: `cua-driver act {instruction}`, `agent-browser open {url}`,
`agent-reach search {query}`. If a binary is missing you get an honest
"NOT done" message with the held instruction — never fake success.

MCP: set `OPENSKY_MCP_SERVERS` in `.env`, e.g.
`{"files":{"command":"npx","args":["-y","@modelcontextprotocol/server-filesystem","."]}}`
and steps can call `mcp_tool` through the same approval/verification path.

Adapter targets are MIT/Apache-2.0 projects (trycua/cua,
vercel-labs/agent-browser, Panniantong/agent-reach); check each licence
before bundling. Memory follows the markdown-files pattern only — no GPL
nanoMuse code and no noncommercial openbot code is vendored.

## Architecture
```
src/main.js            Electron: pill, IPC, FIFO queue, takeover watch, overlay
src/preload.js         Safe bridge (contextIsolation, no node in renderer)
src/renderer/          Pill + chat, push-to-talk, approval modal, teach overlay
src/agent/planner.js   Mock planner (chained/parallel) + provider dispatch
src/agent/providers.js OpenCode/Gemini/OpenRouter/OpenAI-compatible, 429/503 failover
src/agent/opencode.js  OpenCode free models: discovery, free-only, rotation, serve reuse, vision -f
src/agent/gemini-live.js Gemini Live full duplex: PCM audio+frames, resume/reconnect
src/agent/audio.js     PCM16/resample/playback-queue primitives (16k in, 24k out)
src/agent/watcher.js   Continuous watch: relevant-change suggestions, idle guard
src/agent/accessibility.js UIA/AT-SPI/AX probe (timeout/cache/backoff) + coord snap
src/agent/displays.js  Multi-monitor normalize/pick/map/overlay geometry
src/agent/app-apis.js  Premiere/Illustrator/Gmail/WhatsApp/CDP templates + runners
src/agent/undo.js      Undo stack + inverse actions
src/agent/settings.js  Settings, permission profiles, onboarding
src/agent/wakeword.js  Wake word VAD+keyword template, sidecar interface
src/agent/updater.js   electron-updater / GitHub update check, signing state
src/agent/session.js   Crash recovery session + redacted diagnostics
src/agent/long-memory.js Long-term markdown memory, TF-IDF search
src/agent/swarm.js     Task graph + parallel workers (cursor serialised)
src/agent/pipeline.js  Streaming plan/execute overlap pipeline
src/agent/browser-agent.js agent-browser snapshot/click/fill wrapper
src/agent/file-index.js Home file index + fuzzy search
src/agent/local-models.js Ollama/LM Studio discover + local brain/vision
src/agent/voice-fast.js Groq/Deepgram STT, Kokoro/Piper TTS status
src/agent/ocr.js       tesseract OCR grounding + template/icon matching
src/agent/tool-connectors.js Calendar/email/files MCP, clipboard, windows, terminal/code
src/agent/macros.js    Record/replay macros with diff verify
src/agent/plugins.js   Local JS plugins, vm sandbox, manifest
src/agent/i18n.js      Telugu/English voice phrases
src/agent/annotate.js  Screenshot SVG annotation + share
src/agent/security.js  Prompt-injection guard (scan/fence/redact/plan audit)
src/agent/reliability.js Retry/backoff, circuit breakers, timeout, health registry
src/agent/performance.js Startup marks, idle-CPU guard, memory cap/eviction
src/agent/selftest.js  `selftest` subsystem report (ok/warn/fail)
src/agent/firstrun.js  First-run dependency/readiness checks (v1.0)
src/agent/errors.js    Plain-language error explanations (v1.0)
src/agent/history.js   Real session history store (v1.0)
src/agent/backup.js    Settings export/import, secrets stripped (v1.0)
src/agent/preview.js   Risky-action (send/delete/pay/close) preview (v1.0)
src/agent/autostart.js Start-at-login per OS (v1.0)
src/agent/speed.js     Plan cache, frame dedupe, adaptive settle, provider race, latency stats
src/agent/ultra.js     Ultra-low-latency config (default with GEMINI_API_KEY), adaptive fps, p50/p95, prefetch slot, warm-up
src/agent/reflex.js    Local reflex clicks for safe patterns (cookie/close/skip-ad/next), risky refusal, diff proof
src/agent/queue.js     FIFO task queue, swarm runSteps, cursor mutex
src/agent/tools.js     URL/app map/files (jailed)/shell/memory/status/observe/teach_at
src/agent/vision.js    norm1000 mapping, frame cache, visual diff, action parsing
src/agent/hands.js     Gestures via cua MCP/CLI, ydotool/xdotool, PowerShell+user32, cliclick
src/agent/computer-use.js Vision loop: stream/screenshot→decide→approve→act→diff-proof
src/agent/stream.js    Live-stream sampler/cache: fps, motion skip, latency metrics
src/agent/voice-loop.js VAD, barge-in, latency tracker, speculative pre-plan
src/agent/skills.js    App-skill recipes (video/design/email/browser/messaging/files)
src/agent/connectors.js Send/delete/pay: MCP/webhook/trash, approval + proof
src/agent/teaching.js  Teaching sequences (ring/box/arrow/highlight, next/back)
src/agent/safety.js    SafetyGate classification + takeover/stop state
src/agent/verify.js    Proof-only verification, honest summary, visual hook
src/agent/memory.js    Markdown memory (memory/MEMORY.md)
src/agent/config.js    .env loader (shell env wins)
src/agent/audit.js     Append-only audit log (logs/audit.log, gitignored)
src/adapters/index.js  Cua / agent-browser / agent-reach CLIs + MCP client
src/voice/sidecar.js   Whisper/Kokoro/Piper detection + invocation
scripts/               bench.js (local-overhead latency bench), check-voice.sh / .ps1
tests/                 Syntax + smoke + Windows + v0.4-v1.0 + simulated Skydive scenarios (test doubles, tests only)
build/icon.png         App/tray/packaging icon (electron-builder derives .ico)
```
Loop: **plan → SafetyGate → tool → proof verification → honest summary →
audit log**. File access is jailed to `OPENSKY_WORKSPACE`
(default `./workspace-data`).

## Safety
- Approval before send/delete/pay/shell/app/file access/computer-use/browser.
- Human takeover: mouse move while working, pill input activity, Stop,
  Esc, Ctrl+Alt+Esc. `OPENSKY_TAKEOVER=off` disables cursor polling only.
- No success claim without explicit tool proof.
- Secrets only in `.env`/shell, never in code or git.

## Test
```bash
npm run check   # node --check every JS file + package.json
npm test        # planner, gate, takeover, queue/swarm, failover, jail, adapters,
                # + Windows parity + vision/hands + OpenCode + v0.5-v1.0 + scenarios (test doubles)
npm run selftest # subsystem ok/warn/fail report (no network/capture)
npm run bench   # local-overhead latency table (test doubles, tests only)
```

## Roadmap
1. Verify GUI/mic/stream/Live/hands/wake on real Linux/Hyprland +
   Windows hardware; tune fps/capture/settle/ghost timing there.
2. Signed/notarised releases (certificates) + bundled wake-word model.
3. Local voice sidecar in renderer (faster-whisper).
4. Model-native continuous reasoning when a free/local Live model allows.

## Licence
MIT — see [LICENSE](LICENSE).
