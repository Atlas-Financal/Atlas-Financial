'use strict';

const assert = require('node:assert/strict');
const { loadWithInventedIdentity } = require('../lib/invented-identity');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { world, run } = loadWithInventedIdentity('card-coverage-aggregate-world');

// Equal same-day payments pair one to one (owner priority 2026-12-10; Dot's FINISH #2307 7575019352). Two posted debits of the SAME
// amount from the same account, both noted to the same card, and two posted receipts of that amount on the card the same day:
// each receipt matched both debits and the page raised coverage-payment-pair-ambiguous, which held Surplus, Budget and Credit.
// Posted debit to posted receipt only. The cohort must be exactly symmetric and interchangeable; anything else keeps the hold.
// Invented numbers only; every expected figure is derived by hand from the world (test-card-payment-note-pays.js): Bills 500,
// card debt 400, groceries allowance 150, a 25 card minimum due on the as-of, one 80 purchase.
const transfer = { category_name: 'Transfer' };
const purchase = ['card', 80, null, 'purchase'];
const cashLeg = (amount, extra = {}) => ['bills', amount, null, 'cash',
  { payee: 'AB123 TFR-TO C/C', original_name: 'AB123 TFR-TO C/C', ...transfer, ...extra }];
const cardCredit = (amount, extra = {}) => ['card', -amount, null, 'credit',
  { payee: 'PAYMENT - THANK YOU', original_name: 'PAYMENT - THANK YOU', ...transfer, ...extra }];
const TRAVEL = 'card payment: Travel Visa ...9999';
const OTHER = 'card payment: TD Cash Back Visa ...8888';

const canon = s => JSON.stringify({
  status: s.coverage.status,
  issues: (s.coverage.issues || []).map(i => i.code).sort(),
  payments: (s.coverage.payments || []).map(p => [p.amount, p.date, p.minimumPayment, p.backfill, p.cardPayment]).sort(),
  reserved: s.coverage.reservedCash,
  available: s.period.fromTodayFunding.availableNow,
  spent: s.period.householdBudget[0].spent,
});
const held = (s, why) => {
  assert.equal(s.coverage.status, 'unavailable', why + ': stays held');
  assert.ok((s.coverage.issues || []).some(i => i.code === 'coverage-payment-pair-ambiguous'), why + ': the same ambiguity code, no masked second reason');
  assert.equal(s.coverage.reservedCash, null);
  assert.equal(s.period.fromTodayFunding.availableNow, null);
};
function permutations(list) {
  if (list.length <= 1) return [list];
  return list.flatMap((item, i) => permutations([...list.slice(0, i), ...list.slice(i + 1)]).map(rest => [item, ...rest]));
}

function scenarios() {
  const two = [cashLeg(105, { notes: TRAVEL }), cashLeg(105, { notes: TRAVEL }), cardCredit(105), cardCredit(105)];
  const out = [['symmetric 2+2', run(world([purchase, ...two]))]];
  const heldCases = {
    'two debits, one receipt': [purchase, cashLeg(105, { notes: TRAVEL }), cashLeg(105, { notes: TRAVEL }), cardCredit(105)],
    'one debit, two receipts': [purchase, cashLeg(105, { notes: TRAVEL }), cardCredit(105), cardCredit(105)],
    'two debits, three receipts': [purchase, cashLeg(105, { notes: TRAVEL }), cashLeg(105, { notes: TRAVEL }), cardCredit(105), cardCredit(105), cardCredit(105)],
    'both debits have no note': [purchase, cashLeg(105), cashLeg(105), cardCredit(105), cardCredit(105)],
    'one debit has no note': [purchase, cashLeg(105, { notes: TRAVEL }), cashLeg(105), cardCredit(105), cardCredit(105)],
    'first debit noted to another card, second to this one': [purchase, cashLeg(105, { notes: OTHER }), cashLeg(105, { notes: TRAVEL }), cardCredit(105), cardCredit(105)],
    'one debit noted to another card': [purchase, cashLeg(105, { notes: TRAVEL }), cashLeg(105, { notes: OTHER }), cardCredit(105), cardCredit(105)],
    'a third candidate debit': [purchase, ...two, cashLeg(105)],
    // The whole debit side one day earlier than the whole receipt side: each side is uniform, but the sides are not the same day.
    'a whole side shifted to a nearby day': [purchase, cashLeg(105, { notes: TRAVEL, date: '2026-09-19' }), cashLeg(105, { notes: TRAVEL, date: '2026-09-19' }), cardCredit(105), cardCredit(105)],
    'one receipt on another day': [purchase, ...two.slice(0, 3), cardCredit(105, { date: '2026-09-19' })],
    'one receipt pending': [purchase, ...two.slice(0, 3), cardCredit(105, { is_pending: true })],
  };
  for (const [name, rows] of Object.entries(heldCases)) out.push([name, run(world(rows, { twoCards: name.includes('another card') }))]);
  // Period-boundary variant: the whole debit side on the last day of one pay period (2026-10-01), the whole receipt side on the first
  // day of the next (2026-10-02), as of 2026-10-03. Each side is uniform and `near` allows a day apart, but the sides are not one day.
  out.push(['a whole side shifted across the period boundary', run(world([['card', 80, '2026-10-01', 'purchase'],
    cashLeg(105, { notes: TRAVEL, date: '2026-10-01' }), cashLeg(105, { notes: TRAVEL, date: '2026-10-01' }),
    cardCredit(105, { date: '2026-10-02' }), cardCredit(105, { date: '2026-10-02' })], { asOf: '2026-10-03', minimumDate: '2026-10-03' }))]);
  // Different amounts are not a cohort at all: each pair is unique and pairs as it always did.
  out.push(['different amounts pair normally', run(world([purchase, cashLeg(105, { notes: TRAVEL }), cashLeg(106, { notes: TRAVEL }), cardCredit(105), cardCredit(106)]))]);
  // A debit already represented as a scheduled actual is receipt-specific: the cohort stays held.
  out.push(['one debit is a represented scheduled amount', run(world([purchase, ...two]), packet => {
    const debit = packet.transactions.find(tx => tx.accountRole === 'household-cash' && tx.cardPaymentNoteDestination === 'travelvisa');
    packet.representedActuals = [...(packet.representedActuals || []), { id: 'invented-scheduled', date: debit.date, actual: 10, transactionId: debit.id }];
  })]);
  // Unequal posting evidence between the receipts is consequential identity-specific evidence: held.
  out.push(['unequal posting evidence', run(world([purchase, ...two]), packet => {
    const receipts = packet.transactions.filter(tx => tx.account === 'travelvisa' && tx.amount < 0);
    receipts[0].savingsPostingEvidence = 'unconfirmed';
  })]);
  // Both receipts unconfirmed and a day after their debits: only posted rows pair across days.
  out.push(['a whole side shifted, not posted', run(world(heldCases['a whole side shifted to a nearby day']), packet => {
    for (const tx of packet.transactions) if (tx.account === 'travelvisa' && tx.amount < 0) tx.savingsPostingEvidence = 'unconfirmed';
  })]);
  return out;
}

function mutantResults(from, to) {
  const target = path.resolve(__dirname, '..', '..', 'public', 'forecast-card-purchase-matching.js');
  const code = `
    const Module = require('node:module'), fs = require('node:fs');
    const target = ${JSON.stringify(target)}, from = ${JSON.stringify(from)}, to = ${JSON.stringify(to)};
    const original = Module._extensions['.js'];
    Module._extensions['.js'] = function (m, file) {
      if (file === target) { const text = fs.readFileSync(file, 'utf8'); const next = text.replace(from, () => to);
        if (next === text) throw new Error('mutant did not apply'); return m._compile(next, file); }
      return original(m, file);
    };
    const eq = require(${JSON.stringify(__filename)});
    process.stdout.write(JSON.stringify(eq.statuses()));`;
  const res = spawnSync(process.execPath, ['-e', code], { encoding: 'utf8', cwd: path.resolve(__dirname, '..', '..') });
  assert.doesNotMatch(res.stderr || '', /mutant did not apply/, 'mutant must remove a real source guard');
  // A mutant that makes the page code throw is caught as surely as one that changes a result.
  return res.status === 0 ? JSON.parse(res.stdout) : 'CRASH: ' + res.stderr.split('\n').find(line => /Error/.test(line));
}
// A mutant shows in the hold or in a figure: a debit nobody noted is not held, so the status alone would miss its guard.
const statuses = () => scenarios().map(([name, s]) => [name, s.coverage.status, s.period.stackSummary.surplus.amount, s.period.fromTodayFunding.availableNow, s.coverage.reservedCash, s.period.stackSummary.surplus.unassignedPayments, s.coverage.payments.map(p=>[p.amount,p.minimumPayment,p.backfill,p.cardPayment]).sort()]);

async function proveEqualPaymentsPairOneToOne() {
  const all = scenarios();
  const symmetric = all[0][1];
  // Hand-derived: Bills 500 - 2 x 105 = 290; groceries left 150 - 80 = 70; reserve 0; available 290 - 70 = 220. The first 105 covers
  // the 25 minimum then the 80 purchase; the second 105 is a payment beyond them. Two payments, counted once each.
  assert.equal(symmetric.coverage.status, 'ready', JSON.stringify(symmetric.coverage.issues));
  assert.deepEqual((symmetric.coverage.issues || []), []);
  assert.equal(symmetric.coverage.reservedCash, 0);
  assert.equal(symmetric.period.fromTodayFunding.availableNow, 220);
  assert.equal(symmetric.period.householdBudget[0].spent, 80);
  assert.deepEqual(symmetric.coverage.payments.map(p => [p.amount, p.minimumPayment, p.backfill, p.cardPayment]).sort(),
    [[105, 0, 0, 105], [105, 25, 80, 0]].sort(), 'cash, minimum, purchase and pay-down are counted exactly once');

  // Every row order, and so every assignment of the interchangeable debits to the receipts, gives identical figures.
  const base = [cashLeg(105, { notes: TRAVEL }), cashLeg(105, { notes: TRAVEL }), cardCredit(105), cardCredit(105)];
  const reference = canon(symmetric);
  for (const order of permutations(base)) {
    assert.equal(canon(run(world([purchase, ...order]))), reference, 'row order does not change the result');
  }
  assert.equal(canon(run(world([...base, purchase]))), reference, 'purchase last');

  // A cohort of three pairs the same way.
  const three = run(world([purchase, ...[1, 2, 3].map(() => cashLeg(105, { notes: TRAVEL })), ...[1, 2, 3].map(() => cardCredit(105))]));
  assert.equal(three.coverage.status, 'ready');
  assert.equal(three.coverage.payments.length, 3);

  // Controls: the single pair is unchanged, and every asymmetric shape stays held with the same ambiguity.
  assert.equal(run(world([purchase, cashLeg(105, { notes: TRAVEL }), cardCredit(105)])).coverage.status, 'ready');
  const byName = Object.fromEntries(all);
  for (const name of ['one debit, two receipts', 'two debits, three receipts',
    'one debit is a represented scheduled amount', 'unequal posting evidence', 'a whole side shifted, not posted']) {
    assert.equal(byName[name].coverage.status, 'unavailable', name + ': stays held');
  }
  // Both debits name this card, so both paid it whichever receipt is late or missing (Amendment 3.11): the figures of the symmetric pair.
  // Across the boundary the 210 left in the period before, after the statement closed (the 17th) and before its due date, so the 25 is met there
  // and not asked for again (Amendments 3.8 and 3.11): 500 - 210 = 290, less the new period's 150 = 140.
  for (const [name, available] of [['two debits, one receipt', 220], ['a whole side shifted to a nearby day', 220], ['one receipt on another day', 220],
    ['a whole side shifted across the period boundary', 140]]) {
    assert.deepEqual([byName[name].coverage.status, byName[name].period.fromTodayFunding.availableNow], ['ready', available], name + ': counted');
  }
  // #2554: two named debits have their two receipts; the third nameless debit costs another 105, once.
  const third = byName['a third candidate debit'];
  assert.deepEqual([third.coverage.status, third.period.stackSummary.surplus.amount, third.period.stackSummary.surplus.unassignedPayments,
    third.coverage.reservedCash, third.period.fromTodayFunding.availableNow, third.coverage.payments.length], ['ready', 615, 105, 0, null, 2]);
  held(byName['one debit, two receipts'], 'one debit, two receipts');
  held(byName['two debits, three receipts'], 'two debits, three receipts');
  assert.equal(byName['different amounts pair normally'].coverage.status, 'ready', 'unequal amounts are two unique pairs, not a cohort');
  for (const name of ['one debit noted to another card', 'first debit noted to another card, second to this one', 'one receipt pending']) assert.equal(byName[name].coverage.status, 'unavailable', name + ': stays held');

  // A debit nobody noted, among equal receipts on one card with no reading, counts once as unidentified (Amendment 3.3, decision 2; the
  // doubt stays on that card, 3.1-1): not held, money available withheld (3.3, decision 4). Surplus by hand: both unnoted 850 - 105 - 105
  // = 640, the 80 still reserved. One noted: the 25 above the 80 comes off (3.11), 825 - 105 = 720, nothing reserved.
  for (const [name, surplus, unnamed, reserved] of [['both debits have no note', 640, 210, 80], ['one debit has no note', 720, 105, 0]]) {
    const s = byName[name];
    assert.deepEqual([s.coverage.status, (s.coverage.issues || []).length, s.period.stackSummary.surplus.amount,
      s.period.stackSummary.surplus.unassignedPayments, s.coverage.reservedCash, s.period.fromTodayFunding.availableNow,
      s.period.householdBudget[0].spent], ['ready', 0, surplus, unnamed, reserved, null, 80], name);
  }

  // MUTANTS: each guard, removed, must flip an expectation above.
  const baseline = JSON.stringify(statuses());
  const mutants = {
    'unequal counts allowed': ['group.length !== cash.length', 'false'],
    'note not required': ['notePays(c) !== first.account', 'false'],
    'signatures not compared': ['new Set(group.map(undated).map(cohortSignature)).size !== 1 || new Set(cash.map(undated).map(cashSignature)).size !== 1', 'false'],
    'debit day not compared with receipt day': ['cash.some(c => c.tx.date !== first.tx.date)', 'false'],
    'represented debit ignored': ['cash.some(c => c.tx.id != null && representedIds.has(String(c.tx.id)))', 'false'],
    // Each debit's own note check is also implied by the signature (it carries the note destination), so checking only the first debit is an equivalent mutant.
    // A pending leg is excluded twice (the signature and the posted check); the posted check alone is an equivalent mutant.
  };
  for (const [name, [from, to]] of Object.entries(mutants)) {
    assert.notEqual(JSON.stringify(mutantResults(from, to)), baseline, 'MUTANT ' + name + ' is caught');
  }
}

module.exports = { proveEqualPaymentsPairOneToOne, statuses, scenarios };
