#!/usr/bin/env node
'use strict';
/* Size guard on public/forecast.js (A3 module split).
 *
 * Failure it catches: new logic piling back into public/forecast.js, which
 * serialises every fix behind one file's slot (docs/FORECAST_MODULES.md). It
 * changes one decision: a PR that adds a top-level declaration or grows the
 * file past the wiring allowance cannot merge until it moves the logic to the
 * module that owns it, or names the addition, with a reason, in
 * scripts/forecast-size-allowlist.json (reviewed with the PR).
 *
 *   node scripts/forecast-size-guard.js           check public/forecast.js
 *   node scripts/forecast-size-guard.js --write   after a split: drop moved names from
 *                                                 knownDeclarations and lower baselineLines.
 *                                                 It never adds a name or raises the baseline,
 *                                                 so an addition stays rejected until it has a
 *                                                 reasoned exception. CI never runs --write.
 *
 * Deterministic and structural only. It reads declaration names and a line
 * count; it judges nothing about meaning.
 *
 * What counts as a top-level declaration: at the engine wrapper's own scope
 * (brace depth 1 or less, outside any parentheses), by scope and not by
 * indentation, a `function` declaration, or a `const`/`let`/`var` binding
 * whose value is a `function` expression or an arrow function (parameter list
 * on one line or several), including a parenthesised function value such as
 * `(() => { ... })()`. Functions nested inside a counted declaration are
 * not counted (they belong to it). Not seen: a function passed to a call
 * (`const x = memo(function ...)`), a class, and destructured bindings; the
 * line ceiling still bounds them.
 *
 * Two budgets:
 *   1. Declarations. The set of names must equal `knownDeclarations` plus any
 *      allowlisted `exceptions` of kind "declaration". A new name fails. A name
 *      listed as known that is no longer declared also fails, so a split that
 *      moves code out prunes the list and the room cannot be re-used.
 *   2. Length. Lines must not exceed `baselineLines` + `wiringAllowanceLines` +
 *      the sum of allowlisted "lines" exceptions, and must not fall more than
 *      `staleSlackLines` below `baselineLines` (a split lowers the baseline in
 *      the same PR).
 *
 * Retirement: delete this script, its test, its registration and the allowlist
 * when the splits in docs/FORECAST_MODULES.md are complete (6b to 6e merged and
 * public/forecast.js holds only wiring), because then forecast.js has no logic
 * left for the guard to protect.
 */
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const FORECAST = path.join(ROOT, 'public', 'forecast.js');
const ALLOWLIST = path.join(__dirname, 'forecast-size-allowlist.json');
const MIN_REASON = 12;

const REGEX_PRECEDERS = new Set(['(', ',', '=', ':', '[', '!', '&', '|', '?', '{', ';', '+', '-', '*', '%', '<', '>', '~', '^', '=>', '==']);
const REGEX_KEYWORDS = new Set(['return', 'typeof', 'case', 'in', 'of', 'delete', 'void', 'throw', 'new', 'else', 'do', 'instanceof']);

// Split source into tokens with the brace depth and parenthesis depth in force.
// Comments, strings, template literals and regular expression literals are
// skipped, so their contents never count as code.
function tokenize(source) {
  const s = source;
  const n = s.length;
  const tokens = [];
  const templateDepths = [];
  let depth = 0;
  let paren = 0;
  let i = 0;
  const push = (t, v) => tokens.push({ t, v, depth, paren });
  const isIdent = c => /[A-Za-z0-9_$]/.test(c);

  function readTemplate() {
    // Positioned just after the opening backtick or the closing brace of a ${ }.
    while (i < n) {
      const c = s[i];
      if (c === '\\') { i += 2; continue; }
      if (c === '`') { i++; push('str', '`'); return; }
      if (c === '$' && s[i + 1] === '{') { i += 2; templateDepths.push(depth); depth++; return; }
      i++;
    }
  }

  while (i < n) {
    const c = s[i];
    if (c === ' ' || c === '\t' || c === '\n' || c === '\r') { i++; continue; }
    if (c === '/' && s[i + 1] === '/') { while (i < n && s[i] !== '\n') i++; continue; }
    if (c === '/' && s[i + 1] === '*') { const end = s.indexOf('*/', i + 2); i = end < 0 ? n : end + 2; continue; }
    if (c === '\'' || c === '"') {
      i++;
      while (i < n && s[i] !== c && s[i] !== '\n') i += s[i] === '\\' ? 2 : 1;
      i++; push('str', c); continue;
    }
    if (c === '`') { i++; readTemplate(); continue; }
    if (c === '/') {
      const prev = tokens[tokens.length - 1];
      const regexOk = !prev || (prev.t === 'p' && REGEX_PRECEDERS.has(prev.v)) || (prev.t === 'id' && REGEX_KEYWORDS.has(prev.v));
      if (regexOk) {
        i++;
        let inClass = false;
        while (i < n && s[i] !== '\n') {
          const d = s[i];
          if (d === '\\') { i += 2; continue; }
          if (d === '[') inClass = true;
          else if (d === ']') inClass = false;
          else if (d === '/' && !inClass) break;
          i++;
        }
        i++;
        while (i < n && isIdent(s[i])) i++;
        push('str', '/'); continue;
      }
      i++; push('p', '/'); continue;
    }
    if (isIdent(c)) {
      let j = i;
      while (j < n && isIdent(s[j])) j++;
      push('id', s.slice(i, j)); i = j; continue;
    }
    if (c === '{') { push('p', '{'); depth++; i++; continue; }
    if (c === '}') {
      depth--;
      i++;
      if (templateDepths.length && templateDepths[templateDepths.length - 1] === depth) { templateDepths.pop(); readTemplate(); continue; }
      push('p', '}'); continue;
    }
    if (c === '(') { push('p', '('); paren++; i++; continue; }
    if (c === ')') { paren--; push('p', ')'); i++; continue; }
    if (c === '=' && s[i + 1] === '>') { push('p', '=>'); i += 2; continue; }
    if (c === '=' && s[i + 1] === '=') { i += s[i + 2] === '=' ? 3 : 2; push('p', '=='); continue; }
    push('p', c); i++;
  }
  return tokens;
}

// The names of the declarations at the wrapper's own scope, in file order.
function topLevelDeclarations(source) {
  const tokens = tokenize(source);
  const names = [];
  // The engine's wrapper is `(function (root) { ... })(...)`: its body sits inside one open parenthesis.
  const wrapper = tokens.find(t => t.v === '{' && t.depth === 0);
  const bodyParen = wrapper ? wrapper.paren : 0;
  const inScope = t => (t.depth === 0 && t.paren === 0) || (t.depth === 1 && t.paren === bodyParen);
  const isId = t => t && t.t === 'id';
  const NOT_STATEMENT_START = new Set(['=', '(', ',', ':', '?', '&', '|', '!', '+', '-', 'return']);
  for (let k = 0; k < tokens.length; k++) {
    const t = tokens[k];
    if (!inScope(t) || t.t !== 'id') continue;
    if (t.v === 'function') {
      const prev = tokens[k - 1];
      if (prev && NOT_STATEMENT_START.has(prev.v)) continue;
      let m = k + 1;
      if (tokens[m] && tokens[m].v === '*') m++;
      if (isId(tokens[m])) names.push(tokens[m].v);
      continue;
    }
    if ((t.v === 'const' || t.v === 'let' || t.v === 'var') && isId(tokens[k + 1]) && tokens[k + 2] && tokens[k + 2].v === '=') {
      let m = k + 3;
      if (isId(tokens[m]) && tokens[m].v === 'async') m++;
      const first = tokens[m];
      if (!first) continue;
      let isFunction = false;
      if (isId(first) && first.v === 'function') isFunction = true;
      else if (isId(first) && tokens[m + 1] && tokens[m + 1].v === '=>') isFunction = true;
      else if (first.v === '(') {
        // `(params) =>`, or a parenthesised function value such as `(() => { ... })()`.
        const close = from => {
          let level = 0;
          for (let q = from; q < tokens.length; q++) {
            if (tokens[q].t !== 'p') continue;
            if (tokens[q].v === '(') level++;
            else if (tokens[q].v === ')' && --level === 0) return q;
          }
          return -1;
        };
        const end = close(m);
        isFunction = !!(tokens[end + 1] && tokens[end + 1].v === '=>');
        if (!isFunction && tokens[m + 1]) {
          const inner = tokens[m + 1];
          if (isId(inner) && (inner.v === 'function' || inner.v === 'async')) isFunction = true;
          else if (inner.v === '(') { const e2 = close(m + 1); isFunction = !!(tokens[e2 + 1] && tokens[e2 + 1].v === '=>'); }
        }
      }
      if (isFunction) names.push(tokens[k + 1].v);
    }
  }
  return names;
}

function lineCount(source) {
  return source.split('\n').length - (source.endsWith('\n') ? 1 : 0);
}

// Returns the list of problems (empty when the file is within budget).
function check(source, allowlist) {
  const problems = [];
  const a = allowlist || {};
  const known = new Set(Array.isArray(a.knownDeclarations) ? a.knownDeclarations : []);
  const exceptions = Array.isArray(a.exceptions) ? a.exceptions : [];
  const allowedNames = new Set();
  let allowedLines = 0;
  for (const [i, e] of exceptions.entries()) {
    const ok = e && typeof e.reason === 'string' && e.reason.trim().length >= MIN_REASON;
    if (!ok) { problems.push(`exceptions[${i}] has no reason (at least ${MIN_REASON} characters)`); continue; }
    if (e.kind === 'declaration' && typeof e.name === 'string') allowedNames.add(e.name);
    else if (e.kind === 'lines' && Number.isInteger(e.lines) && e.lines > 0) allowedLines += e.lines;
    else problems.push(`exceptions[${i}] is not a declaration (name) or lines (positive integer) exception`);
  }

  const declared = new Set(topLevelDeclarations(source));
  for (const name of declared) {
    if (!known.has(name) && !allowedNames.has(name)) {
      problems.push(`new top-level declaration "${name}" in public/forecast.js: put the logic in the module that owns it, or name it in scripts/forecast-size-allowlist.json with a reason`);
    }
  }
  for (const name of known) {
    if (!declared.has(name)) {
      problems.push(`"${name}" is listed as known but is no longer declared in public/forecast.js: remove it from knownDeclarations in scripts/forecast-size-allowlist.json`);
    }
  }

  const lines = lineCount(source);
  const baseline = Number.isInteger(a.baselineLines) ? a.baselineLines : 0;
  const allowance = Number.isInteger(a.wiringAllowanceLines) ? a.wiringAllowanceLines : 0;
  const slack = Number.isInteger(a.staleSlackLines) ? a.staleSlackLines : 0;
  const ceiling = baseline + allowance + allowedLines;
  if (lines > ceiling) {
    problems.push(`public/forecast.js is ${lines} lines, over its ceiling of ${ceiling} (baseline ${baseline} + wiring allowance ${allowance} + allowlisted ${allowedLines}): move the logic to its module, or add a "lines" exception with a reason`);
  }
  if (lines < baseline - slack) {
    problems.push(`public/forecast.js is ${lines} lines, more than ${slack} under its baseline of ${baseline}: lower baselineLines in scripts/forecast-size-allowlist.json`);
  }
  return problems;
}

// The allowlist after a split: moved names are dropped and the baseline is
// lowered to the new length. A name is never added and the baseline is never
// raised, so an addition or growth stays a problem until it has an exception.
function regenerate(source, allowlist) {
  const declared = new Set(topLevelDeclarations(source));
  const lines = lineCount(source);
  return {
    ...allowlist,
    baselineLines: Math.min(allowlist.baselineLines, lines),
    knownDeclarations: allowlist.knownDeclarations.filter(name => declared.has(name)),
  };
}

function write() {
  const source = fs.readFileSync(FORECAST, 'utf8');
  const current = JSON.parse(fs.readFileSync(ALLOWLIST, 'utf8'));
  const next = regenerate(source, current);
  const { knownDeclarations, ...rest } = next;
  const body = JSON.stringify(rest, null, 1);
  // One name per line keeps the file reviewable and the diffs small.
  const list = ['[', knownDeclarations.map(n => '  ' + JSON.stringify(n)).join(',\n'), ' ]'].join('\n');
  const text = body.replace(/\n\}$/, ',\n "knownDeclarations": ' + list + '\n}');
  fs.writeFileSync(ALLOWLIST, text + '\n');
  console.log(`Forecast size guard: baseline ${next.baselineLines} lines, ${knownDeclarations.length} known declarations (dropped ${current.knownDeclarations.length - knownDeclarations.length}).`);
  const problems = check(source, next);
  for (const p of problems) console.log('  - ' + p);
  return problems.length ? 1 : 0;
}

function main() {
  if (process.argv.includes('--write')) return write();
  const source = fs.readFileSync(FORECAST, 'utf8');
  const allowlist = JSON.parse(fs.readFileSync(ALLOWLIST, 'utf8'));
  const problems = check(source, allowlist);
  if (!problems.length) {
    console.log(`Forecast size guard: public/forecast.js is within budget (${lineCount(source)} lines).`);
    return 0;
  }
  console.log('Forecast size guard: public/forecast.js is over budget.');
  for (const p of problems) console.log('  - ' + p);
  return 1;
}

if (require.main === module) process.exit(main());
module.exports = { check, regenerate, topLevelDeclarations, lineCount, tokenize };
