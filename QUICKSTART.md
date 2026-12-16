# opensky quickstart

opensky is a floating-pill desktop agent for Linux and Windows. You talk
or type, it plans and does the task, stops and asks before
sending/deleting/paying, and lets go the moment you move the mouse or
press Esc. It runs with **no API key** (mock planner); a brain key makes
it smart.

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

A small pill appears. Click it (or Ctrl+Alt+Space) to expand.

## 2. Check everything works

In the pill, type:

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
In the pill: `status` should show `brain=gemini`. Then
`what is on my screen`, then `status` again to see measured brain ms.
Optional streaming: `OPENSKY_GEMINI_LIVE=1` in `.env`, restart, click
🎧 live.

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

- Send / delete / pay **always** ask first, every profile.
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
`phrasebook` (Telugu/English) · ⚙ settings for provider/profile/wake.

Stuck? See [TROUBLESHOOTING.md](TROUBLESHOOTING.md). Full feature map:
[README.md](README.md).
