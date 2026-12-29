import { readFileSync, writeFileSync, readdirSync, statSync, existsSync, mkdirSync } from 'node:fs';
import { createHash } from 'node:crypto';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

export const INDEX_VERSION = 2;
const SCRIPT_DIR = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(SCRIPT_DIR, '..', '..');
const AI_DIR = path.join(ROOT, '.ai');
const INDEX_DIR = path.join(AI_DIR, 'index');
const CONFIG = JSON.parse(readFileSync(path.join(AI_DIR, 'config.json'), 'utf8'));

const ALWAYS_IGNORE_DIRS = new Set([
  'node_modules', '.git', 'dist', 'build', 'coverage', '.nuxt', '.output', '.next',
  '.cache', '.vitest', '.data', 'data', '.ai', '.unslop-shots', 'vendor',
  '.opencode', '.claude-plugin', '.agents',
]);
const IGNORE_EXT = new Set(['.png', '.jpg', '.jpeg', '.gif', '.svg', '.ico', '.webp', '.avif', '.mp4', '.webm', '.woff', '.woff2', '.ttf', '.otf', '.pdf', '.zip', '.db', '.db-wal', '.db-shm', '.log', '.map', '.dmg', '.pyc']);
const CODE_EXT = new Set(['.js', '.mjs', '.cjs', '.ts', '.vue', '.sql', '.sh', '.yml', '.yaml', '.html']);
const PARSE_EXT = new Set(['.js', '.mjs', '.cjs', '.ts', '.vue']);
const MAX_FILE_SIZE = 512 * 1024;

function rel(p) { return p.split(path.sep).join('/'); }
function sha256(text) { return createHash('sha256').update(text).digest('hex'); }
function hashFile(file) { return sha256(readFileSync(file)); }
function posixDir(p) { return path.posix.dirname(p); }

function isIgnored(relPath, isDir = false) {
  const parts = relPath.split('/');
  if (parts.some(p => ALWAYS_IGNORE_DIRS.has(p))) return true;
  if (isDir && (CONFIG.ignoreDirs || []).includes(relPath)) return true;
  if (CONFIG.ignorePrefixes && CONFIG.ignorePrefixes.some(p => relPath === p || relPath.startsWith(p.endsWith('/') ? p : p + '/'))) return true;
  const base = parts[parts.length - 1];
  if (base.startsWith('.env')) return true;
  if (base === '.DS_Store' || base === 'package-lock.json' || base === 'pnpm-lock.yaml' || base === 'yarn.lock') return true;
  if (base.startsWith('._')) return true;
  if (/\.min\.(js|css)$/.test(base)) return true;
  return false;
}

function walk(dir = ROOT, relBase = '', out = []) {
  let entries;
  try { entries = readdirSync(dir, { withFileTypes: true }); } catch { return out; }
  for (const entry of entries) {
    const r = relBase ? `${relBase}/${entry.name}` : entry.name;
    if (isIgnored(r, entry.isDirectory())) continue;
    const abs = path.join(dir, entry.name);
    if (entry.isDirectory()) walk(abs, r, out);
    else if (entry.isFile()) {
      const ext = path.extname(entry.name).toLowerCase();
      if (!CODE_EXT.has(ext) || IGNORE_EXT.has(ext)) continue;
      if (statSync(abs).size > MAX_FILE_SIZE) continue;
      out.push(r);
    }
  }
  return out.sort();
}

function moduleFor(relPath) {
  let best = null;
  for (const [name, mod] of Object.entries(CONFIG.modules || {})) {
    for (const inc of mod.include || []) {
      const prefix = inc.endsWith('/') ? inc : inc + '/';
      if (relPath === inc || relPath.startsWith(prefix)) {
        if (!best || inc.length > best.len) best = { name, len: inc.length };
      }
    }
  }
  return best?.name || 'other';
}

function cleanSource(src) {
  // Preserve newlines so line numbers stay accurate.
  let out = '';
  let i = 0, state = 'code';
  while (i < src.length) {
    const c = src[i], n = src[i + 1];
    if (state === 'code') {
      if (c === '/' && n === '/') { state = 'line'; out += '  '; i += 2; continue; }
      if (c === '/' && n === '*') { state = 'block'; out += '  '; i += 2; continue; }
      if (c === '"' || c === "'" || c === '`') { state = c; out += c; i++; continue; }
      out += c; i++;
    } else if (state === 'line') {
      if (c === '\n') { state = 'code'; out += '\n'; } else out += ' ';
      i++;
    } else if (state === 'block') {
      if (c === '*' && n === '/') { state = 'code'; out += '  '; i += 2; }
      else { out += c === '\n' ? '\n' : ' '; i++; }
    } else {
      if (c === '\\') { out += '  '; i += 2; continue; }
      if (c === state) { state = 'code'; out += c; i++; continue; }
      out += c === '\n' ? '\n' : ' '; i++;
    }
  }
  return out;
}

function lineAt(src, idx) { let line = 1; for (let i = 0; i < idx && i < src.length; i++) if (src[i] === '\n') line++; return line; }
function normalizeSig(s) { return String(s || '').replace(/\s+/g, ' ').replace(/,\s*\)/g, ')').trim().slice(0, 160); }

function parseImports(source) {
  const imports = [];
  const add = (sourceSpec, names = [], kind = 'import') => {
    if (!sourceSpec) return;
    imports.push({ source: sourceSpec, names, kind });
  };
  let m;
  const namedRe = /import\s+(?:type\s+)?([\s\S]*?)\s+from\s+['"]([^'"]+)['"]/g;
  while ((m = namedRe.exec(source))) {
    const clause = m[1].trim();
    const names = [];
    const braces = clause.match(/\{([\s\S]*?)\}/);
    if (braces) for (const part of braces[1].split(',')) {
      const clean = part.trim().replace(/^type\s+/, '');
      if (!clean) continue;
      const as = clean.split(/\s+as\s+/);
      names.push(as[0].trim());
    }
    const before = clause.replace(/\{[\s\S]*?\}/, '').replace(/,/g, ' ').trim();
    for (const part of before.split(/\s+/)) {
      if (!part || part === '*' || part === 'type') continue;
      const ns = part.match(/^\*\s+as\s+(\w+)/);
      if (ns) { names.push(`*:${ns[1]}`); continue; }
      if (/^\w+$/.test(part)) names.push(part);
    }
    add(m[2], names, 'import');
  }
  const sideRe = /import\s+['"]([^'"]+)['"]/g;
  while ((m = sideRe.exec(source))) add(m[1], [], 'side-effect');
  const exportRe = /export\s+(?:type\s+)?\{([\s\S]*?)\}\s+from\s+['"]([^'"]+)['"]/g;
  while ((m = exportRe.exec(source))) {
    const names = m[1].split(',').map(x => x.trim().replace(/^type\s+/, '').split(/\s+as\s+/)[0].trim()).filter(Boolean);
    add(m[2], names, 're-export');
  }
  const dynRe = /\bimport\s*\(\s*['"]([^'"]+)['"]\s*\)/g;
  while ((m = dynRe.exec(source))) add(m[1], [], 'dynamic');
  const reqRe = /\brequire\s*\(\s*['"]([^'"]+)['"]\s*\)/g;
  while ((m = reqRe.exec(source))) add(m[1], [], 'require');
  const uniq = new Map();
  for (const imp of imports) {
    const key = imp.source + '|' + imp.kind;
    const prev = uniq.get(key);
    if (prev) prev.names = [...new Set([...prev.names, ...imp.names])];
    else uniq.set(key, imp);
  }
  return [...uniq.values()];
}

function extractBalancedParen(src, openIdx) {
  let depth = 0, inStr = null;
  for (let i = openIdx; i < src.length && i < openIdx + 1200; i++) {
    const c = src[i];
    if (inStr) { if (c === '\\') i++; else if (c === inStr) inStr = null; continue; }
    if (c === '"' || c === "'" || c === '`') { inStr = c; continue; }
    if (c === '(') depth++;
    else if (c === ')') { depth--; if (depth === 0) return i; }
  }
  return -1;
}

function parseCode(source, relPath) {
  const cleaned = cleanSource(source);
  const symbols = [];
  const seen = new Set();
  const addSym = (name, kind, exported, signature, line) => {
    if (!name || !/^[A-Za-z_$][\w$]*$/.test(name)) return;
    const key = `${kind}:${name}:${line}`;
    if (seen.has(key)) return;
    seen.add(key);
    symbols.push({ name, kind, exported: Boolean(exported), signature: normalizeSig(signature), line });
  };
  const lines = cleaned.split('\n');
  const exportNames = new Set();
  for (let i = 0; i < lines.length; i++) {
    const raw = lines[i];
    const line = i + 1;
    const exp = /^\s*export\s+/.test(raw);
    const trimmed = raw.trim();
    if (!trimmed || trimmed.startsWith('*')) continue;

    // export { a, b as c }
    let m = trimmed.match(/^export\s*(?:type\s*)?\{([\s\S]*?)\}/);
    if (m) {
      for (const part of m[1].split(',')) {
        const clean = part.trim().replace(/^type\s+/, '');
        if (!clean) continue;
        const names = clean.split(/\s+as\s+/);
        const local = names[0].trim(), outName = (names[1] || names[0]).trim();
        addSym(outName, 'export', true, outName, line);
        exportNames.add(outName);
      }
      continue;
    }
    if (/^export\s+default\b/.test(trimmed)) {
      const inner = trimmed.match(/^export\s+default\s+(?:async\s+)?function\s+(\w+)/) || trimmed.match(/^export\s+default\s+class\s+(\w+)/);
      addSym(inner ? inner[1] : 'default', inner ? (trimmed.includes('class') ? 'class' : 'function') : 'default', true, trimmed.slice(0, 120), line);
      continue;
    }
    // function
    m = trimmed.match(/^(export\s+)?(?:default\s+)?(?:async\s+)?function\s*\*?\s*([A-Za-z_$][\w$]*)\s*/);
    if (m) {
      const open = cleaned.indexOf('(', raw ? 0 : 0);
      let sig = m[2] + '()';
      const idxLine = lines.slice(0, i).join('\n').length + raw.indexOf(m[2]) + m[2].length;
      const parenIdx = source.indexOf('(', idxLine);
      if (parenIdx >= 0 && parenIdx - idxLine < 120) {
        const close = extractBalancedParen(source, parenIdx);
        if (close > parenIdx) sig = m[2] + source.slice(parenIdx, close + 1);
      }
      addSym(m[2], 'function', Boolean(m[1]) || /^export\s+default/.test(trimmed), sig, line);
      continue;
    }
    // class
    m = trimmed.match(/^(export\s+)?(?:default\s+)?(?:abstract\s+)?class\s+([A-Za-z_$][\w$]*)/);
    if (m) {
      addSym(m[2], 'class', Boolean(m[1]) || /^export\s+default/.test(trimmed), `class ${m[2]}`, line);
      // Capture methods inside the class body at depth 1.
      let depth = 0, started = false;
      for (let j = i; j < lines.length; j++) {
        const l = lines[j];
        for (const ch of l) {
          if (ch === '{') { depth++; started = true; }
          else if (ch === '}') depth--;
        }
        if (j > i && started && depth >= 1) {
          const mm = l.match(/^\s*(?:(?:public|private|protected|static|async|readonly|override|get|set)\s+)*([A-Za-z_$][\w$]*)\s*\(([^)]*)\)\s*(?::\s*[^{=]+)?\{/);
          if (mm && !['if', 'for', 'while', 'switch', 'catch', 'return', 'function', 'constructor'].includes(mm[1])) {
            addSym(`${m[2]}.${mm[1]}`, 'method', false, `${mm[1]}(${mm[2].trim()})`, j + 1);
          } else if (mm && mm[1] === 'constructor') {
            addSym(`${m[2]}.constructor`, 'method', false, `constructor(${mm[2].trim()})`, j + 1);
          }
        }
        if (started && depth <= 0) break;
        if (j - i > 600) break;
      }
      continue;
    }
    // interface
    m = trimmed.match(/^(export\s+)?interface\s+([A-Za-z_$][\w$]*)/);
    if (m) { addSym(m[2], 'interface', Boolean(m[1]), trimmed.replace(/\s*\{.*$/, ''), line); continue; }
    // type alias
    m = trimmed.match(/^(export\s+)?type\s+([A-Za-z_$][\w$]*)/);
    if (m) { addSym(m[2], 'type', Boolean(m[1]), trimmed.replace(/\s*=.*$/, ''), line); continue; }
    // const / let / var (incl. arrow functions)
    m = trimmed.match(/^(export\s+)?(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*(?::[^=]+)?=\s*(async\s*)?(?:\(([^)]*)\)|([A-Za-z_$][\w$]*))\s*=>/);
    if (m) {
      const args = m[4] !== undefined ? m[4] : m[5];
      addSym(m[2], 'function', Boolean(m[1]), `${m[2]}(${(args || '').trim()})`, line);
      continue;
    }
    m = trimmed.match(/^(export\s+)?(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*(?::[^=]+)?=\s*(async\s*)?function\b/);
    if (m) { addSym(m[2], 'function', Boolean(m[1]), `${m[2]}(...)`, line); continue; }
    m = trimmed.match(/^(export\s+)?(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*=\s*(?:computed|ref|reactive|defineProps|defineEmits|defineModel|withDefaults|createRouter|defineStore|defineNuxtConfig|defineEventHandler)\b/);
    if (m) { addSym(m[2], 'const', Boolean(m[1]), `${m[2]} = ...`, line); continue; }
    // exported plain const/let
    m = trimmed.match(/^(export\s+)(const|let|var)\s+([A-Za-z_$][\w$]*)/);
    if (m) { addSym(m[3], 'const', true, `${m[3]}`, line); continue; }
    // CommonJS
    m = trimmed.match(/^(?:module\.)?exports\.([A-Za-z_$][\w$]*)\s*=/);
    if (m) { addSym(m[1], 'export', true, m[1], line); continue; }
    m = trimmed.match(/^module\.exports\s*=\s*\{([\s\S]*?)\}/);
    if (m) {
      for (const part of m[1].split(',')) {
        const n = part.trim().split(':')[0].trim();
        if (n) addSym(n, 'export', true, n, line);
      }
    }
  }
  // Merge export list marks
  for (const s of symbols) if (exportNames.has(s.name)) s.exported = true;
  return symbols;
}

function parseVue(source, relPath) {
  const component = path.posix.basename(relPath, '.vue');
  const scriptBlocks = [];
  const re = /<script\b[^>]*>([\s\S]*?)<\/script>/gi;
  let m;
  while ((m = re.exec(source))) scriptBlocks.push(m[1]);
  const script = scriptBlocks.join('\n');
  const symbols = [{
    name: component, kind: 'component', exported: true, signature: `<${component}>`,
    line: 1, props: [...source.matchAll(/defineProps\s*<([\s\S]*?)>\s*\(/g)].map(x => normalizeSig(x[1])).slice(0, 1),
  }];
  if (script) {
    const scriptSymbols = parseCode(script, relPath + '.ts');
    // Adjust approximate line offsets for script inside SFC.
    const scriptStartLine = lineAt(source, source.indexOf(script.slice(0, 40)) || 0);
    for (const s of scriptSymbols) s.line += Math.max(0, scriptStartLine - 1);
    symbols.push(...scriptSymbols);
  }
  return { symbols, imports: parseImports(script), component };
}

function extractRoutes(relPath, source, cleaned) {
  const routes = [];
  const endpoints = [];
  // Express style
  const expressRe = /\b(?:app|router)\.(get|post|put|patch|delete|all)\(\s*['"]([^'"]+)['"]/g;
  let m;
  while ((m = expressRe.exec(source))) {
    const rec = { method: m[1].toUpperCase(), path: m[2], line: lineAt(source, m.index) };
    routes.push(rec);
    if (m[2].startsWith('/v1') || m[2].startsWith('/api') || m[2] === '/health' || m[2] === '/connect') endpoints.push(rec);
  }
  // Minimal node:http routers checking req.method + pathname
  const manualRe = /req\.method\s*===\s*['"]([A-Z]+)['"]\s*&&\s*pathname\s*===\s*['"]([^'"]+)['"]/g;
  while ((m = manualRe.exec(source))) {
    const rec = { method: m[1], path: m[2], line: lineAt(source, m.index) };
    routes.push(rec);
    if (m[2].startsWith('/api') || m[2] === '/health') endpoints.push(rec);
  }
  const manualPathRe = /(?:req\.method\s*===\s*['"]([A-Z]+)['"]\s*&&\s*\(\s*)?\(?pathname\s*===\s*['"](\/api\/admin\/[^'"]+)['"]/g;
  while ((m = manualPathRe.exec(source))) {
    const window = source.slice(Math.max(0, m.index - 200), m.index);
    const methodMatch = m[1] ? [null, m[1]] : window.match(/req\.method\s*===\s*['"]([A-Z]+)['"]\s*&&\s*$/);
    const rec = { method: methodMatch ? methodMatch[1] : 'GET', path: m[2], line: lineAt(source, m.index) };
    if (!endpoints.some(e => e.path === rec.path && e.method === rec.method)) endpoints.push(rec);
  }
  // Vue Router definitions
  const routerRe = /\{\s*path:\s*['"]([^'"]+)['"]\s*,\s*(?:name:\s*['"][^'"]+['"]\s*,\s*)?(?:redirect:\s*['"][^'"]+['"]\s*,\s*)?component:\s*(?:\(\)\s*=>\s*import\(\s*['"]([^'"]+)['"]\s*\)|([A-Za-z_$][\w$]*))/g;
  while ((m = routerRe.exec(cleaned))) {
    routes.push({ method: 'PAGE', path: m[1], component: m[2] || m[3], line: lineAt(cleaned, m.index) });
  }
  // Redirect routes in Vue router
  const redirectRe = /\{\s*path:\s*['"]([^'"]+)['"]\s*,\s*redirect:\s*['"]([^'"]+)['"]/g;
  while ((m = redirectRe.exec(cleaned))) routes.push({ method: 'PAGE', path: m[1], redirect: m[2], line: lineAt(cleaned, m.index) });
  // Nitro API file routes
  if (relPath.startsWith('server/api/')) {
    const methodM = relPath.match(/\.(get|post|put|patch|delete)\.(?:ts|js)$/);
    const method = methodM ? methodM[1].toUpperCase() : 'ANY';
    let p = relPath.slice('server/api/'.length).replace(/\.(?:get|post|put|patch|delete)?\.(?:ts|js)$/, '');
    p = '/' + p.split('/').map(seg => seg === 'index' ? '' : seg.replace(/^\[\.\.\.(\w+)\]$/, '*$1').replace(/^\[(\w+)\]$/, ':$1')).filter(Boolean).join('/');
    if (p === '/') p = '/api';
    else p = '/api' + p;
    endpoints.push({ method, path: p, line: 1 });
  }
  // Nuxt pages file routes
  if (relPath.startsWith('app/pages/')) {
    let p = relPath.slice('app/pages/'.length).replace(/\.vue$/, '');
    p = '/' + p.split('/').map(seg => seg === 'index' ? '' : seg.replace(/^\[\.\.\.(\w+)\]$/, '*$1').replace(/^\[(\w+)\]$/, ':$1')).filter(Boolean).join('/');
    routes.push({ method: 'PAGE', path: p, component: relPath, line: 1 });
  }
  return { routes, endpoints };
}

function parseSql(source) {
  const tables = [];
  const re = /CREATE\s+TABLE(?:\s+IF\s+NOT\s+EXISTS)?\s+["`]?([A-Za-z_][\w.]*)["`]?/gi;
  let m;
  while ((m = re.exec(source))) tables.push(m[1]);
  const symbols = [];
  re.lastIndex = 0;
  let tm;
  while ((tm = re.exec(source))) symbols.push({ name: tm[1], kind: 'table', exported: true, signature: `table ${tm[1]}`, line: lineAt(source, tm.index) });
  return { tables, symbols };
}

function resolveImport(fromFile, spec, allFiles) {
  let base = spec.split('?')[0];
  if (base.startsWith('.')) base = path.posix.normalize(path.posix.join(posixDir(fromFile), base));
  else {
    const aliases = CONFIG.resolveAliases || {};
    let matched = false;
    for (const [prefix, target] of Object.entries(aliases)) {
      if (base.startsWith(prefix)) {
        base = path.posix.normalize(path.posix.join(target, base.slice(prefix.length)));
        matched = true;
        break;
      }
    }
    if (!matched) return null;
  }
  const candidates = [base];
  const noExt = base.replace(/\.(js|mjs|cjs|ts|vue)$/, '');
  for (const ext of ['.ts', '.js', '.mjs', '.cjs', '.vue']) candidates.push(noExt + ext);
  for (const ext of ['.ts', '.js', '.mjs', '.cjs', '.vue']) candidates.push(base.replace(/\/$/, '') + '/index' + ext);
  for (const c of candidates) if (allFiles.has(c)) return c;
  return null;
}

function parseFile(relPath, content) {
  const ext = path.extname(relPath).toLowerCase();
  const lang = ext === '.vue' ? 'vue' : ext === '.ts' ? 'ts' : ext === '.sql' ? 'sql' : ext === '.html' ? 'html' : ext === '.yml' || ext === '.yaml' ? 'yaml' : ext === '.sh' ? 'shell' : 'js';
  let symbols = [], imports = [], component = null, tables = [];
  if (ext === '.vue') ({ symbols, imports, component } = parseVue(content, relPath));
  else if (PARSE_EXT.has(ext)) {
    symbols = parseCode(content, relPath);
    imports = parseImports(content);
  } else if (ext === '.sql') ({ tables, symbols } = parseSql(content));
  else if (ext === '.html') {
    const title = content.match(/<title>([\s\S]*?)<\/title>/i);
    symbols = [{ name: title ? title[1].trim().slice(0, 80) : path.posix.basename(relPath), kind: 'page', exported: true, signature: relPath, line: 1 }];
  }
  const cleaned = PARSE_EXT.has(ext) ? cleanSource(content) : content;
  const { routes, endpoints } = extractRoutes(relPath, content, cleaned);
  const exports = symbols.filter(s => s.exported).map(s => s.name);
  return {
    record: {
      hash: sha256(content), size: Buffer.byteLength(content), lang,
      module: moduleFor(relPath),
      exports: [...new Set(exports)],
      imports: imports.map(i => ({ source: i.source, names: i.names, kind: i.kind })),
      routes, endpoints, tables,
      ...(component ? { component } : {}),
    },
    symbols,
  };
}

function scanAndParse(previousFiles = null) {
  const files = walk();
  const fileSet = new Set(files);
  const filesMap = {}, symbolsMap = {};
  const cache = previousFiles || {};
  for (const relPath of files) {
    const abs = path.join(ROOT, relPath);
    const content = readFileSync(abs);
    const hash = sha256(content);
    if (cache[relPath] && cache[relPath].hash === hash && previousFiles) {
      filesMap[relPath] = cache[relPath];
      continue;
    }
    const parsed = parseFile(relPath, content.toString('utf8'));
    filesMap[relPath] = parsed.record;
    symbolsMap[relPath] = { symbols: parsed.symbols };
  }
  return { files, fileSet, filesMap, symbolsMap };
}

function buildDeps(filesMap, fileSet) {
  const forward = {};
  for (const [relPath, rec] of Object.entries(filesMap)) {
    const deps = [];
    for (const imp of rec.imports || []) {
      const resolved = resolveImport(relPath, imp.source, fileSet);
      if (resolved && resolved !== relPath && !deps.includes(resolved)) deps.push(resolved);
    }
    rec.resolvedImports = deps;
    if (rec.imports) rec.external = [...new Set(rec.imports.filter(i => !resolveImport(relPath, i.source, fileSet)).map(i => i.source))];
    forward[relPath] = deps.sort();
  }
  const reverse = {};
  for (const f of Object.keys(filesMap)) reverse[f] = [];
  for (const [f, deps] of Object.entries(forward)) for (const d of deps) { if (reverse[d] && !reverse[d].includes(f)) reverse[d].push(f); }
  for (const f of Object.keys(reverse)) reverse[f].sort();
  return { forward, reverse };
}

function buildModuleDeps(filesMap, deps) {
  const modules = {};
  for (const name of Object.keys(CONFIG.modules || {})) modules[name] = { files: 0, outgoing: {}, incoming: {}, internalEdges: 0 };
  for (const [f, rec] of Object.entries(filesMap)) {
    const mod = rec.module;
    if (!modules[mod]) modules[mod] = { files: 0, outgoing: {}, incoming: {}, internalEdges: 0 };
    modules[mod].files++;
  }
  for (const [f, list] of Object.entries(deps.forward)) {
    const from = filesMap[f]?.module;
    for (const dep of list) {
      const to = filesMap[dep]?.module;
      if (!from || !to) continue;
      if (from === to) { if (modules[from]) modules[from].internalEdges++; continue; }
      if (modules[from]) modules[from].outgoing[to] = (modules[from].outgoing[to] || 0) + 1;
      if (modules[to]) modules[to].incoming[from] = (modules[to].incoming[from] || 0) + 1;
    }
  }
  return modules;
}

function moduleDigests(filesMap) {
  const byModule = {};
  for (const [f, rec] of Object.entries(filesMap)) {
    const mod = rec.module;
    (byModule[mod] ||= []).push(`${f}:${rec.hash}`);
  }
  const out = {};
  for (const [mod, list] of Object.entries(byModule)) out[mod] = sha256(list.sort().join('\n')).slice(0, 16);
  return out;
}

function gitBranch() {
  try { return execFileSync('git', ['rev-parse', '--abbrev-ref', 'HEAD'], { cwd: ROOT, stdio: ['ignore', 'pipe', 'ignore'] }).toString().trim(); }
  catch { return null; }
}

function writeIndex(filesMap, symbolsMap, deps) {
  mkdirSync(INDEX_DIR, { recursive: true });
  const generatedAt = new Date().toISOString();
  const filesDoc = { version: INDEX_VERSION, generatedAt, rootName: CONFIG.name, gitBranch: gitBranch(), modules: moduleDigests(filesMap), files: filesMap };
  const symbolsDoc = { version: INDEX_VERSION, generatedAt, files: symbolsMap };
  const depsDoc = { version: INDEX_VERSION, generatedAt, forward: deps.forward, reverse: deps.reverse, moduleEdges: buildModuleDeps(filesMap, deps) };
  writeFileSync(path.join(INDEX_DIR, 'files.json'), JSON.stringify(filesDoc));
  writeFileSync(path.join(INDEX_DIR, 'symbols.json'), JSON.stringify(symbolsDoc));
  writeFileSync(path.join(INDEX_DIR, 'dependencies.json'), JSON.stringify(depsDoc));
  return { filesDoc, symbolsDoc, depsDoc };
}

function loadIndex({ silent = false } = {}) {
  const fp = path.join(INDEX_DIR, 'files.json');
  const sp = path.join(INDEX_DIR, 'symbols.json');
  const dp = path.join(INDEX_DIR, 'dependencies.json');
  if (!existsSync(fp) || !existsSync(sp) || !existsSync(dp)) {
    if (!silent) console.error('Index missing. Run: npm run ai:index');
    process.exitCode = 2;
    return null;
  }
  try {
    const files = JSON.parse(readFileSync(fp, 'utf8'));
    const symbols = JSON.parse(readFileSync(sp, 'utf8'));
    const deps = JSON.parse(readFileSync(dp, 'utf8'));
    if (files.version !== INDEX_VERSION || symbols.version !== INDEX_VERSION || deps.version !== INDEX_VERSION) {
      if (!silent) console.error('Index format changed. Run: npm run ai:index');
      process.exitCode = 2;
      return null;
    }
    return { files: files.files, symbols: symbols.files, deps, meta: files };
  } catch (e) {
    if (!silent) console.error('Index corrupted. Run: npm run ai:index');
    process.exitCode = 2;
    return null;
  }
}

function parseArgs(argv) {
  const args = [], flags = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--json') flags.json = true;
    else if (a === '--limit' || a === '-n') flags.limit = Number(argv[++i]) || 15;
    else if (a.startsWith('--limit=')) flags.limit = Number(a.split('=')[1]) || 15;
    else if (a === '--kind') flags.kind = argv[++i];
    else if (a.startsWith('--kind=')) flags.kind = a.split('=')[1];
    else if (a === '--verbose' || a === '-v') flags.verbose = true;
    else if (a === '--module' || a === '-m') flags.module = argv[++i];
    else if (a.startsWith('--module=')) flags.module = a.split('=')[1];
    else args.push(a);
  }
  return { args, flags };
}

function cmdIndex() {
  const t0 = Date.now();
  const { files, fileSet, filesMap, symbolsMap } = scanAndParse(null);
  const deps = buildDeps(filesMap, fileSet);
  const { symbolsDoc } = (() => {
    const out = writeIndex(filesMap, symbolsMap, deps);
    return out;
  })();
  const symbols = Object.values(symbolsDoc.files).reduce((n, v) => n + v.symbols.length, 0);
  const endpoints = Object.values(filesMap).reduce((n, v) => n + (v.endpoints?.length || 0), 0);
  const routes = Object.values(filesMap).reduce((n, v) => n + (v.routes?.length || 0), 0);
  const tables = Object.values(filesMap).reduce((n, v) => n + (v.tables?.length || 0), 0);
  console.log(`Indexed ${files.length} files, ${symbols} symbols, ${endpoints} endpoints, ${routes} routes, ${tables} tables in ${Date.now() - t0} ms`);
}

function cmdUpdate(flags = {}) {
  const t0 = Date.now();
  const existing = loadIndex({ silent: true });
  if (!existing) {
    console.log('No valid index — running full rebuild.');
    return cmdIndex();
  }
  const prevFiles = existing.files;
  const prevBranch = existing.meta.gitBranch;
  const currentFiles = walk();
  const currentSet = new Set(currentFiles);
  const added = [], changed = [], deleted = [], renamed = [];
  const currentHashes = new Map();
  for (const f of currentFiles) currentHashes.set(f, hashFile(path.join(ROOT, f)));
  for (const f of currentFiles) {
    if (!prevFiles[f]) added.push(f);
    else if (prevFiles[f].hash !== currentHashes.get(f)) changed.push(f);
  }
  for (const f of Object.keys(prevFiles)) if (!currentSet.has(f)) deleted.push(f);
  // Rename detection: deleted + added with equal content hash
  for (const d of [...deleted]) {
    const idx = added.findIndex(a => currentHashes.get(a) === prevFiles[d].hash);
    if (idx >= 0) {
      const a = added[idx];
      renamed.push([d, a]);
      deleted.splice(deleted.indexOf(d), 1);
      added.splice(idx, 1);
    }
  }
  const touched = new Set([...added, ...changed]);
  const nextFiles = {};
  const nextSymbols = {};
  // Reuse unchanged records and symbols.
  for (const f of currentFiles) {
    if (!touched.has(f) && prevFiles[f]) {
      nextFiles[f] = prevFiles[f];
      const prevSyms = existing.symbols[f] || { symbols: [] };
      nextSymbols[f] = prevSyms;
    } else {
      const content = readFileSync(path.join(ROOT, f), 'utf8');
      const parsed = parseFile(f, content);
      nextFiles[f] = parsed.record;
      nextSymbols[f] = { symbols: parsed.symbols };
    }
  }
  for (const [, a] of renamed) {
    const [, b] = renamed.find(r => r[1] === a) || [];
    // old record/symbols copied under new path by reuse; update internal self-references are regenerated below.
  }
  for (const [oldP, newP] of renamed) {
    if (prevFiles[oldP] && nextFiles[newP]) {
      nextFiles[newP] = { ...prevFiles[oldP] };
      nextSymbols[newP] = existing.symbols[oldP] || { symbols: [] };
    }
  }
  const fileSet = new Set(currentFiles);
  const deps = buildDeps(nextFiles, fileSet);
  writeIndex(nextFiles, nextSymbols, deps);
  const branch = gitBranch();
  const branchNote = prevBranch && branch && prevBranch !== branch ? ` (branch ${prevBranch} → ${branch})` : '';
  const parts = [`+${added.length} added`, `~${changed.length} changed`, `-${deleted.length} deleted`];
  if (renamed.length) parts.push(`↔${renamed.length} renamed`);
  console.log(`Index updated in ${Date.now() - t0} ms: ${parts.join(', ')}${branchNote}`);
  const show = (label, list) => { if (list.length) console.log(`${label}: ${list.slice(0, flags.limit || 10).join(', ')}${list.length > (flags.limit || 10) ? ` …+${list.length - (flags.limit || 10)}` : ''}`); };
  show('added', added);
  show('changed', changed);
  show('deleted', deleted);
  if (renamed.length) console.log('renamed: ' + renamed.slice(0, 5).map(([a, b]) => `${a} → ${b}`).join(', ') + (renamed.length > 5 ? ` …+${renamed.length - 5}` : ''));
  // Stale module docs heuristic
  const touchedPaths = [...touched, ...renamed.map(r => r[1])];
  const touchedModules = new Set(touchedPaths.map(f => nextFiles[f]?.module).filter(Boolean));
  if (touchedModules.size) console.log(`Modules touched: ${[...touchedModules].join(', ')} — update .ai/modules/<name>.md if behavior/API changed, then run ai:validate.`);
}

function cmdSearch(args, flags) {
  const idx = loadIndex(); if (!idx) return;
  const query = args.join(' ').trim();
  if (!query) { console.error('Usage: ai:search "<query>" [--limit N] [--kind function|component|route|endpoint|table|file]'); process.exitCode = 1; return; }
  const q = query.toLowerCase();
  const limit = flags.limit || 15;
  const results = [];
  const score = (text, base = 0) => {
    const t = text.toLowerCase();
    if (t === q) return base + 100;
    if (t.startsWith(q)) return base + 70;
    if (t.split(/[/.:-]/).some(part => part === q)) return base + 55;
    if (t.includes(q)) return base + 30;
    return 0;
  };
  const kindFilter = flags.kind;
  for (const [file, rec] of Object.entries(idx.files)) {
    if (flags.module && rec.module !== flags.module) continue;
    if (!kindFilter || kindFilter === 'file') {
      const s = score(file, 5);
      if (s) results.push({ score: s, text: `${file}  [file, ${rec.module}]` });
    }
    const syms = idx.symbols[file]?.symbols || [];
    for (const sym of syms) {
      if (kindFilter && kindFilter !== sym.kind) continue;
      const s = score(sym.name, 20) || (sym.signature && sym.signature.toLowerCase().includes(q) ? 12 : 0);
      if (s) results.push({ score: s, text: `${file}:${sym.line}  ${sym.kind} ${sym.name}${sym.signature && sym.signature !== sym.name ? `  ${sym.signature}` : ''}` });
    }
    for (const r of rec.routes || []) {
      if (kindFilter && kindFilter !== 'route') continue;
      const s = score(r.path, 25);
      if (s) results.push({ score: s, text: `${file}:${r.line || 1}  route ${r.method} ${r.path}${r.component ? ' → ' + r.component : ''}` });
    }
    for (const e of rec.endpoints || []) {
      if (kindFilter && kindFilter !== 'endpoint') continue;
      const s = score(e.path, 25);
      if (s) results.push({ score: s, text: `${file}:${e.line || 1}  endpoint ${e.method} ${e.path}` });
    }
    for (const t of rec.tables || []) {
      if (kindFilter && kindFilter !== 'table') continue;
      const s = score(t, 25);
      if (s) results.push({ score: s, text: `${file}  table ${t}` });
    }
  }
  results.sort((a, b) => b.score - a.score || a.text.localeCompare(b.text));
  const top = results.slice(0, limit);
  if (flags.json) { console.log(JSON.stringify({ query, total: results.length, results: top }, null, 2)); return; }
  if (!top.length) { console.log(`No matches for "${query}" in index. Try shorter query or ai:map.`); return; }
  for (const r of top) console.log(r.text);
  if (results.length > top.length) console.log(`… ${results.length - top.length} more (narrow query or use --limit)`);
}

function cmdDeps(args, flags) {
  const idx = loadIndex(); if (!idx) return;
  const target = args.join(' ').trim();
  if (!target) { console.error('Usage: ai:deps <module|file> [--limit N]'); process.exitCode = 1; return; }
  const limit = flags.limit || 20;
  const mod = CONFIG.modules?.[target];
  if (mod) {
    const edges = idx.deps.moduleEdges?.[target] || { files: 0, outgoing: {}, incoming: {}, internalEdges: 0 };
    const files = Object.keys(idx.files).filter(f => idx.files[f].module === target);
    console.log(`module ${target}: ${files.length} files, ${edges.internalEdges} internal edges`);
    if (mod.doc) console.log(`doc: ${mod.doc}`);
    const fmt = obj => Object.entries(obj).sort((a, b) => b[1] - a[1]).map(([k, v]) => `${k}(${v})`).join(', ') || '—';
    console.log(`depends on: ${fmt(edges.outgoing)}`);
    console.log(`used by: ${fmt(edges.incoming)}`);
    if (flags.verbose) console.log('files:\n' + files.slice(0, limit * 5).map(f => '  ' + f).join('\n'));
    return;
  }
  const file = target.replace(/^\.\//, '');
  if (idx.files[file]) {
    console.log(`${file}  [module: ${idx.files[file].module}]`);
    const fw = idx.deps.forward[file] || [];
    const rv = idx.deps.reverse[file] || [];
    console.log(`imports (${fw.length}): ${fw.slice(0, limit).join(', ') || '—'}${fw.length > limit ? ` …+${fw.length - limit}` : ''}`);
    console.log(`imported by (${rv.length}): ${rv.slice(0, limit).join(', ') || '—'}${rv.length > limit ? ` …+${rv.length - limit}` : ''}`);
    return;
  }
  // Try file path substring match
  const matches = Object.keys(idx.files).filter(f => f.includes(file)).slice(0, 5);
  if (matches.length) { console.log('No exact file. Candidates: ' + matches.join(', ')); return; }
  console.log(`Unknown module/file: ${target}. Known modules: ${Object.keys(CONFIG.modules || {}).join(', ')}`);
}

function cmdRefs(args, flags) {
  const idx = loadIndex(); if (!idx) return;
  const symbol = args.join(' ').trim();
  if (!symbol) { console.error('Usage: ai:refs <symbol> [--limit N]'); process.exitCode = 1; return; }
  const limit = flags.limit || 20;
  const declarations = [];
  for (const [file, rec] of Object.entries(idx.symbols)) {
    for (const sym of rec.symbols || []) {
      if (sym.name === symbol || sym.name.endsWith('.' + symbol)) declarations.push(`${file}:${sym.line}  ${sym.kind} ${sym.name}`);
    }
  }
  const word = new RegExp(`\\b${symbol.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`);
  const refs = [];
  for (const file of Object.keys(idx.files)) {
    let text;
    try { text = readFileSync(path.join(ROOT, file), 'utf8'); } catch { continue; }
    if (!word.test(text)) continue;
    const lines = text.split('\n');
    for (let i = 0; i < lines.length; i++) {
      if (word.test(lines[i])) refs.push(`${file}:${i + 1}  ${lines[i].trim().replace(/\s+/g, ' ').slice(0, 110)}`);
      if (refs.length > limit * 5) break;
    }
  }
  if (flags.json) { console.log(JSON.stringify({ symbol, declarations, references: refs.slice(0, limit) }, null, 2)); return; }
  console.log(`declarations (${declarations.length}):`);
  for (const d of declarations.slice(0, limit)) console.log('  ' + d);
  console.log(`references (${refs.length}${refs.length > limit ? ', showing first ' + limit : ''}):`);
  for (const r of refs.slice(0, limit)) console.log('  ' + r);
  if (!declarations.length && !refs.length) console.log(`No references to "${symbol}" in indexed files.`);
}

function cmdMap() {
  const idx = loadIndex({ silent: true });
  const meta = idx?.meta;
  console.log(`${CONFIG.name} — ${CONFIG.description || ''}`.trim());
  if (meta) console.log(`index: ${Object.keys(idx.files).length} files, branch ${meta.gitBranch || 'n/a'}, generated ${meta.generatedAt}`);
  console.log('modules:');
  for (const [name, mod] of Object.entries(CONFIG.modules || {})) {
    const files = idx ? Object.keys(idx.files).filter(f => idx.files[f].module === name) : [];
    const docState = mod.doc && existsSync(path.join(ROOT, mod.doc)) ? mod.doc : (mod.doc || 'no doc');
    console.log(`  ${name} (${files.length} files${files.length ? ', ' + [...new Set(files.map(f => path.posix.dirname(f)))].slice(0, 2).join(', ') : ''}) → ${docState}${mod.purpose ? ' — ' + mod.purpose : ''}`);
  }
  console.log('docs: AGENTS.md, .ai/architecture.md' + (CONFIG.hasDatabase === false ? '' : ', .ai/database.md') + ', .ai/integrations.md, .ai/infrastructure.md, .ai/conventions.md, .ai/decisions.md');
  if (!idx) console.log('Run: npm run ai:index');
}

function gitInfo(paths) {
  try {
    const inside = execFileSync('git', ['rev-parse', '--is-inside-work-tree'], { cwd: ROOT, stdio: ['ignore', 'pipe', 'ignore'] }).toString().trim();
    if (inside !== 'true') return null;
    const ts = Number(execFileSync('git', ['log', '-1', '--format=%ct', '--', ...paths], { cwd: ROOT, stdio: ['ignore', 'pipe', 'ignore'] }).toString().trim()) || 0;
    return { ts };
  } catch { return null; }
}

function cmdValidate(flags) {
  const idx = loadIndex({ silent: true });
  const issues = [], warnings = [];
  if (!idx) issues.push('Index missing or invalid — run npm run ai:index');
  else {
    const current = walk();
    const currentSet = new Set(current);
    const stale = [];
    for (const f of current) {
      const h = hashFile(path.join(ROOT, f));
      if (!idx.files[f]) stale.push(`added:${f}`);
      else if (idx.files[f].hash !== h) stale.push(`changed:${f}`);
    }
    for (const f of Object.keys(idx.files)) if (!currentSet.has(f)) stale.push(`deleted:${f}`);
    if (stale.length) issues.push(`Index stale (${stale.length} files) — run npm run ai:update` + (flags.verbose ? ': ' + stale.slice(0, 15).join(', ') : ''));
  }
  const gitignore = existsSync(path.join(ROOT, '.gitignore')) ? readFileSync(path.join(ROOT, '.gitignore'), 'utf8') : '';
  if (!/^\.ai\/index\/?$/m.test(gitignore) && !gitignore.split(/\r?\n/).map(x => x.trim()).includes('.ai/index/')) issues.push('.gitignore does not ignore .ai/index/');
  const requiredDocs = ['AGENTS.md', 'CLAUDE.md', '.ai/architecture.md', ...(CONFIG.hasDatabase === false ? [] : ['.ai/database.md']), '.ai/conventions.md', '.ai/decisions.md', '.ai/infrastructure.md', '.ai/integrations.md'];
  for (const d of requiredDocs) if (!existsSync(path.join(ROOT, d))) warnings.push(`missing doc: ${d}`);
  for (const [name, mod] of Object.entries(CONFIG.modules || {})) {
    if (!mod.doc) continue;
    const docAbs = path.join(ROOT, mod.doc);
    if (!existsSync(docAbs)) { issues.push(`module doc missing: ${mod.doc} (${name})`); continue; }
    const moduleFiles = idx ? Object.keys(idx.files).filter(f => idx.files[f].module === name) : [];
    if (!moduleFiles.length) continue;
    const srcGit = gitInfo(mod.include);
    const docGit = gitInfo([mod.doc]);
    if (srcGit) {
      const docTs = docGit && docGit.ts > 0 ? docGit.ts : statSync(docAbs).mtimeMs / 1000;
      if (srcGit.ts > docTs) issues.push(`stale doc? ${mod.doc} older than source changes (run ai:validate after updating)`);
      let dirty = '';
      try { dirty = execFileSync('git', ['status', '--porcelain', '--', ...mod.include], { cwd: ROOT, stdio: ['ignore', 'pipe', 'ignore'] }).toString().trim(); } catch {}
      if (dirty) warnings.push(`uncommitted source changes in module ${name}`);
    } else {
      const docTime = statSync(docAbs).mtimeMs;
      const newest = Math.max(...moduleFiles.map(f => statSync(path.join(ROOT, f)).mtimeMs));
      if (newest > docTime) warnings.push(`stale doc? ${mod.doc} older than source mtime`);
    }
  }
  for (const w of warnings.slice(0, flags.limit || 20)) console.log('warn: ' + w);
  if (warnings.length > (flags.limit || 20)) console.log(`… ${warnings.length - (flags.limit || 20)} more warnings`);
  for (const i of issues) console.log('ISSUE: ' + i);
  if (!issues.length) console.log(`OK: index and ${Object.keys(CONFIG.modules || {}).length} module docs valid${warnings.length ? ` (${warnings.length} warnings)` : ''}`);
  else process.exitCode = 1;
}

export async function run(cmd, argv) {
  const { args, flags } = parseArgs(argv);
  try {
    if (cmd === 'index') cmdIndex();
    else if (cmd === 'update') cmdUpdate(flags);
    else if (cmd === 'search') cmdSearch(args, flags);
    else if (cmd === 'deps') cmdDeps(args, flags);
    else if (cmd === 'refs') cmdRefs(args, flags);
    else if (cmd === 'map') cmdMap();
    else if (cmd === 'validate') cmdValidate(flags);
    else { console.error(`Unknown command: ${cmd}`); process.exitCode = 1; }
  } catch (error) {
    console.error(`${cmd} failed: ${error.message}`);
    process.exitCode = 1;
  }
}
