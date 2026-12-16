'use strict';
// Undo last action where possible. Only actions with a real inverse are
// recorded; everything else honestly reports "cannot undo". Inverses:
//  write_file -> restore previous content (or trash the created file)
//  delete (workspace .trash) -> move back
//  type_text / hotkey / press_key -> Ctrl+Z in the app (best effort,
//    verified only as "undo key sent", never claimed as content proof)
//  open_app/open_url/chat/status -> no inverse, not recorded.
class UndoStack {
  constructor(limit){ this.limit = limit || 20; this.items = []; }
  push(entry){
    if(!entry || !entry.kind) return null;
    const item = {...entry, at:new Date().toISOString()};
    this.items.push(item);
    if(this.items.length > this.limit) this.items.shift();
    return item;
  }
  peek(){ return this.items[this.items.length-1] || null; }
  pop(){ return this.items.pop() || null; }
  get size(){ return this.items.length; }
  clear(){ this.items = []; }
  describe(){
    const top = this.peek();
    return top ? `undo available: ${top.label || top.kind} (${this.items.length} recorded)`
               : 'nothing undoable recorded';
  }
}
// Build an inverse entry for a completed step, or null if none exists.
// before: {existed, content} captured before write_file by the caller.
function inverseFor(step, result, before){
  if(!step || !result || !result.ok) return null;
  switch(step.action){
    case 'write_file':
      return {kind:'write_file', path:step.path,
        existed: !!(before && before.existed),
        previousContent: before && before.existed ? String(before.content ?? '') : null,
        label:`write ${step.path}`};
    case 'delete':
      // proof shape: workspace-trash:<relpath> (os-trash is not movable back here)
      if(result.proof && result.proof.startsWith('workspace-trash:'))
        return {kind:'delete', path:step.path,
          trashPath:result.proof.slice('workspace-trash:'.length),
          label:`delete ${step.path}`};
      return null;
    case 'computer_use': case 'app_skill':
      return {kind:'app_undo_key', label:`${step.action}: ${String(step.instruction||'').slice(0,80)}`};
    default: return null;
  }
}
module.exports = { UndoStack, inverseFor };
