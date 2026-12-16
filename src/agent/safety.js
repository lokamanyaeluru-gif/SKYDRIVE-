'use strict';
// SafetyGate + human takeover. Send/delete/pay/shell/app/file-write (and
// medium/high risk generally) need explicit human approval. Takeover:
// Stop button, Esc, global shortcut, or mouse/keyboard activity while
// working sets the abort flag checked between steps; pending approvals die.
const APPROVAL_ACTIONS = new Set(['send','delete','pay','shell','open_app','read_file','write_file','list_files','search_files','computer_use','browser_act','observe_screen','teach_at','app_skill','teach_sequence','find_file','app_api','undo_last','browser_open','browser_snapshot','browser_click','browser_fill','browser_type','browser_press','browser_text','browser_close','find_home_file','file_index','settings_set','diagnostics_export','swarm_run','clipboard_write','window_manage','terminal_agent','code_agent','email_connector','macro_replay','plugin_tool','annotate_screen','calendar','export_settings','import_settings','autostart_set','history_clear']);
let aborted = false, takeoverReason = null, working = false, agentActing = false;
function requestStop(reason){ aborted = true; takeoverReason = reason || 'stop'; }
function takeover(reason){ if(working) requestStop(reason || 'human takeover'); return aborted; }
function clearStop(){ aborted = false; takeoverReason = null; }
function isAborted(){ return aborted; }
function stopReason(){ return takeoverReason; }
function setWorking(v){ working = !!v; }
function isWorking(){ return working; }
function needsApproval(step){
  if(!step) return false;
  if(step.risk === 'high' || step.risk === 'medium') return true;
  return APPROVAL_ACTIONS.has(step.action);
}
function classify(text){
  const t = String(text||'').toLowerCase();
  if(/\b(send|message|email|post|publish)\b/.test(t)) return 'send';
  if(/\b(delete|remove|trash|erase)\b/.test(t)) return 'delete';
  if(/\b(pay|buy|purchase|checkout|transfer money)\b/.test(t)) return 'pay';
  return null;
}
module.exports = { needsApproval, classify, requestStop, takeover, clearStop, isAborted, stopReason, setWorking, isWorking, APPROVAL_ACTIONS };

// Bounded approval session: first approval covers up to `limit` gestures
// for one task; takeover/stop kills it (consume checks aborted).
function createApprovalSession(limit, label){
  return {limit: Math.max(1, Math.min(50, Number(limit)||12)), used:0, label:String(label||'').slice(0,200),
          createdAt: new Date().toISOString()};
}
function consumeApproval(session){
  if(!session || aborted) return false;
  if(session.used >= session.limit) return false;
  session.used++; return true;
}
// While OUR hands move the cursor, mouse polling must not call it takeover.
function setAgentActing(v){ agentActing = !!v; }
function isAgentActing(){ return agentActing; }
module.exports.createApprovalSession = createApprovalSession;
module.exports.consumeApproval = consumeApproval;
module.exports.setAgentActing = setAgentActing;
module.exports.isAgentActing = isAgentActing;
