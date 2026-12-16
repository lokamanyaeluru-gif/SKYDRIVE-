'use strict';
// Memory = plain markdown files (pattern only; no third-party code vendored).
const fs = require('fs'); const path = require('path');
function memoryFile(root){ return path.join(root,'memory','MEMORY.md'); }
function remember(root, text){
  const f = memoryFile(root); fs.mkdirSync(path.dirname(f),{recursive:true});
  fs.appendFileSync(f, `- ${new Date().toISOString().slice(0,10)}: ${String(text).trim()}\n`);
  return 'Saved to memory/MEMORY.md';
}
function recall(root){
  const f = memoryFile(root);
  if(!fs.existsSync(f)) return 'Memory is empty so far.';
  const lines = fs.readFileSync(f,'utf8').trim().split('\n').filter(Boolean);
  return lines.slice(-20).join('\n') || 'Memory is empty so far.';
}
module.exports = { remember, recall, memoryFile };
