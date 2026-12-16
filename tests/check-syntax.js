'use strict';
const {execFileSync}=require('child_process'); const fs=require('fs'); const path=require('path');
const root=path.join(__dirname,'..'); let files=[];
(function walk(d){ for(const e of fs.readdirSync(d,{withFileTypes:true})){ if(e.name==='node_modules'||e.name==='.git') continue; const p=path.join(d,e.name); e.isDirectory()?walk(p):(e.name.endsWith('.js')&&files.push(p)); } })(root);
for(const f of files){ execFileSync(process.execPath,['--check',f]); console.log('ok',path.relative(root,f)); }
JSON.parse(fs.readFileSync(path.join(root,'package.json'),'utf8')); console.log('ok package.json');
console.log(`syntax check passed: ${files.length} JS files`);
