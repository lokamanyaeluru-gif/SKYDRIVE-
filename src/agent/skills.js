'use strict';
// App skills: structured, vision-guided recipes (NOT hardcoded pixels).
// Each skill = step templates + vision prompt + verification check +
// approval points. Execution runs through the computer-use loop
// (observe -> vision -> bounded approval -> hands -> diff proof), so a
// skill is only "done" when vision confirms it on screen. Send/comment
// steps inside a skill still need their own explicit approval in the
// instruction; the skill prompt tells vision never to send unapproved.

function skill(id, title, steps, verify, approvalPoints){
  return {id, title, steps, verify, approvalPoints: approvalPoints || []};
}
const SKILLS = {
  video_editor: skill('video_editor','Video editor (Premiere/Edits/etc.)',[
    'Open/focus the video editor the user named (or the visible editor app).',
    'Create a new project if asked; import the file named {file} from {folder} (use the import dialog search, verify the filename matches).',
    'Place the clip on the timeline; make the cuts/trims the user asked for ({edit}).',
    'Add captions/subtitles if asked; check caption text on screen.',
    'Export/share with title {title}; wait for the export progress to finish.'
  ],'Export completion / share sheet / exported file is visible on screen.',
    ['export/share']),
  design: skill('design','Illustrator / design app',[
    'Open/focus the design app the user named (or the visible design app).',
    'Create/open the document; draw {drawing} with the visible tools (shapes, pen, text).',
    'For teaching requests (e.g. layer mask): point at each control in order, do not click unless asked to do it.',
    'Verify the artwork/layer state is visible; save only if asked.'
  ],'The drawing or the taught control state is visible on screen.',
    ['save']),
  email: skill('email','Email compose',[
    'Open the mail app/site; start a new compose.',
    'Fill To: {to}, Subject: {subject}, body: {body}.',
    'Format as asked ({format}, e.g. bold the key word) using the visible formatting controls.',
    'STOP before Send. Only click Send if the user explicitly approved sending this exact email.'
  ],'Compose shows correct to/subject/body, or Sent confirmation after approved send.',
    ['send']),
  browser: skill('browser','Browser / YouTube',[
    'Open the browser; go to {site}.',
    'Navigate: {navigation} (e.g. Subscriptions -> channel {channel} -> the {ordinal} video).',
    'Skip any ad if a Skip button is visible; scroll to {target} (e.g. comments).',
    'Draft the comment {comment}; STOP before posting unless the user explicitly approved posting it.'
  ],'Target page/video/comments visible; posted comment visible only after approved post.',
    ['post comment']),
  messaging: skill('messaging','Messaging (WhatsApp/etc.)',[
    'Open the messaging app/site; search for the chat named {chat} and open the exact match.',
    'Type the draft: {message}. Do not press Enter yet.',
    'STOP before sending. Only send if the user explicitly approved sending this exact message to this chat.'
  ],'Correct chat open with draft visible, or sent bubble visible after approved send.',
    ['send']),
  files: skill('files','Find & open/import a file',[
    'Search for the file named {file} in {folder} (workspace/Downloads as configured).',
    'Verify the exact filename match; open it or import it into {app} as asked.',
    'If multiple matches, stop and ask which one — never guess.'
  ],'The named file is open/imported and visible on screen.',
    ['open/import'])
};

function fill(template, params){
  return String(template).replace(/\{(\w+)\}/g, (_,k)=> params[k] ? String(params[k]) : '('+k+' not specified — ask/verify on screen)');
}
function buildSkillInstruction(skillId, params, original){
  const s = SKILLS[skillId];
  if(!s) return null;
  params = params || {};
  const steps = s.steps.map((t,i)=>`${i+1}. ${fill(t,params)}`).join('\n');
  return {
    skill: s.id, title: s.title, params,
    approvalPoints: s.approvalPoints, verify: s.verify,
    instruction:
`App skill: ${s.title}. User request: "${original}"\nFollow these steps using what you SEE on screen (no memorised positions):\n${steps}\nVerification: ${s.verify}\nApproval points (${s.approvalPoints.join(', ')||'none'}): stop and ask before those unless the user already explicitly approved that exact action. Use done only when verification is visible.`
  };
}

const ordinal = (t)=>{ const m=String(t).match(/\b(first|second|third|fourth|fifth|\d+(?:st|nd|rd|th))\b/i); return m?m[1].toLowerCase():null; };
// Route a prompt to a skill, or null. Deliberately specific: generic
// "send a message to Karan" stays the send connector action.
const _routeCache = new Map();
function routeSkill(prompt){
  const cacheKey = String(prompt||'').trim().toLowerCase();
  if(_routeCache.has(cacheKey)){
    const v = _routeCache.get(cacheKey);
    return v ? JSON.parse(JSON.stringify(v)) : null;
  }
  const routed = routeSkillUncached(prompt);
  if(_routeCache.size > 200) _routeCache.clear();
  _routeCache.set(cacheKey, routed ? JSON.parse(JSON.stringify(routed)) : null);
  return routed;
}
function routeSkillUncached(prompt){
  const p = String(prompt||'').trim(); const low = p.toLowerCase(); let m;
  if(/premiere|video editor|edit (the |my )?video|import .+ (and|then) (cut|edit|export)|export (the |this )?video|add captions/.test(low)){
    const file = (p.match(/(?:file|import|clip)\s+["']?([\w.\- ]+\.\w{2,4})["']?/i)||[])[1];
    const title = (p.match(/title(?:d)?\s+["']([^"']+)["']/i)||[])[1];
    return buildSkillInstruction('video_editor',
      {file, title, folder:/downloads/i.test(low)?'Downloads':'the folder on screen',
       edit:/caption/i.test(low)?'cuts + captions':'the requested cuts'}, p);
  }
  if(/illustrator|draw (a |the )?(clock|shape|circle|logo|poster)|layer mask/.test(low)){
    const drawing = (p.match(/draw\s+(?:a\s+|the\s+)?(.+?)(?:\s+in\s+|\s+on\s+|$)/i)||[])[1];
    return buildSkillInstruction('design', {drawing: drawing || 'the requested artwork'}, p);
  }
  if(m = p.match(/(?:email|mail)\s+(?:to\s+)?([\w.\-]+@[\w.\-]+|[\w ]+?)(?:\s+about\s+|\s+saying\s+|\s*:\s*)(.+)/i)){
    return buildSkillInstruction('email',
      {to:m[1].trim(), subject:'(from request)', body:m[2].trim(),
       format:/bold/i.test(low)?'bold the key word':'none specified'}, p);
  }
  if(/gmail|compose (an )?email|write (an )?email/.test(low))
    return buildSkillInstruction('email', {format:/bold/i.test(low)?'bold the key word':'none specified'}, p);
  if(/youtube|subscriptions/.test(low) && /open|go to|find|watch|comment|skip/.test(low)){
    const channel = (p.match(/channel\s+["']?([\w ]+?)["']?(?:\s+and|\s+then|,|$)/i)||[])[1];
    const comment = (p.match(/comment\s+["']([^"']+)["']/i)||[])[1];
    return buildSkillInstruction('browser',
      {site:'YouTube', channel, ordinal:ordinal(p), navigation:'Subscriptions -> channel -> video',
       target:/comment/i.test(low)?'comments':'the video', comment}, p);
  }
  if(m = p.match(/(?:whatsapp|message)\s+(?:to\s+)?([\w ]+?)\s+(?:on whatsapp\s+)?(?:saying|:)\s*(.+)/i)
     || /whatsapp/.test(low) && (m = p.match(/message\s+([\w ]+?)\s+(.+)/i))){
    return buildSkillInstruction('messaging', {chat:m[1].trim(), message:m[2].trim()}, p);
  }
  if(m = p.match(/(?:find|open|import)\s+(?:the\s+)?file\s+["']?([\w.\- ]+\.\w{2,4})["']?(?:\s+(?:in|from)\s+(\w+))?/i)){
    return buildSkillInstruction('files',
      {file:m[1].trim(), folder:m[2]||'workspace/Downloads', app:'the app on screen'}, p);
  }
  return null;
}
module.exports = { SKILLS, routeSkill, buildSkillInstruction, fill, _routeCache };
