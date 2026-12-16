'use strict';
// Full agent-browser CLI wrapper (v0.7): open / snapshot / click / fill /
// type / press / screenshot / getText / close, acting on snapshot refs
// (@e1, @e2, ...) instead of pixel guessing. Uses ../adapters which/runCli
// (injectable for tests); when the binary is missing every method returns
// an honest not-installed result and runs nothing — never fake success.
//
// Command templates are env-configurable JSON argv arrays because the
// CLI evolves; placeholders {url} {ref} {value} {text} {key} {path} are
// substituted as single argv entries (no shell, no injection):
//   OPENSKY_BROWSER_CMD            binary name (default agent-browser)
//   OPENSKY_BROWSER_OPEN_ARGS      default ["open","{url}"]
//   OPENSKY_BROWSER_SNAPSHOT_ARGS  default ["snapshot","-i"]
//   OPENSKY_BROWSER_CLICK_ARGS     default ["click","{ref}"]
//   OPENSKY_BROWSER_CLICK_TEXT_ARGS default ["find","text","{text}","click"]
//   OPENSKY_BROWSER_FILL_ARGS      default ["fill","{ref}","{value}"]
//   OPENSKY_BROWSER_TYPE_ARGS      default ["type","{ref}","{value}"]
//   OPENSKY_BROWSER_TYPE_TEXT_ARGS default ["keyboard","type","{value}"]
//   OPENSKY_BROWSER_PRESS_ARGS     default ["press","{key}"]
//   OPENSKY_BROWSER_SCREENSHOT_ARGS default ["screenshot","{path}"]
//   OPENSKY_BROWSER_GET_TEXT_ARGS  default ["get","text","{ref}"]
//   OPENSKY_BROWSER_CLOSE_ARGS     default ["close"]
const adapters = require('../adapters');

const INSTALL = 'Install agent-browser (vercel-labs/agent-browser) and make sure it is on PATH, or set OPENSKY_BROWSER_CMD.';
const DEFAULT_TEMPLATES = {
  open:['open', '{url}'],
  snapshot:['snapshot', '-i'],
  click:['click', '{ref}'],
  clickText:['find', 'text', '{text}', 'click'],
  fill:['fill', '{ref}', '{value}'],
  type:['type', '{ref}', '{value}'],
  typeText:['keyboard', 'type', '{value}'],
  press:['press', '{key}'],
  screenshot:['screenshot', '{path}'],
  getText:['get', 'text', '{ref}'],
  close:['close']
};
const ENV_FOR = {
  open:'OPENSKY_BROWSER_OPEN_ARGS', snapshot:'OPENSKY_BROWSER_SNAPSHOT_ARGS',
  click:'OPENSKY_BROWSER_CLICK_ARGS', clickText:'OPENSKY_BROWSER_CLICK_TEXT_ARGS',
  fill:'OPENSKY_BROWSER_FILL_ARGS', type:'OPENSKY_BROWSER_TYPE_ARGS',
  typeText:'OPENSKY_BROWSER_TYPE_TEXT_ARGS', press:'OPENSKY_BROWSER_PRESS_ARGS',
  screenshot:'OPENSKY_BROWSER_SCREENSHOT_ARGS',
  getText:'OPENSKY_BROWSER_GET_TEXT_ARGS', close:'OPENSKY_BROWSER_CLOSE_ARGS'
};
// Snapshot refs look like e1 / @e1 / ref=e1. Anything else is page text.
const REF_RE = /^(?:ref=)?@?e\d+$/i;
function isRef(s){ return typeof s === 'string' && REF_RE.test(s.trim()); }
function normalizeRef(s){
  const m = String(s || '').trim().match(/^(?:ref=)?@?(e\d+)$/i);
  return m ? '@' + m[1].toLowerCase() : null;
}
// Only http(s), no embedded credentials (they would leak into argv/logs).
function validateUrl(url){
  const raw = String(url || '').trim();
  let u;
  try{ u = new URL(raw); }
  catch(_){ return { ok:false, message:`Not a valid URL: "${url}". Nothing was opened.` }; }
  if(u.protocol !== 'http:' && u.protocol !== 'https:')
    return { ok:false, message:`Refused non-http(s) URL "${u.protocol}//...". Nothing was opened.` };
  if(u.username || u.password)
    return { ok:false, message:'Refused URL with embedded credentials. Nothing was opened.' };
  return { ok:true, url:raw }; // preserve the caller's exact URL
}

// Parse a snapshot into [{ref:'@e1', role, name, text}].
// Accepts JSON (array, or {elements|refs|snapshot|children:[...]},
// nested children flattened) and text lines in either ref position:
//   [ref=e1] button "Submit"
//   - button "Submit" [ref=e1]
//   - textbox "Email" [ref=e2]
// Text lines without a ref are skipped (nothing to act on); duplicate
// refs keep the first occurrence.
function parseSnapshot(output){
  if(output == null) return [];
  if(typeof output === 'object') return elementsFromJson(output);
  const text = String(output).trim();
  if(!text) return [];
  if(text.startsWith('{') || text.startsWith('[')){
    try{ return elementsFromJson(JSON.parse(text)); }
    catch(_){ /* fall through to text parsing */ }
  }
  const out = []; const seen = new Set();
  for(const rawLine of text.split(/\r?\n/)){
    const line = rawLine.trim();
    const refMatch = line.match(/\[ref=(e\d+)\]/i) || line.match(/^@?(e\d+)\b/i);
    if(!refMatch) continue;
    const ref = '@' + refMatch[1].toLowerCase();
    if(seen.has(ref)) continue;
    // Strip bullet, ref markers and [attr=...] annotations, then the
    // first word is the role and the quoted string is the name.
    const body = line.replace(/^[-*•]\s*/, '')
      .replace(/\[ref=e\d+\]/gi, ' ')
      .replace(/^@?e\d+\s+/i, '')
      .replace(/\[[^\]]*\]/g, ' ')
      .replace(/\s+/g, ' ').trim();
    const roleMatch = body.match(/^([A-Za-z][\w-]*)\b/);
    const nameMatch = body.match(/"([^"]*)"|'([^']*)'/);
    const name = nameMatch ? (nameMatch[1] != null ? nameMatch[1] : nameMatch[2]) : '';
    const rest = cleanText(body
      .replace(roleMatch ? roleMatch[0] : '', '')
      .replace(nameMatch ? nameMatch[0] : '', ''));
    seen.add(ref);
    out.push({ ref, role:roleMatch ? roleMatch[1].toLowerCase() : '',
      name, text:name || rest });
  }
  return out;
}
function cleanText(s){
  return String(s || '').replace(/^[\s:,-]+|[\s:,-]+$/g, '')
    .replace(/\s+/g, ' ').trim();
}
function elementsFromJson(data){
  const out = []; const seen = new Set();
  const walk = (node)=>{
    if(!node) return;
    if(Array.isArray(node)){ node.forEach(walk); return; }
    if(typeof node !== 'object') return;
    const list = node.elements || node.refs || node.snapshot || node.items;
    if(Array.isArray(list)) list.forEach(walk);
    const rawRef = node.ref || node.id || node.refId;
    const ref = rawRef != null && isRef(String(rawRef))
      ? normalizeRef(String(rawRef)) : null;
    if(ref || node.role || node.name || node.text || node.label){
      if(!ref || !seen.has(ref)){
        if(ref) seen.add(ref);
        const name = String(node.name || node.label || '');
        out.push({ ref, role:String(node.role || node.type || '').toLowerCase(),
          name, text:String(node.text || name || node.value || '') });
      }
    }
    if(Array.isArray(node.children)) node.children.forEach(walk);
  };
  walk(data);
  return out;
}

class BrowserAgent {
  // opts: {env, whichFn, runFn, timeoutMs, cmd, platform}
  // whichFn(cmd,{env}) -> path|null; runFn(file,args,timeoutMs,{env})
  // -> {ok,message,...} (adapters.which / adapters.runCli by default).
  constructor(opts){
    opts = opts || {};
    this.env = opts.env || process.env;
    this.whichFn = opts.whichFn || adapters.which;
    this.runFn = opts.runFn || adapters.runCli;
    this.timeoutMs = opts.timeoutMs || 60000;
    const win = (opts.platform || process.platform) === 'win32';
    this.cmd = opts.cmd || this.env.OPENSKY_BROWSER_CMD
      || (win ? 'agent-browser.cmd' : 'agent-browser');
    this.lastSnapshot = [];
  }
  // Resolve argv for a command from its env template. A malformed
  // template is an honest error, not a silent fallback.
  argvFor(command, vars){
    const envName = ENV_FOR[command];
    let tpl = DEFAULT_TEMPLATES[command];
    if(envName && this.env[envName]){
      try{ tpl = JSON.parse(this.env[envName]); }
      catch(_){ return { ok:false, configured:true,
        message:`${envName} is not valid JSON, so nothing was run. Set it to a JSON argv array like ["open","{url}"].` }; }
      if(!Array.isArray(tpl) || !tpl.length || tpl.some(a => typeof a !== 'string'))
        return { ok:false, configured:true,
          message:`${envName} must be a non-empty JSON array of strings, so nothing was run.` };
    }
    const args = [];
    for(const part of tpl){
      // An arg that is exactly one placeholder with no value (e.g.
      // screenshot with no path) is dropped, not passed as "".
      const solo = part.match(/^\{(\w+)\}$/);
      if(solo && vars[solo[1]] == null) continue;
      args.push(part.replace(/\{(\w+)\}/g,
        (_, k)=> vars[k] == null ? '' : String(vars[k])));
    }
    return { ok:true, args };
  }
  async run(command, vars, heldLabel){
    const built = this.argvFor(command, vars || {});
    if(!built.ok) return built;
    const found = this.whichFn(this.cmd, { env:this.env });
    if(!found)
      return { ok:false, configured:false,
        message:`agent-browser is not installed (${this.cmd} not on PATH), so this was NOT done. Held: ${heldLabel}. ${INSTALL}` };
    let r;
    try{ r = await this.runFn(found, built.args, this.timeoutMs, { env:this.env }); }
    catch(e){ return { ok:false, configured:true,
      message:`agent-browser ${command} failed to run: ${String((e && e.message) || e)}` }; }
    if(typeof r === 'string') r = { ok:true, message:r };
    if(!r || typeof r !== 'object') r = { ok:true, message:'' };
    return { configured:true, proof:r.ok ? 'cli-exit-0' : undefined,
      ...r, args:built.args };
  }
  async status(){
    const found = this.whichFn(this.cmd, { env:this.env });
    if(!found) return { ok:false, configured:false,
      message:`agent-browser: not installed (${this.cmd} not on PATH). ${INSTALL}` };
    return { ok:true, configured:true, path:found,
      message:`agent-browser: found at ${found}.` };
  }
  async open(url){
    const v = validateUrl(url);
    if(!v.ok) return { ok:false, configured:true, message:v.message };
    const r = await this.run('open', { url:v.url, text:v.url }, `open ${v.url}`);
    return r.ok ? { ...r, url:v.url } : r;
  }
  // Returns the CLI result plus elements:[{ref,role,name,text}] and the
  // raw snapshot text. Elements are cached for click-by-text lookup.
  async snapshot(){
    const r = await this.run('snapshot', {}, 'snapshot');
    if(!r.ok) return { ...r, elements:[] };
    const elements = parseSnapshot(r.message);
    this.lastSnapshot = elements;
    return { ...r, elements, refs:elements, text:String(r.message || '') };
  }
  // click('@e1'|'e1'|'ref=e1') clicks by ref; click('Submit') clicks by
  // visible text (find-text template).
  async click(refOrText){
    const target = String(refOrText || '').trim();
    if(!target) return { ok:false, configured:true,
      message:'click needs a snapshot ref (@e1) or visible text. Nothing was clicked.' };
    if(isRef(target)){
      const ref = normalizeRef(target);
      return this.run('click', { ref, text:target }, `click ${ref}`);
    }
    return this.run('clickText', { text:target, value:target },
      `click text "${target}"`);
  }
  async fill(ref, value){
    if(!isRef(String(ref || ''))) return { ok:false, configured:true,
      message:`fill needs a snapshot ref like @e2, got "${ref}". Take a snapshot first. Nothing was filled.` };
    const norm = normalizeRef(ref);
    return this.run('fill',
      { ref:norm, value:value == null ? '' : String(value),
        text:value == null ? '' : String(value) },
      `fill ${norm}`);
  }
  // type(ref, value) types into an element; type(value) types at the
  // keyboard into whatever is focused.
  async type(ref, value){
    if(value === undefined){
      const text = String(ref == null ? '' : ref);
      return this.run('typeText', { value:text, text }, 'type text');
    }
    if(!isRef(String(ref || ''))) return { ok:false, configured:true,
      message:`type needs a snapshot ref like @e2, got "${ref}". Take a snapshot first. Nothing was typed.` };
    const norm = normalizeRef(ref);
    return this.run('type',
      { ref:norm, value:String(value), text:String(value) }, `type into ${norm}`);
  }
  async press(key){
    const k = String(key || '').trim();
    if(!/^[A-Za-z0-9+_-]+$/.test(k)) return { ok:false, configured:true,
      message:`press needs a key name like Enter or Control+A, got "${key}". Nothing was pressed.` };
    return this.run('press', { key:k, text:k, value:k }, `press ${k}`);
  }
  async screenshot(filePath){
    const p = filePath == null ? '' : String(filePath).trim();
    if(/[\r\n]/.test(p)) return { ok:false, configured:true,
      message:'screenshot path contains a newline. Nothing was captured.' };
    const r = await this.run('screenshot', { path:p || null },
      p ? `screenshot ${p}` : 'screenshot');
    return r.ok ? { ...r, path:p || null } : r;
  }
  // getText() reads the page body; getText('@e3') reads one element.
  async getText(ref){
    let norm = 'body';
    if(ref != null && String(ref).trim() !== ''){
      if(!isRef(String(ref))) return { ok:false, configured:true,
        message:`getText needs a snapshot ref like @e3 or no argument, got "${ref}".` };
      norm = normalizeRef(ref);
    }
    const r = await this.run('getText', { ref:norm }, `get text ${norm}`);
    return r.ok ? { ...r, text:String(r.message || '') } : r;
  }
  async close(){
    const r = await this.run('close', {}, 'close browser');
    if(r.ok) this.lastSnapshot = [];
    return r;
  }
}
function createBrowserAgent(opts){ return new BrowserAgent(opts); }

module.exports = { BrowserAgent, createBrowserAgent, parseSnapshot,
  validateUrl, isRef, normalizeRef, REF_RE, DEFAULT_TEMPLATES, ENV_FOR };
