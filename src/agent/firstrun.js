'use strict';
// First-run dependency + permission checker (v1.0). Reports only real,
// detected state (injected which/platform/env for tests): what is found,
// what is missing, a copyable install command per OS, portal/permission
// guides, a readiness score and a plain-language summary. It installs
// nothing and never claims a tool exists when which() did not find it.
const liveOnly = require('./live-only');

// commands: per-platform binary names to probe (any one found = present).
// install: copyable commands; null = no package-manager route, see note.
const DEPENDENCIES = [
  { id: 'node', label: 'Node.js 18+', level: 'required',
    purpose: 'runtime for opensky itself',
    commands: { linux: ['node'], win32: ['node'], darwin: ['node'] },
    install: {
      linux: [{ manager: 'pacman', command: 'sudo pacman -S nodejs npm' },
              { manager: 'apt', command: 'sudo apt install nodejs npm' }],
      win32: [{ manager: 'winget', command: 'winget install OpenJS.NodeJS.LTS' },
              { manager: 'scoop', command: 'scoop install nodejs-lts' }],
      darwin: [{ manager: 'brew', command: 'brew install node' }] } },
  { id: 'electron', label: 'Electron', level: 'required',
    purpose: 'the pill window / desktop shell',
    commands: { linux: ['electron'], win32: ['electron'], darwin: ['electron'] },
    install: {
      linux: [{ manager: 'npm', command: 'npm install' }],
      win32: [{ manager: 'npm', command: 'npm install' }],
      darwin: [{ manager: 'npm', command: 'npm install' }] },
    note: 'Installed with the project (npm install) or bundled in the packaged app; it does not need to be on PATH.' },
  { id: 'opencode', label: 'OpenCode CLI', level: 'recommended',
    purpose: 'free-model brain (no API key needed after /connect)',
    commands: { linux: ['opencode'], win32: ['opencode'], darwin: ['opencode'] },
    install: {
      linux: [{ manager: 'npm', command: 'npm install -g opencode-ai' },
              { manager: 'pacman', command: 'sudo pacman -S opencode' }],
      win32: [{ manager: 'scoop', command: 'scoop install opencode' },
              { manager: 'npm', command: 'npm install -g opencode-ai' }],
      darwin: [{ manager: 'brew', command: 'brew install opencode' },
               { manager: 'npm', command: 'npm install -g opencode-ai' }] },
    note: 'After installing run `opencode` once and `/connect` to enable free models. A provider API key or local model can replace it.' },
  { id: 'cua-driver', label: 'cua-driver', level: 'optional',
    purpose: 'computer-use hands (click/type) backend',
    commands: { linux: ['cua-driver'], win32: ['cua-driver'], darwin: ['cua-driver'] },
    install: {
      linux: [{ manager: 'note', command: null }],
      win32: [{ manager: 'note', command: null }],
      darwin: [{ manager: 'note', command: null }] },
    note: 'Install from the cua-driver project releases and put it on PATH, or set OPENSKY_CUA_CMD. Linux can use ydotool/xdotool instead; Windows has a built-in fallback.' },
  { id: 'ydotool-xdotool', label: 'ydotool / xdotool', level: 'optional',
    purpose: 'Linux hands fallback (ydotool = Wayland, xdotool = X11/XWayland)',
    platforms: ['linux'],
    commands: { linux: ['ydotool', 'xdotool'] },
    install: {
      linux: [{ manager: 'pacman', command: 'sudo pacman -S ydotool xdotool' },
              { manager: 'apt', command: 'sudo apt install ydotool xdotool' }] },
    note: 'ydotool also needs its daemon: `systemctl --user enable --now ydotool` (or ydotoold) and access to /dev/uinput.' },
  { id: 'tesseract', label: 'Tesseract OCR', level: 'optional',
    purpose: 'reads on-screen text to ground clicks',
    commands: { linux: ['tesseract'], win32: ['tesseract'], darwin: ['tesseract'] },
    install: {
      linux: [{ manager: 'pacman', command: 'sudo pacman -S tesseract' },
              { manager: 'apt', command: 'sudo apt install tesseract-ocr' }],
      win32: [{ manager: 'winget', command: 'winget install UB-Mannheim.TesseractOCR' },
              { manager: 'scoop', command: 'scoop install tesseract' }],
      darwin: [{ manager: 'brew', command: 'brew install tesseract' }] } },
  { id: 'agent-browser', label: 'agent-browser', level: 'optional',
    purpose: 'browser automation (snapshot/click/fill)',
    commands: { linux: ['agent-browser'], win32: ['agent-browser'], darwin: ['agent-browser'] },
    install: {
      linux: [{ manager: 'npm', command: 'npm install -g agent-browser' }],
      win32: [{ manager: 'npm', command: 'npm install -g agent-browser' }],
      darwin: [{ manager: 'npm', command: 'npm install -g agent-browser' }] } },
  { id: 'ollama', label: 'Ollama', level: 'optional',
    purpose: 'local models (offline brain/vision)',
    commands: { linux: ['ollama'], win32: ['ollama'], darwin: ['ollama'] },
    install: {
      linux: [{ manager: 'pacman', command: 'sudo pacman -S ollama' },
              { manager: 'apt', command: 'curl -fsSL https://ollama.com/install.sh | sh' }],
      win32: [{ manager: 'winget', command: 'winget install Ollama.Ollama' },
              { manager: 'scoop', command: 'scoop install ollama' }],
      darwin: [{ manager: 'brew', command: 'brew install ollama' }] } },
  { id: 'ffmpeg', label: 'ffmpeg', level: 'optional',
    purpose: 'audio/video conversion for voice and clips',
    commands: { linux: ['ffmpeg'], win32: ['ffmpeg'], darwin: ['ffmpeg'] },
    install: {
      linux: [{ manager: 'pacman', command: 'sudo pacman -S ffmpeg' },
              { manager: 'apt', command: 'sudo apt install ffmpeg' }],
      win32: [{ manager: 'winget', command: 'winget install Gyan.FFmpeg' },
              { manager: 'scoop', command: 'scoop install ffmpeg' }],
      darwin: [{ manager: 'brew', command: 'brew install ffmpeg' }] } },
  { id: 'git', label: 'git', level: 'optional',
    purpose: 'code agent / repo work',
    commands: { linux: ['git'], win32: ['git'], darwin: ['git'] },
    install: {
      linux: [{ manager: 'pacman', command: 'sudo pacman -S git' },
              { manager: 'apt', command: 'sudo apt install git' }],
      win32: [{ manager: 'winget', command: 'winget install Git.Git' },
              { manager: 'scoop', command: 'scoop install git' }],
      darwin: [{ manager: 'brew', command: 'brew install git' }] } },
];
const WEIGHT = { required: 3, recommended: 2, optional: 1 };

function defaultWhich(platform, env) {
  return (cmd) => require('../adapters').which(cmd, { platform, env });
}

function checkDependencies(opts) {
  opts = opts || {};
  const platform = opts.platform || process.platform;
  const env = opts.env || process.env;
  const which = opts.which || opts.whichFn || defaultWhich(platform, env);
  const electronVersion = opts.electronVersion !== undefined
    ? opts.electronVersion : (process.versions && process.versions.electron);
  const nodeVersion = opts.nodeVersion || process.version;

  const dependencies = DEPENDENCIES.map(dep => {
    const applicable = !dep.platforms || dep.platforms.includes(platform);
    const installCommands = (dep.install && dep.install[platform]) || [];
    const base = { id: dep.id, label: dep.label, level: dep.level,
      purpose: dep.purpose, note: dep.note || null, installCommands,
      // Convenience for UI copy buttons (same data, string form).
      copyCommand: (installCommands.find(c => c.command) || {}).command || null,
      installHint: installCommands.filter(c => c.command)
        .map(c => c.manager + ': ' + c.command).join('  ·  ') };
    if (!applicable)
      return { ...base, status: 'not-applicable', ok: false, found: null, command: null };
    if (dep.id === 'electron' && electronVersion)
      return { ...base, status: 'found', ok: true, found: 'electron ' + electronVersion,
        command: 'electron', via: 'runtime' };
    if (dep.id === 'node' && nodeVersion &&
        Number(String(nodeVersion).replace(/^v/, '').split('.')[0]) >= 18 &&
        opts.nodeVersion !== null && !opts.which && !opts.whichFn)
      return { ...base, status: 'found', ok: true, found: 'node ' + nodeVersion,
        command: 'node', via: 'runtime' };
    let found = null, command = null;
    for (const cmd of (dep.commands[platform] || [])) {
      try { found = which(cmd); } catch (_) { found = null; }
      if (found) { command = cmd; break; }
    }
    return { ...base, status: found ? 'found' : 'missing', ok: !!found,
      found: found || null, command: command || (dep.commands[platform] || [])[0] || null };
  });

  // Brain readiness: presence only, never key values.
  const byId = Object.fromEntries(dependencies.map(d => [d.id, d]));
  const brain = {
    opencode: byId.opencode.status === 'found',
    geminiKey: !!env.GEMINI_API_KEY,
    openrouterKey: !!env.OPENROUTER_API_KEY,
    openaiKey: !!env.OPENAI_API_KEY,
    local: !!(env.OPENSKY_LOCAL_MODEL || env.OPENSKY_LOCAL_BASE_URL ||
      ['1', 'on', 'true'].includes(String(env.OPENSKY_LOCAL || '').toLowerCase())),
    ollama: byId.ollama.status === 'found',
  };
  brain.configured = brain.opencode || brain.geminiKey || brain.openrouterKey ||
    brain.openaiKey || brain.local;

  let earned = 0, possible = 0;
  for (const d of dependencies) {
    if (d.status === 'not-applicable') continue;
    possible += WEIGHT[d.level];
    if (d.status === 'found') earned += WEIGHT[d.level];
  }
  const score = possible ? Math.round(earned / possible * 100) : 0;
  const blockers = dependencies
    .filter(d => d.level === 'required' && d.status === 'missing')
    .map(d => d.id);
  if (!brain.configured) blockers.push('brain');
  const missing = dependencies.filter(d => d.status === 'missing').map(d => d.id);
  const level = blockers.length ? 'setup-needed'
    : score >= 85 ? 'ready' : 'mostly-ready';
  const mode = liveOnly.mode(env);

  const summary = blockers.length
    ? `Not ready yet (${score}%). Missing: ${blockers.join(', ')}. ` +
      (brain.configured ? '' :
        'No live brain is configured, so opensky will show a setup error instead of faking replies. ') +
      'Install commands are listed per item below.'
    : level === 'ready'
      ? `Ready (${score}%). A live brain is configured and the core tools are present.` +
        (missing.length ? ` Optional extras missing: ${missing.join(', ')}.` : '')
      : `Mostly ready (${score}%). Core works; optional extras missing: ${missing.join(', ') || 'none'}.`;

  return {
    platform, score, level, summary, blockers, missing,
    dependencies, brain,
    liveOnly: mode,
    permissions: permissionGuides(platform, env),
    checkedAt: new Date().toISOString(),
  };
}

// Per-OS portal/permission guides. Steps are guidance only — opensky
// cannot grant OS permissions for the user.
function permissionGuides(platform, env) {
  env = env || process.env;
  platform = platform || process.platform;
  if (platform === 'linux') {
    const wayland = /wayland/i.test(String(env.XDG_SESSION_TYPE || '')) ||
      !!env.WAYLAND_DISPLAY;
    const hyprland = !!env.HYPRLAND_INSTANCE_SIGNATURE ||
      /hyprland/i.test(String(env.XDG_CURRENT_DESKTOP || ''));
    return [
      { id: 'screen-portal', title: 'Screen capture (Wayland portal)',
        applies: wayland,
        steps: [
          'Install a portal backend: xdg-desktop-portal plus the one for your compositor' +
            (hyprland ? ' (Hyprland: xdg-desktop-portal-hyprland)' :
             ' (xdg-desktop-portal-wlr / -gtk / -kde as appropriate)') +
            ' — e.g. `sudo pacman -S xdg-desktop-portal xdg-desktop-portal-hyprland` or `sudo apt install xdg-desktop-portal xdg-desktop-portal-wlr`.',
          'Restart the portal: `systemctl --user restart xdg-desktop-portal` (log out/in if it still fails).',
          'When opensky first captures the screen, approve the system screen-share picker; the choice is remembered per session.',
          'On X11 sessions no portal is needed; xdotool works directly.',
        ] },
      { id: 'input', title: 'Click/type input (ydotool/uinput)',
        applies: true,
        steps: [
          'Install ydotool (Wayland) or xdotool (X11): `sudo pacman -S ydotool` / `sudo apt install ydotool`.',
          'Enable the daemon: `systemctl --user enable --now ydotool` (service name may be ydotoold on some distros).',
          'If /dev/uinput is permission-denied, add your user to the input group: `sudo usermod -aG input $USER`, then log out and back in.',
          'cua-driver, when installed, is preferred and needs none of this.',
        ] },
      { id: 'microphone', title: 'Microphone',
        applies: true,
        steps: ['Allow mic access when the OS/Electron prompts; check PipeWire/PulseAudio input device if voice hears nothing.'] },
    ];
  }
  if (platform === 'win32') {
    return [
      { id: 'microphone', title: 'Microphone privacy',
        applies: true,
        steps: [
          'Settings → Privacy & security → Microphone: turn on "Microphone access" and "Let desktop apps access your microphone" (opens via ms-settings:privacy-microphone).',
          'If voice still hears nothing, check the default input device in Settings → System → Sound.',
        ] },
      { id: 'screen', title: 'Screen capture',
        applies: true,
        steps: [
          'No special permission is normally needed on Windows; if capture is black, turn off hardware-accelerated GPU scheduling for the target app or run opensky unpackaged once to compare.',
          'Some DRM/protected windows capture as black by design — that is honest, not a bug.',
        ] },
      { id: 'input', title: 'Click/type input',
        applies: true,
        steps: [
          'Built-in PowerShell/user32 fallback works without installs; cua-driver is preferred when present.',
          'Windows may block synthetic input into elevated (admin) windows unless opensky also runs elevated — avoid running as admin unless needed.',
        ] },
    ];
  }
  if (platform === 'darwin') {
    return [
      { id: 'screen-recording', title: 'Screen Recording permission',
        applies: true,
        steps: [
          'System Settings → Privacy & Security → Screen Recording: enable opensky (or your terminal in dev).',
          'Quit and reopen opensky after granting — macOS only applies it on relaunch.',
        ] },
      { id: 'accessibility', title: 'Accessibility permission (click/type)',
        applies: true,
        steps: [
          'System Settings → Privacy & Security → Accessibility: enable opensky so it can click and type.',
          'Also enable it under Automation if macOS prompts when controlling another app.',
        ] },
      { id: 'microphone', title: 'Microphone permission',
        applies: true,
        steps: ['System Settings → Privacy & Security → Microphone: enable opensky for voice input.'] },
    ];
  }
  return [{ id: 'unknown-os', title: 'Permissions', applies: true,
    steps: ['Unknown platform: grant screen capture, microphone and input-control permissions when the OS prompts.'] }];
}

function formatReport(report) {
  const icon = { found: '✓', missing: '✗', 'not-applicable': '○' };
  const lines = [`First-run check (${report.platform}): ${report.summary}`];
  for (const d of report.dependencies) {
    lines.push(`${icon[d.status]} ${d.label} [${d.level}] — ${d.purpose}` +
      (d.status === 'found' ? ` (${d.found})` : d.status === 'missing' ? ' — MISSING' : ' — n/a on this OS'));
    if (d.status === 'missing') {
      for (const c of d.installCommands)
        if (c.command) lines.push(`    install (${c.manager}): ${c.command}`);
      if (d.note) lines.push('    note: ' + d.note);
    }
  }
  const b = report.brain;
  lines.push(`Brain: ${b.configured ? 'configured' : 'NOT configured'} ` +
    `(opencode=${b.opencode} geminiKey=${b.geminiKey} openrouterKey=${b.openrouterKey} ` +
    `openaiKey=${b.openaiKey} local=${b.local})`);
  lines.push(`Live-only: ${report.liveOnly.liveOnly ? 'ON (no mock/fake data)' : 'OFF — mock explicitly allowed by OPENSKY_ALLOW_MOCK=1'}`);
  for (const g of report.permissions.filter(g => g.applies))
    lines.push(`Permission — ${g.title}:\n` + g.steps.map(s => '  - ' + s).join('\n'));
  return lines.join('\n');
}

module.exports = { DEPENDENCIES, checkDependencies, permissionGuides, formatReport };
