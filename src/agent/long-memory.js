'use strict';
// Long-term memory: plain markdown files, TF-IDF search over paragraphs.
// Sources: <root>/memory/*.md plus <root>/MEMORY.md when present. No index
// file to keep in sync — the corpus is small and rebuilt per search, so what
// is on disk is always what is searched. rememberLong() appends to
// memory/long-term.md; contextFor() formats hits for a model prompt.
const fs = require('fs'); const path = require('path');

const STOPWORDS = new Set(('a an and are as at be by for from has have i in is ' +
  'it its me my of on or that the this to was we what when with you your').split(' '));

function tokenize(text) {
  const raw = String(text == null ? '' : text).toLowerCase()
    .match(/[\p{L}\p{N}]+/gu) || [];
  return raw.filter((t) => t.length >= 2 && !STOPWORDS.has(t));
}

// docs: [{id, text, source}] -> {docs:[{id,source,text,tf,length}], df, idf, size}
// tf/df/idf are null-prototype objects so tokens like 'constructor' are safe.
function buildIndex(docs) {
  const list = Array.isArray(docs) ? docs : [];
  const df = Object.create(null);
  const indexed = list.map((doc, i) => {
    const text = String((doc && doc.text) || '');
    const tokens = tokenize(text);
    const tf = Object.create(null);
    for (const t of tokens) tf[t] = (tf[t] || 0) + 1;
    for (const t of Object.keys(tf)) df[t] = (df[t] || 0) + 1;
    return {
      id: String((doc && doc.id) || i),
      source: String((doc && doc.source) || ''),
      text, tf, length: tokens.length,
    };
  });
  const idf = Object.create(null);
  for (const t of Object.keys(df)) {
    idf[t] = Math.log(1 + indexed.length / df[t]);
  }
  return { docs: indexed, df, idf, size: indexed.length };
}

// TF-IDF cosine-ish scoring: sublinear tf (1+log count), idf-weighted,
// cosine-normalized, with a small exact-phrase boost.
function searchIndex(index, query, limit) {
  const qTokens = tokenize(query);
  const max = Math.max(1, Math.min(50, Number(limit) || 5));
  if (!index || !index.size || !qTokens.length) return [];
  const qTf = Object.create(null);
  for (const t of qTokens) qTf[t] = (qTf[t] || 0) + 1;
  const qVec = Object.create(null);
  let qNorm = 0;
  for (const t of Object.keys(qTf)) {
    if (!index.idf[t]) continue;
    qVec[t] = (1 + Math.log(qTf[t])) * index.idf[t];
    qNorm += qVec[t] * qVec[t];
  }
  if (!qNorm) return [];
  qNorm = Math.sqrt(qNorm);
  const phrase = String(query || '').trim().toLowerCase();
  const hits = [];
  for (const doc of index.docs) {
    let dot = 0; let dNorm = 0;
    for (const t of Object.keys(doc.tf)) {
      const w = (1 + Math.log(doc.tf[t])) * (index.idf[t] || 0);
      dNorm += w * w;
      if (qVec[t]) dot += w * qVec[t];
    }
    if (!dot || !dNorm) continue;
    let score = dot / (Math.sqrt(dNorm) * qNorm);
    if (phrase.length >= 4 && doc.text.toLowerCase().includes(phrase)) score *= 1.5;
    hits.push({
      score: Math.round(score * 10000) / 10000,
      source: doc.source,
      text: doc.text.trim().slice(0, 1000),
      id: doc.id,
    });
  }
  hits.sort((a, b) => b.score - a.score);
  return hits.slice(0, max).map(({ score, source, text }) => ({ score, source, text }));
}

// Split markdown into paragraph chunks; over-long paragraphs are cut at
// sentence/line boundaries so one huge note cannot swamp the ranking.
function chunkMarkdown(text, source) {
  const chunks = [];
  // Bullet lists (dated memory entries) chunk per bullet, not per paragraph,
  // so one entry cannot drag its neighbours into every search hit.
  const paragraphs = [];
  for (const para of String(text || '').split(/\n\s*\n/)) {
    const lines = para.split('\n');
    const bullets = lines.filter((l) => /^\s*[-*]\s+/.test(l)).length;
    if (bullets >= 2 && bullets >= lines.filter((l) => l.trim()).length / 2) {
      let current = '';
      for (const line of lines) {
        if (/^\s*[-*]\s+/.test(line) && current.trim()) {
          paragraphs.push(current); current = line;
        } else current += (current ? '\n' : '') + line;
      }
      if (current.trim()) paragraphs.push(current);
    } else paragraphs.push(para);
  }
  for (const para of paragraphs) {
    let rest = para.trim();
    if (rest.length < 10) continue;
    if (/^#{1,6}\s/.test(rest) && !rest.includes('\n')) continue; // heading only
    while (rest.length > 800) {
      let cut = rest.lastIndexOf('. ', 800);
      if (cut < 300) cut = rest.lastIndexOf('\n', 800);
      if (cut < 300) cut = 800;
      const piece = rest.slice(0, cut + 1).trim();
      if (piece.length >= 10) chunks.push(piece);
      rest = rest.slice(cut + 1).trim();
    }
    if (rest.length >= 10) chunks.push(rest);
  }
  return chunks.map((textChunk, i) => ({
    id: source + '#' + i, source, text: textChunk,
  }));
}

function memoryDocs(root) {
  const r = String(root || '.');
  const docs = [];
  const memoryDir = path.join(r, 'memory');
  let names = [];
  try { names = fs.readdirSync(memoryDir).sort(); } catch (_) { names = []; }
  for (const name of names) {
    if (!name.toLowerCase().endsWith('.md')) continue;
    try {
      const text = fs.readFileSync(path.join(memoryDir, name), 'utf8');
      docs.push(...chunkMarkdown(text, 'memory/' + name));
    } catch (_) { /* unreadable file: skip, search the rest */ }
  }
  const topLevel = path.join(r, 'MEMORY.md');
  if (fs.existsSync(topLevel)) {
    try {
      docs.push(...chunkMarkdown(fs.readFileSync(topLevel, 'utf8'), 'MEMORY.md'));
    } catch (_) { /* skip */ }
  }
  return docs;
}

function searchMemory(root, query, limit) {
  if (!String(query || '').trim()) return [];
  return searchIndex(buildIndex(memoryDocs(root)), query, limit);
}

// Append one dated, optionally tagged entry to memory/long-term.md.
function rememberLong(root, text, tags) {
  const clean = String(text == null ? '' : text).replace(/\s+/g, ' ').trim().slice(0, 2000);
  if (!clean) throw new Error('rememberLong: text is required');
  const tagList = (Array.isArray(tags) ? tags : String(tags || '').split(','))
    .map((t) => String(t).trim().toLowerCase().replace(/[^a-z0-9_-]+/g, '-')
      .replace(/^-+|-+$/g, '').slice(0, 40))
    .filter(Boolean)
    .filter((t, i, arr) => arr.indexOf(t) === i)
    .slice(0, 10);
  const dir = path.join(String(root || '.'), 'memory');
  const file = path.join(dir, 'long-term.md');
  fs.mkdirSync(dir, { recursive: true });
  if (!fs.existsSync(file)) {
    fs.writeFileSync(file, '# Long-term memory\n\nDated notes opensky keeps across sessions.\n\n');
  }
  const date = new Date().toISOString().slice(0, 10);
  const entry = '- ' + date + (tagList.length ? ' [' + tagList.join(', ') + ']' : '') +
    ' ' + clean + '\n';
  fs.appendFileSync(file, entry);
  return { ok: true, path: file, source: 'memory/long-term.md', entry: entry.trim() };
}

// Prompt-ready context block, hard-capped at maxChars. '' when nothing hits,
// so callers can inject it unconditionally.
function contextFor(root, query, maxChars) {
  const cap = maxChars === undefined || maxChars === null
    ? 1200 : Math.max(0, Number(maxChars) || 0);
  if (!cap) return '';
  const hits = searchMemory(root, query, 10);
  if (!hits.length) return '';
  const header = 'Relevant memory:\n';
  let out = header;
  for (const hit of hits) {
    const line = '- (' + hit.source + ') ' + hit.text.replace(/\s+/g, ' ') + '\n';
    if (out.length + line.length > cap) {
      const room = cap - out.length;
      if (room > 20) out += line.slice(0, room - 1).trimEnd() + '…';
      break;
    }
    out += line;
  }
  return out.length > cap ? out.slice(0, cap) : out.trimEnd();
}

module.exports = {
  tokenize, buildIndex, searchIndex, searchMemory,
  rememberLong, contextFor, chunkMarkdown, memoryDocs, STOPWORDS,
};
