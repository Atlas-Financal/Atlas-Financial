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
async function read(rows, { closeDay = 1, statement = true } = {}) {
  const world = loadWorld();
  const x = world(rows, { asOf: ASOF, minimumDate: '2026-09-25', identity, edit(example) {
    // The one continuing minimum row: monthly on the 25th, open-ended, with the issuer's statement for the next due date (the 26th).
    const row = example.data.plan.obligations[0];
    delete row.date; delete row.lastDue; row.frequency = 'monthly'; row.day = 25; row.firstDue = '2026-09-25';
    if (statement) row.statementOccurrences = [{ scheduledDate: SCHEDULED, dueDate: DUE, minimum, currency: 'cad', confidence: 'confirmed', dateConfidence: 'confirmed' }];
    example.data.debts[0].statementCloseDay = closeDay;
    for (const account of example.payload.accounts) account.last_fetch = account.plaid_last_successful_update = account.updated_at;
  } });
  const { data } = Live.fromObservation(x);
  const page = await loadStackPage({ data });
  assert.equal(page.status(), 'rendered');
  const views = page.context().recommendation.payPeriodViews;
  const rowsOf = v => (v.bills || []).filter(b => b.id === 'travel');
  const due = views.find(v => rowsOf(v).some(b => b.date === DUE));
  const earlier = views.find(v => v.role === 'active');
  const next = views.find(v => rowsOf(v).some(b => b.date === '2026-11-25'));
  return { due, row: due && rowsOf(due).find(b => b.date === DUE), earlier: earlier && rowsOf(earlier), next: next && rowsOf(next).find(b => b.date === '2026-11-25'), views };
}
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
  // (2) Unpaid: no payment, the same row reads still due.
  const unpaid = await read([]);
  assert.equal(unpaid.row.householdPaymentStatus ?? null, null, 'unpaid: no household payment status');
  assert.equal(unpaid.row.status, 'still due');
  // (3) Not covered: a payment below the minimum does not read paid (the owner's rule: covered reads paid, otherwise unpaid).
  const partial = await read(pay(10, ASOF));
  assert.notEqual(partial.row.householdPaymentStatus, 'paid', 'a payment below the minimum does not read paid');
  assert.equal(partial.row.status, 'still due', 'and the row stays still due');
  // (4) Unrelated payment: a payment whose note names another card does not count toward this card.
  const unrelated = await read(pay(minimum, ASOF, 'card payment: Amazon Mastercard'));
  assert.notEqual(unrelated.row.householdPaymentStatus, 'paid', 'a payment to another card does not pay this minimum');
  // (5) Before this statement's cycle opened (closed on the 2nd, so it opens on the 2nd): a payment on the 1st belongs to the earlier statement.
  const stale = await read(pay(minimum, '2026-10-01'), { closeDay: 2 });
  assert.notEqual(stale.row.householdPaymentStatus, 'paid', 'a payment before the cycle opened does not pay this statement');
  // (6) Without the statement record the occurrence is only estimated, so no payment status is established (the shape this rework replaces).
  const estimated = await read(pay(minimum, ASOF), { statement: false });
  assert.notEqual(estimated.row && estimated.row.householdPaymentStatus, 'paid', 'an estimated occurrence is not marked paid');
}
module.exports = { proveEarlyPaymentCoversContinuingMinimum, read };
if (require.main === module) proveEarlyPaymentCoversContinuingMinimum().then(() => console.log('PASS'), e => { console.error(e); process.exit(1); });
