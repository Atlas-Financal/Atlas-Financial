'use strict';
/* Run one long suite that goes through its own list of cases as several part files, so the standard shards can run them at the same time on
 * different machines. (A node:test suite with a few long cases is better assigned by hand: suite-parts.js.)
 *
 * A part file selects its part and loads the suite; the suite asks `share` for the cases to run, or wraps
 * its `test` function in `nodeTest`. Case number i belongs to part i modulo the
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
  list(cases.map(nameOf), parts);
  return process.exit(0);
}
function list(cases, parts) {
  const names = cases.map((name, i) => `${i + 1}. ${name}`);
  fs.writeSync(1, JSON.stringify({ all: names, parts: Array.from({ length: parts }, (_, i) => names.filter(mine(i + 1, parts))) }));
}

// The same for a node:test suite: every test(...) it registers is a case.
function nodeTest(test) {
  if (!selected) return test;
  if (asked) throw new Error('the cases were handed over twice');
  asked = true;
  const { part, parts } = selected, names = [];
  process.on('exit', () => {
    if (part === 'list') list(names, parts);
    if (names.length >= parts) return;
    process.exitCode = 1;
    fs.writeSync(2, 'a part would have no case\n');
  });
  return new Proxy(test, { apply(run, self, args) {
    names.push(String(args[0]));
    return part !== 'list' && mine(part, parts)(null, names.length - 1) ? Reflect.apply(run, self, args) : undefined;
  } });
}

module.exports = { select, share, nodeTest };
