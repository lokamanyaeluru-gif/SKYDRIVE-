'use strict';
// Continuous agent loop (watch mode): while the screen stream is on,
// watch sampled frames for task-relevant changes and SUGGEST — never
// act without an instruction/approval. Idle-CPU guard: minimum check
// interval, unchanged-frame skip, suggestion cooldown, token budget.
// Pure logic; main feeds it stream frames and forwards suggestions to
// the pill. No brain call happens here unless a caller-supplied
// describe() is configured and a relevant change passes the guards.
const vision = require('./vision');

const DEFAULT_KEYWORDS = ['error','failed','done','finished','complete','download',
  'notification','message','update available','restart','install','export'];
function relevanceScore(text, keywords){
  const t = String(text||'').toLowerCase();
  const words = keywords && keywords.length ? keywords : DEFAULT_KEYWORDS;
  let score = 0; const hits = [];
  for(const k of words){ if(k && t.includes(String(k).toLowerCase())){ score++; hits.push(k); } }
  return {score, hits};
}
class ScreenWatcher {
  constructor(opts){
    opts = opts || {};
    const env = opts.env || process.env;
    this.enabled = opts.enabled != null ? !!opts.enabled
      : ['1','on','true','yes'].includes(String(env.OPENSKY_WATCH||'').toLowerCase().trim());
    this.minIntervalMs = opts.minIntervalMs == null
      ? Number(env.OPENSKY_WATCH_INTERVAL_MS || 4000) : opts.minIntervalMs;
    this.cooldownMs = opts.cooldownMs == null
      ? Number(env.OPENSKY_WATCH_COOLDOWN_MS || 120000) : opts.cooldownMs;
    this.minDiffRatio = opts.minDiffRatio == null
      ? Number(env.OPENSKY_WATCH_MIN_DIFF || 0.01) : opts.minDiffRatio;
    this.maxSuggestionsPerHour = opts.maxSuggestionsPerHour == null
      ? Number(env.OPENSKY_WATCH_MAX_PER_HOUR || 6) : opts.maxSuggestionsPerHour;
    this.keywords = opts.keywords ||
      (env.OPENSKY_WATCH_KEYWORDS ? env.OPENSKY_WATCH_KEYWORDS.split(',').map(s=>s.trim()).filter(Boolean)
                                  : DEFAULT_KEYWORDS);
    this.onSuggest = opts.onSuggest || null;
    this.describe = opts.describe || null; // optional async (frame)=>text
    this.lastFrame = null; this.lastCheckAt = -Infinity; this.lastSuggestAt = -Infinity;
    this.suggestionTimes = []; this.checks = 0; this.skipped = 0; this.suggestions = 0;
    this.lastSuggestion = null;
  }
  setEnabled(v){ this.enabled = !!v; if(!v) this.lastFrame = null; return this.enabled; }
  // Feed one streamed frame. Returns {checked, suggestion?|reason}.
  // A suggestion is advisory text only — acting needs user instruction.
  async ingest(frame, now){
    now = now == null ? Date.now() : now;
    if(!this.enabled) return {checked:false, reason:'watch-off'};
    if(!frame || !frame.dataUrl) return {checked:false, reason:'empty-frame'};
    if(now - this.lastCheckAt < this.minIntervalMs){ this.skipped++;
      return {checked:false, reason:'idle-guard-interval'}; }
    this.lastCheckAt = now; this.checks++;
    const prev = this.lastFrame; this.lastFrame = frame;
    if(!prev) return {checked:true, reason:'first-frame'};
    const diff = vision.diffFrames(prev, frame);
    if(!diff.screen_changed || (diff.diff_ratio != null && diff.diff_ratio < this.minDiffRatio))
      return {checked:true, reason:'no-relevant-change', diff};
    // Rate limits before any (optional) brain describe call.
    this.suggestionTimes = this.suggestionTimes.filter(t=>now-t < 3600000);
    if(now - this.lastSuggestAt < this.cooldownMs)
      return {checked:true, reason:'suggestion-cooldown', diff};
    if(this.suggestionTimes.length >= this.maxSuggestionsPerHour)
      return {checked:true, reason:'hourly-budget', diff};
    let text = frame.text || frame.title || '';
    if(this.describe){
      try{ text = String(await this.describe(frame) || text); }
      catch(_){ return {checked:true, reason:'describe-failed', diff}; }
    }
    const rel = relevanceScore(text, this.keywords);
    // Without text, a large change alone is worth one quiet suggestion;
    // with text, require a keyword hit so watch mode stays quiet.
    const bigChange = diff.diff_ratio != null && diff.diff_ratio >= 0.25;
    if(text && rel.score === 0 && !bigChange)
      return {checked:true, reason:'change-not-relevant', diff, relevance:rel};
    if(!text && !bigChange)
      return {checked:true, reason:'change-too-small', diff};
    const suggestion = {
      text: text
        ? `Screen changed (${rel.hits.join(', ')||'big change'}): ${String(text).slice(0,180)} — want me to act on it? I won't do anything until you say so.`
        : 'The screen changed a lot — want me to look and help? I won\'t do anything until you say so.',
      diff_ratio: diff.diff_ratio, region: diff.region || null,
      keywords: rel.hits, at: new Date(now).toISOString(),
      advisoryOnly: true, requiresInstruction: true
    };
    this.lastSuggestAt = now; this.suggestionTimes.push(now);
    this.suggestions++; this.lastSuggestion = suggestion;
    if(this.onSuggest) try{ this.onSuggest(suggestion); }catch(_){}
    return {checked:true, suggestion, diff};
  }
  stats(now){
    now = now == null ? Date.now() : now;
    return {enabled:this.enabled, checks:this.checks, skipped:this.skipped,
      suggestions:this.suggestions,
      suggestions_last_hour:this.suggestionTimes.filter(t=>now-t<3600000).length,
      min_interval_ms:this.minIntervalMs, cooldown_ms:this.cooldownMs,
      last_suggestion:this.lastSuggestion};
  }
}
module.exports = { ScreenWatcher, relevanceScore, DEFAULT_KEYWORDS };
