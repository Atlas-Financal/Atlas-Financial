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
async function read(rows, { closeDay = 1, statement = true, asOf = ASOF, payDownOnly = null, shape = null } = {}) {
  const world = loadWorld();
  const x = world(rows, { asOf, minimumDate: shape ? shape.minimumDate : '2026-09-25', identity, edit(example) {
    // The one continuing minimum row: monthly on the 25th, open-ended, with the issuer's statement for the next due date (the 26th).
    const row = example.data.plan.obligations[0];
    delete row.date; delete row.lastDue; row.frequency = 'monthly'; row.day = shape ? shape.day : 25; row.firstDue = shape ? shape.firstDue : '2026-09-25';
    if (statement) row.statementOccurrences = [{ scheduledDate: shape ? shape.scheduled : SCHEDULED, dueDate: shape ? shape.due : DUE, minimum, currency: 'cad', confidence: 'confirmed', dateConfidence: 'confirmed' }];
    if (payDownOnly) example.data.plan.cardPurchaseCoverage.payDownOnly = payDownOnly;
    if (shape && shape.anchor) example.data.plan.income[0].anchor = shape.anchor;
    example.data.debts[0].statementCloseDay = closeDay;
    for (const account of example.payload.accounts) account.last_fetch = account.plaid_last_successful_update = account.updated_at;
  } });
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
  return { active, due, row: due && rowsOf(due).find(b => b.date === dueDate), earlier: earlier && rowsOf(earlier), next: next && rowsOf(next).find(b => b.date === '2026-11-25'), views };
}
const creditLine = v => v.stackSummary.credit.lines.find(l => l.id === 'travelvisa');
const deductions = v => ({ creditDeduction: creditLine(v).deduction.amount, surplusCredit: v.stackSummary.surplus.terms.credit,
  billsCardMinimum: v.stackSummary.bills.cardMinimums.find(c => c.debtId === 'travelvisa').amount, billsOther: v.stackSummary.bills.other,
  assignedBills: v.predictedEndingBalanceTerms.assignedBills, surplus: v.stackSummary.surplus.amount });
const pick = r => r && [r.householdPaymentStatus ?? null, r.cashPaid ?? null, r.cashSentDates ?? null, r.cashInclusionStatus ?? null, r.additionalCashRequired ?? null];

async function proveEarlyPaymentCoversContinuingMinimum() {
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
  // 3.1-1 (AMENDMENTS-EXPORT.md:101) dash when unsupported, zero only when verified: a future period observes nothing, so null (3.6 prints $0 on display only).
  assert.equal(line.paidToward.amount, null, 'the generic future paid-toward figure stays unobserved (not opened)');
  assert.ok(line.paidToward.reasons.includes('future-not-observed'));
  // Deductions (Amendment 3.11: money counts in the period it leaves, once): the 25 left in the current period, so the later period where it
  // is due no longer takes it off. By hand: due period 1,000 - 150 = 850 paid, 1,000 - 150 - 25 = 825 unpaid. Bills still lists the minimum.
  const unpaidBase = await read([]);
  assert.deepEqual(deductions(unpaidBase.due), { creditDeduction: minimum, surplusCredit: minimum, billsCardMinimum: minimum,
    billsOther: 0, assignedBills: minimum, surplus: 825 }, 'unpaid: the minimum is held once in the period it is due');
  assert.deepEqual(deductions(covered.due), { creditDeduction: 0, surplusCredit: 0, billsCardMinimum: minimum,
    billsOther: 0, assignedBills: minimum, surplus: 850 }, 'paid early: not held again in the period it is due');
  // On a pay-down card the period the money left takes it: 850 - 25 = 825, then 850. The two periods together lose the 25 once, in full
  // or in part (the 15 still open: 835). September's planned 25 was never paid and is held now (OD-055, #2719) until the newer statement,
  // which holds what was past due, is met whole: nothing paid 850 - 25 = 825, 10 paid 850 - 10 - 25 = 815, 25 paid 825.
  for (const [amount, now, later] of [[0, 825, 825], [minimum, 825, 850], [10, 815, 835]]) {
    const x = await read(amount ? pay(amount, ASOF) : [], { payDownOnly: ['travelvisa'] });
    assert.deepEqual([x.active, x.due].map(v => v.stackSummary.surplus.amount), [now, later], 'pay-down card, ' + amount + ' paid early');
  }
  // The upcoming view never has counted charges (its cards are `not-observed`), so the proof releases the paid minimum and nothing else,
  // with and without a counted purchase on the card in the current period.
  const spendRows = [['card', 60, ASOF, 'purchase', { payee: 'Invented grocer', original_name: 'Invented grocer', category_name: 'Groceries' }]];
  for (const [label, extra] of [['no purchase', []], ['a counted purchase this period', spendRows]]) {
    const withProof = await read(pay(minimum, ASOF).concat(extra));
    const withoutProof = await read(extra);
    const proved = creditLine(withProof.due), bare = creditLine(withoutProof.due);
    assert.equal(proved.minimumCovered.value, true, label + ': the proof is read');
    assert.equal(bare.minimumCovered.value, 'unknown', label + ': and absent without it');
    assert.equal(bare.deduction.amount, minimum, label + ': unpaid, the deduction is the whole minimum, once');
    assert.equal(proved.deduction.alreadyCounted, null, label + ': no charges are counted in the upcoming view');
    assert.ok(proved.deduction.reasons.includes('already-counted-unavailable'), label + ': the spill input is unavailable there');
    assert.equal(proved.deduction.amount, 0, label + ': paid early, nothing is left to deduct');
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
  assert.deepEqual([liveNone.due, liveSplit.due].map(v => deductions(v).creditDeduction), [minimum, 0], 'paid early in two pieces: not held again (live shape)');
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
  // (6) Without the statement record the occurrence is only estimated, so no payment status is established (the shape this rework replaces).
  const estimated = await read(pay(minimum, ASOF), { statement: false });
  assert.notEqual(estimated.row && estimated.row.householdPaymentStatus, 'paid', 'an estimated occurrence is not marked paid');
  const estimatedDue = estimated.views.find(v => v.role === 'future' && (v.bills || []).some(b => b.id === 'travel' && b.date === DUE));
  if (estimatedDue) assert.equal(creditLine(estimatedDue).minimumCovered.value, 'unknown', 'an unconfirmed statement never covers the Credit line');
}
module.exports = { proveEarlyPaymentCoversContinuingMinimum, read };
if (require.main === module) proveEarlyPaymentCoversContinuingMinimum().then(() => console.log('PASS'), e => { console.error(e); process.exit(1); });
