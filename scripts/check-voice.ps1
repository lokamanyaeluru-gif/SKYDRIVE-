# Check local voice tools for opensky on Windows. Installs nothing.
# Windows PowerShell 5.1 and PowerShell 7 both run this. If script
# execution is blocked, run it like this (no permanent policy change):
#   powershell -ExecutionPolicy Bypass -File .\scripts\check-voice.ps1
$ErrorActionPreference = 'Continue'
foreach ($c in 'node','npm','git','whisper','whisper-cli','faster-whisper','kokoro','piper','ffmpeg') {
  $found = Get-Command $c -ErrorAction SilentlyContinue | Select-Object -First 1
  if ($found) { "found: $c ($($found.Source))" } else { "missing: $c" }
}
""
"Optional: pipx install faster-whisper; Kokoro/Piper only for spoken replies (silent is default)."
"Then set OPENSKY_WHISPER_CMD / OPENSKY_WHISPER_ARGS in .env (see .env.example)."
"Example .env lines (backslashes are literal, no escaping needed):"
"  OPENSKY_WHISPER_CMD=C:\Users\you\.local\bin\faster-whisper.exe"
'  OPENSKY_WHISPER_ARGS=["{file}"]'
