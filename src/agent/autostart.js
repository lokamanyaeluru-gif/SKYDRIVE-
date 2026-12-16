'use strict';
// Autostart / launch-at-login (v1.0), honest per OS:
//  - Linux: ~/.config/autostart/opensky.desktop (file write)
//  - macOS: ~/Library/LaunchAgents/io.opensky.app.plist (file write;
//    launchctl command returned for immediate load, not run for you)
//  - Windows: Startup-folder opensky.cmd (file write) plus the HKCU Run
//    registry command string, returned copyable and only executed when
//    the caller injects runFn + useRegistry. Nothing here silently
//    edits the registry. Home/exec are injectable so tests write only
//    into temp dirs. Callers gate enable/disable behind approval.
const fs = require('fs'); const path = require('path'); const os = require('os');

const APP_ID = 'io.opensky.app';

function spec(opts) {
  opts = opts || {};
  return {
    platform: opts.platform || process.platform,
    home: opts.home || os.homedir(),
    execPath: opts.execPath || process.execPath,
    args: Array.isArray(opts.args) ? opts.args.map(String) : [],
    appName: opts.appName || 'opensky',
  };
}
function quoteArg(a, platform) {
  const s = String(a);
  if (platform === 'win32') return '"' + s.replace(/"/g, '""') + '"';
  return '"' + s.replace(/(["$`\\])/g, '\\$1') + '"';
}
function commandLine(s) {
  return [s.execPath, ...s.args].map(a => quoteArg(a, s.platform)).join(' ');
}
function autostartPath(s) {
  if (s.platform === 'linux')
    return path.join(s.home, '.config', 'autostart', 'opensky.desktop');
  if (s.platform === 'darwin')
    return path.join(s.home, 'Library', 'LaunchAgents', APP_ID + '.plist');
  if (s.platform === 'win32')
    // path.join (not win32.join) so injected-home tests on Linux/macOS
    // write under the temp home instead of a literal-backslash filename;
    // on Windows path.join is win32 joining anyway.
    return path.join(s.home, 'AppData', 'Roaming', 'Microsoft',
      'Windows', 'Start Menu', 'Programs', 'Startup', 'opensky.cmd');
  return null;
}
function desktopFile(s) {
  return ['[Desktop Entry]', 'Type=Application', 'Name=' + s.appName,
    'Comment=opensky desktop agent', 'Exec=' + commandLine(s),
    'Terminal=false', 'X-GNOME-Autostart-enabled=true', ''].join('\n');
}
function xmlEscape(t) {
  return String(t).replace(/&/g, '&amp;').replace(/</g, '&lt;')
    .replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}
function launchAgentPlist(s) {
  const argv = [s.execPath, ...s.args]
    .map(a => '    <string>' + xmlEscape(a) + '</string>').join('\n');
  return ['<?xml version="1.0" encoding="UTF-8"?>',
    '<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">',
    '<plist version="1.0">', '<dict>',
    '  <key>Label</key>', '  <string>' + APP_ID + '</string>',
    '  <key>ProgramArguments</key>', '  <array>', argv, '  </array>',
    '  <key>RunAtLoad</key>', '  <true/>',
    '</dict>', '</plist>', ''].join('\n');
}
function startupCmd(s) {
  return '@echo off\r\nstart "" ' + commandLine(s) + '\r\n';
}
function registryCommands(s) {
  const runKey = 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Run';
  return {
    add: `reg add "${runKey}" /v opensky /t REG_SZ /d "${commandLine(s).replace(/"/g, '\\"')}" /f`,
    remove: `reg delete "${runKey}" /v opensky /f`,
    query: `reg query "${runKey}" /v opensky`,
  };
}
function fileContent(s) {
  if (s.platform === 'linux') return desktopFile(s);
  if (s.platform === 'darwin') return launchAgentPlist(s);
  if (s.platform === 'win32') return startupCmd(s);
  return null;
}

function status(opts) {
  const s = spec(opts);
  const file = autostartPath(s);
  if (!file) return { ok: false, platform: s.platform, enabled: false,
    message: `Autostart is not supported on ${s.platform}.` };
  const exists = fs.existsSync(file);
  return { ok: true, platform: s.platform, enabled: exists, path: file,
    method: s.platform === 'win32' ? 'startup-folder'
      : s.platform === 'darwin' ? 'launchagent' : 'xdg-autostart',
    ...(s.platform === 'win32' ? { registry: registryCommands(s) } : {}),
    message: exists
      ? `Autostart is ON (${file}).`
      : `Autostart is OFF (no ${file}).` };
}

function enable(opts) {
  opts = opts || {};
  const s = spec(opts);
  const file = autostartPath(s);
  if (!file || !s.execPath)
    return { ok: false, platform: s.platform, enabled: false,
      message: `Cannot enable autostart on ${s.platform} without an executable path. Nothing was written.` };
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, fileContent(s));
  const out = { ok: true, platform: s.platform, enabled: true, path: file,
    method: status(opts).method, applied: 'file-written',
    message: `Autostart enabled: wrote ${file}. It takes effect at next login.` };
  if (s.platform === 'darwin')
    out.loadCommand = `launchctl load "${file}"`;
  if (s.platform === 'win32') {
    out.registry = registryCommands(s);
    if (opts.useRegistry && typeof opts.runFn === 'function') {
      const r = opts.runFn(out.registry.add);
      out.registryApplied = !!(r && r.ok);
      out.message += out.registryApplied
        ? ' Registry Run entry also added via the injected runner.'
        : ' Registry command was NOT applied (runner failed); Startup folder entry is in place.';
    } else {
      out.message += ' Registry was not touched; copyable reg command included if you prefer that route.';
    }
  }
  return out;
}

function disable(opts) {
  opts = opts || {};
  const s = spec(opts);
  const file = autostartPath(s);
  if (!file) return { ok: false, platform: s.platform, enabled: false,
    message: `Autostart is not supported on ${s.platform}.` };
  let removed = false;
  try { fs.unlinkSync(file); removed = true; } catch (_) { /* not present */ }
  const out = { ok: true, platform: s.platform, enabled: false, path: file,
    removed,
    message: removed ? `Autostart disabled: removed ${file}.`
      : 'Autostart was already off; nothing to remove.' };
  if (s.platform === 'darwin') out.loadCommand = `launchctl unload "${file}"`;
  if (s.platform === 'win32') out.registry = registryCommands(s);
  return out;
}

module.exports = { APP_ID, status, enable, disable, autostartPath,
  desktopFile, launchAgentPlist, startupCmd, registryCommands, commandLine };
