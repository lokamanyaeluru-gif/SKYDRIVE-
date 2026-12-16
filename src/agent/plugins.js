'use strict';
// Plugin system: local JS plugins with manifest, sandboxed-ish via vm.
// Plugin dir: <root>/plugins/<name>/plugin.json + index.js exporting
// {tools:{name:{description,risk,run(args,ctx)}}}. No require/process/fs
// in sandbox; ctx gives only log + approved flag. Risk high = approval.
const fs=require('fs'); const path=require('path'); const vm=require('vm');
function discoverPlugins(root){
  const dir=path.join(root,'plugins'); const out=[];
  if(!fs.existsSync(dir)) return out;
  for(const e of fs.readdirSync(dir,{withFileTypes:true})){
    if(!e.isDirectory()) continue;
    const manifestPath=path.join(dir,e.name,'plugin.json');
    if(!fs.existsSync(manifestPath)) continue;
    try{ const m=JSON.parse(fs.readFileSync(manifestPath,'utf8'));
      out.push({name:m.name||e.name,version:m.version||'0.0.0',
        description:m.description||'',dir:path.join(dir,e.name),
        entry:m.main||'index.js',tools:m.tools||[]});
    }catch(err){ out.push({name:e.name,error:'bad manifest: '+err.message,dir:path.join(dir,e.name)}); }
  }
  return out;
}
function loadPlugin(plugin){
  const code=fs.readFileSync(path.join(plugin.dir,plugin.entry||'index.js'),'utf8');
  const sandbox={module:{exports:{}},exports:{},console:{log:()=>{}},
    setTimeout,clearTimeout,Promise,JSON,Math,Date};
  sandbox.exports=sandbox.module.exports;
  vm.createContext(sandbox);
  new vm.Script(code,{filename:plugin.name+'/index.js'}).runInContext(sandbox,{timeout:2000});
  const exp=sandbox.module.exports;
  if(!exp||typeof exp.tools!=='object') throw new Error('plugin must export {tools:{...}}');
  return exp;
}
async function runPluginTool(root,pluginName,toolName,args,ctx){
  ctx=ctx||{};
  const plugin=discoverPlugins(root).find(p=>p.name===pluginName);
  if(!plugin) return {ok:false,message:'No plugin named "'+pluginName+'" in plugins/.'};
  if(plugin.error) return {ok:false,message:'Plugin broken: '+plugin.error};
  let exp; try{ exp=loadPlugin(plugin); }catch(e){ return {ok:false,message:'Plugin load failed: '+e.message}; }
  const tool=exp.tools[toolName];
  if(!tool||typeof tool.run!=='function') return {ok:false,
    message:`Plugin ${pluginName} has no tool "${toolName}". Tools: ${Object.keys(exp.tools).join(', ')}`};
  if((tool.risk==='high'||tool.risk==='medium')&&ctx.approved!==true)
    return {ok:false,needsApproval:true,message:`Plugin tool ${pluginName}.${toolName} needs approval. Nothing ran.`};
  const logs=[];
  const safeCtx={approved:!!ctx.approved,log:(m)=>logs.push(String(m).slice(0,500))};
  try{ const r=await tool.run(args||{},safeCtx);
    const message=typeof r==='string'?r:(r&&r.message)||JSON.stringify(r);
    return {ok:!(r&&r.ok===false),proof:'plugin:'+pluginName+'.'+toolName,logs,message};
  }catch(e){ return {ok:false,message:'Plugin tool failed: '+e.message}; }
}
module.exports={discoverPlugins,loadPlugin,runPluginTool};
