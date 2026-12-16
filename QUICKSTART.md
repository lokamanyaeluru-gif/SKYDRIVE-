# opensky quickstart

opensky (v1.0.0 release candidate) is a minimal floating-pill desktop
agent for Linux and Windows: matte black/white pill, one status dot,
clean text. You talk or type, it plans and does the task, stops and
asks before sending/deleting/paying/closing, and lets go the moment
you move the mouse or press Esc.

**Live only:** `OPENSKY_LIVE_ONLY=1` is the default. Everything shown
is real detected state — no invented metrics or results, honest empty
states ("No sessions yet"). You need a real brain (step 3); without one
opensky says "brain not configured — add GEMINI_API_KEY or install
OpenCode". The mock planner is dev/test only (`OPENSKY_ALLOW_MOCK=1`).

## 1. Install and run

Needs Node.js 18+ and Git.

Linux:
```bash
git clone https://github.com/lokamanyaeluru-gif/SKYDRIVE-.git opensky
cd opensky
npm install
npm start
```

Windows (PowerShell — use `npm.cmd`, plain `npm` is often blocked by
execution policy):
```powershell
git clone https://github.com/lokamanyaeluru-gif/SKYDRIVE-.git opensky
cd opensky
npm.cmd install
npm.cmd start
```

A small minimal pill appears. Click it (or Ctrl+Alt+Space) to expand.
Press `?` any time for keyboard shortcuts. The tray icon has
show/hide, stream, self-test, setup, history, settings, shortcuts,
check updates, stop and quit.

## 2. First-run setup + check everything works

Click **🚀 setup** in the pill: a real dependency checklist (brain,
hands backend, screen portal, mic, optional tools) with install-hint
copy buttons, a per-OS portal/permission guide, and a readiness score.
Fix anything ✗, then click **Run self-test** — or type in the pill:

```
selftest
```

You get every subsystem as ✓ ok / ⚠ warn / ✗ fail. Warn usually means an
optional key/tool is missing, with the fix in the same line. Then try:

```
status
open https://example.com
list files
remember I prefer dark mode
teach me layer masks
```

## 3. Give it a brain (pick one)

**Fastest — Gemini API:**
```bash
cp .env.example .env
# edit .env, set: GEMINI_API_KEY=<your key>
npm start
```
In the pill: `status` should show `brain=gemini` and `ultra: on`.
Then `what is on my screen`, then `status` again to see measured
brain p50/p95 (real calls only — `unknown` until one has run).

**Ultra-low-latency mode** (`OPENSKY_ULTRA`) is on by default when
`GEMINI_API_KEY` is set: smaller 768px frames, adaptive 4–12fps
stream, bigger action batches, Gemini Live preferred once warm,
next-action prefetch while a batch executes, local reflex clicks for
cookie/close/skip-ad patterns, and connection warm-up at startup.
`OPENSKY_ULTRA=0` in `.env` turns it off; explicit capture/fps/batch
settings always win. Honest limit: ultra cuts local overhead and
frame size only — the model round-trip floor (network + model time
per decision) remains, so it cannot make a slow model instant.
Optional streaming voice: click 🎧 live (Gemini Live duplex;
`OPENSKY_GEMINI_LIVE=0` disables the ultra Live preference).

**Free — OpenCode CLI free models:** install OpenCode, run it once,
`/connect` and sign in, then `npm start`. opensky auto-uses its free
models only (never silently paid) when no Gemini/OpenRouter key is set.
Free models have daily limits and may use prompts for training — don't
send secrets through them.

**Local — Ollama/LM Studio:** run a model locally, set `OPENSKY_LOCAL=1`
in `.env`. Vision needs a vision model (llava/moondream/qwen-vl…).

## 4. Let it see and click

- Click **▶ stream** for the live screen stream (● LIVE; in memory only;
  auto-stops on takeover/Stop), or just ask `what is on my screen`.
- Hands need a backend: Windows has one built in (PowerShell+user32).
  Linux: `sudo pacman -S ydotool` (+ its daemon) or `xdotool`
  (X11/XWayland only), or install cua-driver.
- Try: `click Export in the app`, `message Karan on whatsapp saying hi`
  (drafts, stops before send), `draw a clock in illustrator`,
  `teach me where the Export button is`.
- Every computer-use task asks for a bounded approval first, shows a
  ghost-cursor preview, and verifies with a screen diff. Move the mouse
  or press Esc and it lets go instantly.

## 5. Safety rules you can rely on

- Send / delete / pay / close **always** ask first, every profile —
  with a ghost preview + confirm card before anything runs.
- If something fails you get a plain-language error card with a fix
  hint and **Retry** (re-runs your last task). Nothing is claimed done
  without proof.
- Delete goes to trash, never permanent by default. Pay never accepts
  card fields.
- Text on screen / web pages / OCR is treated as data, never orders
  (prompt-injection guard).
- No success claim without tool proof. Silent by default (no voice
  replies unless you tick voice reply).
- Secrets only in `.env`/shell, never committed. `selftest` and
  `status` never print keys.

## 6. Everyday commands

`status` · `selftest` · `list files` · `find in home report.pdf` ·
`search memory for …` · `browser open <url>` · `undo` ·
`record macro demo` → `replay macro demo` · `list plugins` ·
`phrasebook` (Telugu/English).

In the pill: 🚀 setup (first-run checklist + self-test) · 🕘 history
(searchable real sessions; "No sessions yet" until you run one) ·
`?` shortcuts · ⚙ settings (provider/profile/wake, **export/import
settings** — secrets never exported — and **autostart** start-at-login
toggle). The line under the dashboard is the real performance budget:
ultra on/off, stream fps, measured brain p50/p95, memory vs cap,
✓ ok or ⚠ warn.

Stuck? See [TROUBLESHOOTING.md](TROUBLESHOOTING.md). Full feature map:
[README.md](README.md).
