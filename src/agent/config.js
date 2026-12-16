'use strict';
const fs = require('fs'); const path = require('path');
// Tiny .env loader (no dependency). Existing shell env always wins.
function loadEnv(root){
  const file = path.join(root, '.env');
  if(!fs.existsSync(file)) return {};
  const loaded = {};
  for(const line of fs.readFileSync(file,'utf8').split(/\r?\n/)){
    const m = line.match(/^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)\s*$/);
    if(!m || line.trim().startsWith('#')) continue;
    let v = m[2].trim();
    if((v.startsWith('"')&&v.endsWith('"'))||(v.startsWith("'")&&v.endsWith("'"))) v = v.slice(1,-1);
    if(process.env[m[1]] === undefined){ process.env[m[1]] = v; loaded[m[1]] = v; }
  }
  return loaded;
}
module.exports = { loadEnv };
