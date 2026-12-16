'use strict';
// v1.0.0 UI static wiring checks: IDs, IPC channels (main+preload+
// renderer), tray labels, docs, version, live-only + minimal-pill rules.
const assert = require('assert');
const fs = require('fs'); const path = require('path');
const root = path.join(__dirname, '..');
const read = (f)=>fs.readFileSync(path.join(root, f), 'utf8');
const html = read('src/renderer/index.html');
const app = read('src/renderer/app.js');
const css = read('src/renderer/styles.css');
const main = read('src/main.js');
const preload = read('src/preload.js');
const readme = read('README.md');
const quick = read('QUICKSTART.md');
const trouble = read('TROUBLESHOOTING.md');
const changelog = read('CHANGELOG.md');
const pkg = JSON.parse(read('package.json'));

// --- version + test script
assert.strictEqual(pkg.version, '1.0.0', 'package.json version is 1.0.0');
assert.ok(pkg.scripts.test.includes('tests/v10-core.js'), 'test script runs v10-core');
assert.ok(pkg.scripts.test.includes('tests/v10-ui.js'), 'test script runs v10-ui');

// --- v1.0 UI element IDs exist in HTML and are wired in app.js
const ids = ['firstrunBtn','firstrunPanel','readinessScore','firstrunList',
  'portalGuide','selfTestBtn','selfTestResult','firstrunRefresh',
  'errorCard','errorTitle','errorText','errorHint','errorRetry','errorDismiss',
  'historyBtn','historyPanel','historySearch','historyList','historyRefresh',
  'helpBtn','shortcutsPanel','shortcutsList','shortcutsClose',
  'settingsExportBtn','settingsImportBtn','settingsImportFile',
  'settingsIoResult','autostartToggle','perfLine','modalRisk','modalPreview',
  // pill core kept
  'pill','dot','pillLabel','pillState','panel','input','sendBtn','micBtn',
  'stopBtn','modal','allowBtn','denyBtn','settingsPanel','streamBtn'];
for(const id of ids){
  assert.ok(html.includes('id="'+id+'"'), 'index.html has #'+id);
  assert.ok(app.includes("$('"+id+"')") || app.includes('getElementById'),
    'app.js wires #'+id);
}
assert.ok(html.includes('Run self-test'), 'self-test button label');
assert.ok(html.includes('No sessions yet'), 'honest empty history state');
assert.ok(html.includes('? shortcuts'), 'shortcuts help button');
assert.ok(app.includes("e.key==='?'"), '? key opens shortcuts help');
assert.ok(app.includes('errorRetry') && app.includes('lastTask'),
  'Retry re-runs the last task');
assert.ok(app.includes('copy install hint'), 'install-hint copy buttons');
assert.ok(app.includes('Ghost preview'), 'risky ghost preview in confirm card');
assert.ok(app.includes('riskyKind'), 'send/delete/pay/close classification');
for(const kind of ['send','delete','pay','close'])
  assert.ok(app.includes("'"+kind+"'"), 'risky kind '+kind);
assert.ok(app.includes('budget ') && app.includes('fps') &&
  app.includes('brain') && app.includes('memory'),
  'performance budget line: fps, brain ms, memory, ok/warn');
assert.ok(app.includes('No sessions yet'), 'renderer empty history state');
assert.ok(app.includes('brain not configured — add GEMINI_API_KEY or install OpenCode'),
  'honest brain-not-configured state');

// --- IPC channels: handler in main, bridge in preload, use in renderer
const channels = {
  'opensky:firstrun_status':'firstrunStatus',
  'opensky:self_test':'selfTest',
  'opensky:error_explain':'errorExplain',
  'opensky:history_list':'historyList',
  'opensky:settings_export':'settingsExport',
  'opensky:settings_import':'settingsImport',
  'opensky:autostart_get':'autostartGet',
  'opensky:autostart_set':'autostartSet',
  'opensky:preview_risky':'previewRisky',
  'opensky:perf_budget':'perfBudget',
};
for(const [chan, fn] of Object.entries(channels)){
  assert.ok(main.includes("ipcMain.handle('"+chan+"'"), 'main handles '+chan);
  assert.ok(preload.includes("'"+chan+"'"), 'preload bridges '+chan);
  assert.ok(app.includes('window.opensky.'+fn), 'renderer calls '+fn);
}
assert.ok(main.includes("webContents.send('opensky:ui_action'"), 'tray sends ui_action');
assert.ok(preload.includes("'opensky:ui_action'"), 'preload bridges ui_action');
assert.ok(app.includes('onUiAction'), 'renderer handles tray actions');

// --- defensive core wiring (UI works if core modules absent)
for(const mod of ['firstrun','errors','history','backup','preview','autostart']){
  assert.ok(main.includes("optionalRequire('"+mod+"')"),
    'main defensively loads '+mod+'.js');
}
assert.ok(main.includes('MODULE_NOT_FOUND'), 'missing core module falls back');
assert.ok(main.includes('firstrunFallback') && main.includes('previewFallback') &&
  main.includes('explainErrorFallback') && main.includes('historyFallback'),
  'real fallbacks exist for firstrun/preview/errors/history');
assert.ok(main.includes('stripSecrets'), 'settings export strips secrets');
assert.ok(main.includes('previewRisky(step)'), 'ghost preview before approval/execution');
assert.ok(main.includes('recordHistory('), 'real runs recorded to history');

// --- tray menu complete
for(const label of ['Show / hide opensky','Start / stop stream','Run self-test',
    'First-run setup','Session history','Settings','Keyboard shortcuts',
    'Check for updates','Stop (let go)','Quit opensky'])
  assert.ok(main.includes("label:'"+label+"'"), 'tray label: '+label);

// --- LIVE ONLY: no invented/demo data presented as real in UI or docs
const runtime = html + app + readme + quick;
assert.ok(!/demo data|sample data|fake data|mock data|lorem ipsum|placeholder metric/i
  .test(runtime), 'no demo/sample/fake/mock data in UI/docs runtime');
assert.ok(!html.includes('<option>mock</option>'), 'no mock provider option in UI');
for(const doc of [readme, quick]){
  assert.ok(doc.includes('OPENSKY_LIVE_ONLY=1'), 'docs: live-only default');
  assert.ok(doc.includes('OPENSKY_ALLOW_MOCK=1'), 'docs: mock is dev-only opt-in');
}
assert.ok(main.includes('OPENSKY_LIVE_ONLY=1') && main.includes('OPENSKY_ALLOW_MOCK'),
  'first-run checklist reports live-only state from real env');

// --- MINIMAL pill: matte, one dot, one accent, no gradient/glow/rainbow
assert.ok(!/gradient|backdrop-filter|conic|blur\(|box-shadow:\s*0 0 \d+px/i.test(css),
  'no gradient/glow/blur CSS');
assert.ok(css.includes('--bg:#111113') && css.includes('--bg:#ffffff'),
  'matte black (dark) / white (light) pill');
assert.ok(css.includes('#dot{width:8px'), 'one small status dot');
assert.ok((css.match(/--accent:/g)||[]).length===2,
  'one accent colour (dark + light value)');
assert.ok(!/animation:[^;]*spin|hue-rotate|scale\(1\.[0-9]/i.test(css),
  'calm animations only, no spin/bounce');
assert.ok(css.includes('prefers-reduced-motion'), 'reduced-motion kept');
assert.ok(html.includes('aria-label="opensky agent, activate to open panel"'),
  'pill ARIA kept');
assert.ok(app.includes("e.key==='Enter'") && app.includes('Escape'),
  'keyboard paths kept');

// --- docs: 1.0.0 release candidate, honest parity, minimal pill
for(const [name, doc] of [['README',readme],['QUICKSTART',quick],
    ['TROUBLESHOOTING',trouble],['CHANGELOG',changelog]]){
  assert.ok(/1\.0\.0|v1\.0/.test(doc), name+' mentions 1.0.0');
}
assert.ok(/minimal/i.test(readme) && /matte/i.test(readme),
  'README describes minimal matte pill');
assert.ok(!/Dynamic Island style: glassmorphism|gradient-glow listening/i.test(readme),
  'README no longer sells the overdone pill');
assert.ok(/release candidate/i.test(readme+changelog), 'RC status stated');
assert.ok(/parity/i.test(readme) && /not yet|untested|real-hardware/i.test(readme),
  'honest parity table / hardware caveat kept');
for(const topic of ['first-run','self-test','history','autostart','shortcuts'])
  assert.ok(new RegExp(topic,'i').test(readme+quick),
    'docs cover '+topic);

console.log('v10-ui: all static wiring checks passed');
