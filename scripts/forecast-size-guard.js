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
 *   node scripts/forecast-size-guard.js --write   regenerate baselineLines and knownDeclarations from the
 *                                                 current file (a split's PR runs this; exceptions are kept).
 *                                                 CI never runs --write.
 *
 * Deterministic and structural only. It reads declaration names and a line
 * count; it judges nothing about meaning.
 *
 * What counts as a top-level declaration: inside the engine's wrapper, a line
 * indented exactly two spaces that opens a `function` declaration, or a
 * `const name = function ...` / `const name = (...) =>` / `const name = x =>`
 * binding. Nested functions are not counted (they live inside a counted one).
 * A binding whose parameter list starts on a later line is not seen; the line
 * budget still bounds it.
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

function stripBlockComments(source) {
  return source.replace(/\/\*[\s\S]*?\*\//g, match => match.replace(/[^\n]/g, ' '));
}

// The names of the two-space-indented declarations, in file order.
function topLevelDeclarations(source) {
  const names = [];
  for (const line of stripBlockComments(source).split('\n')) {
    let m = /^ {2}(?:async\s+)?function\s*\*?\s*([A-Za-z_$][\w$]*)/.exec(line);
    if (!m) m = /^ {2}const ([A-Za-z_$][\w$]*) = (?:async\s+)?function\b/.exec(line);
    if (!m) m = /^ {2}const ([A-Za-z_$][\w$]*) = (?:async\s*)?(?:\([^)]*\)|[A-Za-z_$][\w$]*)\s*=>/.exec(line);
    if (m) names.push(m[1]);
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

function write() {
  const source = fs.readFileSync(FORECAST, 'utf8');
  const current = JSON.parse(fs.readFileSync(ALLOWLIST, 'utf8'));
  const names = [...new Set(topLevelDeclarations(source))].sort();
  const { knownDeclarations, ...rest } = current;
  const body = JSON.stringify({ ...rest, baselineLines: lineCount(source) }, null, 1);
  // One name per line keeps the file reviewable and the diffs small.
  const list = ['[', names.map(n => '  ' + JSON.stringify(n)).join(',\n'), ' ]'].join('\n');
  const text = body.replace(/\n\}$/, ',\n "knownDeclarations": ' + list + '\n}');
  fs.writeFileSync(ALLOWLIST, text + '\n');
  console.log(`Forecast size guard: baseline set to ${lineCount(source)} lines, ${names.length} declarations.`);
  return 0;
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
module.exports = { check, topLevelDeclarations, lineCount, stripBlockComments };
