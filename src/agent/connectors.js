'use strict';
// Send/delete/pay connectors. Approval is mandatory (ctx.approved must be
// true — main sets it only after the approval modal). Routing:
//  1. MCP tool if configured: OPENSKY_<ACTION>_MCP="server:tool" or
//     OPENSKY_CONNECTOR_MCP="server" + OPENSKY_<ACTION>_MCP_TOOL.
//  2. Webhook: OPENSKY_<ACTION>_WEBHOOK_URL or OPENSKY_WEBHOOK_URL,
//     POST JSON, proof = HTTP 2xx + response id (or status).
//  3. Delete only: OS trash via ctx.trashItem (Electron shell.trashItem),
//     else move into workspace .trash/ — never permanent by default.
//  4. Otherwise honest not-connected. Pay never accepts card fields.
const fs = require('fs'); const path = require('path');
const adapters = require('../adapters');

const ACTIONS = ['send','delete','pay'];
function connectorConfig(action, env){
  env = env || process.env;
  const up = action.toUpperCase();
  let mcpServer = null, mcpTool = null;
  const spec = env[`OPENSKY_${up}_MCP`];
  if(spec && spec.includes(':')) [mcpServer, mcpTool] = spec.split(/:(.+)/).filter(Boolean);
  else if(env.OPENSKY_CONNECTOR_MCP){
    mcpServer = env.OPENSKY_CONNECTOR_MCP;
    mcpTool = env[`OPENSKY_${up}_MCP_TOOL`] || action;
  }
  const webhook = env[`OPENSKY_${up}_WEBHOOK_URL`] || env.OPENSKY_WEBHOOK_URL || null;
  return {action, mcpServer, mcpTool, webhook,
    configured: !!(mcpServer || webhook || action==='delete')};
}
function connectorStatus(env){
  return ACTIONS.map(a=>{
    const c = connectorConfig(a, env);
    const via = c.mcpServer ? `MCP ${c.mcpServer}.${c.mcpTool}`
      : c.webhook ? 'webhook (env URL)'
      : a==='delete' ? 'OS trash / workspace .trash (never permanent)'
      : 'not connected';
    return `${a}: ${via}`;
  }).join('\n');
}
const CARD_FIELD = /\b(card|cardnumber|card_number|cvv|cvc|expiry|exp_month|exp_year|iban|account_number|routing)\b/i;
function payloadFor(step){
  const {action, risk, label, ...rest} = step || {};
  return {action, text: step.text || step.message || step.instruction || '',
    to: step.to || step.chat || null, subject: step.subject || null,
    amount: step.amount || null, currency: step.currency || null,
    path: step.path || null, ...rest};
}
async function webhookCall(url, payload, ctx){
  const fetchFn = ctx.fetchFn || globalThis.fetch;
  if(typeof fetchFn !== 'function')
    return {ok:false, configured:true, message:'No fetch available for webhook connector. Nothing was done.'};
  let res;
  try{
    res = await fetchFn(url, {method:'POST',
      headers:{'content-type':'application/json',
        ...(ctx.env && ctx.env.OPENSKY_WEBHOOK_TOKEN
          ? {authorization:'Bearer '+ctx.env.OPENSKY_WEBHOOK_TOKEN} : {})},
      body: JSON.stringify(payload)});
  }catch(e){ return {ok:false, configured:true, message:'Webhook connector failed: '+String(e.message||e)+'. Nothing is claimed done.'}; }
  let data = null;
  try{ data = await res.json(); }catch(_){ try{ data = {text: await res.text()}; }catch(__){} }
  const status = res.status;
  if(status >= 200 && status < 300){
    const id = data && (data.id || data.message_id || data.receipt_id || data.status);
    return {ok:true, configured:true, proof:`webhook-http-${status}`+(id?`:${id}`:''),
      message:`Connector accepted it (HTTP ${status}${id?', id '+id:''}).`};
  }
  return {ok:false, configured:true,
    message:`Webhook connector returned HTTP ${status}. Nothing is claimed done.`};
}
async function trashDelete(step, ctx){
  // Only workspace-jailed paths (tools.safeJoin) or ctx.trashItem paths
  // the caller already validated. Move-to-trash, never unlink.
  const tools = require('./tools'); // lazy: avoids require cycle at load
  const ws = tools.workspaceRoot(ctx.root || '.', ctx.env);
  let target;
  try{ target = tools.safeJoin(ws, step.path || ''); }
  catch(e){ return {ok:false, message:e.message+' Nothing was deleted.'}; }
  if(!step.path || target === ws)
    return {ok:false, message:'Delete needs a specific file path inside the workspace. Nothing was deleted.'};
  if(!fs.existsSync(target))
    return {ok:false, message:`No such file in workspace: ${step.path}. Nothing was deleted.`};
  if(typeof ctx.trashItem === 'function'){
    await ctx.trashItem(target);
    if(fs.existsSync(target))
      return {ok:false, message:'OS trash call returned but the file is still there. Not verified.'};
    return {ok:true, proof:'os-trash:'+step.path,
      message:`Moved ${step.path} to the OS trash (recoverable, not permanent).`};
  }
  const trashDir = path.join(ws, '.trash');
  fs.mkdirSync(trashDir, {recursive:true});
  const dest = path.join(trashDir,
    new Date().toISOString().replace(/[:.]/g,'-')+'-'+path.basename(target));
  fs.renameSync(target, dest);
  return {ok:true, proof:'workspace-trash:'+path.relative(ws,dest),
    message:`Moved ${step.path} to workspace .trash/${path.basename(dest)} (recoverable, not permanent).`};
}
async function runConnector(step, ctx){
  ctx = ctx || {};
  const action = step && step.action;
  if(!ACTIONS.includes(action)) return {ok:false, message:`Unknown connector action: ${action}`};
  if(ctx.approved !== true)
    return {ok:false, verified:false, needsApproval:true,
      message:`"${action}" needs your explicit approval first. Nothing was sent/deleted/paid.`};
  if(action === 'pay' && CARD_FIELD.test(JSON.stringify(step)))
    return {ok:false, message:'Pay refused: card/bank fields are never accepted here. Use a configured payment connector checkout. Nothing was paid.'};
  const cfg = connectorConfig(action, ctx.env);
  const payload = payloadFor(step);
  if(cfg.mcpServer){
    const call = ctx.mcpCallTool || ((s,t,a)=>adapters.mcp.callMcpTool(s,t,a));
    const r = await call(cfg.mcpServer, cfg.mcpTool, payload);
    if(r && r.ok) return {...r, proof:r.proof || `mcp:${cfg.mcpServer}.${cfg.mcpTool}`,
      message:`${action} via MCP ${cfg.mcpServer}.${cfg.mcpTool}: ${r.message||'done'}`};
    return {ok:false, configured:!!(r&&r.configured),
      message:(r&&r.message)||`MCP connector ${cfg.mcpServer}.${cfg.mcpTool} failed. Nothing is claimed done.`};
  }
  if(cfg.webhook) return webhookCall(cfg.webhook, payload, ctx);
  if(action === 'delete') return trashDelete(step, ctx);
  return {ok:false, configured:false,
    message:`"${action}" was approved, but no ${action} connector is connected. Set OPENSKY_${action.toUpperCase()}_MCP="server:tool" or OPENSKY_${action.toUpperCase()}_WEBHOOK_URL in .env. Nothing was sent/paid.`};
}
module.exports = { runConnector, connectorConfig, connectorStatus, webhookCall, trashDelete, payloadFor };
