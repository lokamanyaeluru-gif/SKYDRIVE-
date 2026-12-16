'use strict';
const crypto = require('crypto');
// Screenshot-first vision primitives. Coordinates the model sees/emits are
// norm1000 (0..1000 across the captured display), independent of pixels,
// HiDPI scale, and monitor origin. No AT-SPI/X11 probing anywhere.
const ACTIONS = new Set(['move','click','click_norm','double_click','right_click','drag','scroll','type_text','press_key','hotkey','teach','wait','done','fail']);
function clamp(v, lo, hi){ v = Number(v); return Number.isFinite(v) ? Math.min(hi, Math.max(lo, v)) : lo; }
function norm1000ToScreen(x, y, display){
  const b = (display && (display.bounds || display.workArea)) || {x:0,y:0,width:1920,height:1080};
  const scale = Number(display && display.scaleFactor) || 1;
  return {
    x: Math.round(b.x + clamp(x,0,1000)/1000 * b.width),
    y: Math.round(b.y + clamp(y,0,1000)/1000 * b.height),
    // Physical pixels, for backends that want them (ydotool on HiDPI etc.)
    physicalX: Math.round((b.x + clamp(x,0,1000)/1000 * b.width) * scale),
    physicalY: Math.round((b.y + clamp(y,0,1000)/1000 * b.height) * scale),
    scaleFactor: scale
  };
}
function screenToNorm1000(px, py, display){
  const b = (display && (display.bounds || display.workArea)) || {x:0,y:0,width:1920,height:1080};
  return { x: Math.round(clamp((px-b.x)/Math.max(1,b.width)*1000,0,1000)),
           y: Math.round(clamp((py-b.y)/Math.max(1,b.height)*1000,0,1000)) };
}
function hashFrame(frame){
  if(!frame) return null;
  if(frame.hash) return frame.hash;
  const data = frame.bitmap || frame.png || frame.dataUrl || '';
  return crypto.createHash('sha256').update(data).digest('hex').slice(0,16);
}
// Pixel/sample diff. Raw bitmaps (BGRA/RGBA) are sampled every Nth pixel;
// without bitmaps we fall back to hash equality (ratio 0 or 1, labelled).
function diffFrames(before, after, opts){
  opts = opts || {};
  if(!before || !after) return {screen_changed:false, diff_ratio:null, method:'no-frame'};
  const a = before.bitmap, b = after.bitmap;
  if(a && b && before.width===after.width && before.height===after.height && a.length===b.length){
    const threshold = opts.threshold == null ? 24 : opts.threshold;
    const step = Math.max(1, Math.floor((before.width*before.height)/20000)) * 4;
    let changed = 0, total = 0;
    for(let i=0;i+2<a.length;i+=step){
      total++;
      if(Math.abs(a[i]-b[i])+Math.abs(a[i+1]-b[i+1])+Math.abs(a[i+2]-b[i+2]) > threshold) changed++;
    }
    const ratio = total ? changed/total : 0;
    return {screen_changed: ratio > (opts.minRatio == null ? 0.0005 : opts.minRatio),
            diff_ratio: Math.round(ratio*10000)/10000, method:'bitmap-sample', samples: total};
  }
  const same = hashFrame(before) === hashFrame(after);
  return {screen_changed: !same, diff_ratio: same?0:1, method:'hash'};
}
class ScreenCache {
  constructor(){ this.last = null; }
  put(frame){
    const diff = this.last ? diffFrames(this.last, frame) : {screen_changed:false, diff_ratio:0, method:'first-frame'};
    const stored = {...frame, hash: hashFrame(frame), capturedAt: frame.capturedAt || new Date().toISOString(), diff};
    this.last = stored; return stored;
  }
  get(){ return this.last; }
  clear(){ this.last = null; }
}
function parseVisionAction(text){
  if(text && typeof text === 'object') return normalizeAction(text);
  const m = String(text||'').match(/\{[\s\S]*\}/);
  if(!m) return null;
  try{ return normalizeAction(JSON.parse(m[0])); }catch(_){ return null; }
}
function normalizeAction(a){
  if(!a || typeof a !== 'object') return null;
  let action = String(a.action||'').toLowerCase().trim().replace(/[\s-]+/g,'_');
  if(action==='type') action='type_text';
  if(action==='key') action='press_key';
  if(action==='doubleclick') action='double_click';
  if(action==='rightclick') action='right_click';
  if(!ACTIONS.has(action)) return null;
  const out = {action, reason: String(a.reason||'').slice(0,300), done: action==='done' || a.done===true};
  for(const k of ['x','y','x2','y2']) if(a[k]!=null && Number.isFinite(Number(a[k]))) out[k]=clamp(a[k],0,1000);
  if(a.text!=null) out.text = String(a.text).slice(0,4000);
  if(a.key!=null) out.key = String(a.key).slice(0,80);
  if(Array.isArray(a.keys)) out.keys = a.keys.map(k=>String(k).slice(0,40)).slice(0,6);
  if(a.scrollY!=null || a.dy!=null) out.scrollY = clamp(a.scrollY ?? a.dy, -2000, 2000);
  if(a.scrollX!=null || a.dx!=null) out.scrollX = clamp(a.scrollX ?? a.dx, -2000, 2000);
  if(a.ms!=null) out.ms = clamp(a.ms, 0, 10000);
  return out;
}
const VISION_SYSTEM = 'You are the vision brain of opensky, a desktop agent. You see ONE screenshot of the primary display. Coordinates are norm1000: x 0=left 1000=right, y 0=top 1000=bottom. Reply ONLY with one JSON object: {"action":"move|click|double_click|right_click|drag|scroll|type_text|press_key|hotkey|teach|wait|done|fail","x":0,"y":0,"x2":0,"y2":0,"text":"","key":"","keys":[],"scrollY":0,"reason":"short","done":false}. One action per reply. Use drag x,y -> x2,y2. Use done only when the instruction is visibly complete in this screenshot. Use fail if it cannot be done. Never invent elements you cannot see. Never send/delete/pay without the instruction explicitly saying so.';
module.exports = { ACTIONS, clamp, norm1000ToScreen, norm1000_to_screen: norm1000ToScreen,
  screenToNorm1000, hashFrame, diffFrames, ScreenCache, parseVisionAction, normalizeAction, VISION_SYSTEM };
