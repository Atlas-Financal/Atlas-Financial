'use strict';
// #2301 second case. Owner rule (Dale, 2026-12-10; #821 7585069369; Dot's FINISH #2307 7585124210): a card's minimum is due on its due date;
// payments to that card made BEFORE the due date count toward it; covered reads paid, otherwise unpaid; automatic or by hand is not modelled; a due
// date on a different day this month is handled the same way. One continuing minimum row per card (no parallel fixed-payment row) carries the
// confirmed statement record whose due date is the issuer's (here the 26th, moved forward from the row's 25th). Invented data only, through the real
// observer, the live plan and the served page.
const assert = require('node:assert/strict');
const Live = require('../../scripts/live-plan');
const { loadStackPage } = require('../lib/budget-page-harness');
const identity = { rules: [], billPaymentPayees: [] };
const identityModule = require.resolve('../../docs/connectivity/transaction-identity.json');
const worldModule = require.resolve('../fixtures/card-coverage-aggregate-world');
const backfillModule = require.resolve('../fixtures/card-backfill-data');
function loadWorld() {
  const modules = [identityModule, backfillModule, worldModule];
  const prior = modules.map(id => require.cache[id]);
  require.cache[identityModule] = { id: identityModule, loaded: true, exports: identity };
  try { return require(worldModule).world; }
  finally { modules.forEach((id, i) => { if (prior[i]) require.cache[id] = prior[i]; else delete require.cache[id]; }); }
}
const ASOF = '2026-10-03', DUE = '2026-10-26', SCHEDULED = '2026-10-25', minimum = 25;
const pay = (amount, date, note = 'card payment: Travel Visa') => [
  ['bills', amount, date, 'cash', { payee: 'AB123 TFR-TO C/C', original_name: 'AB123 TFR-TO C/C', category_name: 'Transfer', notes: note }],
  ['card', -amount, date, 'credit', { payee: 'PAYMENT - THANK YOU', original_name: 'PAYMENT - THANK YOU', category_name: 'Transfer' }]];
async function read(rows, { closeDay = 1, statement = true, asOf = ASOF, payDownOnly = null, shape = null, peerMinimum = null,
  weeklyPeer = false, recordedDay = null } = {}) {
  const world = loadWorld();
  const x = world(rows, { asOf, twoCards: peerMinimum != null, minimumDate: shape ? shape.minimumDate : '2026-09-25', identity, edit(example) {
    // The one continuing minimum row: monthly on the 25th, open-ended, with the issuer's statement for the next due date (the 26th).
    const row = example.data.plan.obligations[0];
    delete row.date; delete row.lastDue; row.frequency = 'monthly'; row.day = shape ? shape.day : 25; row.firstDue = shape ? shape.firstDue : '2026-09-25';
    if (statement) row.statementOccurrences = [{ scheduledDate: shape ? shape.scheduled : SCHEDULED, dueDate: shape ? shape.due : DUE, minimum, currency: 'cad', confidence: 'confirmed', dateConfidence: 'confirmed' }];
    if (shape?.previous) row.statementOccurrences.unshift({ ...row.statementOccurrences[0], ...shape.previous });
    if (payDownOnly) example.data.plan.cardPurchaseCoverage.payDownOnly = payDownOnly;
    if (shape && shape.anchor) example.data.plan.income[0].anchor = shape.anchor;
    if (shape?.opening) example.data.plan.cardPurchaseCoverage.opening.asOf = shape.opening;
    example.data.debts[0].statementCloseDay = closeDay;
    if (peerMinimum != null) {
      Object.assign(example.data.debts[1], { id: 'cashback', label: 'TD Cash Back Visa', statementCloseDay: closeDay });
      example.accountMap.mappings.find(m => m.canonical.id === 'mbna').canonical.id = 'cashback';
      example.data.plan.obligations.push({ ...row, id: 'cashback-minimum', debtId: 'cashback', amount: peerMinimum,
        ...(weeklyPeer ? { payingAccount: 'chequing-b' } : {}),
        statementOccurrences: [{ ...row.statementOccurrences[0], minimum: peerMinimum }] });
      if (weeklyPeer) {
        example.payload.accounts[1].balance += 500;
        example.data.plan.startingCash.breakdown.find(row => row.id === 'chequing-b').value = 500;
      }
      if (recordedDay) {
        const { hash } = require('node:crypto');
        const peer = example.data.plan.obligations.at(-1);
        peer.sentPayments = [{ scheduledDate: shape.scheduled, confirmed: true, intent: 'minimum',
          debitId: hash('sha256', 'lunchmoney-minimum-category:90103'), postedOn: recordedDay, amount: peerMinimum,
          currency: 'cad', fundingAccountId: peer.payingAccount, pending: false, cashIncludedAsOf: recordedDay }];
        example.data.plan.opening.representedEvents = [{ id: peer.id, date: shape.scheduled, effectiveAsOf: recordedDay }];
      }
    }
    for (const account of example.payload.accounts) account.last_fetch = account.plaid_last_successful_update = account.updated_at;
  } });
  if (x.payload.transactions.some(tx => tx.category_id === 9001)) {
    x.payload.categories = [{ id: 9001, name: 'Minimum payment - TD Cash Back Visa', is_income: false,
      is_group: false, exclude_from_totals: true, exclude_from_budget: true }];
    x.identity = { ...identity, rules: [{ eventId: 'cashback-minimum', payeePattern: 'CD456 TFR-TO C/C',
      atlasAccountId: 'chequing-a', direction: 'debit' }] };
  }
  const { data } = Live.fromObservation(x);
  const page = await loadStackPage({ data });
  assert.equal(page.status(), 'rendered');
  const views = page.context().recommendation.payPeriodViews;
  const rowsOf = v => (v.bills || []).filter(b => b.id === 'travel');
  const dueDate = shape ? shape.due : DUE;
  const due = views.find(v => rowsOf(v).some(b => b.date === dueDate));
  const earlier = views.find(v => v.role === 'active');
  const next = views.find(v => rowsOf(v).some(b => b.date === '2026-11-25'));
  const active = views.find(v => v.role === 'active');
  return { active, due, row: due && rowsOf(due).find(b => b.date === dueDate), earlier: earlier && rowsOf(earlier), next: next && rowsOf(next).find(b => b.date === '2026-11-25'), views,
    coverage: page.context().recommendation.cardPurchaseCoverage, transactions: data.liveOverlay.currentPeriodActuals.transactions,
    withdrawn: data.plan.cardMinimumCategoryEvidence?.reversedPayments || [],
    paymentEvidence: data.plan.cardMinimumCategoryEvidence?.payments || [] };
}
const creditLine = v => v.stackSummary.credit.lines.find(l => l.id === 'travelvisa');
const deductions = v => ({ creditDeduction: creditLine(v).deduction.amount, surplusCredit: v.stackSummary.surplus.terms.credit,
  billsCardMinimum: v.stackSummary.bills.cardMinimums.find(c => c.debtId === 'travelvisa').amount, billsOther: v.stackSummary.bills.other,
  assignedBills: v.predictedEndingBalanceTerms.assignedBills, surplus: v.stackSummary.surplus.amount });
const pick = r => r && [r.householdPaymentStatus ?? null, r.cashPaid ?? null, r.cashSentDates ?? null, r.cashInclusionStatus ?? null, r.additionalCashRequired ?? null];

// #2489. The issuer's remaining minimum already includes payments
// through its confirmed cutoff. Keeping that observation is not a
// transaction link. An unpaired return cannot authorize spending.
async function proveStatementReturnBoundary() {
  const dec = '2026-12-12', jan = '2027-01-12';
  const returned = ['card', 25, '2027-01-05', 'purchase',
    { payee: 'PAYMENT REVERSED', original_name: 'PAYMENT REVERSED', category_name: 'Transfer' }];
  const earlier = r => r.views.flatMap(v => v.bills || []).filter(b => b.id === 'travel' && b.date === dec);
  for (const [cutoff, remaining, firstAmount, separated] of [
    [null, 25, 25, false], [null, 25, 42, false], ['2026-12-01', 25, 25, false],
    ['2026-12-02', 9, 25, true], ['2026-12-03', 0, 25, true], ['2026-12-03', 25, 25, true],
  ]) {
    const opts = { asOf: '2027-01-06', closeDay: 23, shape: {
      day: 12, firstDue: '2026-10-12', minimumDate: dec, scheduled: jan, due: jan,
      previous: { scheduledDate: dec, dueDate: dec, minimum: remaining,
        ...(cutoff ? { paymentsReflectedThrough: cutoff } : {}) } } };
    const rows = [...pay(firstAmount, '2026-12-02'), ...pay(25, '2027-01-02')];
    const before = await read(rows, opts);
    assert.equal(creditLine(before.due).minimumCovered.value, true);
    assert.deepEqual(before.paymentEvidence.map(p => p.scheduledDate).sort(), separated ? [jan] : [dec, jan]);
    // A return before the second debit cannot invalidate that later debit.
    // Its identity remains unresolved, including beside a zero issuer balance.
    const between = await read([...rows, [...returned.slice(0, 2), '2026-12-20', ...returned.slice(3)]], opts);
    assert.equal(creditLine(between.due).minimumCovered.value, true);
    assert.equal(between.coverage.status, 'unavailable');
    assert.equal(between.active.fromTodayFunding.availableNow, null);
    assert.equal(between.active.paydaySweep, null);
    for (const order of [[...rows, returned], [returned, ...rows.slice().reverse()]]) {
      const result = await read(order, opts);
      assert.equal(result.coverage.status, 'unavailable');
      assert.equal(result.active.fromTodayFunding.availableNow, null);
      assert.equal(result.active.paydaySweep, null);
      assert.deepEqual(result.withdrawn.map(p => p.scheduledDate).sort(), separated ? [jan] : [dec, jan]);
      assert.equal(creditLine(result.due).minimumCovered.value, 'unknown');
      assert.equal(creditLine(result.due).minimumPaid.amount, null);
      assert.notEqual(result.row.householdPaymentStatus, 'paid');
      if (!separated) {
        const previous = result.views.find(v => (v.bills || []).some(b => b.id === 'travel' && b.date === dec));
        assert.equal(creditLine(previous).minimumCovered.value, 'unknown');
        assert.equal(creditLine(previous).minimumPaid.amount, null);
      } else {
        // A zero issuer remainder generates no new obligation. A positive
        // remainder must not have the reflected payment subtracted again.
        const prior = earlier(result);
        assert.deepEqual(Array.from(prior, b => b.remaining), remaining ? [remaining] : []);
        assert.deepEqual(Array.from(prior, b => b.remaining), Array.from(earlier(before), b => b.remaining));
        assert.ok(prior.every(b => !b.paymentReversed));
        if (!remaining) assert.ok(!result.coverage.minimumCoverage.some(m => m.carriedFrom === dec));
      }
    }
  }
}

async function proveEarlyPaymentCoversContinuingMinimum() {
  await proveStatementReturnBoundary();
  // (1) Covered: one payment before the due date, inside the statement cycle, covers the minimum. It reads paid in the period that actually owes it
  // (the 26th, the next pay period), the cash stays on its real payment date (already included in the opening), no second deduction is required,
  // and nothing is planned for this card in the earlier period (no fixed row on the earlier day).
  const covered = await read(pay(minimum, ASOF));
  assert.equal(covered.row.scheduledDate, SCHEDULED, 'the occurrence is the row\'s own 25th, moved to the issuer\'s due date');
  assert.equal(JSON.stringify(pick(covered.row)), JSON.stringify(['paid', minimum, [ASOF], 'included', 0]), 'covered: paid, on its real payment date, no extra cash');
  assert.equal(covered.row.issuerMinimumStatus, 'satisfied');
  assert.equal(covered.due.start > ASOF, true, 'the due date falls in a later pay period than the payment');
  assert.equal(covered.earlier.length, 0, 'no minimum row for this card in the earlier period');
  // One payment settles one occurrence: the following month stays unpaid.
  assert.equal(covered.next.householdPaymentStatus ?? null, null, 'the next month is not settled by this payment');
  // The due period is still upcoming, and the Credit line there reads the occurrence's own posted proof (not the generic future-paid total).
  assert.equal(covered.due.role, 'future', 'the due period is still upcoming');
  const line = creditLine(covered.due);
  assert.equal(JSON.stringify([line.minimumCovered.value, line.minimumCovered.trust, line.minimumPaid.amount, line.minimumPaid.trust]),
    JSON.stringify([true, 'calculated', minimum, 'calculated']), 'the upcoming Credit line reads the minimum covered by the earlier payment');
  assert.equal(line.paidToward.amount, 0, 'the generic future paid-toward figure stays unobserved (not opened)');
  assert.ok(line.paidToward.reasons.includes('future-not-observed'));
  // Deductions: the cash stays on its original date and the due period's Bills / Credit / Surplus figures are exactly the ones an
  // unpaid minimum gives (this patch changes what is read as covered, never what is deducted); a paid tick cannot hide a second reserve.
  const unpaidBase = await read([]);
  assert.equal(JSON.stringify(deductions(covered.due)), JSON.stringify(deductions(unpaidBase.due)), 'no deduction moves with the coverage read');
  assert.equal(JSON.stringify(deductions(covered.due)), JSON.stringify({ creditDeduction: minimum, surplusCredit: minimum, billsCardMinimum: minimum,
    billsOther: 0, assignedBills: minimum, surplus: 825 }), 'the deductions are the minimum once each');
  // OBS-4 (Dot, #2307 7595905165): the occurrence proof flows into `deductionOf` through `minimumPaid`, where it can only change the
  // deduction through counted-charge spill. The upcoming view never has counted charges: its cards are returned as `not-observed`
  // before `chargesCounted` / `creditBound` are set, so the deduction reads `already-counted-unavailable` with no counted charges,
  // the spill is zero, and no second relief exists. Pin the whole published deduction (amount, trust, reasons, counted figures) equal
  // between the covered and the unpaid reading, with and without a counted purchase on the card in the current period.
  const spendRows = [['card', 60, ASOF, 'purchase', { payee: 'Invented grocer', original_name: 'Invented grocer', category_name: 'Groceries' }]];
  for (const [label, extra] of [['no purchase', []], ['a counted purchase this period', spendRows]]) {
    const withProof = await read(pay(minimum, ASOF).concat(extra));
    const withoutProof = await read(extra);
    const proved = creditLine(withProof.due), bare = creditLine(withoutProof.due);
    assert.equal(proved.minimumCovered.value, true, label + ': the proof is read');
    assert.equal(bare.minimumCovered.value, 'unknown', label + ': and absent without it');
    assert.equal(JSON.stringify(proved.deduction), JSON.stringify(bare.deduction), label + ': the whole published deduction is identical (no second relief)');
    assert.equal(proved.deduction.alreadyCounted, null, label + ': no charges are counted in the upcoming view');
    assert.ok(proved.deduction.reasons.includes('already-counted-unavailable'), label + ': the spill input is unavailable there');
    assert.equal(proved.deduction.amount, minimum, label + ': the deduction is the whole minimum, once');
  }
  // (2) Unpaid: no payment, the same row reads still due.
  const unpaid = await read([]);
  assert.equal(unpaid.row.householdPaymentStatus ?? null, null, 'unpaid: no household payment status');
  assert.equal(unpaid.row.status, 'still due');
  assert.equal(creditLine(unpaid.due).minimumCovered.value, 'unknown', 'no proof: the upcoming Credit line stays unobserved');
  assert.equal(creditLine(unpaid.due).minimumPaid.amount, null);
  // (3) Not covered: a payment below the minimum does not read paid (the owner's rule: covered reads paid, otherwise unpaid).
  const partial = await read(pay(10, ASOF));
  assert.notEqual(partial.row.householdPaymentStatus, 'paid', 'a payment below the minimum does not read paid');
  assert.equal(partial.row.status, 'still due', 'and the row stays still due');
  assert.equal(creditLine(partial.due).minimumCovered.value, 'unknown', 'a part payment does not make the upcoming Credit line covered');
  // (4) Unrelated payment: a payment whose note names another card does not count toward this card.
  const unrelated = await read(pay(minimum, ASOF, 'card payment: Amazon Mastercard'));
  assert.notEqual(unrelated.row.householdPaymentStatus, 'paid', 'a payment to another card does not pay this minimum');
  assert.equal(creditLine(unrelated.due).minimumCovered.value, 'unknown', 'an unrelated payment leaves the Credit line unobserved');
  // (4b) A pending payment, and a payment with no card-side credit, are not posted proof.
  const pending = await read([['bills', minimum, ASOF, 'cash', { pending: true, payee: 'AB123 TFR-TO C/C', original_name: 'AB123 TFR-TO C/C', category_name: 'Transfer', notes: 'card payment: Travel Visa' }]]);
  assert.equal(creditLine(pending.due).minimumCovered.value, 'unknown', 'a pending payment is not posted proof');
  assert.notEqual(pending.row.householdPaymentStatus, 'paid');
  // (5) Before this statement's cycle opened (closed on the 2nd, so it opens on the 2nd): a payment on the 1st belongs to the earlier statement.
  const stale = await read(pay(minimum, '2026-10-01'), { closeDay: 2 });
  assert.notEqual(stale.row.householdPaymentStatus, 'paid', 'a payment before the cycle opened does not pay this statement');
  assert.equal(creditLine(stale.due).minimumCovered.value, 'unknown', 'a payment from an earlier cycle does not cover this Credit line');
  // (5b) Two payments inside the cycle that together equal the minimum (neither alone covers it). Noted only to the card, the observer
  // keeps neither (several debits for one occurrence are ambiguous; no guessed allocation), so the minimum reads unpaid and the upcoming
  // Credit line stays unobserved. With each debit's own statement-minimum note (the existing explicit marker for that statement) both are
  // allocated: paid across both real dates, no extra cash, covered in the upcoming Credit line.
  const twoDays = { asOf: '2026-10-06' };
  const note = '\nminimum: TD Travel Visa, 2026-10-01 statement';
  const noted = (amount, date, extra = '') => pay(amount, date).map((r, i) => i === 0 ? [r[0], r[1], r[2], r[3], { ...r[4], notes: r[4].notes + extra }] : r);
  const splitPlain = await read(noted(10, '2026-10-03').concat(noted(15, '2026-10-05')), twoDays);
  assert.equal(splitPlain.row.householdPaymentStatus ?? null, null, 'two plainly noted payments for one occurrence are not allocated');
  assert.equal(creditLine(splitPlain.due).minimumCovered.value, 'unknown');
  const splitStated = await read(noted(10, '2026-10-03', note).concat(noted(15, '2026-10-05', note)), twoDays);
  assert.equal(JSON.stringify(pick(splitStated.row)), JSON.stringify(['paid', minimum, ['2026-10-03', '2026-10-05'], 'included', 0]),
    'two statement-noted payments summing to the minimum: paid, on both real dates, no extra cash');
  assert.equal(creditLine(splitStated.due).minimumCovered.value, true, 'and the upcoming Credit line reads it covered');
  const splitOneNoted = await read(noted(10, '2026-10-03', note).concat(noted(15, '2026-10-05')), twoDays);
  assert.equal(splitOneNoted.row.householdPaymentStatus ?? null, null, 'one marked and one unmarked debit stay ambiguous');
  // (5c) A card held To confirm keeps out. A pay-down-only card with one unexpected row is held (the existing hold); the same card
  // without the row is not, and still reads covered, so the hold alone changes the reading. The row stays paid on the Bills side: only
  // the upcoming Credit line stays unobserved (`unconfirmedCards` in `stackCreditLines`).
  const flagged = await read(pay(minimum, ASOF), { payDownOnly: ['travelvisa'] });
  assert.equal(creditLine(flagged.due).minimumCovered.value, true, 'a pay-down-only card with no unexpected row is not held');
  const held = await read(pay(minimum, ASOF).concat([['card', 12, ASOF, 'purchase']]), { payDownOnly: ['travelvisa'] });
  assert.equal(creditLine(held.due).minimumCovered.value, 'unknown', 'a held card does not read covered in the upcoming period');
  assert.equal(creditLine(held.due).minimumPaid.amount, null);
  // (5d) A posted reversal of the payment withdraws the proof where it is derived (the observer, `reversed` in
  // scripts/card-minimum-category.js): the occurrence is no longer paid, so no occurrence proof exists. The upcoming publication
  // itself carries no payer walk (`unconfirmedPayments` is empty for it), so this, not a Credit-line flag, is what keeps it out.
  const reversed = await read(pay(minimum, ASOF).concat([['card', minimum, ASOF, 'purchase', { payee: 'PAYMENT REVERSED', original_name: 'PAYMENT REVERSED', category_name: 'Transfer' }]]));
  assert.equal(reversed.row.householdPaymentStatus ?? null, null, 'a reversed payment is not allocated to the minimum');
  assert.equal(creditLine(reversed.due).minimumCovered.value, 'unknown', 'a reversed payment does not cover the upcoming Credit line');
  // (5e) The exact live shape (#2301, lead's replay on ba466eb1), pay periods aligned to the live ones: previous 20th to 3rd, current 4th to
  // 17th, due 18th to 31st (upcoming), as-of the 10th. The statement is scheduled the 17th and the issuer due date is the 18th, so the
  // minimum belongs to the period that holds the 18th (the due-date rule); the confirmed statement replaces the 17th, so the current
  // period carries no row. Two confirmed, posted payments, both in the PREVIOUS period, noted for the statement, together cover the minimum.
  const LIVE = { asOf: '2026-12-10', day: 17, firstDue: '2026-09-17', scheduled: '2026-12-17', due: '2026-12-18', minimumDate: '2026-11-20', anchor: '2026-08-14' };
  const marker = (name = 'TD Travel Visa', close = '2026-11-23') => '\nminimum: ' + name + ', ' + close + ' statement';
  const liveRead = (rows, extra = {}) => read(rows, { asOf: LIVE.asOf, closeDay: 23, shape: LIVE, ...extra });
  const split = (note) => pay(10, '2026-11-26').concat(pay(15, '2026-12-01')).map(r => r[0] === 'bills' && note ? [r[0], r[1], r[2], r[3], { ...r[4], notes: r[4].notes + note }] : r);
  const liveSplit = await liveRead(split(marker()));
  assert.equal(liveSplit.due.start, '2026-12-18', 'the due period is the one holding the issuer due date');
  assert.equal(liveSplit.due.role, 'future', 'and it is still upcoming');
  assert.equal(liveSplit.active.start, '2026-12-04', 'the current period is the 4th to the 17th');
  const previousPeriod = liveSplit.views.find(v => v.start === '2026-11-20');
  assert.ok(previousPeriod, 'the previous period (20th to 3rd) holds both payments');
  assert.equal(JSON.stringify(pick(liveSplit.row)), JSON.stringify(['paid', minimum, ['2026-11-26', '2026-12-01'], 'included', 0]), 'paid on both real dates, no extra cash');
  assert.equal(creditLine(liveSplit.due).minimumCovered.value, true, 'the due period reads the minimum covered');
  assert.equal(creditLine(liveSplit.due).minimumPaid.amount, minimum);
  assert.equal((liveSplit.active.bills || []).some(b => b.id === 'travel'), false, 'the current period carries no row (the occurrence moved to the 18th)');
  // One owing occurrence: exactly one pay period carries a row for this statement's occurrence, and none is dated the 17th.
  const owingRows = liveSplit.views.flatMap(v => (v.bills || []).filter(b => b.id === 'travel' && b.scheduledDate === LIVE.scheduled).map(b => [v.start, b.date]));
  assert.equal(JSON.stringify(owingRows), JSON.stringify([['2026-12-18', '2026-12-18']]), 'one owing occurrence, in the due-date period only');
  // The previous month's own occurrence (the 17th of the month before) is NOT marked paid by the same early evidence: both payments are dated
  // after it, and its own period reads exactly as it does with no payment at all.
  const liveNone = await liveRead([]);
  const earlier = r => r.views.find(v => v.start === '2026-11-06');
  const earlierRow = r => (earlier(r).bills || []).find(b => b.id === 'travel');
  assert.ok(earlierRow(liveSplit), 'the previous occurrence has its own period and row');
  assert.notEqual(earlierRow(liveSplit).householdPaymentStatus, 'paid', 'the previous occurrence is not paid by the early evidence');
  assert.equal(earlierRow(liveSplit).status, earlierRow(liveNone).status, 'and its status equals the no-payment reading');
  assert.equal(JSON.stringify(creditLine(earlier(liveSplit)).minimumCovered), JSON.stringify(creditLine(earlier(liveNone)).minimumCovered), 'and its Credit coverage reads the same as with no payment');
  assert.equal(JSON.stringify(creditLine(earlier(liveSplit)).minimumPaid), JSON.stringify(creditLine(earlier(liveNone)).minimumPaid));
  // No payment: unobserved, still due; nothing else moves (deductions equal the unpaid reading).
  assert.equal(creditLine(liveNone.due).minimumCovered.value, 'unknown', 'no payment: unobserved');
  assert.equal(liveNone.row.status, 'still due');
  assert.equal(JSON.stringify(deductions(liveSplit.due)), JSON.stringify(deductions(liveNone.due)), 'no deduction moves with the coverage read (live shape)');
  // A single full payment in the previous period reads covered too; a part payment never does.
  const liveSingle = await liveRead(pay(minimum, '2026-12-01'));
  assert.equal(creditLine(liveSingle.due).minimumCovered.value, true, 'a single full payment in the previous period reads covered');
  const livePart = await liveRead(split(marker()).filter(r => !(r[2] === '2026-12-01')));
  assert.notEqual(creditLine(livePart.due).minimumCovered.value, true, 'a part payment never reads covered');
  // The note table (what the household's ledger must say for two payments to be allocated to one statement; the observer decides, we only read):
  // only the exact marker (the card's category name, the statement CLOSE date) lets two payments through.
  for (const [label, note] of [['dated with the occurrence (the 17th)', marker('TD Travel Visa', '2026-12-17')],
    ['dated with the issuer due date (the 18th)', marker('TD Travel Visa', '2026-12-18')],
    ['naming the card another way', marker('TD credit card')], ['no marker at all (two plain notes)', '']]) {
    const variant = await liveRead(split(note));
    assert.notEqual(creditLine(variant.due).minimumCovered.value, true, 'a note ' + label + ' is not allocated: the upcoming Credit line stays unobserved');
    assert.notEqual(variant.row && variant.row.householdPaymentStatus, 'paid', 'and the row is not marked paid (' + label + ')');
  }
  // (5f) The guard repair (#2301): with the harness's own pay-period anchor the first payment (the 26th) sits in the pay period that holds the
  // PREVIOUS month's own 17th minimum, already past when the payment posted. That must not block the proof. Red with the earlier guard
  // (any other minimum in the payment's cycle blocked it), green now. The previous month's own row still reads as it does with no payment.
  const SHIFTED = { ...LIVE, anchor: null };
  const shiftedRead = (rows) => read(rows, { asOf: LIVE.asOf, closeDay: 23, shape: SHIFTED });
  const shifted = await shiftedRead(split(marker()));
  assert.equal(creditLine(shifted.due).minimumCovered.value, true, 'a payment in the period of the earlier, already-past minimum does not block the proof');
  const shiftedSingle = await shiftedRead(pay(minimum, '2026-11-26'));
  assert.equal(creditLine(shiftedSingle.due).minimumCovered.value, true, 'a single full payment in that period reads covered too');
  assert.equal(creditLine((await shiftedRead([])).due).minimumCovered.value, 'unknown', 'no payment: unobserved');
  // #2439: the shifted period holds both the old due day (17th) and a later
  // debit assigned to the next statement. Check BOTH readers of the old row.
  const priorView = result => result.views.find(v => v.start === '2026-11-13');
  const priorMinimum = result => {
    const view = priorView(result), bill = view.bills.find(b => b.id === 'travel'), line = creditLine(view);
    return [bill.status, bill.actual, bill.paidState, line.minimumPaid.amount, line.minimumCovered.value];
  };
  const noneBefore = priorMinimum(await shiftedRead([]));
  assert.deepEqual(noneBefore, ['planned', null, 'not-paid', 0, false]);
  const marked = (amount, date) => pay(amount, date, 'card payment: Travel Visa' + marker());
  // #2488 C1/A6. Dale, 2026-12-12: a premature marker cannot move a
  // qualifying early payment away from the current due date.
  const twoStatements = { ...LIVE, previous: { scheduledDate: '2026-11-17', dueDate: '2026-11-18' } };
  const pairRead = rows => liveRead(rows, { shape: twoStatements });
  const early = marked(25, '2026-11-10');
  const earlierPaid = result => {
    const line = creditLine(earlier(result));
    return [earlierRow(result).householdPaymentStatus, earlierRow(result).cashPaid,
      line.minimumCovered.value, line.minimumPaid.amount, line.paidBack.amount];
  };
  for (const rows of [early, pay(25, '2026-11-10'), pay(25, '2026-11-10',
    'card payment: Travel Visa' + marker('TD Travel Visa', '2026-12-23'))]) {
    const result = await pairRead(rows);
    const oldLine = creditLine(earlier(result));
    assert.deepEqual(earlierPaid(result), ['paid', 25, true, 25, 25], 'early debit belongs to the current minimum once');
    assert.equal(result.row.status, 'still due');
    assert.equal(creditLine(result.due).minimumCovered.value, 'unknown');
    assert.equal(oldLine.paidBack.amount, 25);
    assert.equal(oldLine.activity.payments[0].date, '2026-11-10');
    assert.equal(result.coverage.minimumCoverage.find(m => m.date === '2026-11-18').covered, 25);
    assert.equal(result.coverage.payments[0].minimumPayment, 25);
    assert.equal(result.coverage.payments[0].minimumOccurrences.length, 1);
    assert.equal(result.coverage.payments[0].minimumOccurrences[0].scheduledDate, '2026-11-17');
    assert.equal(JSON.stringify(result.transactions).includes('2026-11-23'), false, 'marker date stays private');
  }
  const noIssuer = await pairRead(early.slice(0, 1));
  assert.notEqual(earlierRow(noIssuer).householdPaymentStatus, 'paid');
  assert.notEqual(creditLine(earlier(noIssuer)).minimumCovered.value, true, 'a premature marker supplies no missing proof');
  assert.equal(creditLine(earlier(noIssuer)).paidBack.amount, 25);
  const currentPart = await pairRead(marked(10, '2026-11-10'));
  assert.notEqual(earlierRow(currentPart).householdPaymentStatus, 'paid');
  assert.equal(creditLine(earlier(currentPart)).minimumPaid.amount, 10, 'a proved partial counts without marking paid');
  assert.equal(creditLine(earlier(currentPart)).minimumCovered.value, false);
  const onDue = await pairRead(marked(50, '2026-11-18'));
  assert.deepEqual(earlierPaid(onDue), ['paid', 50, true, 25, 50]);
  assert.equal(onDue.row.status, 'still due');
  const late = await pairRead(marked(25, '2026-11-19'));
  assert.equal(creditLine(earlier(late)).minimumCovered.value, false, 'no reassignment after the due date');
  assert.equal(late.row.status, 'still due');
  const earlyPending = await pairRead(early.map(([account, value, date, kind, tx]) =>
    [account, value, date, kind, { ...tx, is_pending: true, status: 'pending' }]));
  assert.notEqual(earlierRow(earlyPending).householdPaymentStatus, 'paid');
  assert.notEqual(creditLine(earlier(earlyPending)).minimumCovered.value, true);
  const cancelled = await pairRead(early.concat([['card', 25, '2026-11-11', 'purchase',
    { payee: 'PAYMENT REVERSED', original_name: 'PAYMENT REVERSED', category_name: 'Transfer' }]]));
  assert.notEqual(earlierRow(cancelled).householdPaymentStatus, 'paid');
  assert.notEqual(creditLine(earlier(cancelled)).minimumCovered.value, true);
  const onClose = await pairRead(marked(25, '2026-11-23'));
  assert.notEqual(creditLine(earlier(onClose)).minimumCovered.value, true);
  assert.equal(onClose.row.cashPaid, 25);
  assert.equal(creditLine(onClose.due).minimumCovered.value, true);
  for (const amount of [10, 25]) {
    // An equal amount four days away is outside the three-day pairing
    // window. The adjacent-day case below has two possible receipts.
    const separate = await pairRead(pay(amount, amount === 25 ? '2026-11-06' : '2026-11-09').concat(early));
    const oldLine = creditLine(earlier(separate));
    assert.equal(oldLine.minimumPaid.amount, amount, 'only the independent earlier debit counts');
    assert.equal(oldLine.minimumCovered.value, amount === 25);
    assert.equal(oldLine.paidBack.amount, amount + 25);
    assert.equal(separate.transactions.filter(tx => tx.cardMinimumBeforeClose).length, 1);
  }
  const laterProved = await pairRead(early.concat(marked(25, '2026-11-26')));
  assert.deepEqual(earlierPaid(laterProved), ['paid', 25, true, 25, 25]);
  assert.equal(creditLine(laterProved.due).minimumCovered.value, true);
  assert.equal(laterProved.row.cashPaid, 25);
  assert.equal(laterProved.row.cashSentDates.join(), '2026-11-26');
  // #2488 R1–R4. Two independent $25 debits less one posted issuer
  // reversal leave exactly $25. A card entry is not a cash refund to Bills.
  const reversal = (account = 'card', edit = {}) => [account, 25, '2026-11-11', 'purchase',
    { payee: 'PAYMENT REVERSED', original_name: 'PAYMENT REVERSED', category_name: 'Transfer', ...edit }];
  const afterReturn = (rows, asOf = '2026-11-12') => read(rows, { asOf, closeDay: 23, peerMinimum: 25,
    shape: { ...twoStatements, minimumDate: '2026-11-06', opening: '2026-09-25' } });
  for (const [label, markedEarly, sent, returned] of [
    ['R3', false, 1, 1], ['R1', true, 2, 1], ['R2', false, 2, 1],
    ['R4', true, 2, 2], ['both ordinary returned', false, 2, 2], ['one marked returned', true, 1, 1],
  ]) {
    const rows = Array.from({ length: sent }, () => markedEarly ? marked(25, '2026-11-10') : pay(25, '2026-11-10')).flat();
    for (let n = 0; n < returned; n++) rows.push(reversal());
    const expected = sent > returned;
    for (const order of [rows, rows.slice().reverse()]) {
      const result = await afterReturn(order);
      const line = creditLine(earlier(result));
      // A withdrawn proof is not proof that nothing was paid (#2489).
      assert.equal(line.minimumCovered.value, expected ? true : 'unknown', label + ': Credit follows net surviving evidence');
      assert.equal(earlierRow(result).paidState === 'paid', expected, label + ': Bills agrees');
      assert.equal(line.minimumPaid.amount, expected ? 25 : null, label);
      assert.equal(line.postedPaymentSent.amount, sent * 25, label + ': gross cash sent stays visible');
      assert.equal(creditLine(result.due).minimumCovered.value, 'unknown', label + ': next statement stays open');
      assert.equal(result.row.status, 'still due');
      assert.equal(result.coverage.status, 'unavailable', 'an unpaired return cannot free the spending reserve');
      assert.equal(earlier(result).fromTodayFunding.availableNow, null);
      assert.ok(!result.paymentEvidence.some(p => p.creditRef || p.receiptId || p.coverageRef));
    }
  }
  const twoPaid = [...pay(25, '2026-11-10'), ...pay(25, '2026-11-10')];
  const priorPurchase = ['card', 25, '2026-11-09', 'purchase'];
  for (const category_name of ['Transfer', 'Credit Card Payment']) {
    const shop = await afterReturn([priorPurchase, ...twoPaid, reversal('card', { category_name })]);
    assert.equal(earlierRow(shop).paidState, 'paid');
    assert.equal(creditLine(earlier(shop)).minimumPaid.amount, 25);
    assert.equal(shop.coverage.payments.reduce((s, p) => s + p.minimumPayment, 0), 25);
    assert.equal(shop.coverage.payments.reduce((s, p) => s + p.backfill, 0), 0, 'returned cents cannot fund a purchase');
    assert.equal(earlier(shop).fromTodayFunding.availableNow, null);
  }
  const bothKept = await afterReturn([priorPurchase, ...twoPaid]);
  assert.equal(bothKept.coverage.payments.reduce((s, p) => s + p.backfill, 0), 25);
  const repaid = await afterReturn([...pay(25, '2026-11-10'), reversal(), ...pay(25, '2026-11-16')], '2026-11-16');
  assert.equal(earlierRow(repaid).paidState, 'paid', 'an independently verified replacement payment stands');
  assert.equal(creditLine(earlier(repaid)).minimumPaid.amount, 25);
  assert.equal(repaid.paymentEvidence.length, 1);
  assert.equal(repaid.paymentEvidence[0].postedOn, '2026-11-16');
  // A replacement may post inside the issuer pairing window. Every
  // receipt is on this card and each possible assignment leaves one
  // full payment before the due date. No individual link is needed.
  for (const first of [pay(25, '2026-11-10'), marked(25, '2026-11-10')]) {
    const replacement = pay(25, '2026-11-12');
    const rows = [...first, reversal(), ...replacement];
    for (const order of [rows, rows.slice().reverse()]) {
      const result = await afterReturn(order);
      assert.equal(earlierRow(result).paidState, 'paid', 'the replacement survived the return');
      assert.equal(creditLine(earlier(result)).minimumPaid.amount, 25);
      assert.equal(creditLine(earlier(result)).minimumCovered.value, true);
      assert.equal(creditLine(earlier(result)).postedPaymentSent.amount, 50);
      assert.equal(result.row.status, 'still due');
      assert.equal(earlier(result).fromTodayFunding.availableNow, null);
      assert.ok(result.paymentEvidence.every(p => p.evidence === 'household-minimum-cohort'));
    }
    const missing = await afterReturn([...first, reversal(), replacement[0]]);
    assert.notEqual(earlierRow(missing).paidState, 'paid', 'the old receipt alone cannot prove the replacement');
    assert.notEqual(creditLine(earlier(missing)).minimumCovered.value, true);
    const tooLate = await afterReturn([first[0], reversal(), replacement[0], replacement[1], replacement[1].slice()]);
    assert.notEqual(earlierRow(tooLate).paidState, 'paid', 'no card receipt had posted at the time of the return');
  }
  // The replacement leaves one $25 Travel payment after a $25 return.
  // A $47 issuer receipt on a different card cannot use those named debits.
  const replacementRows = [...pay(25, '2026-11-10'), reversal(), ...pay(25, '2026-11-12')];
  const missingPayer = ['card2', -47, '2026-11-12', 'credit',
    { payee: 'PAYMENT - THANK YOU', original_name: 'PAYMENT - THANK YOU', category_name: 'Transfer' }];
  const sharedDebit = ['bills', 25, '2026-11-12', 'cash',
    { payee: 'CD456 TFR-TO C/C', original_name: 'CD456 TFR-TO C/C', category_name: 'Transfer' }];
  const peerPurchase = ['card2', 8, '2026-11-09', 'purchase'];
  for (const [name, extra, covered] of [
    ['different-card issuer receipt', [missingPayer], true],
    ['same-card issuer receipt', [['card', ...missingPayer.slice(1)]], false],
    ['different-card issuer receipt and unassigned Bills debit', [missingPayer, sharedDebit], false],
  ]) {
    const result = await afterReturn([...replacementRows, peerPurchase, ...extra]);
    const line = creditLine(earlier(result));
    assert.equal(earlierRow(result).paidState === 'paid', covered, name + ': Bills');
    assert.equal(line.minimumCovered.value === true, covered, name + ': Credit');
    assert.equal(result.paymentEvidence.filter(p => p.id === 'travel').length, covered ? 2 : 0,
      name + ': only a qualified cohort receives minimum evidence');
    assert.equal(line.postedPaymentSent.amount, 50, name + ': both original debits remain in gross cash');
    assert.equal(result.coverage.status, 'unavailable', name + ': no spending reserve is released');
    if (covered) {
      assert.equal(line.minimumPaid.amount, 25, 'the surviving minimum excludes the returned $25');
      const peerLine = earlier(result).stackSummary.credit.lines.find(l => l.id === 'cashback');
      assert.equal(peerLine.paidBack.amount, 0, 'the unlinked issuer receipt is not a payment');
      assert.equal(peerLine.spent.amount, 8, 'the independent peer purchase stays visible');
    }
  }
  // The issuer and Bills legs of a paired return settle only their own
  // card. A clearly identified pending payment also holds only its card.
  const peerNote = 'card payment: TD Cash Back Visa';
  const peerPayment = (date, note, account = 'card2', pending = false) => pay(47, date, note)
    .map(([leg, amount, postedOn, kind, tx]) => [leg === 'card' ? account : leg, amount, postedOn, kind,
      { ...tx, category_name: 'Credit Card Payment', ...(pending ? { is_pending: true, status: 'pending' } : {}) }]);
  const peerIssuerReturn = ['card2', 47, '2026-11-10', 'purchase',
    { payee: 'PAYMENT REVERSED', original_name: 'PAYMENT REVERSED', category_name: 'Credit Card Payment' }];
  const peerCashReturn = ['bills', -47, '2026-11-10', 'cash',
    { payee: 'CD456 TFR-FR C/C', original_name: 'CD456 TFR-FR C/C', category_name: 'Credit Card Payment', notes: peerNote }];
  const peerPosted = peerPayment('2026-11-09', peerNote);
  for (const [name, extra, covered] of [
    ['paired return on another card', [...peerPosted, peerIssuerReturn, peerCashReturn], true],
    ['named pending payment on another card', peerPayment('2026-11-12', peerNote, 'card2', true), true],
    ['cash return without its issuer posting', [...peerPosted, peerCashReturn], false],
    ['pending payer note without its issuer posting', peerPayment('2026-11-12', peerNote, 'card2', true).slice(0, 1), false],
    ['pending transfer without its destination', peerPayment('2026-11-12', null, 'card2', true), false],
    ['pending payment on this card', peerPayment('2026-11-12', 'card payment: Travel Visa', 'card', true), false],
  ]) {
    const result = await afterReturn([...replacementRows, ...extra]);
    const period = earlier(result);
    const line = creditLine(period);
    assert.equal(earlierRow(result).paidState === 'paid', covered, name + ': Bills');
    assert.equal(line.minimumCovered.value === true, covered, name + ': Credit');
    assert.equal(result.paymentEvidence.filter(p => p.id === 'travel').length, covered ? 2 : 0);
    assert.equal(line.postedPaymentSent.amount, 50, name + ': preserve gross payments');
    assert.equal(period.fromTodayFunding.availableNow, null, name + ': the spending hold stays');
    assert.equal(creditLine(result.due).minimumCovered.value, 'unknown', name + ': no new statement paid');
    if (covered) assert.equal(line.minimumPaid.amount, 25, name);
  }
  const partialReturn = reversal();
  partialReturn[1] = 10;
  const uncertain = await afterReturn([...twoPaid, partialReturn]);
  assert.notEqual(earlierRow(uncertain).paidState, 'paid', 'unequal returns cannot prove a surviving group');
  assert.notEqual(creditLine(earlier(uncertain)).minimumCovered.value, true);
  for (const extra of [reversal('card2'), reversal('card', { is_pending: true, status: 'pending' }),
    ['card', 25, '2026-11-11', 'purchase', { payee: 'Invented grocer' }]]) {
    const valid = await afterReturn(pay(25, '2026-11-10').concat([extra]));
    assert.equal(creditLine(earlier(valid)).minimumCovered.value, true, 'a different, pending or ordinary row does not cancel payment');
    assert.equal(earlierRow(valid).paidState, 'paid');
  }
  // Overlap cases from the independent review. Check the real opening and
  // an unqualified one so a Bills fallback cannot conceal a disagreement.
  for (const opening of ['2026-09-25', null]) {
    const pair = rows => read(rows, { asOf: '2026-11-14', closeDay: 23, peerMinimum: 25,
      shape: { ...twoStatements, minimumDate: '2026-11-06', opening } });
    const firstMarked = pay(25, '2026-11-10', 'card payment: Travel Visa' + marker('TD Travel Visa', '2026-10-23'));
    const repeated = marked(25, '2026-11-10');
    for (const rows of [firstMarked.concat(early), early.concat(firstMarked), early.concat(repeated)]) {
      const result = await pair(rows);
      const line = creditLine(earlier(result));
      assert.equal(earlierRow(result).householdPaymentStatus, 'paid', 'a repeated payment cannot revoke an earned minimum');
      assert.equal(line.minimumCovered.value, true);
      assert.equal(line.minimumPaid.amount, 25);
      assert.equal(line.paidBack.amount, 50, 'both posted movements remain visible');
      assert.equal(result.row.status, 'still due');
      assert.equal(creditLine(result.due).minimumCovered.value, 'unknown');
    }
    const wrongNote = pay(25, '2026-11-10', 'card payment: Travel Visa' + marker('TD Cash Back Visa'));
    const crossed = pay(25, '2026-11-10');
    crossed[1][0] = 'card2';
    for (const rows of [wrongNote, crossed]) {
      const result = await pair(rows);
      if (rows === crossed && opening) {
        assert.equal(earlierRow(result).paidState, 'paid', 'an unrelated receipt cannot revoke a supported payer note');
        assert.equal(creditLine(earlier(result)).minimumCovered.value, true);
        assert.equal(earlier(result).stackSummary.credit.lines.find(l => l.id === 'cashback').minimumCovered.value, false);
        assert.ok(result.coverage.toConfirm.some(i => i.basis === 'card-payment-source-unconfirmed'));
        continue;
      }
      assert.notEqual(earlierRow(result).paidState, 'paid', 'a disputed card cannot satisfy the bill');
      for (const line of earlier(result).stackSummary.credit.lines.filter(l => ['travelvisa', 'cashback'].includes(l.id)))
        assert.notEqual(line.minimumCovered.value, true, 'no minimum is proved across conflicting cards');
    }
    for (const rows of [pay(25, '2026-11-09').concat(early), early.concat(pay(25, '2026-11-12'))]) {
      const mixedDates = await pair(rows);
      assert.equal(earlierRow(mixedDates).householdPaymentStatus, 'paid');
      assert.equal(creditLine(earlier(mixedDates)).minimumCovered.value, true);
      assert.equal(creditLine(earlier(mixedDates)).minimumPaid.amount, 25);
      assert.equal(creditLine(earlier(mixedDates)).paidBack.amount, 50);
      assert.equal(mixedDates.row.status, 'still due');
      assert.equal(mixedDates.paymentEvidence.length, 2);
      assert.ok(mixedDates.paymentEvidence.every(p => p.evidence === 'household-minimum-cohort'
        && !p.coverageRef && !p.creditRef && !p.receiptId));
      assert.ok(mixedDates.coverage.issues.some(i => i.code === 'coverage-payment-pair-ambiguous'));
      assert.equal(mixedDates.coverage.status, 'unavailable', 'no issuer pair or new spending room was manufactured');
    }
    for (const firstPayment of [early, pay(25, '2026-11-10')]) {
      const shortGroup = await pair(firstPayment.concat(pay(25, '2026-11-12').slice(0, 1)));
      assert.notEqual(creditLine(earlier(shortGroup)).minimumCovered.value, true, 'one receipt cannot prove a closed group');
      assert.equal(shortGroup.paymentEvidence.length, 0);
    }
    const pendingReceipt = pay(25, '2026-11-12');
    Object.assign(pendingReceipt[1][4], { is_pending: true, status: 'pending' });
    const otherCard = pay(25, '2026-11-12');
    otherCard[1][0] = 'card2';
    for (const secondPayment of [pendingReceipt, otherCard]) {
      const disputed = await pair(early.concat(secondPayment));
      assert.equal(disputed.paymentEvidence.length, 0, 'no aggregate proof from pending or mismatched receipts');
      assert.notEqual(creditLine(earlier(disputed)).minimumCovered.value, true);
    }
    const isolated = await pair(firstMarked.concat(crossed));
    assert.equal(creditLine(earlier(isolated)).minimumCovered.value, true, 'an independent assignment still stands');
    assert.equal(creditLine(earlier(isolated)).minimumPaid.amount, 25);
    assert.equal(earlierRow(isolated).paidState, 'paid');
  }
  const first = '2026-11-24', second = '2026-11-25';
  const bothBefore = marked(10, first).concat(marked(15, second));
  const entirelyAfter = marked(10, '2026-11-27').concat(marked(15, '2026-12-01'));
  for (const [why, result, cash] of [
    ['split across periods', shifted, [['2026-11-26', 10]]],
    ['single qualified note', shiftedSingle, [['2026-11-26', 25]]],
    ['marked', await shiftedRead(marked(25, first)), [[first, 25]]],
    ['split', await shiftedRead(bothBefore), [[first, 10], [second, 15]]],
    ['same-day split', await shiftedRead(marked(10, first).concat(marked(15, first))), [[first, 10], [first, 15]]],
    ['owning period now current', await read(bothBefore, { shape: SHIFTED, asOf: '2026-12-19', closeDay: 23 }), [[first, 10], [second, 15]]],
    ['excess', await shiftedRead(marked(35, first)), [[first, 35]]],
    ['both after', await shiftedRead(entirelyAfter), []],
  ]) {
    assert.deepEqual(priorMinimum(result), noneBefore, why + ': old minimum is untouched in Bills and Credit');
    assert.equal(result.row.householdPaymentStatus, 'paid', why);
    assert.equal(creditLine(result.due).minimumPaid.amount, 25, why);
    assert.equal(creditLine(result.due).minimumCovered.value, true, why);
    const posting = creditLine(priorView(result));
    assert.equal(posting.paidBack.amount, cash.reduce((sum, [, n]) => sum + n, 0), why + ': gross sent stays on its actual dates');
    assert.equal(JSON.stringify(posting.activity.payments.map(p => [p.date, p.amount])), JSON.stringify(cash), why);
  }
  // Two independently noted payments can share a posting day. Equal cents
  // and reversed row order must not change which statement owns each debit.
  const day = '2026-11-26';
  const peer = (n, date, note = 'card payment: TD Cash Back Visa' + marker('TD Cash Back Visa')) => {
    const [debit, receipt] = pay(n, date, note);
    debit[4].payee = debit[4].original_name = 'CD456 TFR-TO C/C';
    receipt[0] = 'card2';
    return [debit, receipt];
  };
  // One owned debit has a statement note and the peer has an exact
  // confirmed minimum category, with no card or statement note.
  const categorized = peer(33, day, null);
  Object.assign(categorized[0][4], { category_id: 9001, category_name: 'Minimum payment - TD Cash Back Visa' });
  const withMarker = 'card payment: TD Cash Back Visa (by amount)' + marker('TD Cash Back Visa');
  const otherPayer = n => {
    const pair = peer(n, day);
    pair[0][0] = 'weekly';
    return pair;
  };
  // An already confirmed owner record and a marked payment on the same
  // day belong to their separate later statements. Moving either posting
  // to a different day cannot cause a prior minimum to appear paid.
  for (const recordedDay of [day, '2026-11-25']) {
    const rows = marked(25, day).concat(peer(33, recordedDay, 'card payment: TD Cash Back Visa'));
    rows.forEach((r, i) => { r[4].id = 90101 + i; });
    const proved = await read(rows, { asOf: LIVE.asOf, closeDay: 23, shape: SHIFTED, peerMinimum: 33, recordedDay });
    assert.deepEqual(priorMinimum(proved), noneBefore, 'the other statement keeps its own debit');
    const oldPeer = priorView(proved).stackSummary.credit.lines.find(l => l.id === 'cashback');
    assert.deepEqual([oldPeer.minimumPaid.amount, oldPeer.minimumCovered.value], [0, false]);
    assert.equal(creditLine(proved.due).minimumCovered.value, true);
    assert.equal(proved.due.stackSummary.credit.lines.find(l => l.id === 'cashback').minimumPaid.amount, 33);
  }
  for (const [label, rows, n, weeklyPeer] of [
    ['two payers', marked(25, day).concat(otherPayer(33)), 33, true],
    ['two payers with equal amounts', otherPayer(25).concat(marked(25, day)).reverse(), 25, true],
    ['different days', marked(25, day).concat(peer(33, second)), 33],
    ['same day', marked(25, day).concat(peer(33, day)), 33],
    ['category beside note', marked(25, day).concat(categorized), 33],
    ['category beside qualified statement', pay(25, day, 'card payment: Travel Visa (by amount)' + marker()).concat(categorized), 33],
    ['same amount', peer(25, day).concat(marked(25, day)).reverse(), 25],
    ['statement and paired issuer', marked(25, day).concat(peer(33, day, withMarker)), 33],
    ['exact statement ownership without a mirror', marked(25, day).concat(peer(33, day, withMarker).slice(0, 1)), 33],
    ['split beside peer', marked(10, day).concat(peer(33, day), marked(15, day)), 33],
  ]) {
    const result = await read(rows, { asOf: LIVE.asOf, closeDay: 23, shape: SHIFTED, peerMinimum: n, weeklyPeer });
    for (const [card, id, expected] of [['travelvisa', 'travel', 25], ['cashback', 'cashback-minimum', n]]) {
      const old = priorView(result), bill = old.bills.find(b => b.id === id);
      const posting = old.stackSummary.credit.lines.find(l => l.id === card);
      const next = result.due.stackSummary.credit.lines.find(l => l.id === card);
      const owner = result.due.bills.find(b => b.id === id);
      assert.deepEqual([bill.status, bill.actual, bill.paidState, posting.minimumPaid.amount, posting.minimumCovered.value],
        noneBefore, label + ': no duplicate on earlier minimum');
      assert.deepEqual([owner.householdPaymentStatus, next.minimumPaid.amount, next.minimumCovered.value],
        ['paid', expected, true], label + ': each note stays on the next statement');
      assert.equal(posting.paidBack.amount, expected, label + ': gross sent remains on its posting period');
    }
  }
  const nextCard = r => r.due.stackSummary.credit.lines.find(l => l.id === 'cashback');
  const together = rows => read(marked(25, day).concat(rows),
    { asOf: LIVE.asOf, closeDay: 23, shape: SHIFTED, peerMinimum: 33 });
  const withoutMirror = await read(marked(25, day).concat(categorized.slice(0, 1),
    [['card2', 17, '2026-11-20', 'purchase']]), { asOf: day, closeDay: 23, shape: SHIFTED, peerMinimum: 33 });
  assert.deepEqual(priorMinimum(withoutMirror), ['still due', null, 'not-paid', 0, false],
    'a missing peer credit cannot erase the independently paired statement');
  assert.equal(creditLine(withoutMirror.due).minimumCovered.value, true, 'the owned statement stays paid');
  const peerLine = priorView(withoutMirror).stackSummary.credit.lines.find(l => l.id === 'cashback');
  assert.deepEqual([peerLine.spent.amount, peerLine.currentPurchaseRepayment.amount,
    peerLine.currentPurchaseRemainder.amount], [17, null, null], 'no issuer mirror proves no repayment of new spending');
  const priorPeer = r => {
    const view = priorView(r), bill = view.bills.find(b => b.id === 'cashback-minimum');
    const line = view.stackSummary.credit.lines.find(l => l.id === 'cashback');
    return [bill.actual, bill.paidState, line.minimumPaid.amount, line.minimumCovered.value];
  };
  assert.deepEqual(priorPeer(withoutMirror), [null, 'not-paid', 0, false],
    'a debit owned by the later statement cannot pay the earlier minimum before the mirror arrives');
  assert.equal(nextCard(withoutMirror).minimumPaid.amount, 33, 'the category still covers its own statement');
  assert.deepEqual([peerLine.paidBack.amount, peerLine.activity.payments[0].date], [33, day]);
  const oldOnly = peer(33, '2026-11-15', 'card payment: TD Cash Back Visa');
  const bothPaid = await together(oldOnly.concat(categorized.slice(0, 1)));
  assert.deepEqual(priorPeer(bothPaid), [null, 'paid', 33, true], 'a separate earlier payment still pays its own minimum');
  assert.equal(nextCard(bothPaid).minimumPaid.amount, 33);
  const earlierPart = peer(10, '2026-11-15', 'card payment: TD Cash Back Visa');
  const partlyPaid = await together(earlierPart.concat(categorized.slice(0, 1)));
  assert.deepEqual(priorPeer(partlyPaid), [10, 'not-paid', 10, false], 'only the separate earlier payment counts');
  const ordinaryDebit = await together(peer(33, '2026-11-15', null).slice(0, 1));
  assert.deepEqual(priorPeer(ordinaryDebit), [null, 'not-paid', 0, false], 'the amount alone cannot prove a destination');
  assert.equal(nextCard(ordinaryDebit).minimumCovered.value, 'unknown');
  const categoryOnly = await read(categorized, { asOf: LIVE.asOf, closeDay: 23, shape: SHIFTED, peerMinimum: 33 });
  assert.equal(nextCard(categoryOnly).minimumCovered.value, true);
  assert.equal(priorView(categoryOnly).stackSummary.credit.lines.find(l => l.id === 'cashback').minimumPaid.amount, 0);
  const labelOnly = peer(33, day, null);
  labelOnly[0][4].category_name = categorized[0][4].category_name;
  const unqualified = await together(labelOnly);
  assert.equal(nextCard(unqualified).minimumCovered.value, 'unknown', 'the category label alone grants no allocation');
  assert.deepEqual(priorMinimum(unqualified), noneBefore, 'an unowned row cannot disturb the independent note');
  const unmarked = await together(peer(33, day, null));
  assert.deepEqual(priorMinimum(unmarked), noneBefore, 'unowned peer cannot consume the first assignment');
  assert.equal(nextCard(unmarked).minimumCovered.value, 'unknown', 'date and exact amount alone never assign the peer');
  const guessed = await together(peer(33, day, 'card payment: TD Cash Back Visa (by amount)').slice(0, 1));
  assert.equal(nextCard(guessed).minimumCovered.value, 'unknown', 'no marker or mirror means no assignment from amount');
  const inFlight = await together(peer(33, day).map(r => [...r.slice(0, 4), { ...r[4], is_pending: true, status: 'pending' }]));
  assert.deepEqual(priorMinimum(inFlight), ['planned', null, 'not-paid', null, 'unknown'],
    'an unavailable ledger cannot reuse the later assignment as gross prior minimum credit');
  assert.equal(creditLine(inFlight.due).minimumCovered.value, true);
  assert.equal(nextCard(inFlight).minimumCovered.value, 'unknown');
  // The same row while current. Of 35 paid, 25 belongs to the later minimum
  // and only 10 can cover 50 spent. The earlier unpaid minimum stays reserved.
  const purchase = [['card', 50, '2026-11-22', 'purchase', { payee: 'Invented shop', category_name: 'Groceries' }]];
  const current = await read(marked(35, second).concat(purchase), { shape: SHIFTED, asOf: '2026-11-26', closeDay: 23 });
  const posted = creditLine(current.active);
  assert.deepEqual(priorMinimum(current), ['still due', null, 'not-paid', 0, false]);
  assert.deepEqual([posted.paidBack.amount, posted.currentPurchaseRepayment.amount, posted.spent.amount,
    posted.currentPurchaseRemainder.amount, posted.deduction.amount], [35, 10, 50, 40, 25]);
  assert.equal(creditLine(current.due).minimumCovered.value, true);
  // A separate earlier payment still covers its own minimum. Mixed notes and
  // ordinary unallocated transfers retain the incumbent result.
  const distinct = await shiftedRead(pay(25, '2026-11-15').concat(marked(25, second)));
  assert.equal(creditLine(priorView(distinct)).minimumCovered.value, true);
  assert.equal(creditLine(distinct.due).minimumCovered.value, true);
  const mixed = await shiftedRead(marked(10, first).concat(pay(15, second)));
  const ordinary = await shiftedRead(pay(10, first).concat(pay(15, second)));
  assert.deepEqual(priorMinimum(mixed), priorMinimum(ordinary));
  assert.equal(creditLine(priorView(ordinary)).minimumPaid.amount, 25);
  assert.equal(creditLine(mixed.due).minimumCovered.value, 'unknown');
  assert.equal(creditLine(ordinary.due).minimumCovered.value, 'unknown');
  // (6) Without the statement record the occurrence is only estimated, so no payment status is established (the shape this rework replaces).
  const estimated = await read(pay(minimum, ASOF), { statement: false });
  assert.notEqual(estimated.row && estimated.row.householdPaymentStatus, 'paid', 'an estimated occurrence is not marked paid');
  const estimatedDue = estimated.views.find(v => v.role === 'future' && (v.bills || []).some(b => b.id === 'travel' && b.date === DUE));
  if (estimatedDue) assert.equal(creditLine(estimatedDue).minimumCovered.value, 'unknown', 'an unconfirmed statement never covers the Credit line');
}
module.exports = { proveEarlyPaymentCoversContinuingMinimum, read };
if (require.main === module) proveEarlyPaymentCoversContinuingMinimum().then(() => console.log('PASS'), e => { console.error(e); process.exit(1); });
