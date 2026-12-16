'use strict';
// Teaching mode sequences: ordered overlay steps (ring/box/arrow/
// highlight) at norm1000 coordinates from vision. Guidance only —
// teaching never clicks. Renderer overlay draws the current step;
// next/back move through the sequence (buttons, keys, or voice "next").
const SHAPES = new Set(['ring','box','arrow','highlight']);
function clamp1000(v){ v=Number(v); return Number.isFinite(v)?Math.min(1000,Math.max(0,v)):500; }
function normalizeStep(s, i){
  s = s || {};
  return {index:i, text:String(s.text||s.reason||'Look here').slice(0,300),
    x:clamp1000(s.x), y:clamp1000(s.y),
    w:s.w==null?null:Math.min(1000,Math.max(10,Number(s.w)||10)),
    h:s.h==null?null:Math.min(1000,Math.max(10,Number(s.h)||10)),
    shape:SHAPES.has(s.shape)?s.shape:'ring'};
}
class TeachingSequence {
  constructor(steps, title){
    this.title = String(title||'Teaching');
    this.steps = (steps||[]).map(normalizeStep);
    this.cursor = 0;
  }
  get length(){ return this.steps.length; }
  current(){ return this.steps[this.cursor] || null; }
  next(){ if(this.cursor < this.steps.length-1) this.cursor++; return this.current(); }
  back(){ if(this.cursor > 0) this.cursor--; return this.current(); }
  goTo(i){ this.cursor = Math.max(0, Math.min(this.steps.length-1, Number(i)||0)); return this.current(); }
  isLast(){ return this.cursor >= this.steps.length-1; }
  // Overlay query payload for the current step (overlay.html reads these).
  overlayQuery(){
    const s = this.current(); if(!s) return null;
    return {text:`${this.cursor+1}/${this.steps.length} ${s.text}`,
      x:String(s.x), y:String(s.y), shape:s.shape,
      ...(s.w?{w:String(s.w)}:{}), ...(s.h?{h:String(s.h)}:{}),
      step:String(this.cursor), total:String(this.steps.length)};
  }
  summary(){
    return `${this.title}: ${this.steps.length} step(s), at ${this.steps.length?this.cursor+1:0}/${this.steps.length} (guidance only, nothing clicked)`;
  }
}
// Build a sequence from vision points [{text,x,y,shape?}, ...] or a
// single teach_at point.
function sequenceFromPoints(points, title){
  const list = Array.isArray(points) ? points : [points];
  return new TeachingSequence(list.filter(Boolean), title);
}
module.exports = { TeachingSequence, sequenceFromPoints, normalizeStep, SHAPES };
