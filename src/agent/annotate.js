'use strict';
// Screenshot annotation (SVG overlay) + share (save/clipboard/webhook).
const fs=require('fs'); const path=require('path');
function esc(s){ return String(s||'').replace(/[<>&"]/g,c=>({'<':'&lt;','>':'&gt;','&':'&amp;','"':'&quot;'}[c])); }
function annotateSvg(frame,marks){
  const w=frame.width||960,h=frame.height||540;
  const shapes=(marks||[]).map(m=>{
    const x=(m.x??m.normX??500)/1000*w,y=(m.y??m.normY??500)/1000*h;
    const label=m.label||m.text||'';
    if(m.kind==='box'){ const bw=(m.width||120)/1000*w,bh=(m.height||80)/1000*h;
      return `<rect x="${x-bw/2}" y="${y-bh/2}" width="${bw}" height="${bh}" fill="none" stroke="#ff3b30" stroke-width="3"/>`+
        (label?`<text x="${x-bw/2}" y="${y-bh/2-6}" fill="#ff3b30" font-size="18" font-family="sans-serif">${esc(label)}</text>`:''); }
    if(m.kind==='arrow') return `<line x1="${x-60}" y1="${y-60}" x2="${x}" y2="${y}" stroke="#ff3b30" stroke-width="3" marker-end="url(#ah)"/>`+
      (label?`<text x="${x-64}" y="${y-66}" fill="#ff3b30" font-size="18" font-family="sans-serif">${esc(label)}</text>`:'');
    return `<circle cx="${x}" cy="${y}" r="26" fill="none" stroke="#ff3b30" stroke-width="3"/>`+
      (label?`<text x="${x+30}" y="${y+6}" fill="#ff3b30" font-size="18" font-family="sans-serif">${esc(label)}</text>`:'');
  }).join('');
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}">`+
    `<defs><marker id="ah" markerWidth="10" markerHeight="10" refX="8" refY="3" orient="auto"><path d="M0,0 L8,3 L0,6" fill="#ff3b30"/></marker></defs>`+
    (frame.dataUrl?`<image href="${frame.dataUrl}" width="${w}" height="${h}"/>`:'')+shapes+'</svg>';
}
async function annotateAndShare(frame,marks,ctx){
  ctx=ctx||{}; const svg=annotateSvg(frame,marks);
  const ws=ctx.workspace||path.join(ctx.root||'.','workspace-data');
  fs.mkdirSync(ws,{recursive:true});
  const file=path.join(ws,'annotated-'+Date.now()+'.svg');
  fs.writeFileSync(file,svg);
  let shared='saved';
  if(ctx.shareWebhook){ const fetchFn=ctx.fetchFn||globalThis.fetch;
    const r=await fetchFn(ctx.shareWebhook,{method:'POST',headers:{'Content-Type':'application/json'},
      body:JSON.stringify({svg,marks})});
    shared=r.status<300?'webhook-http-'+r.status:'webhook-failed-'+r.status; }
  else if(ctx.clipboard){ await ctx.clipboard.writeText(file); shared='clipboard-path'; }
  return {ok:true,proof:'annotated-svg:'+shared,path:file,svg,
    message:`Annotated screenshot saved: ${file} (shared: ${shared})`};
}
module.exports={annotateSvg,annotateAndShare};
