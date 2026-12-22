'use strict';
/* While a posted card payment is unnamed, "available now" is withheld; Balance After Deductions and Surplus fall once, by the full
 * payment, and are never blank. Read through the simulator's own observation path and off the recommendation the served page holds.
 *
 * Amendment 3.3, decision 4: "Unchanged and strict: no spending permission, transfer or sweep amount, and no card minimum marked
 * paid, from unidentified evidence. Money that can be moved follows the real account balance. Saved history is immutable."
 * Available now is treated as a figure of that kind: it is withheld while a card payment is unnamed.
 * Amendment 3.3, decision 2: "A posted payment that left a household account for a card and is not yet identified counts against
 * Surplus in full, once."
 *
 * Invented household (acceptance harness): as of Wed 2026-10-14, pay period Oct 9-22, pay 1,400 already received, Budget
 * Groceries 300 + Restaurants 100 = 400. Bills held 1,000 before any card payment, Spending 0. One card: minimum 70, unpaid,
 * due Oct 14; one 80 grocery purchase on Oct 12.
 *
 * Hand arithmetic (from those inputs, not read back from Atlas):
 *   Budget still to spend: 400 - 80 bought                             = 320
 *   World 1, no card payment: available now 1,000 - 70 - 320 - 80       = 530
 *   World 2, a 105 debit from Bills on Oct 13, no note, no receipt on any card: available now withheld; Surplus and Balance
 *            After Deductions 105 lower than world 1, once. World 1 is 1,400 - 400 Budget = 1,000: the card holds the larger of
 *            its 80 purchase and its 70 minimum, and that 80 is already inside the Budget. World 2 is 1,000 - 105 = 895.
 *   World 3, the same 105 with a note naming the card: Bills 895; it pays the 70, then 35 of the 80, so 45 is held:
 *            895 - 0 - 320 - 45                                         = 530
 * No spending permission, weekly cap or sweep comes from the unnamed payment.
 */
const assert = require('node:assert/strict');
const L = require('./switch-guard-lib');
const { withInventedCards, loadStackPage } = L;
const H = L.H;
const opening = require('../fixtures/card-coverage-opening');
const { date } = require('./household');
const { observation } = require('./replay');

const DAY = 5, BILLS = 1000, PAYMENT = 105;

async function read(paid, notes) {
  const w = H.baseWorld(date(DAY));
  w.accounts.push({ id: 'travelvisa', providerId: 9004, role: 'revolving-credit', collection: 'debts', label: 'Invented card', value: 400 });
  w.accounts.find(a => a.id === 'chequing-a').value = BILLS - paid;
  w.accounts.find(a => a.id === 'chequing-b').value = 0;
  w.debts = withInventedCards(w.asOf, [{ id: 'travelvisa', label: 'Invented card', structure: 'Revolving', balance: 400,
    pending: 0, secured: false, rate: 0, limit: 1000, statementCloseDay: 9 }]);
  w.obligations = [{ id: 'travelvisa-minimum', label: 'Invented minimum', debtId: 'travelvisa', effect: 'payment', frequency: 'once',
    date: date(DAY), amount: 70, payingAccount: 'chequing-a', confidence: 'confirmed' }];
  w.planPatch = plan => { plan.cardPurchaseCoverage = { rule: 'aggregate-per-card-per-pay-period', ...opening(date(0)) }; };
  w.transactions.push(H.lm({ date: date(0), amount: -1400, account: 'chequing-a', payee: 'Invented employer', category: 'Payroll' }));
  w.transactions.push(H.lm({ date: date(3), amount: 80, account: 'travelvisa', providerAccountId: 9004, category: 'Groceries', payee: 'Invented grocer' }));
  if (paid) w.transactions.push(H.lm({ date: date(4), amount: paid, account: 'chequing-a', category: 'Transfer', payee: 'AB123 TFR-TO C/C', ...(notes ? { notes } : {}) }));
  H.productionOpening(w);
  const payload = H.rawPayload(w);
  payload.manual_accounts = [];
  for (const account of payload.plaid_accounts) account.last_fetch = w.asOf + 'T12:00:00Z';
  const result = await observation(73, DAY, [], undefined, { asOf: w.asOf, data: H.canonicalOf(w, H.planOf(w)), payload,
    identity: H.identityOf(w), accountMap: H.accountMapOf(w) });
  assert.ok(result.qualified, 'the invented observation qualifies');
  const page = await loadStackPage({ data: result.data });
  assert.equal(page.status(), 'rendered', 'the Stack page renders');
  const advice = page.context().recommendation;
  return { advice, active: advice.payPeriodViews.find(view => view.role === 'active') };
}

async function proveUnnamedPaymentWithholdsAvailableNow() {
  const plan = view => [view.stackSummary.surplus.amount, view.balanceAfterDeductions];
  const plain = await read(0);
  assert.equal(plain.active.fromTodayFunding.availableNow, 530, 'no card payment: 1,000 - 70 - 320 - 80 = 530');
  assert.deepEqual(plan(plain.active), [1000, 1000], 'no card payment: 1,400 - 400 = 1,000');

  const { advice, active } = await read(PAYMENT);
  assert.equal(advice.cardPurchaseCoverage.unassignedPaymentPeriod, date(0), 'the world holds one payment tied to no card');
  assert.equal(active.fromTodayFunding.availableNow, null, 'one unnamed 105: available now is withheld');
  assert.equal(active.fromTodayFunding.status, 'unavailable', 'and says so');
  assert.deepEqual(plan(active), [895, 895], 'Surplus and Balance After Deductions: 1,000 - 105 = 895, once and never blank');
  assert.equal(advice.defaultView.balanceAfterDeductions, 895, 'the default view reprints the same 895');
  const alloc = advice.paydayAllocation;
  assert.deepEqual([advice.weekly, alloc.weeklyCap, alloc.spendPermission, alloc.supportedAllowance, active.paydaySweep,
    active.fromTodayFunding.contribution].map(value => value ?? null), [null, null, null, null, null, null],
  'no weekly cap, spending permission, sweep or proposal comes from the unnamed payment');

  const named = await read(PAYMENT, 'card payment: Travel Visa ...9999');
  assert.equal(named.active.fromTodayFunding.availableNow, 530, 'the 105 named: 895 - 320 - 45 = 530');
}

module.exports = { proveUnnamedPaymentWithholdsAvailableNow };
