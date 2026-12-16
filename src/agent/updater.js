'use strict';
// Update checks against GitHub releases. Check-only: nothing is downloaded
// or installed here (autoDownload is always false), which matters because
// builds are unsigned until signing certificates are configured — the user
// reviews the release page and installs manually.
//
// electron-updater is optional: it is used only when injected by the caller
// or when running packaged and the package happens to be installed. In dev
// or unpackaged runs checks honestly report themselves disabled instead of
// pretending. No new runtime dependency is required by this module.

function parseRepo(value) {
  const s = String(value || '').trim();
  if (!s) return null;
  const url = s.match(/github\.com[/:]([^/\s]+)\/([^/\s#?]+)/i);
  if (url) return { owner: url[1], repo: url[2].replace(/\.git$/i, '') };
  const plain = s.match(/^([\w.-]+)\/([\w.-]+)$/);
  if (plain) return { owner: plain[1], repo: plain[2].replace(/\.git$/i, '') };
  return null;
}

function updateConfig(env, packageJson) {
  const e = env || {};
  const pkg = packageJson || {};
  const fromEnv = parseRepo(e.OPENSKY_UPDATE_REPO) ||
    (e.OPENSKY_UPDATE_OWNER && e.OPENSKY_UPDATE_REPO_NAME
      ? { owner: String(e.OPENSKY_UPDATE_OWNER), repo: String(e.OPENSKY_UPDATE_REPO_NAME) }
      : null);
  const repoField = typeof pkg.repository === 'string' ? pkg.repository
    : (pkg.repository && pkg.repository.url) || '';
  const target = fromEnv || parseRepo(repoField) || { owner: '', repo: '' };

  const channelRaw = String(e.OPENSKY_UPDATE_CHANNEL || 'latest').trim().toLowerCase();
  const channel = ['latest', 'beta', 'alpha'].includes(channelRaw) ? channelRaw : 'latest';

  const signing = {
    windows: !!(e.CSC_LINK || e.WIN_CSC_LINK),
    mac: !!(e.MAC_CSC_LINK || (e.APPLE_ID && (e.APPLE_APP_SPECIFIC_PASSWORD || e.APPLE_ID_PASSWORD))),
  };
  const toggle = String(e.OPENSKY_UPDATES || '').trim().toLowerCase();
  const explicitlyOff = ['0', 'false', 'no', 'off'].includes(toggle);
  const explicitlyOn = ['1', 'true', 'yes', 'on'].includes(toggle);

  return {
    // Enabled only when we know where releases live (or the user forced it
    // on, in which case checkForUpdates reports the missing repo honestly).
    enabled: !explicitlyOff && (!!target.owner && !!target.repo || explicitlyOn),
    provider: 'github',
    owner: target.owner,
    repo: target.repo,
    channel,
    autoDownload: false,
    // Unsigned until both platforms have signing configured; an unsigned
    // build must never silently self-install.
    unsigned: !(signing.windows && signing.mac),
    signing,
    currentVersion: String(pkg.version || ''),
    allowPrerelease: channel !== 'latest',
  };
}

// -1 / 0 / 1. Handles 'v1.2.3', missing parts, and prerelease ordering
// (1.0.0-beta < 1.0.0, 1.0.0-alpha < 1.0.0-beta < 1.0.0-beta.2).
function compareSemver(a, b) {
  const parse = (v) => {
    const s = String(v == null ? '' : v).trim().replace(/^v/i, '').split('+')[0];
    const [core, pre] = s.split('-', 2);
    const nums = core.split('.').map((n) => {
      const parsed = parseInt(n, 10);
      return Number.isFinite(parsed) ? parsed : 0;
    });
    while (nums.length < 3) nums.push(0);
    return { nums, pre: pre ? pre.split('.') : null };
  };
  const pa = parse(a); const pb = parse(b);
  for (let i = 0; i < 3; i++) {
    if (pa.nums[i] !== pb.nums[i]) return pa.nums[i] < pb.nums[i] ? -1 : 1;
  }
  if (!pa.pre && !pb.pre) return 0;
  if (!pa.pre) return 1;   // release > prerelease
  if (!pb.pre) return -1;
  for (let i = 0; i < Math.max(pa.pre.length, pb.pre.length); i++) {
    if (pa.pre[i] === undefined) return -1;
    if (pb.pre[i] === undefined) return 1;
    const na = Number(pa.pre[i]); const nb = Number(pb.pre[i]);
    const bothNumeric = Number.isFinite(na) && Number.isFinite(nb) &&
      /^\d+$/.test(pa.pre[i]) && /^\d+$/.test(pb.pre[i]);
    if (bothNumeric) { if (na !== nb) return na < nb ? -1 : 1; }
    else if (pa.pre[i] !== pb.pre[i]) return pa.pre[i] < pb.pre[i] ? -1 : 1;
  }
  return 0;
}

function resultBase(config, currentVersion) {
  return {
    ok: false, enabled: config.enabled, provider: 'github',
    owner: config.owner, repo: config.repo, channel: config.channel,
    currentVersion, latestVersion: '', updateAvailable: false,
    autoDownload: false, unsigned: config.unsigned, signing: config.signing,
  };
}

async function checkWithUpdaterImpl(impl, config, currentVersion) {
  const updater = typeof impl === 'function' ? impl() : impl;
  const autoUpdater = updater && (updater.autoUpdater || updater);
  if (!autoUpdater || typeof autoUpdater.checkForUpdates !== 'function') {
    return { ...resultBase(config, currentVersion), reason: 'updater-unavailable',
      message: 'electron-updater is not available in this build.' };
  }
  try { autoUpdater.autoDownload = false; } catch (_) { /* read-only in some builds */ }
  try { autoUpdater.allowPrerelease = config.allowPrerelease; } catch (_) { /* optional */ }
  try {
    if (typeof autoUpdater.setFeedURL === 'function' && config.owner && config.repo) {
      autoUpdater.setFeedURL({ provider: 'github', owner: config.owner,
        repo: config.repo, channel: config.channel });
    }
  } catch (_) { /* feed may already be baked into the packaged app */ }
  const outcome = await autoUpdater.checkForUpdates();
  const info = (outcome && (outcome.updateInfo || outcome)) || {};
  const latestVersion = String(info.version || '').replace(/^v/i, '');
  const updateAvailable = !!latestVersion && compareSemver(latestVersion, currentVersion) > 0;
  return {
    ...resultBase(config, currentVersion),
    ok: true, enabled: true, source: 'electron-updater',
    latestVersion, updateAvailable,
    releaseDate: info.releaseDate || '',
    releaseNotes: typeof info.releaseNotes === 'string' ? info.releaseNotes.slice(0, 2000) : '',
    message: updateAvailable
      ? 'Update ' + latestVersion + ' is available. Download is manual' +
        (config.unsigned ? ' (build is unsigned).' : '.')
      : 'You are on the latest version.',
  };
}

async function checkWithGitHub(config, currentVersion, fetchFn) {
  const doFetch = fetchFn || (typeof fetch === 'function' ? fetch : null);
  if (!doFetch) {
    return { ...resultBase(config, currentVersion), reason: 'no-fetch',
      message: 'No fetch implementation available for the GitHub releases check.' };
  }
  const base = 'https://api.github.com/repos/' +
    encodeURIComponent(config.owner) + '/' + encodeURIComponent(config.repo) + '/releases';
  const url = config.allowPrerelease ? base + '?per_page=10' : base + '/latest';
  const response = await doFetch(url, {
    headers: { accept: 'application/vnd.github+json', 'user-agent': 'opensky-updater' },
  });
  // Accept a real Response or a plain object/array from an injected mock.
  let payload = response;
  if (response && typeof response.json === 'function') {
    if (response.ok === false) {
      return { ...resultBase(config, currentVersion),
        reason: 'github-http-' + (response.status || 'error'),
        message: 'GitHub releases check failed (HTTP ' + (response.status || '?') + ').' };
    }
    payload = await response.json();
  }
  const releases = Array.isArray(payload) ? payload : [payload];
  const usable = releases.filter((r) => r && (r.tag_name || r.name) && !r.draft &&
    (config.allowPrerelease || !r.prerelease));
  usable.sort((x, y) => compareSemver(y.tag_name || y.name, x.tag_name || x.name));
  const release = usable[0];
  if (!release) {
    return { ...resultBase(config, currentVersion), ok: true, enabled: true,
      source: 'github-api', reason: 'no-releases',
      message: 'No published releases found for ' + config.owner + '/' + config.repo + '.' };
  }
  const latestVersion = String(release.tag_name || release.name).replace(/^v/i, '');
  const updateAvailable = compareSemver(latestVersion, currentVersion) > 0;
  return {
    ...resultBase(config, currentVersion),
    ok: true, enabled: true, source: 'github-api',
    latestVersion, updateAvailable,
    releaseUrl: String(release.html_url || ''),
    releaseDate: String(release.published_at || ''),
    prerelease: !!release.prerelease,
    message: updateAvailable
      ? 'Update ' + latestVersion + ' is available. Download is manual' +
        (config.unsigned ? ' (build is unsigned).' : '.')
      : 'You are on the latest version.',
  };
}

// opts: {env, packageJson, currentVersion, updaterImpl, fetchFn, isPackaged,
//        force}. Injected updaterImpl/fetchFn count as "caller wants a real
// check" (tests, packaged app); without them, an unpackaged/dev run reports
// disabled instead of hitting the network from a dev checkout.
async function checkForUpdates(opts) {
  const o = opts || {};
  const env = o.env || process.env;
  const config = updateConfig(env, o.packageJson);
  const currentVersion = String(o.currentVersion || config.currentVersion || '0.0.0')
    .replace(/^v/i, '');
  const injected = !!(o.updaterImpl || o.fetchFn);
  const packaged = o.isPackaged !== undefined ? !!o.isPackaged
    : String(env.OPENSKY_PACKAGED || '') === '1';

  if (!o.force && ['0', 'false', 'no', 'off'].includes(
      String(env.OPENSKY_UPDATES || '').trim().toLowerCase())) {
    return { ...resultBase(config, currentVersion), enabled: false,
      reason: 'disabled-by-env', message: 'Update checks are turned off (OPENSKY_UPDATES=off).' };
  }
  if (!packaged && !injected && !o.force) {
    return { ...resultBase(config, currentVersion), enabled: false,
      reason: 'not-packaged',
      message: 'Update checks are disabled in dev / unpackaged builds. Install a packaged release to get update checks.' };
  }
  if (!config.owner || !config.repo) {
    if (!o.updaterImpl) {
      return { ...resultBase(config, currentVersion), enabled: false,
        reason: 'not-configured',
        message: 'No update repository configured. Set OPENSKY_UPDATE_REPO=owner/repo or package.json "repository".' };
    }
  }
  try {
    if (o.updaterImpl) return await checkWithUpdaterImpl(o.updaterImpl, config, currentVersion);
    if (packaged) {
      // Optional dependency: use it only if the packaged app ships it.
      try {
        const mod = require('electron-updater');
        if (mod && mod.autoUpdater) return await checkWithUpdaterImpl(mod, config, currentVersion);
      } catch (_) { /* not installed: fall through to the GitHub API */ }
    }
    return await checkWithGitHub(config, currentVersion, o.fetchFn);
  } catch (err) {
    return { ...resultBase(config, currentVersion), reason: 'check-failed',
      message: 'Update check failed: ' + String(err && err.message || err).slice(0, 300) };
  }
}

module.exports = { updateConfig, checkForUpdates, compareSemver, parseRepo };
