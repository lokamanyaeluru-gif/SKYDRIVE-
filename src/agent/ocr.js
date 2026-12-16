'use strict';
// OCR grounding (tesseract if present) + template/icon matching on raw
// bitmaps. Grounding complements vision/a11y: find exact text/icon, snap
// to its centre in norm1000. No tesseract = honest not-configured.
const fs=require('fs'); const os=require('os'); const path=require('path');
const {which,runCli}=require('../adapters');
function parseTsv(tsv){
  const lines=String(tsv||'').trim().split(/\r?\n/); if(lines.length<2) return [];
  const head=lines[0].split('\t'); const idx={}; head.forEach((h,i)=>idx[h]=i);
  const words=[];
  for(const line of lines.slice(1)){ const c=line.split('\t');
    const text=(c[idx.text]||'').trim(); const conf=Number(c[idx.conf]);
    if(!text||!(conf>=0)) continue;
    const x=+c[idx.left],y=+c[idx.top],w=+c[idx.width],h=+c[idx.height];
    if([x,y,w,h].some(Number.isNaN)) continue;
    words.push({text,conf,x,y,width:w,height:h,cx:x+w/2,cy:y+h/2}); }
  return words;
}
function findText(words,query,frameW,frameH){
  const q=String(query||'').toLowerCase().trim(); if(!q) return null;
  const exact=words.filter(w=>w.text.toLowerCase()===q);
  const partial=words.filter(w=>w.text.toLowerCase().includes(q)||q.includes(w.text.toLowerCase()));
  const hit=(exact.length?exact:partial).sort((a,b)=>b.conf-a.conf)[0];
  if(!hit) return null;
  return {...hit,normX:Math.round(hit.cx/frameW*1000),normY:Math.round(hit.cy/frameH*1000)};
}
async function ocrFrame(frame,env,opts){
  env=env||process.env; opts=opts||{};
  const bin=opts.tesseract||which(env.OPENSKY_TESSERACT_CMD||'tesseract',{env,platform:opts.platform});
  if(!bin) return {ok:false,configured:false,words:[],
    message:'tesseract not installed, OCR grounding unavailable (vision/a11y still work).'};
  let file=opts.file, tmp=null;
  if(!file){ const m=String(frame&&frame.dataUrl||'').match(/^data:image\/(\w+);base64,(.+)$/);
    if(!m) return {ok:false,configured:true,words:[],message:'No screenshot data for OCR.'};
    tmp=path.join(os.tmpdir(),'opensky-ocr-'+Date.now()+'.'+(m[1]==='jpeg'?'jpg':m[1]));
    fs.writeFileSync(tmp,Buffer.from(m[2],'base64')); file=tmp; }
  try{
    const run=opts.runFn||((b,a)=>runCli(b,a,30000));
    const args=[file,'stdout','--psm',String(env.OPENSKY_OCR_PSM||11)];
    if(env.OPENSKY_OCR_LANG) args.push('-l',env.OPENSKY_OCR_LANG);
    args.push('tsv');
    const r=await run(bin,args);
    const words=parseTsv(r.message||r.stdout||'');
    return {ok:words.length>0,configured:true,proof:'tesseract-ocr:'+words.length+'-words',words,
      message:words.length?words.map(w=>w.text).join(' '):'OCR found no text.'};
  }finally{ if(tmp) try{fs.unlinkSync(tmp);}catch(_){} }
}
// Template matching: grayscale normalised cross-correlation, stride search.
// bitmaps are RGBA buffers. Returns best {x,y,score,normX,normY} or null.
function gray(bitmap,w,h){ const g=new Float32Array(w*h);
  for(let i=0;i<w*h;i++){const o=i*4;g[i]=(bitmap[o]+bitmap[o+1]+bitmap[o+2])/3;} return g; }
function matchTemplate(frame,tpl,opts){
  opts=opts||{}; const stride=opts.stride||2, threshold=opts.threshold??0.85;
  if(!frame||!tpl||!frame.bitmap||!tpl.bitmap) return null;
  const W=frame.width,H=frame.height,tw=tpl.width,th=tpl.height;
  if(tw>W||th>H||tw<2||th<2) return null;
  const F=gray(frame.bitmap,W,H),T=gray(tpl.bitmap,tw,th);
  let tMean=0; for(const v of T)tMean+=v; tMean/=T.length;
  let tVar=0; for(const v of T)tVar+=(v-tMean)**2;
  if(tVar===0) return null;
  let best=null;
  for(let y=0;y<=H-th;y+=stride) for(let x=0;x<=W-tw;x+=stride){
    let mean=0; for(let j=0;j<th;j++)for(let i=0;i<tw;i++)mean+=F[(y+j)*W+x+i];
    mean/=(tw*th); let num=0,varF=0;
    for(let j=0;j<th;j++)for(let i=0;i<tw;i++){
      const f=F[(y+j)*W+x+i]-mean,t=T[j*tw+i]-tMean; num+=f*t; varF+=f*f; }
    if(varF===0) continue;
    const score=num/Math.sqrt(varF*tVar);
    if(!best||score>best.score) best={x,y,score:Math.round(score*1000)/1000,
      cx:x+tw/2,cy:y+th/2,normX:Math.round((x+tw/2)/W*1000),normY:Math.round((y+th/2)/H*1000)};
  }
  return best&&best.score>=threshold?best:null;
}
module.exports={parseTsv,findText,ocrFrame,matchTemplate};
