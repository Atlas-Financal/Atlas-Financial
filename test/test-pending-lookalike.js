'use strict';
// The Forecast output behind test/browser-pending-lookalike.js, without a
// browser: a pending row that only looks like a posted one (same date,
// account, amount and merchant) leaves its category's spent at the posted
// side counted once but tags it estimated (trust 'estimated', plannedTrust
// 'calculated', estimateReason 'possible-duplicate'), with both rows in the
// category's listing; a lone pending row, two posted purchases and an
// unrelated category are unchanged. Invented household from
// test/acceptance/harness.js; no household figure.
//
//   node test/test-pending-lookalike.js
const assert = require('node:assert/strict');
const H = require('./acceptance/harness.js');
const F = require('../public/forecast.js');

function observation(extra) {
  const w = H.baseWorld();
  w.transactions = [H.lm({ date: '2026-10-09', amount: -1400, category: 'Payroll', account: 'chequing-a', payee: 'Invented employer' })]
    .concat(extra.map(H.lm));
  const { data, packet, error } = H.dataOf(w);
  assert.equal(error, null);
  const periodFor = actuals => {
    const view = F.recommend(data.plan, data.meta.asOf, { currentPeriodActuals: actuals, debts: data.debts }).defaultView;
    const period = (view.calendarPeriods || []).find(p => p.id === 'this-pay-period');
    assert.ok(period, 'positive control: the current pay period is published');
    return period;
  };
  const budgetRows = actuals => id => periodFor(actuals).householdBudget.find(r => r.id === id);
  return { data, packet, periodFor, budgetRows };
}

function rows(extra) {
  const { packet, budgetRows } = observation(extra);
  return budgetRows(packet);
}

let failures = 0;
function check(name, fn) {
  try { fn(); console.log('  PASS  ' + name); }
  catch (err) { failures++; console.log('  FAIL  ' + name + ' -- ' + String(err && err.message || err).split('\n')[0]); }
}

const cafe = { date: '2026-10-11', amount: 6.5, category: 'Restaurants', payee: 'Invented cafe' };
const independentAuth = 'invented-cafe-visible-auth';
const otherAuth = 'invented-cafe-replaced-auth';
const pendingCafe = { ...cafe, pending: true, raw: { plaid_metadata: { transaction_id: independentAuth } } };
function postedCafe(predecessor, extra = {}) {
  const identity = { transaction_id: 'invented-cafe-posting', pending_transaction_id: predecessor, ...extra };
  return { ...cafe, raw: { plaid_metadata: identity } };
}

check('two equal purchases with different authorizations stay visible as estimated on live and replayed packets', () => {
  const { packet, budgetRows } = observation([{ ...postedCafe(otherAuth), originalName: 'INVENTED-CAFE' }, pendingCafe]);
  const pending = packet.transactions.find(row => row.pending && row.amount === 6.5);
  const posted = packet.transactions.find(row => row.pending === false && row.amount === 6.5);
  assert.match(pending.id, /^tx-\d+$/);
  assert.equal(posted.distinctPendingId, pending.id, 'only the exact packet-local peer is named');
  const replay = JSON.stringify(packet);
  for (const nativeId of [independentAuth, otherAuth, 'invented-cafe-posting']) {
    assert.ok(!replay.includes(nativeId), 'native Plaid identities stay private');
  }
  for (const actuals of [packet, JSON.parse(replay)]) {
    const eating = budgetRows(actuals)('restaurants');
    // Dec 17 / #2570: unlinked same-day cash look-alikes stay separate: 6.50 + 6.50 = 13.00, 100 - 13.00 = 87.00.
    assert.equal(eating.spent, 13);
    assert.equal(eating.remaining, 87);
    assert.equal(eating.trust, undefined);
    assert.equal(eating.estimateReason, undefined);
    assert.equal(eating.recon.length, 2);
    assert.ok(eating.recon.every(row => row.pendingPostedDuplicate !== true));
  }
  posted.distinctPendingId = 'tx-999';
  assert.equal(budgetRows(packet)('restaurants').spent, 13,
    'without a bank replacement link, both same-day cash purchases still count (6.50 + 6.50 = 13.00)');
});

check('a directed replacement drops its authorization and takes the posted amount once', () => {
  const eating = rows([pendingCafe, { ...postedCafe(independentAuth), amount: 7.25 }])('restaurants');
  // One purchase: the 6.50 authorization clears as 7.25. 100 - 7.25 = 92.75.
  assert.equal(eating.spent, 7.25);
  assert.equal(eating.remaining, 92.75);
  assert.deepEqual(eating.recon.map(row => [row.amount, row.pending === true]), [[7.25, false]]);
});

check('a re-issued authorization leaves stale pending spending visibly estimated after the directed collapse', () => {
  const reissued = { ...pendingCafe, raw: { plaid_metadata: { transaction_id: otherAuth } } };
  const { data, packet, periodFor } = observation([pendingCafe, reissued, postedCafe(otherAuth)]);
  for (const actuals of [packet, JSON.parse(JSON.stringify(packet))]) {
    const period = periodFor(actuals);
    const eating = period.householdBudget.find(r => r.id === 'restaurants');
    // Dec 17 / #2570: directed collapse drops reissued auth; unlinked stale 6.50 + posted 6.50 = 13.00, 100 - 13.00 = 87.00.
    assert.deepEqual([eating.spent, eating.remaining, eating.trust, eating.estimateReason],
      [13, 87, undefined, undefined]);
    assert.deepEqual(eating.recon.map(row =>
      [row.amount, row.pending, row.pendingPostedDuplicate, row.pendingAmountEstimated === true]),
    [[6.5, true, false, false], [6.5, false, false, false]]);
    const actual = period.budgetProgress.household.actual;
    assert.deepEqual([actual.amount, actual.trust, actual.includesPending], [13, 'estimated', true]);
    const action = F.currentPeriodAction(data.plan, data.meta.asOf, { currentPeriodActuals: actuals, debts: data.debts });
    const commitment = action.categories.find(row => row.id === 'restaurants');
    assert.deepEqual([commitment.posted, commitment.pending, commitment.committed], [6.5, 6.5, 13]);
  }
});

check('the same uncertainty reaches Other spending and the reserve that uses its estimate', () => {
  const { packet, periodFor } = observation([pendingCafe, postedCafe(otherAuth)].map(row => ({
    ...row, category: 'Uncategorised',
  })));
  const period = periodFor(packet);
  const other = period.householdBudget.find(row => row.otherSpending);
  // Dec 17 / #2570: unlinked same-day cash rows count separately (6.50 + 6.50 = 13.00); one pot max(400, 13) = 400.
  assert.deepEqual([other.spent, other.trust, other.estimateReason], [13, undefined, undefined]);
  assert.deepEqual([period.budgetHold, period.budgetHoldTrust], [400, null]);
});

check('missing, malformed or conflicting predecessors leave the look-alike unresolved', () => {
  const different = postedCafe(otherAuth);
  for (const posted of [
    postedCafe(undefined),
    postedCafe(true),
    postedCafe(otherAuth, { transaction_id: independentAuth }),
    postedCafe(otherAuth, { transaction: { pending_transaction_id: independentAuth } }),
    { ...different, raw: { ...different.raw, pending_transaction_id: independentAuth } },
    { ...different, raw: { ...different.raw, plaidMetadata: { pending_transaction_id: independentAuth } } },
  ]) {
    const eating = rows([pendingCafe, posted])('restaurants');
    // Dec 17 / #2570: without a valid bank link both same-day cash rows count: 6.50 + 6.50 = 13.00, 100 - 13.00 = 87.00.
    assert.equal(eating.spent, 13);
    assert.equal(eating.remaining, 87);
    assert.equal(eating.estimateReason, undefined);
    assert.equal(eating.recon.length, 2);
    assert.ok(eating.recon.every(row => row.pendingPostedDuplicate !== true));
  }
});

check('a directed ID cannot collapse an authorization when the other row has unknown posting state', () => {
  const directed = postedCafe(independentAuth);
  const { packet, budgetRows } = observation([pendingCafe, { ...directed, raw: { ...directed.raw, is_pending: null } }]);
  assert.deepEqual(packet.transactions.filter(row => row.amount === 6.5).map(row => [row.savingsPostingEvidence, row.pendingPostedDuplicate]),
    [['pending', false], ['unknown', false]]);
  assert.equal(budgetRows(packet)('restaurants').spent, null, 'neither row proves a posted total');
});

check('a pending look-alike tags its category spent estimated and keeps both rows listed', () => {
  // Dec 17 / #2570: unlinked same-day cash look-alikes stay separate: 6.50 + 6.50 = 13.00, 100 - 13.00 = 87.00.
  const row = rows([cafe, { ...cafe, pending: true }]);
  const eating = row('restaurants');
  assert.equal(eating.spent, 13, 'both unlinked same-day rows count');
  assert.equal(eating.remaining, 87);
  assert.equal(eating.trust, undefined);
  assert.equal(eating.estimateReason, undefined);
  assert.equal(eating.hold, 100, 'the hold keeps the plan');
  assert.deepEqual(eating.recon.map(r => [r.amount, r.pending === true, r.pendingPostedDuplicate === true]),
    [[6.5, false, false], [6.5, true, false]]);
  const groceries = row('groceries');
  assert.equal(groceries.spent, 0, 'an unrelated category keeps its precise spent');
  assert.equal(groceries.trust, undefined);
});
check('control: a lone pending purchase is counted as before', () => {
  const eating = rows([{ ...cafe, pending: true }])('restaurants');
  assert.equal(eating.spent, 6.5);
  assert.equal(eating.remaining, 93.5);
  assert.equal(eating.trust, undefined);
});
check('control: two posted purchases at the same merchant are counted, not estimated', () => {
  const eating = rows([cafe, { ...cafe }])('restaurants');
  assert.equal(eating.spent, 13);
  assert.equal(eating.trust, undefined);
});

// Builder self-check (lead, 2026-11-11): equal timestamp, repeat, fixed
// context, through the real observer -> live overlay -> Forecast path.
// Forecast pairs a look-alike only one-to-one (pendingPostedDuplicateIdSet);
// with any extra same-key row the pairing is ambiguous and nothing is paired,
// so every row is counted (it can only overstate) and nothing is marked. That
// incumbent rule is unchanged here and identical on main; these pin it.
check('equal timestamp: two pending look-alikes of one posted row are ambiguous, all counted, unmarked', () => {
  const eating = rows([cafe, { ...cafe, pending: true }, { ...cafe, pending: true }])('restaurants');
  assert.equal(eating.spent, 19.5, '6.50 x 3: nothing paired, nothing hidden');
  assert.equal(eating.trust, undefined, 'no possible-duplicate mark without a one-to-one pair');
  assert.equal(eating.recon.length, 3, 'every row listed');
  assert.ok(eating.recon.every(r => r.pendingPostedDuplicate !== true));
});
check('repeat: two posted purchases with two pending look-alikes are ambiguous, all counted, unmarked', () => {
  const eating = rows([cafe, { ...cafe }, { ...cafe, pending: true }, { ...cafe, pending: true }])('restaurants');
  assert.equal(eating.spent, 26, '6.50 x 4');
  assert.equal(eating.trust, undefined);
  assert.equal(eating.recon.length, 4);
});
check('consecutive days: a look-alike on Oct 11 does not mark a different-day purchase in another category', () => {
  const row = rows([cafe, { ...cafe, pending: true },
    { date: '2026-10-12', amount: 20, category: 'Groceries', payee: 'Invented grocer' }]);
  assert.equal(row('groceries').spent, 20);
  assert.equal(row('groceries').trust, undefined, 'unrelated category stays precise');
  assert.equal(row('restaurants').spent, 13);
});
check('fixed context: the same input observed twice publishes identical rows', () => {
  const input = [cafe, { ...cafe, pending: true }];
  const a = rows(input)('restaurants'), b = rows(input)('restaurants');
  assert.deepEqual(a, b);
});

// 2026-12-25 #2570. Ambiguity proves no replacement. The $400 pot is already spent:
// $1,400 - $400 - $60 - $60 = $880. A proved link instead leaves $940.
check('a conflicting row does not cancel either purchase on cash or card', () => {
  const filled = { ...cafe, amount: 400, category: 'Groceries', payee: 'Invented market' };
  const debit = { ...cafe, amount: 60 };
  const { packet, periodFor } = observation([filled, { ...debit, pending: true }, debit]);
  for (const role of ['household-cash', 'revolving-credit']) {
    for (const flag of ['pendingPostedAmbiguous', 'contradictoryEvidence']) {
      for (const pending of [true, false]) {
        const copy = structuredClone(packet);
        for (const row of copy.transactions.filter(t => t.amount === 60)) {
          row.accountRole = role;
          if (role === 'revolving-credit') row.account = row.atlasAccountId = 'travelvisa';
          if (row.pending === pending) row[flag] = true;
        }
        const period = periodFor(copy);
        assert.equal(period.householdBudget.find(r => r.id === 'restaurants').spent, 120, role + ' ' + flag);
        assert.equal(period.balanceAfterDeductions, 880);
      }
    }
  }
  const conflict = observation([filled, { ...debit, pending: true, raw: { contradictoryEvidence: true } }, debit]);
  assert.equal(conflict.budgetRows(conflict.packet)('restaurants').spent, 120);
  const proved = observation([filled, { ...debit, pending: true, id: 12301 },
    { ...debit, id: 12302, raw: { pending_transaction_id: '12301' } }]);
  const single = proved.periodFor(proved.packet);
  assert.equal(single.householdBudget.find(r => r.id === 'restaurants').spent, 60);
  assert.equal(single.balanceAfterDeductions, 940);
});

console.log(failures ? `\n${failures} failure(s)` : '\nall cases pass');
process.exit(failures ? 1 : 0);
