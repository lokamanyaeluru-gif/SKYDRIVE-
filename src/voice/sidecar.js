'use strict';
/**
 * Local voice sidecar interface (Whisper STT / Kokoro-or-Piper TTS).
 * Renderer default is Web Speech API + optional speechSynthesis, with
 * SILENT mode (no TTS) as the default, matching Lokamanya's preference.
 * This module detects local binaries and invokes env-configured templates;
 * if nothing is installed it fails honestly — it never invents a transcript.
 *  OPENSKY_WHISPER_CMD / OPENSKY_WHISPER_ARGS  e.g. faster-whisper CLI,
 *    args template with {file}; stdout (or {file}.txt) is the transcript.
 *  OPENSKY_TTS_CMD / OPENSKY_TTS_ARGS  Kokoro/Piper, args with {text} {out}.
 */
const fs = require('fs');
const { which, runCli, templateArgs } = require('../adapters');
function detect(env, opts){
  env = env || process.env; opts = opts || {};
  const w = (c)=>which(c, {platform:opts.platform, env});
  // Bare names resolve through PATHEXT on Windows (whisper.exe/.cmd/...).
  const whisper = w(env.OPENSKY_WHISPER_CMD || 'whisper') ||
                  w('whisper-cli') || w('faster-whisper');
  const tts = w(env.OPENSKY_TTS_CMD || 'kokoro') || w('piper');
  return { whisper, tts,
    message: `Local STT: ${whisper || 'not installed (Web Speech API / typing fallback)'}\n`+
             `Local TTS: ${tts || 'not installed (silent by default; speechSynthesis optional)'}` };
}
async function transcribe(file, env){
  env = env || process.env;
  const { whisper } = detect(env);
  if(!whisper) return {ok:false, configured:false,
    message:'No local Whisper installed, so nothing was transcribed. Install faster-whisper/whisper.cpp and set OPENSKY_WHISPER_CMD/ARGS, or use the mic button / typing.'};
  if(!file || !fs.existsSync(file)) return {ok:false, configured:true, message:`Audio file not found: ${file}`};
  const r = await runCli(whisper, templateArgs('OPENSKY_WHISPER_ARGS', [file], {file}), 180000);
  if(!r.ok) return r;
  const side = file + '.txt';
  const text = fs.existsSync(side) ? fs.readFileSync(side,'utf8').trim() : r.message.trim();
  return text ? {ok:true, configured:true, proof:'whisper-output', message:text}
              : {ok:false, configured:true, message:'Whisper ran but produced no transcript.'};
}
async function synthesize(text, outFile, env){
  env = env || process.env;
  if(env.OPENSKY_SILENT === '1' || env.OPENSKY_TTS === 'off')
    return {ok:true, configured:true, proof:'silent-mode', message:'Silent mode: no speech produced.'};
  const { tts } = detect(env);
  if(!tts) return {ok:false, configured:false,
    message:'No local Kokoro/Piper installed, so nothing was spoken. Silent mode is the default anyway.'};
  return runCli(tts, templateArgs('OPENSKY_TTS_ARGS', ['{text}'], {text, out:outFile||''}), 60000);
}
module.exports = { detect, transcribe, synthesize };
