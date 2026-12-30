'use strict';
/* Run one long suite that goes through its own list of cases as several part files, so the standard shards can run them at the same time on
 * different machines. (A node:test suite uses suite-parts.js.)
 *
 * A part file selects its part and loads the suite; the suite asks `share` for the cases to run. Case number i belongs to part i modulo the
 * number of parts, so the split is computed: a case added tomorrow is in exactly one part without an edit here. Loaded by itself the suite
 * runs every case, as before.
 *
 * It fails closed: a part with no case, a list handed over twice, and a suite that never asks (each part would then run everything) are red.
 * `select('list')` runs nothing and prints which cases each part would run; test/test-suite-parts.js proves the real splits with it. */
const fs = require('node:fs');

let selected = null, asked = false;
const mine = (part, parts) => (_, i) => i % parts === part - 1;

function select(part, parts) {
  if (selected) throw new Error('case share already selected');
  if (!Number.isInteger(parts) || parts < 2 || !(part === 'list' || (Number.isInteger(part) && part >= 1 && part <= parts))) throw new Error('invalid case share');
  selected = { part, parts };
  process.on('exit', () => {
    if (asked) return;
    process.exitCode = 1;
    fs.writeSync(2, 'the suite never asked for its share of the cases\n');
  });
}

function share(cases, nameOf = row => row[0]) {
  if (!Array.isArray(cases)) throw new Error('the cases must be a list');
  if (!selected) return cases;
  if (asked) throw new Error('the cases were handed over twice');
  const { part, parts } = selected;
  if (cases.length < parts) throw new Error('a part would have no case');
  asked = true;
  if (part !== 'list') return cases.filter(mine(part, parts));
  const names = cases.map((row, i) => `${i + 1}. ${nameOf(row)}`);
  fs.writeSync(1, JSON.stringify({ all: names, parts: Array.from({ length: parts }, (_, i) => names.filter(mine(i + 1, parts))) }));
  return process.exit(0);
}

module.exports = { select, share };
