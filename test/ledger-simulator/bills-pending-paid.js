'use strict';
// A sorted pending bill payment counts as paid once. Expected dollars are
// written by hand from the invented inputs below.
//
// World: as of 2026-10-14. Pay period Oct 9-22. Pay 1400 on the Bills account.
// Household budget hold 400. Invented power bill 90 due Oct 12, claimed by
// the Utilities category the ledger already confirmed. Invented net bill 40,
// claimed by Internet. No savings pool.
// Unpaid power: Bills paid 0, Surplus 910, Bills close 1510.
// Power paid in full once: Bills paid 90, Surplus still 910, Bills close 1600.
const assert = require('node:assert/strict');
const F = require('../../public/forecast');
const H = require('../acceptance/harness');

const FETCHED = '2026-10-14T18:00:00.000Z';
const POWER = {
  id: 'power', label: 'Invented power', payee: 'Invented power company',
  amount: 90, frequency: 'monthly', day: 12, confidence: 'confirmed',
  rule: {
    lunchMoneyRecurringIds: ['777'],
    lunchMoneyItemNames: ['Invented power'],
    lunchMoneyCategoryIds: [{ id: 104, name: 'Utilities' }],
  },
};
const NET = {
  id: 'net', label: 'Invented net', payee: 'Invented net company',
  amount: 40, frequency: 'monthly', day: 12, confidence: 'confirmed',
  rule: {
    lunchMoneyItemNames: ['Invented net'],
    lunchMoneyCategoryIds: [{ id: 105, name: 'Internet' }],
  },
};

function debit(fields) {
  return H.lm({ date: '2026-10-12', amount: 90, category: 'Utilities', account: 'chequing-a',
    payee: 'Invented power company', ...fields });
}

function world(bills, txs) {
  const w = H.baseWorld('2026-10-14');
  w.bills = bills;
  w.transactions = [
    H.lm({ date: '2026-10-09', amount: -1400, category: 'Payroll', account: 'chequing-a', payee: 'Invented employer' }),
    ...txs,
  ];
  return w;
}

function picture(w, fixedIds = []) {
  H.resetCaptures();
  const { data, packet, error } = H.dataOf(w);
  assert.equal(error, null);
  // Rule 17 (#1832): history derives no fixed flag, so a fixed bill carries it on the served plan directly, as the
  // bill-paid proofs do.
  for (const id of fixedIds) data.plan.bills.find(row => row.id === id).amountFixed = true;
  const asOf = F.budgetAsOf(data);
  const advice = F.recommend(data.plan, asOf, F.budgetRecommendInputs(data));
  const view = advice.payPeriodViews.find(row => row.role === 'active');
  const bill = id => {
    const row = (view.bills || []).find(item => item.id === id);
    assert.ok(row, id);
    return {
      status: row.status,
      remaining: row.remaining,
      actual: row.actual,
      evidence: row.stackBillPaymentEvidence,
      paid: row.stackBillPaid === true,
      pending: row.paymentPending === true,
      tie: row.billPaymentPendingTie === true,
      sorted: row.sortedPendingPayment === true,
      partial: row.partlyPaidRemainder === true,
      trust: row.stackBillAmountTrust,
      verified: row.billPaymentVerified === true,
    };
  };
  const ids = new Set((w.bills || []).map(item => item.id));
  return {
    bills: Object.fromEntries([...ids].sort().map(id => [id, bill(id)])),
    actuals: (packet.representedActuals || []).filter(row => ids.has(row.id)).map(row => ({
      id: row.id,
      pending: row.pending === true,
      sorted: row.sortedPending === true,
      unsorted: row.unsortedPending === true,
      mismatch: row.pendingMismatch === true,
      actual: row.actual,
    })),
    copies: (packet.transactions || []).filter(row => row.amount > 0 && row.atlasAccountId === 'chequing-a').map(row => ({
      pending: row.pending === true,
      copy: row.pendingBillCopy === true,
      bill: row.representedBill === true,
      amount: row.amount,
    })),
    paid: view.stackSummary.bills.paid,
    paidTrust: view.stackSummary.bills.paidTrust,
    surplus: view.stackSummary.surplus.amount,
    billsEnd: view.billsAccountPeriodBalance && view.billsAccountPeriodBalance.amount,
  };
}

function sortedPendingCountsAsPaid() {
  // Bills close: the pending debit is not yet in posted cash, so the close holds it until it posts, once. By hand, with
  // cash 2000, the 400 household hold and the 90 pending: 2000 - 400 - 90 = 1510. The posted twin below shows 1600 only
  // because this fixture's cash is a fixed input that a posted debit does not reduce; in real data that cash is 1910, and
  // 1910 - 400 = 1510, the same close, so nothing moves at posting.
  // (a) The ledger already sorted this pending debit to the power bill (its "bill paid:" note; a category alone does not).
  // Paid mark, Bills paid and the Bills close all take it once. Surplus stays the one-bill figure.
  assert.deepEqual(picture(world([POWER], [debit({ pending: true, id: 81010, notes: 'bill paid: Invented power' })])), {
    bills: {
      power: { status: 'PAID', remaining: 0, actual: 90, evidence: 'sorted-pending', paid: true,
        pending: false, tie: false, sorted: true, partial: false, trust: 'estimated', verified: false },
    },
    actuals: [{ id: 'power', pending: true, sorted: true, unsorted: false, mismatch: false, actual: 90 }],
    copies: [{ pending: true, copy: false, bill: true, amount: 90 }],
    paid: 90, paidTrust: 'estimated', surplus: 910, billsEnd: 1510,
  });

}

function unsortedPendingDoesNotClear() {
  // (b) Payee only. The category on the row is not the one this bill claims, so the ledger has not sorted it: unchanged,
  // it stays linked, unpaid and marked Payment pending.
  assert.deepEqual(picture(world([POWER], [debit({ pending: true, id: 81012, category: 'Groceries' })])), {
    bills: {
      power: { status: 'pending', remaining: 90, actual: null, evidence: 'pending', paid: false,
        pending: true, tie: false, sorted: false, partial: false, trust: 'calculated', verified: false },
    },
    actuals: [{ id: 'power', pending: true, sorted: false, unsorted: true, mismatch: false, actual: 90 }],
    copies: [{ pending: true, copy: false, bill: true, amount: 90 }],
    paid: 0, paidTrust: 'calculated', surplus: 910, billsEnd: null,
  });

}

function mismatchPendingDoesNotClear() {
  // (c) The same sorted note, and the ledger has flagged the pending row as gone (the pre-authorisation fell off).
  assert.deepEqual(picture(world([POWER], [debit({ pending: true, id: 81014, notes: 'bill paid: Invented power',
    raw: { atlasPendingAbsentAt: FETCHED } })])), {
    bills: {
      power: { status: 'pending', remaining: 90, actual: null, evidence: 'pending', paid: false,
        pending: true, tie: false, sorted: false, partial: false, trust: 'calculated', verified: false },
    },
    actuals: [{ id: 'power', pending: true, sorted: false, unsorted: false, mismatch: true, actual: 90 }],
    copies: [{ pending: true, copy: false, bill: true, amount: 90 }],
    paid: 0, paidTrust: 'calculated', surplus: 910, billsEnd: null,
  });

}

function postedReplacesPendingOnce() {
  // (d) The posted row replaces the pending row. Bills paid, Surplus and the Bills close match the posted payment alone.
  const posted = picture(world([POWER], [debit({ id: 81020, notes: 'bill paid: Invented power' })]));
  const replaced = picture(world([POWER], [
    debit({ pending: true, id: 81021, notes: 'bill paid: Invented power' }),
    debit({ id: 81022, notes: 'bill paid: Invented power', raw: { pending_transaction_id: '81021' } }),
  ]));
  assert.deepEqual(posted, {
    bills: {
      power: { status: 'PAID', remaining: 0, actual: 90, evidence: 'posted-verified', paid: true,
        pending: false, tie: false, sorted: false, partial: false, trust: 'calculated', verified: true },
    },
    actuals: [{ id: 'power', pending: false, sorted: false, unsorted: false, mismatch: false, actual: 90 }],
    copies: [{ pending: false, copy: false, bill: true, amount: 90 }],
    paid: 90, paidTrust: 'calculated', surplus: 910, billsEnd: 1600,
  });
  assert.deepEqual(replaced.bills, posted.bills);
  assert.deepEqual(replaced.actuals, posted.actuals);
  assert.deepEqual([replaced.paid, replaced.paidTrust, replaced.surplus, replaced.billsEnd],
    [posted.paid, posted.paidTrust, posted.surplus, posted.billsEnd]);
  // 2026-12-25 (#2570). The posted row explicitly replaces 81021. One $90 bill leaves
  // $1,400 - $400 - $90 = $910. The $2,000 balance already includes it, leaving $1,600 after Budget.
  assert.deepEqual(replaced.copies, posted.copies);

  // Without a settlement link Atlas still recognises this one bill. Keep the marked copy as evidence.
  const recognized = picture(world([POWER], [
    debit({ pending: true, id: 81023, notes: 'bill paid: Invented power' }),
    debit({ id: 81024, notes: 'bill paid: Invented power' }),
  ]));
  assert.deepEqual([recognized.paid, recognized.surplus, recognized.billsEnd], [90, 910, 1600]);
  assert.deepEqual(recognized.copies, [
    { pending: true, copy: true, bill: false, amount: 90 },
    { pending: false, copy: false, bill: true, amount: 90 },
  ]);

}

function partialPendingLeavesRemainder() {
  // (e) A short sorted pending debit of 40 against the 90 plan. Lead ruling (B5, 2026-12-05, #1832 notice): only a bill
  // marked fixed keeps the 50 as still due. By hand for the fixed bill: 2000 - 400 - 40 pending - 50 remaining = 1510.
  const fixed = picture(world([POWER], [debit({ pending: true, id: 81030, amount: 40, raw: { recurring_id: 777 } })]), ['power']);
  assert.deepEqual([fixed.bills.power.status, fixed.bills.power.remaining, fixed.bills.power.actual, fixed.bills.power.partial, fixed.bills.power.paid],
    ['still due', 50, 40, true, false]);
  // The 40 has left the account (OD-089): Bills paid counts it, as it counts a posted first piece, and the 50 is still held.
  assert.deepEqual([fixed.paid, fixed.surplus, fixed.billsEnd], [40, 910, 1510]);
  // The same short debit sorted by the recurring link (no note tie), bill NOT marked fixed: still no invented remainder.
  // This is the path the fixed check alone decides, so dropping it turns this red.
  const linked = picture(world([POWER], [debit({ pending: true, id: 81032, amount: 40, raw: { recurring_id: 777 } })]));
  assert.deepEqual([linked.bills.power.status, linked.bills.power.remaining, linked.bills.power.partial, linked.billsEnd], ['PAID', 0, false, 1560]);
  // Marked fixed and confirmed, tied by the "bill paid:" note: a fixed bill keeps its remainder however it is tied.
  const tiedFixed = picture(world([POWER], [debit({ pending: true, id: 81034, amount: 40, notes: 'bill paid: Invented power' })]), ['power']);
  assert.deepEqual([tiedFixed.bills.power.status, tiedFixed.bills.power.remaining, tiedFixed.bills.power.partial], ['still due', 50, true]);
  // Marked fixed but not confirmed (an estimated price): the remainder needs both, so none is invented.
  const unconfirmed = picture(world([{ ...POWER, confidence: 'estimated' }], [debit({ pending: true, id: 81033, amount: 40, raw: { recurring_id: 777 } })]), ['power']);
  assert.deepEqual([unconfirmed.bills.power.status, unconfirmed.bills.power.remaining, unconfirmed.bills.power.partial], ['PAID', 0, false]);
  // A bill not marked fixed: the tied 40 is paid in full at 40 (OD-050, OD-089), with the paid mark. Surplus by hand:
  // 1400 - 400 - 40 = 960. The close holds the 40 that leaves the account: 2000 - 400 - 40 = 1560. Last in this function.
  const open = picture(world([POWER], [debit({ pending: true, id: 81031, amount: 40, notes: 'bill paid: Invented power' })]));
  assert.deepEqual([open.bills.power.status, open.bills.power.remaining, open.bills.power.actual, open.bills.power.partial, open.bills.power.paid],
    ['PAID', 0, 40, false, true]);
  assert.deepEqual([open.paid, open.surplus, open.billsEnd], [40, 960, 1560]);
}

function ambiguousPendingClearsNeither() {
  // (f) One debit names both bills. It clears neither, and it is not spent a second time beside them.
  // Two unpaid bills: 1400 - 400 - 90 - 40 = 870.
  assert.deepEqual(picture(world([POWER, NET], [debit({ pending: true, id: 81040,
    notes: 'bill paid: Invented power\nbill paid: Invented net' })])), {
    bills: {
      net: { status: 'still due', remaining: 40, actual: null, evidence: 'none', paid: false,
        pending: false, tie: false, sorted: false, partial: false, trust: 'calculated', verified: false },
      power: { status: 'still due', remaining: 90, actual: null, evidence: 'none', paid: false,
        pending: false, tie: false, sorted: false, partial: false, trust: 'calculated', verified: false },
    },
    actuals: [],
    copies: [{ pending: true, copy: false, bill: true, amount: 90 }],
    paid: 0, paidTrust: 'calculated', surplus: 870, billsEnd: null,
  });
}

function overPlanPendingCountsAmount() {
  // (g) A sorted pending debit of 120 against the 90 plan: paid, at the 120 that leaves the account (OD-089). Bills paid 120,
  // Surplus 1400 - 400 - 120 = 880, Bills close 2000 - 400 - 120 = 1480.
  const p = picture(world([POWER], [debit({ pending: true, id: 81050, amount: 120, notes: 'bill paid: Invented power' })]));
  assert.deepEqual([p.bills.power.status, p.bills.power.evidence, p.bills.power.paid, p.bills.power.trust], ['PAID', 'sorted-pending', true, 'estimated']);
  assert.deepEqual([p.paid, p.surplus, p.billsEnd], [120, 880, 1480]);
}

function weeklyAccountPendingCounts() {
  // (h) The same note, and the pending debit left the Weekly account: a bill paid from Weekly with a note or link is paid
  // (OD-089). Paid at 90, once, with no pending mark: Bills paid 90, Surplus 1400 - 400 - 90 = 910.
  const p = picture(world([POWER], [debit({ pending: true, id: 81060, account: 'chequing-b', notes: 'bill paid: Invented power' })]));
  assert.deepEqual([p.bills.power.status, p.bills.power.remaining, p.bills.power.paid, p.bills.power.pending], ['PAID', 0, true, false]);
  assert.deepEqual([p.paid, p.surplus], [90, 910]);
}

function proveBillsPendingPaid() {
  unsortedPendingDoesNotClear();
  mismatchPendingDoesNotClear();
  postedReplacesPendingOnce();
  ambiguousPendingClearsNeither();
  // The tied pending cases run last, so the checks above always run.
  sortedPendingCountsAsPaid();
  partialPendingLeavesRemainder();
  overPlanPendingCountsAmount();
  weeklyAccountPendingCounts();
}

module.exports = {
  proveBillsPendingPaid,
  sortedPendingCountsAsPaid,
  unsortedPendingDoesNotClear,
  mismatchPendingDoesNotClear,
  postedReplacesPendingOnce,
  partialPendingLeavesRemainder,
  ambiguousPendingClearsNeither,
};

if (require.main === module) {
  proveBillsPendingPaid();
  console.log('PASS bills-pending-paid');
}
