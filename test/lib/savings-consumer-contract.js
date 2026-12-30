'use strict';
/* G1 reassessment A (Atlas desk ruling 6549108431 §1A; Muse 6549169779, 6549605820):
 * the bounded source contract over the Savings selector's page consumers.
 *
 * This is a CHANGE DETECTOR over a reviewed inventory, not a semantic proof
 * over arbitrary JavaScript. It computes, from the page source:
 *   - routes: every function in public/ (Forecast excluded) that calls
 *     Forecast.savingsFundingPublication or reads a packet through
 *     periodViews[].packet;
 *   - route callers: every function that calls a route function;
 *   - the consumer closure: every function reachable by call from the
 *     reviewed roots (the live Stack Savings card, item sheet, and
 *     saved-close view), resolved within the modelled page modules;
 *   - a SHA-256 pin of each such function's source text;
 *   - forbidden constructs inside pinned functions (eval, Function, with,
 *     Proxy, Reflect, arguments, defineProperty, __proto__, dynamic global
 *     access), which this bounded model does not support.
 * test/test-savings-consumer-contract.js compares the result with the
 * reviewed manifest; any difference fails until the inventory is reviewed.
 * Updating a pin without reviewing the inventory does not discharge it.
 */
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

// The dependency-free scanner (comments, strings, template text and regex
// literals masked) lives in scripts/js-scan.js, shared with the page capture.
const { mask } = require('../../scripts/js-scan');

function matchClose(m, open) {
  const pairs = { '{': '}', '(': ')', '[': ']' };
  const want = [];
  for (let i = open; i < m.length; i++) {
    const c = m[i];
    if (pairs[c]) want.push(pairs[c]);
    else if (c === '}' || c === ')' || c === ']') {
      if (want.pop() !== c) throw new Error('scanner: unbalanced at ' + i);
      if (!want.length) return i;
    }
  }
  throw new Error('scanner: unclosed from ' + open);
}

// Function declarations at any depth, and `const|let NAME =` bindings at any
// depth whose value is a function, an arrow, or an immediately-invoked
// factory (app.js money2 / fmtDate).
function definitions(src) {
  const m = mask(src);
  const defs = [];
  const fn = /\bfunction\s+([A-Za-z_$][\w$]*)\s*\(/g;
  let x;
  while ((x = fn.exec(m))) {
    const paren = m.indexOf('(', x.index);
    const brace = m.indexOf('{', matchClose(m, paren));
    defs.push({ name: x[1], start: x.index, end: matchClose(m, brace) + 1 });
  }
  const bind = /\b(?:const|let)\s+([A-Za-z_$][\w$]*)\s*=\s*(?=(?:async\s*)?(?:\([^)]*\)|[A-Za-z_$][\w$]*)\s*=>|function\b|\(\s*(?:[A-Za-z_$][\w$]*|\([^)]*\))\s*=>)/g;
  while ((x = bind.exec(m))) {
    let i = x.index + x[0].length, depth = 0;
    for (; i < m.length; i++) {
      const c = m[i];
      if ('{(['.includes(c)) depth++;
      else if ('})]'.includes(c)) { depth--; if (depth < 0) break; }
      else if ((c === ';' || c === ',') && depth === 0) { if (c === ';') i++; break; }
      else if (c === '\n' && depth === 0 && /^\s*(?:const|let|var|function|\/\/|$)/.test(m.slice(i + 1, i + 40))) break;
    }
    defs.push({ name: x[1], start: x.index, end: i });
  }
  return { masked: m, defs };
}

const CONSUMER_FILES = ['public/app.js', 'public/stack-cards.js', 'public/stack-sheet.js', 'public/stack-waterfall.js'];
const KEYWORDS = new Set(['if', 'for', 'while', 'switch', 'function', 'return', 'catch', 'typeof', 'with']);
const FORBIDDEN = [
  ['eval', /\beval\s*\(/], ['Function constructor', /\bnew\s+Function\b|(?<![\w$.])Function\s*\(/],
  ['with statement', /\bwith\s*\(/], ['Proxy', /\bProxy\b/], ['Reflect', /\bReflect\./],
  ['arguments', /(?<![\w$.])arguments\b/], ['defineProperty', /\bdefineProperty\b/], ['__proto__', /__proto__/],
  ['dynamic global access', /\b(?:globalThis|window|self)\s*\[/],
];
const sha = text => crypto.createHash('sha256').update(text.replace(/\r\n/g, '\n')).digest('hex');

// sources: { 'public/plan.js': text, ... } for every file in public/ except
// forecast.js (route census) — the consumer files must be among them.
function computeContract(sources, roots) {
  const parsed = {};
  for (const [file, text] of Object.entries(sources)) parsed[file] = { text, ...definitions(text) };
  const all = [];
  for (const file of CONSUMER_FILES) {
    if (!parsed[file]) throw new Error('consumer file missing: ' + file);
    for (const d of parsed[file].defs) all.push({ ...d, file });
  }
  // Stable identity: file#name#k (k = ordinal among same-named defs in the file).
  const ordinal = new Map();
  for (const d of all.sort((a, b) => a.file.localeCompare(b.file) || a.start - b.start)) {
    const key = d.file + '#' + d.name;
    const k = (ordinal.get(key) || 0) + 1; ordinal.set(key, k);
    d.id = key + '#' + k;
    d.body = parsed[d.file].masked.slice(d.start, d.end);
    d.source = parsed[d.file].text.slice(d.start, d.end);
  }
  const byName = new Map();
  for (const d of all) { if (!byName.has(d.name)) byName.set(d.name, []); byName.get(d.name).push(d); }
  const enclosing = (file, at) => all.filter(d => d.file === file && d.start <= at && at < d.end)
    .sort((a, b) => (a.end - a.start) - (b.end - b.start))[0] || null;
  const resolve = (from, name) => {
    const candidates = byName.get(name) || [];
    const inner = candidates.filter(c => c.file === from.file && c.start > from.start && c.end <= from.end);
    if (inner.length) return inner;
    const same = candidates.filter(c => c.file === from.file && !all.some(o => o !== c && o.start < c.start && c.end <= o.end && o.file === c.file));
    if (same.length) return same;
    return candidates.filter(c => !all.some(o => o !== c && o.file === c.file && o.start < c.start && c.end <= o.end));
  };
  // Routes and raw packet reads, across every scanned file.
  const routes = new Set(), raw = new Set();
  for (const [file, p] of Object.entries(parsed)) {
    for (const [set, re] of [[routes, /savingsFundingPublication\s*\(/g], [raw, /periodViews[\s\S]{0,120}?\.packet\b/g]]) {
      let x;
      while ((x = re.exec(p.masked))) {
        const d = CONSUMER_FILES.includes(file) ? enclosing(file, x.index) : null;
        set.add(d ? d.id : file + '#<outside a modelled function>');
      }
    }
  }
  const routeFns = [...routes, ...raw].map(id => all.find(d => d.id === id)).filter(Boolean);
  const callers = new Set();
  for (const r of routeFns) {
    const re = new RegExp('(?<![\\w$])' + r.name.replace(/\$/g, '\\$') + '\\s*\\(', 'g');
    for (const d of all) {
      if (d === r) continue;
      let x;
      while ((x = re.exec(d.body))) {
        if (resolve(d, r.name).includes(r)) {
          const at = d.start + x.index;
          const e = enclosing(d.file, at);
          if (e && e !== r) callers.add(e.id);
        }
      }
    }
  }
  // Callee closure from the reviewed roots and every route function. Route
  // callers are pinned themselves but not closed over: closing over them
  // (renderPlan, budgetSurfaceHtml) would pin most of the page and trip on
  // unrelated work. A caller that starts handing packet data to a new helper
  // changes its own pin, which sends the inventory back for review.
  const start = [...roots.map(r => {
    const [file, name] = r.split(':');
    const found = all.filter(d => d.file === file && d.name === name);
    if (!found.length) throw new Error('root not found: ' + r);
    return found;
  }).flat(), ...routeFns];
  const seen = new Map();
  const queue = [...start];
  const unresolved = new Set();
  while (queue.length) {
    const d = queue.shift();
    if (seen.has(d.id)) continue;
    seen.set(d.id, d);
    const re = /(?<![\w$])(?:SavingsInventory\.)?([A-Za-z_$][\w$]*)\s*\(/g;
    let x;
    while ((x = re.exec(d.body))) {
      const name = x[1];
      if (KEYWORDS.has(name)) continue;
      const before = d.body.slice(Math.max(0, x.index - 1), x.index);
      if (before === '.' && !d.body.slice(Math.max(0, x.index - 17), x.index).endsWith('SavingsInventory.')) continue;
      const targets = resolve(d, name).filter(t => t !== d);
      if (!targets.length && !byName.has(name)) unresolved.add(name);
      for (const t of targets) if (!(t.start > d.start && t.end <= d.end && t.file === d.file && seen.has(t.id))) queue.push(t);
    }
  }
  for (const id of callers) if (!seen.has(id)) seen.set(id, all.find(d => d.id === id));
  const consumers = [...seen.values()].sort((a, b) => a.id.localeCompare(b.id)).map(d => {
    const forbidden = FORBIDDEN.filter(([, re]) => re.test(d.body)).map(([label]) => label);
    return { id: d.id, sha256: sha(d.source), ...(forbidden.length ? { forbidden } : {}) };
  });
  return {
    routes: [...routes].sort(), rawPacketRoutes: [...raw].sort(), routeCallers: [...callers].sort(),
    consumers, unresolvedCalls: [...unresolved].sort(),
  };
}

// The route census excludes forecast.js and the modules moved out of it (A3 steps 6c and 6d; the selector's own
// definition, its recommendation code and the pay-period waterfall are not page routes); the source guard includes all.
const CENSUS_EXCLUDED = new Set(['forecast.js', 'forecast-recommend.js', 'forecast-period-waterfall.js']);
function loadSources(root, { includeForecast = false } = {}) {
  const out = {};
  for (const f of fs.readdirSync(path.join(root, 'public'))) {
    if (f.endsWith('.js') && (includeForecast || !CENSUS_EXCLUDED.has(f))) out['public/' + f] = fs.readFileSync(path.join(root, 'public', f), 'utf8');
  }
  return out;
}

module.exports = { mask, definitions, computeContract, loadSources, CONSUMER_FILES, FORBIDDEN };

/* ---- G1 v3 source guard (Atlas 6550418629 and 6552087494; Muse 6550491885,
 * 6550973450 and 6552134028) -----------------------------------------------
 * The operative rule (6550973450): public/forecast.js gets the selector-region
 * pin PLUS function-level pins over its execution-reached set; every other
 * module gets function-level pins over its reached set; a whole-module pin
 * where reach cannot be established. Reach is observed with V8 precise
 * coverage of the real-entry capture, so an alias, computed access or new
 * helper that executes is reached, whatever its spelling.
 *
 * - Each reached function is attributed to its innermost named definition.
 *   A module wrapper (a top-level immediately-invoked function, named or
 *   anonymous, and a factory passed to it) is module scope, not a
 *   definition, so protection does not depend on wrapper syntax.
 * - The residual pin is the module with every outermost function definition
 *   removed: wrapper glue, module-scope data (the export table, constant
 *   tables) and top-level statements. Whitespace is normalised outside
 *   string, template and regex literals only, and line breaks are kept.
 *   It is recorded as the ordered list of the normalised residual's line
 *   hashes (residualLines), not one hash, so independent edits to different
 *   module-scope lines do not rewrite one shared value.
 * - A pin, and a whole-module pin, is the ordered list of its source lines'
 *   hashes (sourceLines), as the residual and the machinery are. It is lossless:
 *   any change to the text changes the list. Two reviewed changes to different
 *   lines write different stored lines, so git merges the records exactly where
 *   it merges the source, and the merged record is the merged source's record.
 * - Module-scope data that pinned code names is also pinned on its own.
 * - Whole-module fallback: a module that cannot be parsed, whose functions
 *   never execute under the declared states, or that registers
 *   callbacks the capture never invokes (listeners, timers, animation frames,
 *   observers) and whose handlers the declared state matrix does not model.
 *   STATE_MODELLED names the modules whose handlers are modelled, and why;
 *   every module's registration kinds are recorded, so a new kind changes
 *   the guard.
 * - Unexecuted branches and helpers inside function-level modules remain the
 *   declared unexecuted-path limit (6550973450), covered by exact-head review.
 * Also pinned: the selector region, each page's script list and HTML bytes,
 * and the capture, collector, validator, poster and guard machinery. A pin
 * change is a review obligation, not proof of numerical movement.
 */
const STATE_MODELLED = {
  'public/app.js': 'boot, fetch timeouts, the release check and the theme/phone media listeners re-render with the same served input; chart tooltips print values the render already computed.',
};
// The machinery: what loads and serves the pages (server.js rewrites the
// Budget HTML it serves, with scripts/running-build.js), what captures,
// collects, writes, validates and posts the evidence, and the guard and its
// comparator. Pinned whole (pre-review 6553590628 B-2, S-5), as the ordered
// list of the file's line hashes (machineryLines), so two changes to
// different lines of one file write different manifest lines.
const MACHINERY = ['server.js', 'scripts/running-build.js', 'scripts/js-scan.js', 'scripts/figures-page-capture.js', 'scripts/figures-snapshot.js',
  'scripts/figures-comment.js', 'scripts/ci-output.js', '.github/workflows/figures-review.yml',
  'test/lib/savings-consumer-contract.js', 'test/test-savings-consumer-contract.js'];

async function observeReach(inputs, root) {
  const Capture = require(path.join(root, 'scripts', 'figures-page-capture.js'));
  const inspector = require('inspector');
  const session = new inspector.Session();
  session.connect();
  const post = (method, params) => new Promise((resolve, reject) =>
    session.post(method, params || {}, (error, result) => (error ? reject(error) : resolve(result))));
  await post('Profiler.enable');
  await post('Profiler.startPreciseCoverage', { callCount: true, detailed: false });
  try {
    const deferred = new Map();
    for (const input of inputs) {
      const capture = Capture.capturePages(input.data, input.periods, root);
      for (const [file, kinds] of capture.deferred) {
        if (!deferred.has(file)) deferred.set(file, new Set());
        for (const k of kinds) deferred.get(file).add(k);
      }
    }
    const { result } = await post('Profiler.takePreciseCoverage');
    const reached = new Map();
    for (const script of result) {
      // Page scripts run in the vm under their repository-relative filename.
      const m = /^(public\/[\w.-]+\.js)$/.exec(script.url);
      if (!m) continue;
      const list = reached.get(m[1]) || [];
      for (const fn of script.functions) {
        if (fn.ranges[0].count > 0) list.push([fn.ranges[0].startOffset, fn.ranges[0].endOffset]);
      }
      reached.set(m[1], list);
    }
    return { reached, deferred };
  } finally {
    await post('Profiler.stopPreciseCoverage');
    session.disconnect();
  }
}

// The full guard for a tree: reach over the inputs, every reached module's
// pins, the selector region, the pages and the machinery.
async function computeGuard(root, inputs) {
  const Capture = require(path.join(root, 'scripts', 'figures-page-capture.js'));
  const read = f => fs.readFileSync(path.join(root, f), 'utf8');
  const reach = await observeReach(inputs, root);
  const sources = loadSources(root, { includeForecast: true });
  return sourceGuard(reach, sources, {
    selectorRegion: selectorRegion(sources),
    pages: Object.fromEntries(Object.keys(Capture.PAGE_HTML).map(p =>
      [p, { scripts: Capture.pageScripts(p, root), html: sha(read(Capture.PAGE_HTML[p])) }])),
    machinery: machineryPins(root),
  });
}

// Each machinery file as the ordered list of its raw line hashes. Lossless:
// the text is the lines joined with '\n' (a final newline is a last empty
// line), so two lists are equal exactly when the files are byte-equal, and a
// changed, added, deleted, reordered or duplicated line changes the list.
// Nothing is normalised: the machinery is pinned byte for byte, as before.
function machineryLines(text) {
  return text.split('\n').map(sha);
}
// A function's or a whole module's source as the ordered list of its line
// hashes. As strict as one hash of the text: a changed, added, deleted,
// reordered or duplicated line changes the list. Only CRLF is read as LF, as
// sha() has always done for the page source.
function sourceLines(text) {
  return text.replace(/\r\n/g, '\n').split('\n').map(sha);
}
function machineryPins(root) {
  return Object.fromEntries(MACHINERY.map(f => [f, machineryLines(fs.readFileSync(path.join(root, f), 'utf8'))]));
}

// `const|let|var NAME = …;` statements of any initializer (wording tables,
// factories, object literals holding arrows), as definitions.
function statementDefs(masked) {
  const out = [];
  let depth = 0;
  for (let i = 0; i < masked.length; i++) {
    const c = masked[i];
    if ('{(['.includes(c)) { depth++; continue; }
    if ('})]'.includes(c)) { depth--; continue; }
    if (!/[clv]/.test(c) || /[\w$]/.test(masked[i - 1] || '')) continue;
    const m = /^(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*=/.exec(masked.slice(i, i + 120));
    if (!m) continue;
    let j = i + m[0].length, d = 0;
    for (; j < masked.length; j++) {
      const ch = masked[j];
      if ('{(['.includes(ch)) d++;
      else if ('})]'.includes(ch)) d--;
      else if (ch === ';' && d === 0) { j++; break; }
    }
    out.push({ name: m[1], start: i, end: j });
    i = j - 1;
  }
  return out;
}

// Module wrappers: a top-level `(function NAME?(…) {…})(…)` or
// `(function …{…}(…))`, and any function expression passed directly as an
// argument to that call (the UMD factory). Returns their spans.
function moduleWrappers(m) {
  const out = [];
  const ws = k => { while (k < m.length && /\s/.test(m[k])) k++; return k; };
  const fnAt = k => m.startsWith('function', k) && !/[\w$]/.test(m[k + 8] || '');
  const fnEnd = k => { const paren = m.indexOf('(', k); return matchClose(m, m.indexOf('{', matchClose(m, paren))) + 1; };
  let depth = 0;
  for (let i = 0; i < m.length; i++) {
    const c = m[i];
    if (c === '(' && depth === 0) {
      const j = ws(i + 1);
      if (fnAt(j)) {
        const end = fnEnd(j);
        let k = ws(end), call = -1;
        if (m[k] === '(') call = k;
        else if (m[k] === ')') { k = ws(k + 1); if (m[k] === '(') call = k; }
        if (call >= 0) {
          out.push({ start: j, end });
          const close = matchClose(m, call);
          let d = 0;
          for (let a = call + 1; a < close; a++) {
            const ch = m[a];
            if ('{(['.includes(ch)) d++;
            else if ('})]'.includes(ch)) d--;
            else if (d === 0 && fnAt(a) && !/[\w$.]/.test(m[a - 1] || '')) { const e = fnEnd(a); out.push({ start: a, end: e }); a = e - 1; }
          }
        }
      }
    }
    if ('{(['.includes(c)) depth++;
    else if ('})]'.includes(c)) depth--;
  }
  return out;
}

// Whitespace outside literals is normalised (a run with a line break becomes
// one line break, any other run one space); literal text is kept exactly.
function normaliseCode(text, literal) {
  let out = '', run = null;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (!literal[i] && /\s/.test(c)) { run = run === '\n' || c === '\n' ? '\n' : ' '; continue; }
    if (run !== null) { out += run; run = null; }
    out += c;
  }
  return out.replace(/\n(?:[ ]?\n)+/g, '\n').trim();
}

function sourceGuard(reach, sources, extra) {
  const { reached, deferred = new Map() } = reach;
  const modules = {};
  for (const [file, ranges] of [...reached].sort((a, b) => a[0].localeCompare(b[0]))) {
    const text = sources[file];
    if (text === undefined) throw new Error('reached file not loaded: ' + file);
    const kinds = [...(deferred.get(file) || [])].sort();
    let parsed, literal = new Uint8Array(text.length);
    try { parsed = definitions(text); mask(text, literal); } catch (error) { parsed = null; }
    if (!parsed) {
      modules[file] = { mode: 'module', reason: 'scanner could not parse the module', deferred: kinds, source: sourceLines(text) };
      continue;
    }
    if (kinds.length && !STATE_MODELLED[file]) {
      modules[file] = { mode: 'module', reason: 'registers callbacks the capture never invokes, not modelled by the state matrix',
        deferred: kinds, source: sourceLines(text) };
      continue;
    }
    const wrappers = moduleWrappers(parsed.masked);
    const isWrapper = d => wrappers.some(w => w.start === d.start && w.end === d.end);
    const inWrapperOnly = st => !defs.some(d => d.start < st.start && st.end <= d.end);
    const defs = parsed.defs.filter(d => !isWrapper(d));
    // Module-scope data statements: not inside any function definition (the
    // body of a module wrapper is module scope), and not a function binding.
    const fnStarts = new Set(defs.map(d => d.start));
    const data = statementDefs(parsed.masked).filter(st => !fnStarts.has(st.start) && inWrapperOnly(st))
      .map(st => ({ ...st, data: true }));
    const all = [...defs, ...data].sort((a, b) => a.start - b.start || b.end - a.end);
    const ordinal = new Map();
    const named = all.map(d => {
      const k = (ordinal.get(d.name) || 0) + 1; ordinal.set(d.name, k);
      return { ...d, id: file + '#' + d.name + '#' + k };
    });
    const pins = new Map();
    for (const [start, end] of ranges) {
      const owner = named.filter(d => d.start <= start && end <= d.end + 1)
        .sort((a, b) => (a.end - a.start) - (b.end - b.start))[0];
      if (owner) pins.set(owner.id, sourceLines(text.slice(owner.start, owner.end)));
      // Reach outside every definition (the script body, a module wrapper's
      // own code) is covered by the residual pin below.
    }
    // A module whose functions the declared executions never call (it is
    // driven from the DOM or another module's unexecuted path, as a canvas
    // widget is) has no established reach: whole-module fallback.
    if (!pins.size && defs.length) {
      modules[file] = { mode: 'module', reason: 'no function executes under the declared states: reach not established',
        ...(kinds.length ? { deferred: kinds } : {}), source: sourceLines(text) };
      continue;
    }
    // Data a pinned function refers to by name (a constant table, a lookup)
    // is pinned on its own too: coverage sees functions, not the values they read.
    const pinnedText = named.filter(d => pins.has(d.id)).map(d => parsed.masked.slice(d.start, d.end)).join('\n');
    for (const d of named) {
      if (!d.data || pins.has(d.id)) continue;
      if (new RegExp('(?<![\\w$])' + d.name.replace(/\$/g, '\\$') + '(?![\\w$])').test(pinnedText)) {
        pins.set(d.id, sourceLines(text.slice(d.start, d.end)));
      }
    }
    // The residual: every outermost function definition removed; data and
    // glue kept. An added, removed or edited unreached function changes only
    // normalised whitespace here.
    const fns = named.filter(d => !d.data);
    const outer = fns.filter(d => !fns.some(o => o !== d && o.start <= d.start && d.end <= o.end && (o.end - o.start) > (d.end - d.start)));
    let residualText = '', residualLiteral = [], at = 0;
    const keep = (a, b) => { residualText += text.slice(a, b); for (let k = a; k < b; k++) residualLiteral.push(literal[k]); };
    for (const d of outer) { if (d.start < at) continue; keep(at, d.start); residualText += '\n'; residualLiteral.push(0); at = d.end; }
    keep(at, text.length);
    // Stored one hash per normalised line, in order: the joined lines are the
    // normalised residual exactly, so any change to it changes the list, and two
    // changes to different module-scope lines touch different stored lines.
    modules[file] = { mode: 'functions', residual: residualLines(normaliseCode(residualText, residualLiteral)),
      ...(kinds.length ? { deferred: kinds, modelled: STATE_MODELLED[file] } : {}),
      pins: [...pins].sort((a, b) => a[0].localeCompare(b[0])).map(([id, lines]) => ({ id, lines })) };
  }
  return { modules, ...extra };
}

// The browser engine also binds a local name to a relative CommonJS import,
// either directly or with the UMD browser namespace as its other branch.
// The mask keeps the literal's quote offsets and discards its contents.
function selectorImports(file, text, masked) {
  const imports = new Map();
  const binding = /\b(?:const|let)\s+([A-Za-z_$][\w$]*)\s*=\s*(?:(?:typeof\s+module\s*!==\s*['"]\s*['"]\s*&&\s*module\.exports\s*&&\s*)?typeof\s+require\s*===\s*['"]\s*['"]\s*\?\s*)?require\s*\(\s*(['"]\s*['"])\s*\)(?:\s*:\s*(?:root|globalThis|window|self)\s*\.\s*([A-Za-z_$][\w$]*))?/gd;
  for (const match of masked.matchAll(binding)) {
    const [, alias, , fallback] = match;
    const relative = /^(['"])\.\/([A-Za-z0-9_-]+(?:\.js)?)\1$/.exec(text.slice(...match.indices[2]));
    if (!relative) continue;
    const name = relative[2];
    const target = path.posix.join(path.posix.dirname(file), name.endsWith('.js') ? name : name + '.js');
    if (!imports.has(alias)) imports.set(alias, []);
    imports.get(alias).push({ target, fallback });
  }
  return imports;
}

// The selector region keeps Forecast's entry point and its incumbent
// bare-call rules. Resolve named calls conservatively across loaded public
// files. Match a qualified call to the module(s) declaring its namespace, so
// ordinary object methods do not pull unrelated same-named functions in.
function selectorRegion(sources) {
  const byName = new Map(), namespaceFiles = new Map(), importsByFile = new Map();
  for (const [file, text] of Object.entries(sources)) {
    const { masked, defs } = definitions(text);
    importsByFile.set(file, selectorImports(file, text, masked));
    for (const d of defs) {
      if (!byName.has(d.name)) byName.set(d.name, []);
      byName.get(d.name).push({ ...d, file, text, masked });
    }
    const exports = /\b(?:root|globalThis|window|self)\s*\.\s*([A-Za-z_$][\w$]*)\s*=(?![=>])/g;
    for (const [, namespace] of masked.matchAll(exports)) {
      if (!namespaceFiles.has(namespace)) namespaceFiles.set(namespace, new Set());
      namespaceFiles.get(namespace).add(file);
    }
  }
  const root = (byName.get('savingsFundingPublication') || []).find(d => d.file === 'public/forecast.js');
  if (!root) throw new Error('selector not found in forecast.js');

  const seen = new Map(), queue = [root];
  while (queue.length) {
    const d = queue.shift();
    const key = d.file + '#' + d.name + '@' + d.start;
    if (seen.has(key)) continue;
    seen.set(key, d);
    const body = d.masked.slice(d.start, d.end);
    const bare = /(?<![\w$.])(?:(function)\s+)?([A-Za-z_$][\w$]*)\s*(?:\?\.\s*)?\(/g;
    for (const [, declaration, name] of body.matchAll(bare)) {
      for (const target of byName.get(name) || []) {
        // Keep the incumbent same-file matches, including same-name nested
        // declarations. A declaration alone is not a cross-file call.
        if (target !== d && (!declaration || target.file === d.file)) queue.push(target);
      }
    }
    const member = /(?<![\w$])([A-Za-z_$][\w$]*)\s*(?:\?\.|\.)\s*([A-Za-z_$][\w$]*)\s*(?:\?\.\s*)?\(/g;
    for (const [, namespace, name] of body.matchAll(member)) {
      const files = new Set(namespaceFiles.get(namespace));
      for (const { target, fallback } of importsByFile.get(d.file).get(namespace) || []) {
        files.add(target);
        if (fallback) {
          const browserFiles = namespaceFiles.get(fallback);
          if (!browserFiles) throw new Error('selector region cannot resolve namespace ' + fallback);
          for (const browserFile of browserFiles) files.add(browserFile);
        }
      }
      for (const file of files) {
        const targets = (byName.get(name) || []).filter(target => target.file === file);
        if (!targets.length) throw new Error('selector region cannot resolve ' + namespace + '.' + name + ' in ' + file);
        for (const target of targets) if (target !== d) queue.push(target);
      }
    }
  }

  const ordinalOf = d => byName.get(d.name).filter(o => o.file === d.file && o.start <= d.start).length;
  return [...seen.values()].sort((a, b) => a.file.localeCompare(b.file) || a.start - b.start)
    .map(d => ({ id: d.file + '#' + d.name + '#' + ordinalOf(d), sha256: sha(d.text.slice(d.start, d.end)) }));
}

// The residual as an ordered list of line hashes. Lossless: the lines joined
// with '\n' are the normalised residual text, so two residuals are equal
// exactly when their lists are equal (the order and the count included).
function residualLines(normalised) {
  return normalised.split('\n').map(sha);
}

/* ---- Manifest storage (test/fixtures/savings-consumer-manifest/) -----------
 * One small file per guard entry, so independent changes that pin different
 * consumers write different files and merge in git without a conflict:
 *   manifest.json                                the reviewed metadata, census and state matrix (no guard)
 *   guard/modules/<file>.guard/module.json       mode, and reason / deferred / modelled when present
 *   guard/modules/<file>.guard/source.sha256     a whole-module pin, one line hash per line, in order
 *   guard/modules/<file>.guard/residual.sha256   the residual, one line hash per line, in order
 *   guard/modules/<file>.guard/pins/<name>#<k>.sha256   one pin, one line hash per line, in order
 *   guard/selector-region.sha256                 '<id> <sha256>' per line, in the compared order
 *   guard/pages/<page>.json                      the page's script list and HTML hash
 *   guard/machinery/<path>.sha256                one machinery file, one line hash per line, in order
 * The loader rebuilds exactly the guard object computeGuard returns and fails
 * closed on any file it does not recognise, so a stray, missing or malformed
 * entry is a difference or an error, never silently ignored. Nothing here
 * computes a pin; the comparison is the contract test's. */
const MANIFEST_DIR = 'test/fixtures/savings-consumer-manifest';
const HASH = /^[0-9a-f]{64}$/;
const MODULE_KEYS = ['mode', 'reason', 'deferred', 'modelled'];
const MODULE_LISTS = ['source', 'residual'];

function manifestFiles(manifest) {
  const files = new Map();
  const { guard, ...meta } = manifest;
  files.set('manifest.json', JSON.stringify(meta, null, 1) + '\n');
  for (const [file, m] of Object.entries(guard.modules || {})) {
    const base = 'guard/modules/' + file + '.guard/';
    const head = {};
    for (const k of MODULE_KEYS) if (m[k] !== undefined) head[k] = m[k];
    for (const k of Object.keys(m)) if (!MODULE_KEYS.includes(k) && k !== 'pins' && !MODULE_LISTS.includes(k)) throw new Error('unknown module field ' + k + ' in ' + file);
    files.set(base + 'module.json', JSON.stringify(head, null, 1) + '\n');
    for (const k of MODULE_LISTS) if (m[k] !== undefined) files.set(base + k + '.sha256', m[k].join('\n') + '\n');
    for (const p of m.pins || []) {
      if (!p.id.startsWith(file + '#') || p.id.slice(file.length + 1).includes('/')) throw new Error('pin id outside its module: ' + p.id);
      files.set(base + 'pins/' + p.id.slice(file.length + 1) + '.sha256', p.lines.join('\n') + '\n');
    }
  }
  files.set('guard/selector-region.sha256', (guard.selectorRegion || []).map(p => p.id + ' ' + p.sha256).join('\n') + '\n');
  for (const [page, v] of Object.entries(guard.pages || {})) files.set('guard/pages/' + page + '.json', JSON.stringify(v, null, 1) + '\n');
  for (const [f, h] of Object.entries(guard.machinery || {})) {
    if (!Array.isArray(h) || !h.length) throw new Error('machinery pin is not a line list: ' + f);
    files.set('guard/machinery/' + f + '.sha256', h.join('\n') + '\n');
  }
  return files;
}

function listFiles(dir, rel = '') {
  const out = [];
  for (const e of fs.readdirSync(path.join(dir, rel), { withFileTypes: true })) {
    const r = rel ? rel + '/' + e.name : e.name;
    if (e.isDirectory()) out.push(...listFiles(dir, r));
    else if (e.isFile()) out.push(r);
    else throw new Error('savings manifest: not a regular file: ' + r);
  }
  return out;
}

function loadManifest(dir) {
  const fail = why => { throw new Error('savings manifest (' + dir + '): ' + why); };
  const read = r => fs.readFileSync(path.join(dir, r), 'utf8').replace(/\r\n/g, '\n');
  const lines = r => { const t = read(r); if (!t.endsWith('\n')) fail(r + ' must end with a newline'); return t.slice(0, -1).split('\n'); };
  const hash = (r, v) => { if (!HASH.test(v)) fail(r + ': not a sha256: ' + JSON.stringify(v)); return v; };
  const all = listFiles(dir).sort();
  if (!all.includes('manifest.json')) fail('manifest.json missing');
  const meta = JSON.parse(read('manifest.json'));
  if ('guard' in meta) fail('manifest.json must not hold the guard');
  const guard = { modules: {}, selectorRegion: null, pages: {}, machinery: {} };
  const mods = new Map();
  const mod = file => { if (!mods.has(file)) mods.set(file, { pins: [] }); return mods.get(file); };
  for (const r of all) {
    let m;
    if (r === 'manifest.json') continue;
    if (r === 'guard/selector-region.sha256') {
      const t = read(r);
      guard.selectorRegion = t === '\n' ? [] : lines(r).map(l => {
        const parts = l.split(' ');
        if (parts.length !== 2) fail(r + ': malformed line ' + JSON.stringify(l));
        return { id: parts[0], sha256: hash(r, parts[1]) };
      });
    } else if ((m = /^guard\/modules\/(.+)\.guard\/module\.json$/.exec(r))) {
      const head = JSON.parse(read(r));
      for (const k of Object.keys(head)) if (!MODULE_KEYS.includes(k)) fail(r + ': unknown field ' + k);
      Object.assign(mod(m[1]), { head });
    } else if ((m = /^guard\/modules\/(.+)\.guard\/(source|residual)\.sha256$/.exec(r))) {
      mod(m[1])[m[2]] = lines(r).map(v => hash(r, v));
    } else if ((m = /^guard\/modules\/(.+)\.guard\/pins\/([^/]+)\.sha256$/.exec(r))) {
      mod(m[1]).pins.push({ id: m[1] + '#' + m[2], lines: lines(r).map(v => hash(r, v)) });
    } else if ((m = /^guard\/pages\/([^/]+)\.json$/.exec(r))) {
      guard.pages[m[1]] = JSON.parse(read(r));
    } else if ((m = /^guard\/machinery\/(.+)\.sha256$/.exec(r))) {
      guard.machinery[m[1]] = lines(r).map(v => hash(r, v));
    } else fail('unrecognised file ' + r);
  }
  if (!guard.selectorRegion) fail('guard/selector-region.sha256 missing');
  for (const [file, m] of [...mods].sort((a, b) => a[0].localeCompare(b[0]))) {
    if (!m.head) fail('module.json missing for ' + file);
    const functions = m.head.mode === 'functions';
    if (functions !== (m.residual !== undefined)) fail(file + ': a residual is required exactly for function-level modules');
    if (functions === (m.source !== undefined)) fail(file + ': a source record is required exactly for whole-module entries');
    if (!functions && m.pins.length) fail(file + ': pins on a whole-module entry');
    guard.modules[file] = { ...m.head,
      ...(functions ? { residual: m.residual, pins: m.pins.sort((a, b) => a.id.localeCompare(b.id)) } : { source: m.source }) };
  }
  return { ...meta, guard };
}

module.exports.residualLines = residualLines;
module.exports.machineryLines = machineryLines;
module.exports.sourceLines = sourceLines;
module.exports.machineryPins = machineryPins;
module.exports.MANIFEST_DIR = MANIFEST_DIR;
module.exports.manifestFiles = manifestFiles;
module.exports.loadManifest = loadManifest;
module.exports.observeReach = observeReach;
module.exports.computeGuard = computeGuard;
module.exports.moduleWrappers = moduleWrappers;
module.exports.normaliseCode = normaliseCode;
module.exports.STATE_MODELLED = STATE_MODELLED;
module.exports.MACHINERY = MACHINERY;
module.exports.sourceGuard = sourceGuard;
module.exports.selectorRegion = selectorRegion;
module.exports.sha = sha;
module.exports.statementDefs = statementDefs;
