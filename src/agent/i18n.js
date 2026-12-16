'use strict';
// i18n voice phrases: Telugu (script + transliteration) <-> English intents.
const PHRASES=[
 {te:'స్థితి',translit:'sthiti',en:'status'},
 {te:'స్క్రీన్ చూపించు',translit:'screen choopinchu',en:'what is on my screen'},
 {te:'ఫైళ్లు చూపించు',translit:'files choopinchu',en:'list files'},
 {te:'ఆపు',translit:'aapu',en:'stop'},
 {te:'గుర్తుంచుకో',translit:'gurtunchuko',en:'remember'},
 {te:'తెరువు',translit:'teruvu',en:'open'},
 {te:'వెతుకు',translit:'vetuku',en:'search for'},
 {te:'కాపీ చేయి',translit:'copy cheyyi',en:'copy to clipboard'},
 {te:'నేర్పించు',translit:'nerpinchu',en:'teach me'}];
function normalizeCommand(text){
  let out=String(text||'').trim(); let matched=null;
  for(const p of PHRASES){
    if(out.includes(p.te)){ out=out.replace(p.te,p.en); matched=p; }
    const re=new RegExp('\\b'+p.translit.replace(/ /g,'\\s+')+'\\b','i');
    if(re.test(out)){ out=out.replace(re,p.en); matched=p; }
  }
  return {text:out.trim(),matched:matched?matched.en:null,language:matched?'te':'en'};
}
function phrasebook(lang){
  return PHRASES.map(p=>lang==='te'?`${p.te} (${p.translit}) = ${p.en}`:`${p.en} = ${p.te} (${p.translit})`).join('\n');
}
module.exports={PHRASES,normalizeCommand,phrasebook};
