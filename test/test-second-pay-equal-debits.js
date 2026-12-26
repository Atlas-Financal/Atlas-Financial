'use strict';
// Second pay: an equal debit is looked up by its cents instead of read from every row again for every credit. The lookup must
// give exactly the rows, in the order, that the old scan of all rows gave. The old scan is kept here as the reference.
// Invented rows only. `node test/test-second-pay-equal-debits.js`
const assert = require('node:assert/strict');
const file = require.resolve('../scripts/provider-observe-income');
const bind = require(file);
let real = null, module_ = null;
require.cache[file].exports = given => { real = given; return module_ = bind(given); };
require('../scripts/provider-observe'); // hands its own helpers to the module, so the reference below uses the same ones
assert.ok(real && module_ && typeof module_.equalDebitLookup === 'function', 'the observer uses the module under test');
const { Forecast, parseIsoDate, lunchMoneyDebitAmount, amountsMatchExactly } = real;

const businessDaysApart = (left, right) => (left <= right ? Forecast.businessDaysAfter(left, right) : Forecast.businessDaysAfter(right, left));
const posted = tx => tx && tx.pending === false && tx.savingsPostingEvidence === 'posted' && tx.contradictoryEvidence !== true
  && tx.currencySettlementUnconfirmed !== true && tx.currency === 'cad' && !!parseIsoDate(tx.date) && tx.providerTransactionId != null;
const oldScan = rows => (tx, amount, days) => (rows || []).filter(other => other && other !== tx
  && posted(other) && String(other.providerAccountId) !== String(tx.providerAccountId)
  && lunchMoneyDebitAmount(other.amount) > 0 && amountsMatchExactly(lunchMoneyDebitAmount(other.amount), Math.abs(amount))
  && businessDaysApart(other.date, tx.date) <= days);

// A date the calendar can't count from makes the old scan throw; the lookup must then throw too.
const answer = ask => { try { return ask(); } catch (error) { return error.name; } };

let state = 20261224;
const random = () => { state = (state * 1103515245 + 12345) % 2147483648; return state / 2147483648; };
const pick = list => list[Math.floor(random() * list.length)];
const day = n => new Date(Date.UTC(2026, 9, 1 + n)).toISOString().slice(0, 10);
const BASE = [100, 1290, 1290.01, 1289.99, 0.01, 0.005, 12.345, 12.35, 12.34, 99.995, 100.005, 250.5, 1e9, 1e300];
const amountOf = () => {
  const base = pick(bases), near = random() < 0.4 ? base + pick([0.005, -0.005, 0.0049, -0.0049, 0.0051, -0.0051, 0.01, -0.01]) : base;
  return pick([near, near, String(near), near.toFixed(4), ' ' + base + ' ', -near, '-' + base, 0, '', null, undefined, true, 'abc', NaN, Infinity]);
};
let bases = BASE, badDates = 0; // only in every fifth world: one such row makes most questions of its world throw
const dateOf = () => (random() < badDates ? pick([null, undefined, '', 'soon', '2026-02-30', '2026-13-01', 20261005, day(3) + 'T10:00:00Z']) : day(Math.floor(random() * 12)));
let id = 0;
const rowOf = () => (random() < 0.02 ? pick([null, undefined]) : { providerTransactionId: random() < 0.03 ? null : ++id, date: dateOf(), amount: amountOf(),
  providerAccountId: pick(['1', '2', 3, '3']), pending: random() < 0.1 ? pick([true, undefined]) : false,
  savingsPostingEvidence: random() < 0.06 ? pick(['pending', 'unproven', undefined]) : 'posted', currency: random() < 0.05 ? 'usd' : 'cad',
  ...(random() < 0.05 ? { contradictoryEvidence: true } : {}), ...(random() < 0.05 ? { currencySettlementUnconfirmed: true } : {}),
  ...(random() < 0.05 ? { isGroup: true } : {}), ...(random() < 0.05 ? { parentId: 7 } : {}) });

const seen = { asked: 0, found: 0, several: 0, neighbour: 0, edge: 0, beyond: 0, split: 0, threw: 0 };
for (let world = 0; world < 400; world++) {
  badDates = world % 5 === 0 ? 0.08 : 0;
  bases = world % 2 ? BASE : [pick(BASE), pick(BASE)];
  const rows = world === 0 ? undefined : Array.from({ length: Math.floor(random() * 90) }, rowOf);
  const before = JSON.stringify(rows), now = module_.equalDebitLookup(rows, posted), then = oldScan(rows);
  const credits = (rows || []).filter(row => posted(row) && lunchMoneyDebitAmount(row.amount) !== null);
  if (!credits.length) credits.push({ providerTransactionId: ++id, date: day(4), amount: -100, providerAccountId: '9' });
  for (const tx of credits) for (const days of [0, 1, 3]) {
    const amount = lunchMoneyDebitAmount(tx.amount), expected = answer(() => then(tx, amount, days)), got = answer(() => now(tx, amount, days));
    if (!Array.isArray(expected)) { assert.equal(got, expected, `world ${world}: the old scan threw`); seen.threw++; continue; }
    assert.equal(got.length, expected.length, `world ${world}: ${got.length} rows for ${expected.length}`);
    got.forEach((row, i) => assert.ok(row === expected[i], `world ${world}: another row, or another order, at ${i}`));
    seen.asked++;
    if (expected.length) seen.found++;
    if (expected.length > 1) seen.several++;
    for (const row of expected) {
      if (Math.round(lunchMoneyDebitAmount(row.amount) * 100) !== Math.round(Math.abs(amount) * 100)) seen.neighbour++;
      if (businessDaysApart(row.date, tx.date) === days) seen.edge++;
      if (row.parentId != null || row.isGroup) seen.split++;
    }
    if (answer(() => then(tx, amount, days + 1)).length > expected.length) seen.beyond++;
  }
  assert.equal(JSON.stringify(rows), before, 'the rows are left as they were');
}
// The households must hold the cases a wrong lookup would get wrong, or the comparison proves nothing.
for (const [name, least] of Object.entries({ found: 2000, several: 500, neighbour: 100, edge: 500, beyond: 500, split: 50, threw: 20 }))
  assert.ok(seen[name] >= least, `${name}: only ${seen[name]} of ${seen.asked} questions`);
console.log(`ok second pay: ${seen.asked} questions over 400 invented ledgers, the same rows in the same order as reading every row (${seen.found} found some, ${seen.neighbour} rows in a neighbouring cent)`);
