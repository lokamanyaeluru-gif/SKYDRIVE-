'use strict';
// Home file index (v0.7): walk the home folder once, cache the listing
// as JSON, then answer "find my ..." from the cache with fuzzy scoring
// instead of crawling the disk on every ask. Dependency/cache folders
// are skipped, symlinks are never followed (no loops, no escaping the
// home tree), and the walk is capped so a huge home cannot hang it.
const fs = require('fs');
const path = require('path');

const INDEX_VERSION = 1;
const INDEX_FILENAME = 'file-index.json';
// Directory names never worth indexing: VCS, dependency, cache and
// app-data trees. opts.exclude adds more (names, or a predicate fn).
const DEFAULT_EXCLUDE = new Set([
  '.git', '.hg', '.svn', 'node_modules', 'bower_components',
  '.cache', '.npm', '.yarn', '.pnpm-store', '.local', '.mozilla',
  '.vscode', '.idea', '.gradle', '.m2', '.cargo', '.rustup',
  '.venv', 'venv', '__pycache__', '.next', '.nuxt', '.turbo',
  '.Trash', 'AppData', 'Library'
]);

function indexPath(dataRoot){ return path.join(String(dataRoot), INDEX_FILENAME); }

// Walk rootHome and build the index. Async; throws only when the root
// itself is missing/not a directory — unreadable subfolders are counted
// in skippedDirs and walked past.
// opts: {maxFiles=20000, maxDepth=10, exclude:[names]|fn(name,dirPath)}
// Returns {version, root, builtAt, entries, truncated, skippedDirs,
//          skippedSymlinks}; entries are files only:
//          {name, path, dir, ext, size, mtime} with ext lowercase and
//          dotless ('pdf', '' when none) and mtime an ISO string.
// Depth: files directly in rootHome are depth 1.
async function buildIndex(rootHome, opts){
  opts = opts || {};
  const root = path.resolve(String(rootHome || ''));
  const stat = await fs.promises.stat(root).catch(()=>null);
  if(!stat || !stat.isDirectory())
    throw new Error(`buildIndex: "${root}" is not a readable directory.`);
  const maxFiles = Math.max(1, Math.floor(opts.maxFiles) || 20000);
  const maxDepth = Math.max(1, Math.floor(opts.maxDepth) || 10);
  const excludeNames = new Set(DEFAULT_EXCLUDE);
  let excludeFn = null;
  if(Array.isArray(opts.exclude) || opts.exclude instanceof Set)
    for(const name of opts.exclude) excludeNames.add(String(name));
  else if(typeof opts.exclude === 'function') excludeFn = opts.exclude;

  const entries = [];
  let truncated = false, skippedDirs = 0, skippedSymlinks = 0;
  // Iterative stack walk: no recursion limit, deterministic order.
  const stack = [{ dir:root, depth:1 }];
  while(stack.length && !truncated){
    const { dir, depth } = stack.pop();
    let dirents;
    try{ dirents = await fs.promises.readdir(dir, { withFileTypes:true }); }
    catch(_){ skippedDirs++; continue; }
    dirents.sort((a, b)=> a.name < b.name ? -1 : a.name > b.name ? 1 : 0);
    const subdirs = [];
    for(const d of dirents){
      if(d.isSymbolicLink()){ skippedSymlinks++; continue; }
      const full = path.join(dir, d.name);
      if(d.isDirectory()){
        if(depth >= maxDepth) continue;
        if(excludeNames.has(d.name)) continue;
        if(excludeFn && excludeFn(d.name, full)) continue;
        subdirs.push({ dir:full, depth:depth + 1 });
      } else if(d.isFile()){
        if(entries.length >= maxFiles){ truncated = true; break; }
        let st;
        try{ st = await fs.promises.stat(full); }
        catch(_){ continue; } // vanished mid-walk; not fatal
        const ext = path.extname(d.name).slice(1).toLowerCase();
        entries.push({ name:d.name, path:full, dir, ext,
          size:st.size, mtime:new Date(st.mtimeMs).toISOString() });
      }
      // sockets/fifos/devices are not files to find: ignored.
    }
    // Push reversed so the stack pops subdirs in sorted order.
    for(let i = subdirs.length - 1; i >= 0; i--) stack.push(subdirs[i]);
  }
  return { version:INDEX_VERSION, root, builtAt:new Date().toISOString(),
    entries, truncated, skippedDirs, skippedSymlinks };
}

// Persist index (object from buildIndex, or a bare entries array) to
// dataRoot/file-index.json, atomically via tmp file + rename.
async function saveIndex(dataRoot, index){
  const data = Array.isArray(index)
    ? { version:INDEX_VERSION, root:null, builtAt:new Date().toISOString(),
        entries:index, truncated:false }
    : index;
  if(!data || !Array.isArray(data.entries))
    throw new Error('saveIndex: expected an index object or entries array.');
  await fs.promises.mkdir(String(dataRoot), { recursive:true });
  const file = indexPath(dataRoot);
  const tmp = file + '.tmp';
  await fs.promises.writeFile(tmp, JSON.stringify(data), 'utf8');
  await fs.promises.rename(tmp, file);
  return file;
}
// Load the cached index, or null when missing/corrupt/wrong shape
// (callers then rebuild — a bad cache must never crash a search).
async function loadIndex(dataRoot){
  if(!dataRoot) return null;
  try{
    const data = JSON.parse(
      await fs.promises.readFile(indexPath(dataRoot), 'utf8'));
    if(!data || !Array.isArray(data.entries)) return null;
    return data;
  }catch(_){ return null; }
}

function tokenize(s){
  return String(s || '').toLowerCase().split(/[^a-z0-9]+/).filter(Boolean);
}
// Is needle a subsequence of haystack? ("rprt" ~ "report")
function isSubsequence(needle, haystack){
  let i = 0;
  for(const ch of haystack){ if(ch === needle[i]) i++; if(i === needle.length) return true; }
  return i === needle.length;
}
function tokenScore(token, entry, nameLow, stemLow, pathLow){
  if(nameLow === token) return 100;
  if(stemLow === token) return 90;
  if(entry.ext && entry.ext === token) return 70;
  if(nameLow.startsWith(token)) return 60;
  if(nameLow.includes(token)) return 50;
  if(tokenize(entry.name).some(t => t.startsWith(token))) return 40;
  if(pathLow.includes(token)) return 25;
  if(token.length >= 3 && isSubsequence(token, stemLow)) return 15;
  return 0;
}
// Fuzzy search over entries (array, or an index object). Every query
// token must match somewhere (name > extension > path > subsequence),
// so "tax report pdf" narrows instead of flooding. Returns up to
// `limit` (default 20) copies of entries with a score, best first;
// ties break toward shorter names, then path, for stable ordering.
function searchIndex(entriesOrIndex, query, limit){
  const entries = Array.isArray(entriesOrIndex)
    ? entriesOrIndex
    : (entriesOrIndex && entriesOrIndex.entries) || [];
  const tokens = tokenize(query);
  if(!tokens.length || !entries.length) return [];
  const cap = Math.max(1, Math.floor(limit) || 20);
  const queryLow = String(query).trim().toLowerCase();
  const scored = [];
  for(const entry of entries){
    const nameLow = String(entry.name || '').toLowerCase();
    const stemLow = entry.ext && nameLow.endsWith('.' + entry.ext)
      ? nameLow.slice(0, -(entry.ext.length + 1)) : nameLow;
    const pathLow = String(entry.path || '').toLowerCase();
    let score = 0, matched = true;
    for(const token of tokens){
      const s = tokenScore(token, entry, nameLow, stemLow, pathLow);
      if(!s){ matched = false; break; }
      score += s;
    }
    if(!matched) continue;
    if(nameLow.includes(queryLow)) score += 30; // whole phrase in name
    scored.push({ ...entry, score });
  }
  scored.sort((a, b)=> b.score - a.score
    || a.name.length - b.name.length
    || (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
  return scored.slice(0, cap);
}

// Find files by query, using the cached index when it is fresh.
// {home, dataRoot, query, refresh, limit, maxAgeMs=12h, maxFiles,
//  maxDepth, exclude}
// Cache is used only when it exists, was built for this same home, and
// is younger than maxAgeMs; otherwise the index is rebuilt and saved
// (when dataRoot is given). refresh:true forces a rebuild.
// Returns {results, fromCache, builtAt, total, truncated, root}.
async function findFiles(opts){
  opts = opts || {};
  const home = path.resolve(String(opts.home || ''));
  const maxAgeMs = opts.maxAgeMs == null ? 12 * 60 * 60 * 1000 : opts.maxAgeMs;
  let index = null, fromCache = false;
  if(!opts.refresh && opts.dataRoot){
    const cached = await loadIndex(opts.dataRoot);
    const age = cached && cached.builtAt
      ? Date.now() - Date.parse(cached.builtAt) : Infinity;
    if(cached && cached.root === home && age >= 0 && age <= maxAgeMs){
      index = cached; fromCache = true;
    }
  }
  if(!index){
    index = await buildIndex(home, { maxFiles:opts.maxFiles,
      maxDepth:opts.maxDepth, exclude:opts.exclude });
    if(opts.dataRoot) await saveIndex(opts.dataRoot, index);
  }
  return { results:searchIndex(index.entries, opts.query, opts.limit),
    fromCache, builtAt:index.builtAt, total:index.entries.length,
    truncated:!!index.truncated, root:index.root };
}

module.exports = { buildIndex, saveIndex, loadIndex, searchIndex,
  findFiles, indexPath, tokenize, DEFAULT_EXCLUDE, INDEX_FILENAME };
