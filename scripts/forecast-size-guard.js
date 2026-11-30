#!/usr/bin/env node
'use strict';
/* Size guard on public/forecast.js (A3 module split).
 *
 * Failure it catches: new logic piling back into public/forecast.js, which
 * serialises every fix behind one file's slot (docs/FORECAST_MODULES.md). It
 * changes one decision: a PR that adds a function, or grows the file past the
 * wiring allowance, cannot merge until the logic moves to the module that owns
 * it, or the addition is named, with a reason, in
 * scripts/forecast-size-allowlist.json (reviewed with the PR).
 *
 *   node scripts/forecast-size-guard.js           check public/forecast.js
 *   node scripts/forecast-size-guard.js --write   after a split: lower the recorded baselines to
 *                                                 the new file. It never raises one, so an
 *                                                 addition stays rejected until it has a
 *                                                 reasoned exception. CI never runs --write.
 *
 * Deliberately simple and structural. It counts, on lines that are not
 * comment-only: occurrences of the word `function`, and occurrences of `=>`.
 * Every way of writing a function (declaration, expression, arrow, any binding
 * keyword, any indentation, any scope, parameters on one line or several) adds
 * to one of the two counts, so none can slip in unseen. It does not parse the
 * language, so no valid JavaScript can confuse it. A function moved out and a
 * different one added elsewhere in one PR nets to zero; the reviewer reads the
 * diff for that, as for anything else.
 *
 * Three budgets, from scripts/forecast-size-allowlist.json:
 *   functions   count of `function` words      <= baselineFunctions + allowlisted
 *   arrows      count of `=>`                  <= baselineArrows + allowlisted
 *   lines       line count                     <= baselineLines + wiringAllowanceLines + allowlisted
 * and none may fall more than `staleSlack` below its baseline, so a split
 * lowers the baselines in the same PR (via --write) and the room it frees
 * cannot be re-used.
 *
 * Exceptions: { "kind": "functions" | "arrows" | "lines", "count": N, "reason": "..." }.
 * An exception without a reason of at least 12 characters is itself a failure.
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
const KINDS = ['functions', 'arrows', 'lines'];

function measure(source) {
  let functions = 0;
  let arrows = 0;
  let inBlockComment = false;
  const lines = source.split('\n');
  for (const line of lines) {
    const t = line.trim();
    if (inBlockComment) { if (t.includes('*/')) inBlockComment = false; continue; }
    if (t.startsWith('//')) continue;
    if (t.startsWith('/*')) { if (!t.includes('*/')) inBlockComment = true; continue; }
    functions += (line.match(/\bfunction\b/g) || []).length;
    arrows += (line.match(/=>/g) || []).length;
  }
  return { functions, arrows, lines: lines.length - (source.endsWith('\n') ? 1 : 0) };
}

// Returns the list of problems (empty when the file is within budget).
function check(source, allowlist) {
  const a = allowlist || {};
  const problems = [];
  const extra = { functions: 0, arrows: 0, lines: 0 };
  for (const [i, e] of (Array.isArray(a.exceptions) ? a.exceptions : []).entries()) {
    const hasReason = e && typeof e.reason === 'string' && e.reason.trim().length >= MIN_REASON;
    if (!hasReason) { problems.push(`exceptions[${i}] has no reason (at least ${MIN_REASON} characters)`); continue; }
    if (KINDS.includes(e.kind) && Number.isInteger(e.count) && e.count > 0) extra[e.kind] += e.count;
    else problems.push(`exceptions[${i}] is not a ${KINDS.join(' | ')} exception with a positive integer count`);
  }
  const now = measure(source);
  const baselines = { functions: a.baselineFunctions, arrows: a.baselineArrows, lines: a.baselineLines };
  const allowance = { functions: 0, arrows: 0, lines: Number.isInteger(a.wiringAllowanceLines) ? a.wiringAllowanceLines : 0 };
  const slack = Number.isInteger(a.staleSlack) ? a.staleSlack : 0;
  const noun = { functions: 'uses of the word function', arrows: 'arrow functions', lines: 'lines' };
  for (const kind of KINDS) {
    const base = Number.isInteger(baselines[kind]) ? baselines[kind] : 0;
    const ceiling = base + allowance[kind] + extra[kind];
    if (now[kind] > ceiling) {
      problems.push(`public/forecast.js has ${now[kind]} ${noun[kind]}, over its ceiling of ${ceiling} (baseline ${base}${allowance[kind] ? ' + wiring allowance ' + allowance[kind] : ''} + allowlisted ${extra[kind]}): put the logic in the module that owns it, or add a "${kind}" exception with a reason in scripts/forecast-size-allowlist.json`);
    }
    if (now[kind] < base - slack) {
      problems.push(`public/forecast.js has ${now[kind]} ${noun[kind]}, more than ${slack} under its baseline of ${base}: run node scripts/forecast-size-guard.js --write to lower it`);
    }
  }
  return problems;
}

// The allowlist after a split: each baseline is lowered to the new measure,
// never raised.
function regenerate(source, allowlist) {
  const now = measure(source);
  return {
    ...allowlist,
    baselineFunctions: Math.min(allowlist.baselineFunctions, now.functions),
    baselineArrows: Math.min(allowlist.baselineArrows, now.arrows),
    baselineLines: Math.min(allowlist.baselineLines, now.lines),
  };
}

function main() {
  const source = fs.readFileSync(FORECAST, 'utf8');
  const allowlist = JSON.parse(fs.readFileSync(ALLOWLIST, 'utf8'));
  if (process.argv.includes('--write')) {
    const next = regenerate(source, allowlist);
    fs.writeFileSync(ALLOWLIST, JSON.stringify(next, null, 1) + '\n');
    console.log(`Forecast size guard: baselines now ${next.baselineFunctions} functions, ${next.baselineArrows} arrows, ${next.baselineLines} lines.`);
    const left = check(source, next);
    for (const p of left) console.log('  - ' + p);
    return left.length ? 1 : 0;
  }
  const problems = check(source, allowlist);
  if (!problems.length) {
    const now = measure(source);
    console.log(`Forecast size guard: public/forecast.js is within budget (${now.functions} functions, ${now.arrows} arrows, ${now.lines} lines).`);
    return 0;
  }
  console.log('Forecast size guard: public/forecast.js is over budget.');
  for (const p of problems) console.log('  - ' + p);
  return 1;
}

if (require.main === module) process.exit(main());
module.exports = { check, regenerate, measure };
