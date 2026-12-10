'use strict';
/* Future card minimums carry the current published minimum (owner, Dale, #821 7173859561, 2026-11-25: "make the
 * minimums for future pay periods what the minimums are for this pay period"; lead 13). Every occurrence of a payment
 * row dated after that row's latest statement, with no statement of its own, takes that statement's minimum, tagged
 * estimated. Within the row only: a dated successor row (a card's rows hand over at lastDue / firstDue) keeps its own
 * planned amount, an owner-set fixed payment for example, until it has a statement of its own. A dated amount-schedule
 * term wins over the carry. A row with no statement keeps its plan amounts; a fixedInterestMinimum row takes
 * max(fixed, carried). One reader (CardMinimumContract.resolveOccurrences, under obligationOccurrences), so the walk,
 * the bill rows, cardMinimums and the un-noted payment inference (#1650) read one figure.
 * Invented plan only; every expectation is written by hand. `node test/test-future-minimums-carry-current.js` */
const assert = require('node:assert/strict');
const path = require('node:path');
const Module = require('node:module');
const F = require('../public/forecast.js');

let checks = 0;
const ok = (cond, label, detail = '') => { assert.ok(cond, label + (detail ? ' — ' + detail : '')); checks++; console.log('  PASS  ' + label); };

const statement = (scheduledDate, dueDate, minimum) => ({ scheduledDate, dueDate, minimum, currency: 'cad', confidence: 'confirmed' });
function plan() {
  return {
    income: [], bills: [], commitments: [], budget: {},
    obligations: [
      // Travel: plan says 25 a month; the October statement says 61.
      { id: 'travel', debtId: 'travelvisa', effect: 'payment', label: 'Invented travel minimum', frequency: 'monthly', day: 10,
        amount: 25, confidence: 'estimated', payingAccount: 'chequing-a', statementOccurrences: [statement('2026-10-10', '2026-10-12', 61)] },
      // Cash Back: two rows handing over (day 4 until Oct, then day 20 at an owner-set 30), the statement on the first only.
      { id: 'cashback-old', debtId: 'cashback', effect: 'payment', label: 'Invented cash back minimum', frequency: 'monthly', day: 4,
        firstDue: '2026-08-04', lastDue: '2026-10-04', amount: 30, confidence: 'estimated', payingAccount: 'chequing-a',
        statementOccurrences: [statement('2026-10-04', '2026-10-04', 47)] },
      { id: 'cashback-new', debtId: 'cashback', effect: 'payment', label: 'Invented cash back fixed payment (new day)', frequency: 'monthly',
        day: 20, firstDue: '2026-10-20', amount: 30, confidence: 'estimated', payingAccount: 'chequing-a' },
      // Triangle: no statement, plan amount 40 stands.
      { id: 'triangle', debtId: 'triangle', effect: 'payment', label: 'Invented triangle minimum', frequency: 'monthly', day: 15,
        amount: 40, confidence: 'estimated', payingAccount: 'chequing-a' },
      // Amazon: a fixed interest minimum of 50 (3000 × 20% / 12) and a statement of 35: later occurrences take max(50, 35) = 50.
      { id: 'mbna', debtId: 'mbna', effect: 'payment', label: 'Invented amazon minimum', frequency: 'monthly', day: 8,
        amount: 20, fixedInterestMinimum: { balance: 3000, rate: 20, asOf: '2026-09-01' }, confidence: 'estimated', payingAccount: 'chequing-a',
        statementOccurrences: [statement('2026-10-08', '2026-10-08', 35)] },
      // Emerald: a statement of 33 in October, and a dated amount schedule setting 70 from December.
      { id: 'emerald', debtId: 'tdcc', effect: 'payment', label: 'Invented emerald minimum', frequency: 'monthly', day: 17,
        amount: 15, confidence: 'estimated', payingAccount: 'chequing-a', statementOccurrences: [statement('2026-10-17', '2026-10-17', 33)],
        amountSchedule: [{ from: '2026-12-01', until: '2027-12-01', amount: 70, confidence: 'confirmed' }] },
    ],
  };
}
const occ = (p, id, from = '2026-10-01', to = '2027-01-31', Fx = F) =>
  Fx.obligationOccurrences(p.obligations.find(o => o.id === id), from, to).map(o => [o.date, o.amount, o.confidence]);
const J = JSON.stringify;

console.log('1. A row with a statement: later occurrences carry its minimum, estimated');
{
  const t = occ(plan(), 'travel');
  ok(J(t[0]) === J(['2026-10-12', 61, 'confirmed']), 'the October statement occurrence stays the statement (61, confirmed)', J(t[0]));
  ok(t.slice(1).length === 3 && t.slice(1).every(([, amount, trust]) => amount === 61 && trust === 'estimated'),
    'November, December and January carry 61, estimated (the plan said 25)', J(t.slice(1)));
  const before = occ(plan(), 'travel', '2026-09-01', '2026-09-30');
  ok(J(before) === J([['2026-09-10', 25, 'estimated']]), 'an occurrence before the statement keeps the plan amount', J(before));
}

console.log('2. Within the row only');
{
  const next = occ(plan(), 'cashback-new');
  ok(next.length >= 3 && next.every(([, amount, trust]) => amount === 30 && trust === 'estimated'),
    'a dated successor row with no statement of its own keeps its planned 30, not the old row\'s 47', J(next));
}

console.log('3. Controls');
{
  const p = plan();
  const tri = occ(p, 'triangle');
  ok(tri.length === 4 && tri.every(([, amount, trust]) => amount === 40 && trust === 'estimated'), 'a row with no statement keeps its plan amount (40)', J(tri));
  const mb = occ(p, 'mbna').slice(1);
  // #2386 (Dale, #821 7551983625; Dot's FINISH, #2307 7557101161): the stand-in is the previous statement's minimum, not the fixed
  // plan amount and not a floor. This replaces the earlier max(fixed 50, carried 35) = 50 pin; the statement occurrence itself is unchanged.
  ok(mb.length === 3 && mb.every(([, amount, trust]) => amount === 35 && trust === 'estimated'),
    'a fixed interest minimum row takes the previous statement 35, estimated, not max(fixed 50, 35)', J(mb));
  const em = occ(p, 'emerald');
  ok(J(em) === J([['2026-10-17', 33, 'confirmed'], ['2026-11-17', 33, 'estimated'], ['2026-12-17', 70, 'estimated'], ['2027-01-17', 70, 'estimated']]),
    'November carries 33, estimated; the dated amount schedule wins from December (70, tagged as the schedule resolves it today)', J(em));
}

console.log('3b. A malformed plan amount keeps failing closed');
{
  const p = plan();
  const travel = p.obligations.find(o => o.id === 'travel');
  travel.amount = '1,900';
  const later = F.obligationOccurrences(travel, '2026-11-01', '2026-11-30');
  ok(later.length === 1 && later[0].amount === '1,900' && !later[0].carriedMinimum,
    'a malformed plan amount is not hidden behind the carried minimum (the incumbent unknown still fires)', J(later.map(o => o.amount)));
}

{
  for (const [field, value, label] of [['confidence', 'unknown', 'an unknown-tagged row is not made estimated'],
    ['confidence', 'bogus', 'a malformed tag is not made estimated'], ['amount', 0, 'a zero plan amount does not start carrying outflows']]) {
    const p = plan();
    const travel = p.obligations.find(o => o.id === 'travel');
    travel[field] = value;
    const later = F.obligationOccurrences(travel, '2026-11-01', '2026-11-30');
    ok(later.every(o => !o.carriedMinimum && o.amount !== 61), label, J(later.map(o => [o.amount, o.confidence])));
  }
}

console.log('4. One reader: the walk follows (the un-noted payment inference: test-infer-card-payment-destination 2b)');
{
  const p = plan();
  const ev = F.expandEvents(p, '2026-11-01', '2026-11-30', {}).filter(e => e.kind === 'obligation' && e.debtId === 'travelvisa');
  ok(ev.length === 1 && ev[0].amount === -61 && ev[0].confidence === 'estimated', 'the walk\'s November Travel minimum is 61, estimated',
    J(ev.map(e => [e.date, e.amount, e.confidence])));
}

console.log('4. #2386: each occurrence reads its own nearest strictly earlier statement');
{
  // Statements for the 10th of Sep (35) and Nov (40); the Oct cycle has none. Hand-computed: Oct = 35 (estimated), Nov = 40
  // (the statement itself), Dec = 40 (estimated). Before #2386 the Oct cycle fell back to the plan's 25 because the later
  // Nov statement had become the row's "latest".
  const two = plan().obligations.find(o => o.id === 'travel');
  two.statementOccurrences = [statement('2026-09-10', '2026-09-10', 35), statement('2026-11-10', '2026-11-10', 40)];
  const both = F.obligationOccurrences(two, '2026-09-01', '2026-12-31').map(o => [o.date, o.amount, o.confidence]);
  ok(J(both) === J([['2026-09-10', 35, 'confirmed'], ['2026-10-10', 35, 'estimated'], ['2026-11-10', 40, 'confirmed'], ['2026-12-10', 40, 'estimated']]),
    'the uncaptured October cycle keeps September\'s 35 although a later statement exists', J(both));
  // No future leak: with only the November statement, September and October read the plan, never the later 40.
  const late = plan().obligations.find(o => o.id === 'travel');
  late.statementOccurrences = [statement('2026-11-10', '2026-11-10', 40)];
  const early = F.obligationOccurrences(late, '2026-09-01', '2026-10-31').map(o => [o.date, o.amount, o.confidence]);
  ok(J(early) === J([['2026-09-10', 25, 'estimated'], ['2026-10-10', 25, 'estimated']]), 'an occurrence never reads a statement dated after it', J(early));
  // Ambiguity is not skipped: a malformed record between the earlier statement and the occurrence leaves the amount unknown.
  const bad = plan().obligations.find(o => o.id === 'travel');
  bad.statementOccurrences = [statement('2026-09-10', '2026-09-10', 35), { ...statement('2026-10-10', '2026-10-10', 0), currency: 'usd' }];
  const amb = F.obligationOccurrences(bad, '2026-11-01', '2026-11-30').map(o => [o.date, o.amount]);
  ok(J(amb) === J([['2026-11-10', null]]), 'a malformed statement between the earlier one and the month leaves the amount unknown, not the older 35', J(amb));
}

console.log('4b. #2386 S1: a monthly row with NO standing amount carries its own nearest strictly earlier statement');
{
  const noAmount = () => { const row = plan().obligations.find(o => o.id === 'travel'); delete row.amount; return row; };
  const rows = row => F.obligationOccurrences(row, '2026-11-01', '2027-01-31').map(o => [o.date, o.amount, o.confidence, !!o.carriedMinimum]);
  const absent = rows(noAmount());
  ok(absent.length === 3 && absent.every(([, amount, trust, carried]) => amount === 61 && trust === 'estimated' && carried),
    'no standing amount: November to January carry the October statement (61), estimated', J(absent));
  const own = F.obligationOccurrences(Object.assign(noAmount(), { statementOccurrences: [statement('2026-10-10', '2026-10-12', 61), statement('2026-12-10', '2026-12-11', 44)] }),
    '2026-11-01', '2027-01-31').map(o => [o.date, o.amount, o.confidence]);
  ok(J(own) === J([['2026-11-10', 61, 'estimated'], ['2026-12-11', 44, 'confirmed'], ['2027-01-10', 44, 'estimated']]),
    'a month with its own statement keeps it (confirmed); the next month carries that one, never a later statement', J(own));
  const before = F.obligationOccurrences(Object.assign(noAmount(), { statementOccurrences: [statement('2026-12-10', '2026-12-11', 44)] }),
    '2026-09-01', '2026-11-30').map(o => [o.date, o.amount]);
  ok(before.every(([, amount]) => amount == null), 'no earlier statement: the amount stays unknown, never a later statement', J(before));
  for (const [value, label] of [[null, 'an explicit null'], [0, 'an explicit zero'], ['1,900', 'a malformed string'], [-5, 'a negative amount']]) {
    const row = noAmount(); row.amount = value;
    const later = F.obligationOccurrences(row, '2026-11-01', '2026-11-30');
    ok(later.every(o => !o.carriedMinimum && o.amount === value), label + ' is not absent: it is not replaced by the statement', J(later.map(o => o.amount)));
  }
  const unknownTag = noAmount(); unknownTag.confidence = 'unknown';
  ok(F.obligationOccurrences(unknownTag, '2026-11-01', '2026-11-30').every(o => !o.carriedMinimum && o.amount == null), 'an unknown-tagged row with no amount stays unknown');
  const scheduled = noAmount(); scheduled.amountSchedule = [{ from: '2026-12-01', until: '2027-12-01', amount: 70, confidence: 'confirmed' }];
  ok(J(rows(scheduled).map(([d, a]) => [d, a])) === J([['2026-11-10', 61], ['2026-12-10', 70], ['2027-01-10', 70]]),
    'a dated amount schedule keeps its own term; the carry applies only outside it', J(rows(scheduled)));
  const fixed = noAmount(); fixed.fixedInterestMinimum = { balance: 3000, rate: 20, asOf: '2026-09-01' };
  ok(rows(fixed).every(([, amount, , carried]) => amount === 61 && carried), 'a fixed interest row with no amount carries the statement, not the fixed 50 (not a floor), as for a row with an amount', J(rows(fixed)));
}

console.log('5. Mutant: the carry removed');
{
  const FILE = path.join(__dirname, '..', 'public', 'forecast.js');
  const { readForecastSource } = require('./lib/engine-source');
  const source = readForecastSource(FILE);
  const anchor = '      if (prior && !statement) {\n';
  assert.equal(source.split(anchor).length, 2, 'mutant anchor found exactly once');
  const mod = new Module(FILE, module);
  mod.filename = FILE;
  mod.paths = Module._nodeModulePaths(path.dirname(FILE));
  mod._compile(source.replace(anchor, '      if (false) {\n'), FILE.replace(/\.js$/, '-no-carry.js'));
  const t = occ(plan(), 'travel', '2026-11-01', '2026-11-30', mod.exports);
  ok(J(t) === J([['2026-11-10', 25, 'estimated']]), 'MUTANT (no carry): November reads the plan\'s 25 again, which section 1 rejects', J(t));
}

console.log('6. #2386 S1 mutants: the future-leak rule and the dated-schedule precedence are each protected');
{
  const FILE = path.join(__dirname, '..', 'public', 'forecast.js');
  const { readForecastSource } = require('./lib/engine-source');
  const source = readForecastSource(FILE);
  const mutated = (from, to, name) => {
    assert.equal(source.split(from).length, 2, 'mutant anchor found exactly once: ' + name);
    const mod = new Module(FILE, module);
    mod.filename = FILE;
    mod.paths = Module._nodeModulePaths(path.dirname(FILE));
    mod._compile(source.replace(from, to), FILE.replace(/\.js$/, '-' + name + '.js'));
    return mod.exports;
  };
  const noAmountRow = extra => { const row = plan().obligations.find(o => o.id === 'travel'); delete row.amount; return Object.assign(row, extra); };
  const later = { statementOccurrences: [statement('2026-12-10', '2026-12-11', 44)] };
  const leakAmounts = Fx => Fx.obligationOccurrences(noAmountRow(later), '2026-09-01', '2026-11-30').map(o => o.amount);
  ok(leakAmounts(F).every(a => a == null), 'real engine: no earlier statement, the later one is never read');
  ok(!leakAmounts(mutated('record.scheduledDate < scheduledDate && (!prior', 'record.scheduledDate !== scheduledDate && (!prior', 'leak')).every(a => a == null),
    'MUTANT (a later statement accepted): the later minimum leaks into earlier months, which the control above rejects');
  const scheduled = { amountSchedule: [{ from: '2026-12-01', until: '2027-12-01', amount: 70, confidence: 'confirmed' }] };
  const scheduleAmounts = Fx => Fx.obligationOccurrences(noAmountRow(scheduled), '2026-11-01', '2027-01-31').map(o => o.amount);
  ok(J(scheduleAmounts(F)) === J([61, 70, 70]), 'real engine: the dated schedule keeps its term from December');
  ok(J(scheduleAmounts(mutated('&& !regular.term && !regular.invalid && amountOk', '&& !regular.invalid && amountOk', 'term'))) !== J([61, 70, 70]),
    'MUTANT (schedule guard removed): the carried minimum overrides the dated term, which the control above rejects');
  const fixedRow = () => noAmountRow({ fixedInterestMinimum: { balance: 3000, rate: 20, asOf: '2026-09-01' } });
  const withAmount = () => { const row = fixedRow(); row.amount = 25; return row; };
  const fixedAmounts = row => F.obligationOccurrences(row, '2026-11-01', '2026-11-30').map(o => o.amount);
  ok(J(fixedAmounts(fixedRow())) === J(fixedAmounts(withAmount())), 'a fixed interest row reads the same with or without a standing amount');
  const own = Object.assign(fixedRow(), { statementOccurrences: [statement('2026-10-10', '2026-10-12', 31)] });
  ok(F.obligationOccurrences(own, '2026-10-01', '2026-10-31')[0].amount === 50, 'a fixed interest floor still applies to the month\'s own statement (50, not 31)');
}

console.log(`\nPASS future minimums carry the current minimum (${checks} checks)`);
