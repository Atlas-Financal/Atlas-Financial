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

function picture(w, fixedIds = [], inspect) {
  H.resetCaptures();
  const { data, packet, error } = H.dataOf(w);
  assert.equal(error, null);
  if (inspect) inspect(packet, data);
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
  assert.deepEqual(replaced.copies, [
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
  assert.deepEqual([fixed.paid, fixed.surplus, fixed.billsEnd], [0, 910, 1510]);
  // A bill not marked fixed: no invented remainder, as with a short posted payment. The plan stands for Surplus and Bills
  // paid, no paid check; the close holds the 40 that leaves the account: 2000 - 400 - 40 = 1560.
  const open = picture(world([POWER], [debit({ pending: true, id: 81031, amount: 40, notes: 'bill paid: Invented power' })]));
  assert.deepEqual([open.bills.power.status, open.bills.power.remaining, open.bills.power.actual, open.bills.power.partial, open.bills.power.paid],
    ['PAID', 0, 40, false, false]);
  assert.deepEqual([open.paid, open.surplus, open.billsEnd], [0, 910, 1560]);
  // The same short debit sorted by the recurring link (no note tie), bill NOT marked fixed: still no invented remainder.
  // This is the path the fixed check alone decides, so dropping it turns this red.
  const linked = picture(world([POWER], [debit({ pending: true, id: 81032, amount: 40, raw: { recurring_id: 777 } })]));
  assert.deepEqual([linked.bills.power.status, linked.bills.power.remaining, linked.bills.power.partial, linked.billsEnd], ['PAID', 0, false, 1560]);
  // Marked fixed and confirmed, but sorted by the "bill paid:" note: the note ties the payment as paid in full at what was
  // paid (as for a posted payment), so no remainder either.
  const tiedFixed = picture(world([POWER], [debit({ pending: true, id: 81034, amount: 40, notes: 'bill paid: Invented power' })]), ['power']);
  assert.deepEqual([tiedFixed.bills.power.status, tiedFixed.bills.power.remaining, tiedFixed.bills.power.partial], ['PAID', 0, false]);
  // Marked fixed but not confirmed (an estimated price): the remainder needs both, so none is invented.
  const unconfirmed = picture(world([{ ...POWER, confidence: 'estimated' }], [debit({ pending: true, id: 81033, amount: 40, raw: { recurring_id: 777 } })]), ['power']);
  assert.deepEqual([unconfirmed.bills.power.status, unconfirmed.bills.power.remaining, unconfirmed.bills.power.partial], ['PAID', 0, false]);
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

function overPlanPendingKeepsPlan() {
  // (g) A sorted pending debit of 120 against the 90 plan: paid, counted at the plan until a payment verifies another
  // amount (the owner's 2026-11-20 rule for a posted payment that differs), and the Bills close holds all 120 that leaves
  // the account: 2000 - 400 - 120 = 1480.
  const p = picture(world([POWER], [debit({ pending: true, id: 81050, amount: 120, notes: 'bill paid: Invented power' })]));
  assert.deepEqual([p.bills.power.status, p.bills.power.evidence, p.bills.power.paid, p.bills.power.trust], ['PAID', 'sorted-pending', true, 'estimated']);
  assert.deepEqual([p.paid, p.surplus, p.billsEnd], [90, 910, 1480]);
}

// #2481. The Bills-only close starts at 2000. The joint walk starts at 2500.
// Both must protect the same pending debit, while the assigned plan stays 90.
function overPlanPendingProtectsCash() {
  const read = (day, txs, billsCash = 2000, otherCash = 500) => {
    H.resetCaptures();
    const w = world([{ ...POWER, day }], txs);
    w.accounts.find(row => row.id === 'chequing-a').value = billsCash;
    w.accounts.find(row => row.id === 'chequing-b').value = otherCash;
    const { data, error } = H.dataOf(w);
    assert.equal(error, null);
    const asOf = F.budgetAsOf(data), opts = F.budgetRecommendInputs(data);
    const plan = data.plan, before = JSON.stringify([plan, opts.currentPeriodActuals]);
    const view = F.recommend(plan, asOf, opts).payPeriodViews.find(row => row.role === 'active');
    const walk = (packet = opts.currentPeriodActuals) => F.simulate(plan, asOf, {
      ...opts, currentPeriodActuals: packet, horizonDays: 9, viewDays: 3, weeklyVariable: 0 });
    const sim = walk();
    assert.equal(JSON.stringify([plan, opts.currentPeriodActuals]), before);
    return { view, sim, today: view.fromTodayFunding, walk, packet: opts.currentPeriodActuals };
  };
  for (const day of [12, 14]) {
    const pending = debit({ pending: true, id: 81051, amount: 120, date: '2026-10-' + day,
      notes: 'bill paid: Invented power' });
    const { view, sim, today } = read(day, [pending]);
    // Carried and due-today occurrences both reserve 120 once. No household
    // allowance is passed to simulate. From today also holds the 400 budget.
    assert.deepEqual([today.currentCash, today.operatingBills, today.requiredOperatingCash, today.availableNow],
      [2500, 120, 520, 1980]);
    assert.equal(today.trust, 'estimated');
    assert.deepEqual([sim.daily[0].balance, sim.min.balance, sim.ending, sim.weeks[0].bills, sim.totals.bills, sim.totals.variable],
      [2380, 2380, 2380, 120, 120, 0]);
    assert.deepEqual([view.stackSummary.bills.paid, view.stackSummary.surplus.amount, view.billsAccountPeriodBalance.amount],
      [90, 910, 1480]);
  }
  const pending = debit({ pending: true, id: 81052, amount: 120, raw: { recurring_id: 777 } });
  const low = read(12, [pending], 100, 0);
  assert.deepEqual([low.sim.shortfall, low.today.operatingShortfall, low.today.availableNow], [20, 420, 0]);
  // Only the already-bound pending debit can raise the hold. Each
  // unqualified variant leaves the ordinary 90 scheduled bill in the walk.
  for (const change of [{ amount: 120.001 }, { date: null }, { currency: 'usd' },
    { pendingBillCopy: true }, { pendingPostedAmbiguous: true }]) {
    const packet = structuredClone(low.packet);
    Object.assign(packet.transactions.find(tx => tx.pending), change);
    assert.equal(low.walk(packet).totals.bills, 90);
  }
  const paid = read(12, [pending, debit({ id: 81053, amount: 120, raw: {
    recurring_id: 777, pending_transaction_id: '81052' } })], 1880);
  // The posted balance is 120 lower. Neither the pending copy nor the
  // schedule debits it again, so both closing estimates stay put.
  assert.deepEqual([paid.sim.totals.bills, paid.sim.ending, paid.view.billsAccountPeriodBalance.amount], [0, 2380, 1480]);
}

// A possible bill debit isn't ordinary spending. The 90 plan alone cannot
// prove 10 is safe to use out of 100 when a pending 120 may still leave.
function unprotectedPendingExcess() {
  const read = (day, account, amount, raw = {}) => {
    H.resetCaptures();
    const w = world([{ ...POWER, day }], [debit({ pending: true, id: 81070, amount,
      date: '2026-10-14', account, notes: 'bill paid: Invented power', raw: { recurring_id: 777, ...raw } })]);
    w.budget = [];
    w.accounts.find(row => row.id === 'chequing-a').value = 100;
    w.accounts.find(row => row.id === 'chequing-b').value = 0;
    const { data, packet, error } = H.dataOf(w);
    assert.ifError(error);
    const views = F.recommend(data.plan, F.budgetAsOf(data), F.budgetRecommendInputs(data)).payPeriodViews;
    const view = views.find(row => row.role === 'active');
    return { view, packet, today: view.fromTodayFunding, assessment: view.stackSummary.cashAssessment,
      next: views.find(row => row.role === 'future').stackSummary.cashAssessment };
  };
  const early = read(16, 'chequing-a', 120);
  const other = read(14, 'chequing-b', 120);
  assert.ok(early.packet.transactions.some(tx => tx.nearDueBillCandidate?.pendingDebit));
  assert.ok(other.packet.representedActuals.some(row => row.unsortedPending));
  for (const { view, today, assessment, next } of [early, other]) {
    assert.deepEqual([today.status, today.availableNow, today.contribution], ['unavailable', null, null]);
    assert.deepEqual([assessment.status, next.status], ['unknown', 'unknown']);
    assert.ok(!Object.hasOwn(assessment, 'closing'));
    const bill = view.bills.find(row => row.id === 'power');
    assert.deepEqual([bill.planned, bill.remaining, view.stackSummary.surplus.amount], [90, 90, 1310]);
  }
  // The separate Bills-only estimate does not lose evidence because of
  // a possible debit from a different account.
  assert.equal(other.view.billsAccountPeriodBalance.amount, 10);
  for (const ok of [read(16, 'chequing-a', 90), read(14, 'chequing-b', 70),
    read(14, 'chequing-a', 120, { atlasPendingAbsentAt: FETCHED })]) {
    assert.deepEqual([ok.today.availableNow, ok.assessment.status], [10, 'covered']);
  }
  const protectedDebit = read(14, 'chequing-a', 120);
  assert.deepEqual([protectedDebit.today.availableNow, protectedDebit.assessment.status, protectedDebit.assessment.required],
    [0, 'shortfall', 20]);
}

function otherAccountDoesNotSettle() {
  // (h) The same note, but the pending debit left the Weekly account, not Bills: only the debit's own account shows who
  // paid (#1916), so it settles nothing and stays linked, unpaid and marked pending.
  const p = picture(world([POWER], [debit({ pending: true, id: 81060, account: 'chequing-b', notes: 'bill paid: Invented power' })]));
  assert.deepEqual([p.bills.power.status, p.bills.power.paid, p.bills.power.sorted, p.bills.power.pending], ['pending', false, false, true]);
  assert.deepEqual(p.actuals.map(row => [row.sorted, row.unsorted]), [[false, true]]);
  assert.deepEqual([p.paid, p.surplus], [0, 910]);
}

function conflictingRead({ day, link, found = 902, reverse = false, partial = false, native = false, pending = false, status = 'reviewed', unavailable = [] }) {
  const scheduled = (id, due, series) => ({
    id, label: 'Invented ' + id, payee: 'Invented ' + id + ' company',
    amount: 58, frequency: 'monthly', day: due, confidence: 'confirmed',
    rule: { lunchMoneyRecurringIds: [String(series)], ...(native ? { settlementFrom: 'lunchmoney-matched-occurrences' } : {}),
      postingDateRule: pending ? 'covers-early-or-due-on-or-before-posting' : 'due-or-up-to-two-days-after',
      requiredCurrency: 'cad', requiredPostingEvidence: 'posted' },
  });
  const bills = [scheduled('moved', 14, 901), scheduled('peer', 12, 902)];
  const date = '2026-10-' + day;
  const row = debit({ id: 81080, date, amount: 58, payee: 'Invented transfer',
    notes: reverse ? 'bill verified' : null, raw: { recurring_id: link } });
  const rows = [row];
  if (pending) {
    rows.unshift(debit({ id: row.id, date, pending: true, amount: 58, raw: { recurring_id: 901 } }));
  }
  const w = world(reverse ? bills.reverse() : bills, rows);
  w.accounts.find(a => a.id === 'chequing-a').value -= 58;
  w.recurringItems = { status: 'read', read: {
    unexpectedPaginationEvidence: partial,
    requestedWindow: { startDate: w.windowStart, endDate: w.asOf },
    items: bills.map(b => {
      const providerId = b.rule.lunchMoneyRecurringIds[0];
      const due = '2026-10-' + b.day;
      const listed = Number(providerId) === found;
      return { providerId, status: listed ? status : 'reviewed', unavailableFields: listed ? unavailable : [],
        criteria: { startDate: due, endDate: null, granularity: 'month', quantity: 1, anchorDate: due,
          currency: 'CAD', plaidAccountId: String(row.plaid_account_id), manualAccountId: null },
        matches: { expectedOccurrenceDates: [due], missingTransactionDates: listed ? [] : [due],
          foundTransactions: listed ? [{ date, transactionId: row.id }] : [] } };
    }),
  } };
  let debitRow, reading;
  const snapshot = picture(w, [], (packet, data) => {
    reading = data;
    const debits = packet.transactions.filter(t => !t.pending && t.atlasAccountId === 'chequing-a' && t.amount === 58);
    assert.equal(debits.length, 1, 'one posted debit in cash');
    debitRow = debits[0];
  });
  return { ...snapshot, debit: debitRow, reading };
}

async function conflictingRecurringEvidence() {
  for (const reverse of [false, true]) {
    for (const day of [13, 14]) {
      const conflict = conflictingRead({ day, link: 901, reverse });
      assert.deepEqual(conflict.actuals, [], 'a row and an occurrence naming different bills settle neither');
      for (const bill of Object.values(conflict.bills)) {
        assert.equal(bill.paid, false);
        assert.equal(bill.verified, false);
        assert.equal(bill.remaining, 58);
      }
      assert.equal(conflict.debit.representedBill, false);
      assert.equal(conflict.billsEnd, 1426, '2000 less 58 already out, 400 budget and both 58 obligations');
      assert.equal(conflict.surplus, 826, '1400 less 400 budget, 116 scheduled and the disputed 58 once');
      assert.deepEqual(conflict.debit.linkedBillMisfit, {
        id: 'moved', label: 'Invented moved', otherId: 'peer', otherLabel: 'Invented peer', check: 'links disagree',
      });
      if (day === 14) {
        if (reverse) assert.equal(conflict.debit.billVerifiedNote, true);
        const page = await require('../lib/budget-page-harness').loadStackPage({ data: conflict.reading });
        assert.equal(page.status(), 'rendered');
        for (const [key, other] of [['peer@2026-10-12', 'moved'], ['moved@2026-10-14', 'peer']]) {
          const html = page.sandbox.StackSheet.html(page.context(), 'bill:' + key);
          assert.ok(html.includes('Payment also linked to Invented ' + other));
        }
      }
      const match = conflictingRead({ day, link: 902, reverse });
      assert.equal(match.bills.peer.evidence, 'posted-verified');
      assert.equal(match.bills.moved.paid, false);
      assert.equal(match.billsEnd, 1484);
      assert.deepEqual(conflictingRead({ day, link: null, reverse }).actuals, [], 'no new settlement from a missing row link');
    }
    const inherited = conflictingRead({ day: 14, link: 901, reverse, pending: true });
    assert.deepEqual(inherited.actuals, [], 'a pending predecessor cannot overrule conflicting posted links');
    const native = conflictingRead({ day: 14, link: 901, reverse, native: true });
    assert.deepEqual(native.actuals, [], 'the native rule cannot choose between two different bill links');
    for (const status of ['suggested', null]) {
      const uncertain = conflictingRead({ day: 14, link: 901, reverse, status, unavailable: status ? [] : ['status'] });
      assert.equal(uncertain.bills.moved.evidence, 'posted-verified', 'unreviewed series cannot contradict a genuine link');
    }
    const truncated = conflictingRead({ day: 14, link: 901, reverse, partial: true });
    assert.equal(truncated.bills.moved.evidence, 'posted-verified', 'incomplete item listings have no new authority');
  }
}

async function proveBillsPendingPaid() {
  await conflictingRecurringEvidence();
  sortedPendingCountsAsPaid();
  unsortedPendingDoesNotClear();
  mismatchPendingDoesNotClear();
  postedReplacesPendingOnce();
  partialPendingLeavesRemainder();
  overPlanPendingKeepsPlan();
  overPlanPendingProtectsCash();
  unprotectedPendingExcess();
  otherAccountDoesNotSettle();
  ambiguousPendingClearsNeither();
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
  proveBillsPendingPaid().then(() => console.log('PASS bills-pending-paid'));
}
