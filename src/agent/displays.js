'use strict';
// Multi-monitor primitives (pure; Electron supplies display objects).
// norm1000 coordinates are always relative to ONE display; every frame
// carries its display so hands/overlay map onto the right monitor,
// including negative origins (monitor left of / above primary).
const vision = require('./vision');
function normalizeDisplay(d, index){
  d = d || {};
  const bounds = d.bounds || d.workArea || {x:0,y:0,width:1920,height:1080};
  return {
    id: d.id != null ? String(d.id) : String(index == null ? 0 : index),
    label: d.label || d.name || ('Display ' + ((index||0)+1)),
    primary: !!d.primary,
    bounds:{x:Math.round(bounds.x||0), y:Math.round(bounds.y||0),
      width:Math.max(1,Math.round(bounds.width||1920)), height:Math.max(1,Math.round(bounds.height||1080))},
    workArea: d.workArea ? {x:Math.round(d.workArea.x||0), y:Math.round(d.workArea.y||0),
      width:Math.max(1,Math.round(d.workArea.width||bounds.width)),
      height:Math.max(1,Math.round(d.workArea.height||bounds.height))} : null,
    scaleFactor: Number(d.scaleFactor) || 1,
    rotation: Number(d.rotation) || 0
  };
}
function normalizeDisplays(list, primaryId){
  const out = (list||[]).map((d,i)=>normalizeDisplay(d,i));
  if(primaryId != null) for(const d of out) d.primary = d.id === String(primaryId);
  if(out.length && !out.some(d=>d.primary)) out[0].primary = true;
  return out;
}
// Pick by id, "primary", index, or label substring; null = primary.
function pickDisplay(displays, want){
  const list = normalizeDisplays(displays);
  if(!list.length) return null;
  if(want == null || want === '' || want === 'primary')
    return list.find(d=>d.primary) || list[0];
  const w = String(want).toLowerCase();
  return list.find(d=>d.id.toLowerCase()===w)
    || list[Number(want)] // numeric index
    || list.find(d=>d.label.toLowerCase().includes(w))
    || list.find(d=>d.primary) || list[0];
}
function displayAtPoint(displays, px, py){
  const list = normalizeDisplays(displays);
  return list.find(d=> px>=d.bounds.x && px<d.bounds.x+d.bounds.width &&
                        py>=d.bounds.y && py<d.bounds.y+d.bounds.height) || null;
}
// Global screen point -> {display, x, y norm1000 on that display}
function globalToNorm(displays, px, py){
  const d = displayAtPoint(displays, px, py);
  if(!d) return null;
  return {display:d, ...vision.screenToNorm1000(px, py, d)};
}
function normToGlobal(display, x, y){
  return vision.norm1000ToScreen(x, y, normalizeDisplay(display));
}
// Match a desktopCapturer source to a display (display_id may be string).
function matchSource(sources, display){
  sources = sources || [];
  if(!sources.length) return null;
  if(display) {
    const byId = sources.find(s=>String(s.display_id) === String(display.id));
    if(byId) return byId;
  }
  return sources[0];
}
// Overlay window geometry for one display (full-bounds, click-through).
function overlayBounds(display){
  const d = normalizeDisplay(display);
  return {x:d.bounds.x, y:d.bounds.y, width:d.bounds.width, height:d.bounds.height,
    displayId:d.id};
}
function describeDisplays(displays){
  return normalizeDisplays(displays).map(d=>
    `${d.label}${d.primary?' (primary)':''} id=${d.id} ${d.bounds.width}x${d.bounds.height}`+
    `@${d.bounds.x},${d.bounds.y} scale=${d.scaleFactor}`).join('\n');
}
module.exports = { normalizeDisplay, normalizeDisplays, pickDisplay, displayAtPoint,
  globalToNorm, normToGlobal, matchSource, overlayBounds, describeDisplays };
