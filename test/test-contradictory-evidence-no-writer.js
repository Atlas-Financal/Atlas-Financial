'use strict';
/* #1727 item 4, the `contradictoryEvidence` half (lead ruling on #1727 7278152521: keep the readers, add a guard).
 * Forecast, the card modules, the bills and income observers and the card-minimum reader all skip a transaction
 * row marked `contradictoryEvidence: true`. Today nothing in Atlas decides that flag: the observer only copies a
 * raw row's own field (`provider-observe.js`, `contradictoryEvidence: raw.contradictoryEvidence === true`), the
 * server's retained-refresh memory keeps that raw key, and Lunch Money rows do not carry it. So every reader
 * sees `false`.
 *
 * This guard holds that state. It fails when:
 *   1. any file under public/ or scripts/ writes the flag other than those two known copies. A new writer needs
 *      its own reviewed PR, which updates the WRITERS list below and says what decides the flag; or
 *   2. the real observer, run on the invented simulator household, publishes a row with the flag set.
 *
 * Invented data only. `node test/test-contradictory-evidence-no-writer.js`
 */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const FLAG = 'contradictoryEvidence';
let checks = 0;
const check = (cond, label) => { assert.ok(cond, label); checks++; console.log('  PASS  ' + label); };

// The only places that may put the flag on a row today: each copies the raw provider row's own field.
const WRITERS = [
  { file: 'scripts/provider-observe.js', line: 'contradictoryEvidence: raw.contradictoryEvidence === true,' },
  { file: 'scripts/server-observation-memory.js', starts: "const TRANSACTION = 'id account_id plaid_account_id" },
];
// A write: an object key, an assignment, a bracket write, a quoted key name, or the word inside a key list.
const WRITE = [
  new RegExp('\\b' + FLAG + '\\s*:'),
  new RegExp('\\.' + FLAG + '\\s*=(?!=)'),
  new RegExp('\\[\\s*[\'"`]' + FLAG + '[\'"`]\\s*\\]\\s*=(?!=)'),
  new RegExp('[\'"`]' + FLAG + '[\'"`]'),
  new RegExp('[\'"`][^\'"`\\n]*\\s' + FLAG + '\\s[^\'"`\\n]*[\'"`]'),
];
const isWrite = text => WRITE.some(re => re.test(text));
const allowed = (file, text) => WRITERS.some(w => w.file === file
  && (w.line ? text.trim() === w.line : text.trim().startsWith(w.starts)));

function sourceFiles(dir) {
  const out = [];
  for (const entry of fs.readdirSync(path.join(ROOT, dir), { withFileTypes: true })) {
    const rel = dir + '/' + entry.name;
    if (entry.isDirectory()) {
      if (entry.name !== 'node_modules' && entry.name !== 'vendor') out.push(...sourceFiles(rel));
    } else if (/\.(c|m)?js$/.test(entry.name)) out.push(rel);
  }
  return out;
}

console.log('1. The write detector catches each write form and passes the reads');
for (const text of ['row.contradictoryEvidence = true;', "tx['contradictoryEvidence'] = flag;",
  '{ ...row, contradictoryEvidence: conflict }', "Object.assign(tx, { 'contradictoryEvidence': true })",
  "const KEYS = 'id amount contradictoryEvidence note'.split(' ');"]) {
  check(isWrite(text), 'caught as a write: ' + text);
}
for (const text of ['if (tx.contradictoryEvidence === true) continue;', '|| !tx.contradictoryEvidence',
  '&& row.contradictoryEvidence !== true', '|| tx.contradictoryEvidence)) {']) {
  check(!isWrite(text), 'a read, not a write: ' + text);
}

console.log('2. No writer in public/ or scripts/ beyond the two raw-field copies');
const found = [];
for (const file of [...sourceFiles('public'), ...sourceFiles('scripts')]) {
  fs.readFileSync(path.join(ROOT, file), 'utf8').split(/\r?\n/).forEach((text, i) => {
    if (text.includes(FLAG) && isWrite(text)) found.push({ file, line: i + 1, text });
  });
}
const unexpected = found.filter(w => !allowed(w.file, w.text));
check(unexpected.length === 0, 'no new writer'
  + (unexpected.length ? ': ' + unexpected.map(w => `${w.file}:${w.line}`).join(', ') : ''));
for (const w of WRITERS) {
  check(found.filter(f => f.file === w.file && allowed(w.file, f.text)).length === 1,
    `the known copy is still exactly once in ${w.file}`);
}

console.log('3. The observer, on the invented simulator household, publishes no row with the flag set');
(async () => {
  const { observation } = require('./ledger-simulator/replay');
  for (const fault of [null, 'unmapped-account', 'edit-between-pages']) {
    const reading = await observation(73, 5, [], fault);
    const rows = reading.data.liveOverlay.currentPeriodActuals?.transactions || [];
    check(rows.length > 0 && rows.every(row => row[FLAG] !== true),
      `${fault || 'clean'}: ${rows.length} rows, none marked`);
    check(!JSON.stringify(reading.payload.transactions || []).includes('"' + FLAG + '"'),
      `${fault || 'clean'}: the provider rows carry no such field`);
  }
  console.log(`\nAll ${checks} contradictory-evidence guard checks passed`);
})().catch(error => { console.error(error); process.exit(1); });
