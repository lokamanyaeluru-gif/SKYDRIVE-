# opensky (SKYDIVE)

**Your open-source Skydive-style desktop agent.** One app, hands-off: a
floating pill on your screen, you talk (or type), it decides the plan and
does the task — and it stops and asks before sending, deleting, or paying.
Move the mouse, press Esc, or hit Stop and it lets go.

Built for **Omarchy Linux first** (work / AI / building) and **Windows**
(games / college / editing). MIT licensed, free, no $100/month, no Mac-only.

> **Honest status:** this is the cross-platform Electron build (v0.4.1).
> It is **not** OpenAI Skydive, and it is **not** Lokamanya's far-ahead
> laptop build (`~/projects/opensky`: Quickshell Dynamic Island, silent
> Deepgram/Groq STT, live vision, cua-driver MCP, swarm). This repo is the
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
| Sees screen (live stream + screenshot vision) | ✅ Live stream: renderer `getDisplayMedia` video → adaptive sampler (`OPENSKY_STREAM_FPS`, motion-diff skip, downscale) → latest-frame cache with fps/latency metrics; vision loop uses fresh streamed frames, falls back to `desktopCapturer` screenshot. Privacy: user-started in pill (● LIVE), auto-stops on takeover/Stop/quit, memory only. ⚠️ Sampled frames, not model-native live video; primary display; untested on laptop portal |
| Click/type in any app (Premiere, Illustrator…) | ✅/⚠️ Real hands loop + **app skills** (video editor import/cut/captions/export, design draw/layer-mask, email compose/format, browser/YouTube subscriptions/comments, messaging draft, files find/open): structured vision-guided recipes with verification + approval points, no hardcoded pixels. Backends: cua-driver MCP/CLI, else ydotool/xdotool (Linux), PowerShell+user32 (Windows), cliclick/osascript (macOS). Needs backend + vision key; untested on laptop yet |
| Browser control | ⚠️ agent-browser adapter: opens URLs if installed; instruction template via env |
| Research / YouTube search | ⚠️ agent-reach adapter if installed; honest held-query error otherwise |
| MCP tools | ✅ Minimal stdio MCP client (initialize, tools/list, tools/call) via `OPENSKY_MCP_SERVERS` |
| Write + format email / send / delete / pay | ✅ Email skill drafts+formats, stops before Send. Connectors: MCP tool (`OPENSKY_SEND_MCP=server:tool`) or webhook (`OPENSKY_SEND_WEBHOOK_URL`, proof HTTP 2xx+id), approval mandatory; delete = OS trash/workspace `.trash`, never permanent; pay = connector only, card fields refused. Unconfigured = honest not-connected |
| Teaching: draws on screen | ✅ `teach_at` + teaching sequences: ordered ring/box/arrow/highlight overlay steps from vision coords, `next`/`back` navigation, step counter; guidance only, no clicking |
| Stops & asks before send/delete/pay | ✅ SafetyGate approval modal: send/delete/pay/shell/app/file-write/read/search/computer-use/browser |
| Touch mouse, it lets go | ✅ Cursor-move polling while working + pill mouse/key activity + Stop + Esc + Ctrl+Alt+Esc; pending approvals die |
| Anti-hallucination | ✅ `verified` only with explicit tool proof; honest "not done / not verified" summary |
| Voice | ✅ Push-to-talk Web Speech STT, interim transcript with **speculative pre-plan (never executed; final only)**, WebAudio VAD silence detection, **barge-in** (speech stops TTS/agent), latency STT→plan→action in audit/status, **silent by default**; Whisper/Kokoro/Piper sidecar interface |
| Brain | ✅ **OpenCode CLI free models** (auto when `opencode` on PATH + no Gemini/OpenRouter key; free-only by default, daily-limit rotation) / Gemini / OpenRouter / OpenAI-compatible with 429/503 failover + cooldown; mock offline planner with no key |
| Memory | ✅ Markdown memory (`memory/MEMORY.md`), remember/recall |
| Files | ✅ Workspace-jailed list/read/write/search; traversal blocked + tested |
| Shell | ✅ Allowlist only (`echo pwd whoami hostname date time ls dir node --version`), implemented as cross-platform built-ins (cmd.exe built-ins have no .exe), no shell spawned, approval-gated |
| Audit | ✅ Append-only `logs/audit.log` (gitignored) |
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
always-on-top frameless window, system-tray icon (Show/hide, Stop, Quit),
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

## Brain (optional — runs with no key)

With no key, the **mock planner** handles `open https://…`, `open terminal`,
`list files`, `read hello.txt`, `write notes.txt: hello`, `find file hello`,
`run echo hi`, `remember …`, `what do you remember`, `research …`,
`youtube search …`, `teach me …`, `status`, chained tasks
(`list files and then read hello.txt`), parallel tasks
(`research gta 6 in the meantime remember …`), and routes send/delete/pay
to the approval gate.

Real brain, free first — **OpenCode CLI free models** (v0.4.1). Install
OpenCode, sign in once inside it, and opensky auto-uses its free models
when no Gemini/OpenRouter key is set:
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
rotates to the next free one, then fails over to Gemini/OpenRouter/mock.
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

Or copy `.env.example` to `.env` (never commit `.env`) and set a key.
Providers fail over in `OPENSKY_PROVIDERS` order on 429/503 with a
cooldown, then fall back to mock — the task never dead-ends:
```bash
cp .env.example .env
# Gemini, OpenRouter, and/or any OpenAI-compatible endpoint:
GEMINI_API_KEY=... OPENROUTER_API_KEY=... npm start
```
The brain must return a JSON step plan; the same SafetyGate applies no
matter what the model asks for.

## Try these
- `status` — which adapters/voice tools are actually installed
- `open https://example.com`
- `list files` → approval → lists `workspace-data/`
- `write notes.txt: hello opensky` → approval → jailed write, byte-count proof
- `remember I use Omarchy for building, Windows for games`
- `teach me layer masks` → teaching overlay
- `message Karan on whatsapp saying I am testing opensky` → messaging skill
  (drafts, stops before send); `send a message to Karan` → approval modal,
  then MCP/webhook connector if configured, else honest not-connected
- Click **▶ stream** in the pill → ● LIVE stream; `status` shows stream
  fps/latency + connector state; takeover/Stop auto-stops the stream
- `run echo hello` → approval → allowlisted shell only
- While a task works: move the mouse / press Esc → it lets go

## Voice
Silent by default (STT only), matching the laptop build. Hold the mic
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

Loop: **observe_screen → vision decides one action (norm1000 coords) →
your approval (bounded session, max steps) → hands gesture → observe
again → visual-diff proof → adapt/retry**. A step is verified only with
backend success **and** a post-action screenshot. Mouse takeover / Esc /
Stop aborts; our own cursor moves don't count as takeover. Screenshot-
first: no AT-SPI/X11 element probing. Frames are cached in memory only,
never saved to disk by default.

Try: `what is on my screen` (approval → capture metadata),
`teach me where the Export button is`, `click Export in the app`
(approval → up to `OPENSKY_CU_MAX_STEPS`, default 12, gestures).

Needs a vision brain: OpenCode CLI free model (above, screenshot attached
via `-f`; model must support images), or a vision key in `.env`:
`GEMINI_API_KEY`, `OPENROUTER_API_KEY` (vision model,
`OPENSKY_OPENROUTER_VISION_MODEL`), or `OPENAI_API_KEY`.
Mock brain has no vision and says so.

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
asked. Capture is the primary display only. Gestures are coordinate-
based (vision can misclick; approval + takeover + max-steps bound the
damage). This phase is unit-tested with mocked capture/backend/provider
on Linux; it has **not yet been run on Lokamanya's Omarchy/Windows
laptop** — first run: `status`, `what is on my screen`, then a harmless
`click` task and watch the diff proof in the summary/audit log.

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
src/agent/opencode.js  OpenCode CLI free models: discovery, free-only, rotation, vision -f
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
scripts/               check-voice.sh / .ps1 (installs nothing)
tests/                 Syntax check + smoke + Windows-parity tests (no Electron needed)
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
                # + Windows parity + vision/hands + OpenCode free models (fake binary)
```

## Roadmap
1. Verify stream+vision+hands GUI on real Omarchy/Hyprland + Windows;
   tune stream fps/capture/settle on the RTX 4050 laptop; multi-monitor.
2. Model-native live video/voice streaming (Gemini Live / Realtime) —
   current stream is sampled frames to a vision model, so real latency
   depends on provider/model, not just this code.
3. Native app APIs where available (Premiere/Illustrator scripting,
   Gmail/WhatsApp connectors) instead of vision-only skills.
4. Local voice sidecar in renderer (faster-whisper), wake word,
   Hyprland layer-shell pill, per-app allowlist for hands.
5. Multi-agent planner/workers behind the one pill.

## Licence
MIT — see [LICENSE](LICENSE).
