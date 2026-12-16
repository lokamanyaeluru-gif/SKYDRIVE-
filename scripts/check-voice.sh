#!/usr/bin/env bash
# Check local voice tools for opensky. Installs nothing.
set -u
for c in whisper whisper-cli faster-whisper kokoro piper ffmpeg parec; do
  if command -v "$c" >/dev/null 2>&1; then echo "found: $c ($(command -v "$c"))";
  else echo "missing: $c"; fi
done
echo
echo "Optional local voice (Omarchy):"
echo "  pipx install faster-whisper   # or whisper.cpp via your package manager"
echo "  # Kokoro/Piper TTS only if you want spoken replies; silent is default."
echo "Then set OPENSKY_WHISPER_CMD / OPENSKY_WHISPER_ARGS in .env (see .env.example)."
