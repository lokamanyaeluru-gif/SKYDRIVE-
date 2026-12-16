'use strict';
// Verify electron-builder config without running a build (CI + local).
const fs = require('fs'); const path = require('path');
const root = path.join(__dirname, '..');
const pkg = JSON.parse(fs.readFileSync(path.join(root,'package.json'),'utf8'));
const errors = [];
if(!pkg.build) errors.push('package.json build config missing');
else {
  if(!pkg.build.appId) errors.push('build.appId missing');
  if(!pkg.build.productName) errors.push('build.productName missing');
  const win = pkg.build.win && pkg.build.win.target;
  const linux = pkg.build.linux && pkg.build.linux.target;
  if(!win || !win.includes('nsis')) errors.push('build.win.target must include nsis');
  if(!linux || !linux.includes('AppImage')) errors.push('build.linux.target must include AppImage');
  for(const f of (pkg.build.files||[])){
    const base = f.replace(/\/\*\*.*$/,'').replace(/\*.*$/,'');
    if(base && !fs.existsSync(path.join(root, base)))
      errors.push('build.files entry missing on disk: '+f);
  }
}
for(const s of ['dist:win','dist:linux','pack'])
  if(!pkg.scripts || !pkg.scripts[s]) errors.push('script missing: '+s);
if(!fs.existsSync(path.join(root,'.github/workflows/build.yml')))
  errors.push('.github/workflows/build.yml missing');
if(errors.length){ console.error('builder config INVALID:\n- '+errors.join('\n- ')); process.exit(1); }
console.log(`builder config ok: ${pkg.name} v${pkg.version} win=nsis linux=AppImage appId=${pkg.build.appId}`);
