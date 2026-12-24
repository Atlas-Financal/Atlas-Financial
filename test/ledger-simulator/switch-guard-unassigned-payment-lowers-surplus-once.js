'use strict';
/* Switch guard (GUARD-B4, from DEF1's trialled proposal). Covers the MONEY of AFTER-THE-SWITCH item (B), "packet omits
 * unassignedPayments": a card payment tied to no card lowers Surplus once on the page, the page publishes that term, and the
 * assistant packet never prints a Surplus the page does not. The deferred suites of item B (test-stack-summary-surplus.js,
 * test-packet-pay-period-total-terms.js, test-card-payment-no-identity-listed-once.js) name this guard in their records.
 *
 * Invented household: switch-guard set C (switch-guard-cases-c.js): pay 1,400, Budget hold 400, no bills, no mortgage;
 * card A (travelvisa) minimum 25 and card B (cashback) minimum 30, both due Oct 13, both unpaid. As-of Oct 14, period Oct 9-22.
 *
 * Hand arithmetic (written from those inputs, not read back from Atlas):
 *   World 1, no unassigned payment.
 *     Credit deduction = 25 + 30                                      =   55
 *     Surplus = income - bills - household - mortgage - credit
 *             = 1400   - 0     - 400       - 0        - 55            =  945
 *     No unassignedPayments term (nothing is tied to no card).
 *     Packet current-period stackSurplus: 945, terms income 1400, household 400, credit 55.
 *   World 2, one 43 debit from the Bills account naming no card, and a 43 receipt on each card the same day. Two candidate
 *   cards for one payment: it counts toward neither (OD-044), so both minimums stay unpaid (credit still 25 + 30 = 55), and
 *   "a payment tied to no card lowers Surplus once" (SWITCH2b ruling):
 *     Surplus = 1400 - 0 - 400 - 0 - 55 - 43 = 945 - 43                =  902
 *     Published unassignedPayments term                               =   43
 *     Check: 902 + 43 = 945 (the 43 is taken once, not twice: 945 - 2 x 43 = 859 would be a double count).
 *     Packet: the current-period Surplus is either withheld or the page figure 902; never any other figure.
 *
 * Breaks this guard was shown red under (GUARD-B4 LOG, product restored byte for byte each time):
 *   B1 the unassigned payment is dropped from the Surplus terms (page Surplus 945, high by 43);
 *   B2 the published unassignedPayments term reads $1 high (44);
 *   B3b the packet's Surplus reads $1 high, cent-exact (946).
 */
const assert = require('node:assert/strict');
const C = require('./switch-guard-cases-c');
const Assistant = require('../../scripts/assistant-packet');

// The packet's current-period Surplus when it publishes one (status ok), else null (withheld).
function packetSurplus(data) {
  const totals = Assistant.buildPacket({ data, periods: null, questionsMarkdown: '' }).forecast.payPeriodTotals;
  if (!totals || totals.status !== 'ok' || !Array.isArray(totals.periods)) return null;
  const current = totals.periods.find(p => p.role === 'current' && p.offset === 0);
  return current && current.stackSurplus && current.stackSurplus.status === 'ok' ? current.stackSurplus : null;
}

// The current period's published Surplus term for payments tied to no card (absent when there is none).
function publishedUnassigned(rendered) {
  const period = rendered.page.context().recommendation.defaultView.calendarPeriods[0];
  return period.stackSummary.surplus.unassignedPayments;
}

async function proveUnassignedPaymentLowersSurplusOnce() {
  // World 1: nothing unassigned. Surplus 1400 - 400 - (25 + 30) = 945.
  const plainData = await C.read(5, [C.A(0), C.B(0)]);
  const plain = await C.render(plainData);
  assert.equal(plain.surplus, 945, 'no unassigned payment: Surplus 1400 - 400 - 55 = 945');
  assert.equal(publishedUnassigned(plain), undefined, 'no unassigned payment: no unassigned-payments term is published');
  const p1 = packetSurplus(plainData);
  assert.ok(p1, 'the packet publishes the current Surplus when nothing is unassigned');
  assert.equal(p1.amount, 945, 'the packet Surplus is the page Surplus, 945');
  assert.deepEqual([p1.terms.income, p1.terms.household, p1.terms.credit], [1400, 400, 55], 'the packet terms are the hand terms');

  // World 2: one 43 payment tied to no card. Surplus 945 - 43 = 902, the term is 43, taken once.
  const unassignedData = await C.read(5, [C.A(0), C.B(0)], { ambiguous: 43 });
  const unassigned = await C.render(unassignedData);
  assert.equal(unassigned.surplus, 902, 'a 43 payment tied to no card lowers Surplus once: 945 - 43 = 902');
  assert.equal(publishedUnassigned(unassigned), 43, 'the published unassigned-payments term is the 43 payment');
  const p2 = packetSurplus(unassignedData);
  assert.ok(p2 === null || p2.amount === 902, 'the packet withholds Surplus or prints the page figure 902, never another figure: ' + JSON.stringify(p2));
}

module.exports = { proveUnassignedPaymentLowersSurplusOnce };
