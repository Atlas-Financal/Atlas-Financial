'use strict';
// Invented payer receipt. A posted $25 Bills debit proved under Credit Card Payment
// keeps Paid back, the minimum tick and still-owed after a category-only edit.
// The ledger note is not the authority: it can vanish, and a never-proved row stays unconfirmed.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { test } = require('node:test');
const Forecast = require('../public/forecast');
const Live = require('../scripts/live-plan');
const Memory = require('../scripts/server-observation-memory');
const Observe = require('../scripts/provider-observe');
const { world } = require('./fixtures/card-coverage-aggregate-world');
const { withInventedCards } = require('./lib/invented-card-evidence');
const { loadStackPage } = require('./lib/budget-page-harness');
const Savings = require('./test-savings-link-foundation');

const DAY = '2026-09-20';
const PRIOR = '2026-09-18';

function ledger(editPayment) {
  const purchase = (amount, id, payee) => ['card', amount, amount === 80 ? PRIOR : DAY, 'purchase', {
    id, payee, original_name: payee,
  }];
  const rows = [
    purchase(80, 101, 'Invented grocer'),
    purchase(37, 103, 'Invented market'),
    ['bills', 25, DAY, 'cash', { id: 104, notes: 'card payment: Travel Visa', original_name: 'TFR-TO C/C' }],
  ];
  return world(rows, { edit(x) {
    // Owner ruling 2026-12-18 (card-evidence setup, TL-confirmed Dec 19): the roster cards this world does not declare carry
    // invented known-zero balances. The subject here is one card's payment, not missing cards; declared cards are untouched.
    x.data.debts = withInventedCards(x.asOf, x.data.debts);
    x.payload.accounts.forEach(account => { account.last_fetch = DAY + 'T17:00:00Z'; });
    x.payload.pendingCoverage = { ...x.payload.pendingCoverage, truncated: false };
    if (editPayment) editPayment(x.payload.transactions.find(tx => tx.id === 104), x);
  }});
}

function proved(x, proofs) {
  return Live.fromObservation({ ...x, ...(proofs ? { provedPayerReceipts: proofs } : {}) });
}

async function publish(x, proofs) {
  const observed = proved(x, proofs);
  const page = await loadStackPage({ data: observed.data });
  assert.equal(page.status(), 'rendered');
  const ctx = page.context();
  const view = ctx.recommendation.payPeriodViews.find(item => item.start === page.selectedKey());
  const line = view.stackSummary.credit.lines.find(item => item.id === 'travelvisa');
  const water = page.sandbox.StackWaterfall.html(ctx, { creditOpen: true });
  const tile = page.blockHtml('credit');
  const row = tile.split('<li>').find(item => item.includes('data-stack-sheet="card:travelvisa"'));
  const drop = water.split('</li>').find(item => item.includes('data-debt-id="travelvisa"'));
  return { observed, view, line, water, tile, row, drop,
    payer: observed.data.liveOverlay.currentPeriodActuals.transactions.find(tx => tx.amount === 25
      && tx.atlasAccountId === 'chequing-a') };
}

function proofOf(observed) {
  const list = Forecast.nextProvedPayerReceipts(observed.data.liveOverlay.currentPeriodActuals.transactions, []);
  const proof = list.find(item => item.amountCents === 2500 && item.cardId === 'travelvisa');
  assert.ok(proof, 'the posted $25 receipt is proved for Travel Visa');
  assert.match(proof.coverageRef, /^pc-[a-f0-9]{24}$/);
  assert.equal(Object.hasOwn(proof, 'id'), false);
  assert.equal(proof.account, 'chequing-a');
  assert.equal(proof.trust, 'calculated');
  return proof;
}

function groceriesSpent(view) {
  const row = (view.householdBudget || []).find(item => item && item.id === 'groceries');
  assert.ok(row, 'Groceries is on the budget');
  return row.spent;
}

function assertKeepsPayment(page) {
  assert.equal(page.line.target.amount, 117);
  assert.equal(page.line.paidBack.amount, 25);
  assert.equal(page.line.paidToward.amount, 25);
  assert.equal(page.line.stillToPayBack.amount, 92);
  assert.equal(page.line.minimumCovered.value, true);
  // The rows print no check and no "Left" (owner, Dale, 2026-12-02): the published coverage and $92 stay on the line above.
  assert.equal(page.row.includes('Minimum covered'), false);
  // #2281 (b): the row prints proved repayment of current spending over spent. The $25 payment is proved onto the card (published Paid back, above)
  // but not against a current purchase, so the row reads a dash over the published $117 spent (it read +$25 / $117 before); the $25 does not print.
  assert.equal(page.row.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim(), 'Invented travelvisa $517 $25 / $117');
  // The row prints the real posted payment the ledger note proves (D21 example A, accepted into seal 2: the posted bank
  // payment is shown; 3.6: a known amount prints as itself). It read a dash while repayment of current spending was unproved.
  assert.match(page.row, /\$25/);
  assert.ok(page.drop, 'the waterfall lists the card');
  // Owner rule 8 / answer 3 (Credit rows show paid / total, no Minimum, no Left): the dropdown row prints the paid / total pair, not
  // the minimum-paid and minimum spans it printed before. Hand: paid 25 of the 117 spent. The minimum tick stays proved in the engine just below.
  assert.match(page.drop.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim(), /(^| )Invented travelvisa \$25 \/ \$117$/);
  assert.doesNotMatch(page.drop, /Left|Minimum|\$92/);
  // BUILD 7 (OD-052, OD-057): the carried receipt counts once in the head (by hand: $25 paid back of the $117
  // target; $92 still to pay back), and the Surplus still takes the deduction. Since D3c the dropdown row and
  // the Credit line print the planned repayment instead: the $25 payment covers the $25 minimum in full.
  const s = page.view.stackSummary;
  assert.equal(s.credit.totals.paidBack.amount, 25);
  assert.equal(s.credit.totals.target.amount, 117);
  // The head prints the current-spending totals; withheld here, it is one dash (it read $25 / $117, the published paid back over target above).
  assert.equal(s.credit.totals.currentRepaid.amount, null);
  // Amendment 3.6 (display only) and R31 (no dash in a current-period Credit header): the head prints the rows' paid / spent pair, $25 / $117 here
  // (the other four cards print $0 / $0). The engine's current-spending totals above stay withheld (null).
  assert.match(page.tile.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' '), /^ ?Credit paid back \/ spent this pay period \$25 \/ \$117 /);
  assert.equal(s.creditBreakdown.stillToPayBack.amount, 92);
  assert.equal(s.credit.totals.minimumsPaid.amount, 25);
  assert.equal(s.credit.totals.minimumsDue.amount, 25);
  assert.equal(s.credit.totals.minimumsPaidCapped.amount, 25);
  assert.equal(s.surplus.terms.credit, s.creditBreakdown.total);
}

test('a proved $25 payment keeps Paid back, the minimum tick and $92 still owed after the category changes', async () => {
  const control = await publish(ledger());
  const proof = proofOf(control.observed);
  assert.equal(control.payer.provedPayerReceipt, undefined);
  assertKeepsPayment(control);
  const edited = await publish(ledger(tx => { tx.category_name = 'Groceries'; }), [proof]);
  assertKeepsPayment(edited);
  assert.equal(edited.payer.categoryLabel, 'Groceries');
  assert.equal(edited.payer.cardPaymentNoteDestination, 'travelvisa');
  assert.equal(edited.payer.provedPayerReceipt.coverageRef, proof.coverageRef);
  assert.equal(edited.view.stackSummary.surplus.amount, control.view.stackSummary.surplus.amount);
  assert.equal(groceriesSpent(edited.view), groceriesSpent(control.view));
  assert.equal(groceriesSpent(edited.view), 117);
});

test('removing the note after the receipt was proved still counts it', async () => {
  const proof = proofOf(proved(ledger()));
  const kept = await publish(ledger(tx => { tx.notes = null; }), [proof]);
  assertKeepsPayment(kept);
  assert.equal(kept.payer.cardPaymentNoteDestination, undefined);
  assert.equal(kept.payer.categoryLabel, 'Credit Card Payment');
  const both = await publish(ledger(tx => { tx.notes = null; tx.category_name = 'Groceries'; }), [proof]);
  assertKeepsPayment(both);
  assert.equal(both.payer.cardPaymentNoteDestination, undefined);
  assert.equal(both.payer.categoryLabel, 'Groceries');
});

test('a never-proved recategorized row stays unconfirmed, and a provider-supplied list does not count', async () => {
  const proof = proofOf(proved(ledger()));
  const never = await publish(ledger(tx => { tx.category_name = 'Groceries'; }));
  assert.equal(never.line.paidBack.amount, null); // 3.1-1: a possible payment (card note, Groceries category) is unproved: a dash, zero only when verified
  assert.equal(never.line.stillToPayBack.amount, 117);
  assert.equal(never.line.minimumCovered.value, false);
  assert.equal(never.row.includes('aria-label="Minimum covered'), false);
  assert.equal(never.payer.cardPaymentNoteDestination, 'travelvisa');
  assert.equal(never.payer.provedPayerReceipt, undefined);
  const injected = ledger(tx => { tx.category_name = 'Groceries'; });
  injected.payload.provedPayerReceipts = [proof];
  const ignored = await publish(injected);
  assert.equal(ignored.line.paidBack.amount, null); // 3.1-1, as above
  assert.equal(ignored.payer.provedPayerReceipt, undefined);
  const moved = await publish(ledger(tx => { tx.category_name = 'Groceries'; tx.amount = 26; }), [proof]);
  const shifted = moved.observed.data.liveOverlay.currentPeriodActuals.transactions.find(tx => tx.amount === 26);
  assert.equal(moved.line.paidBack.amount, null); // 3.1-1, as above
  assert.equal(shifted.provedPayerReceipt, undefined);
});

test('a conflicting second card counts the proved receipt toward nothing', async () => {
  const proof = proofOf(proved(ledger()));
  const page = await publish(ledger(tx => { tx.notes = 'card payment: TD Cash Back Visa'; }), [proof]);
  assert.equal(page.line.paidBack.amount, 0);
  assert.equal(page.view.stackSummary.credit.lines.find(item => item.id === 'cashback').paidBack.amount, null); // 3.1-1: no feed for this card, so its paid back is unknown (the row prints $0 by 3.6, display only)
  assert.equal(page.payer.provedPayerReceipt.cardId, 'travelvisa');
  assert.equal(page.line.stillToPayBack.amount, 117);
  assert.equal(page.line.minimumCovered.value, false);
});

test('a reversal still removes the proved payment', async () => {
  const proof = proofOf(proved(ledger()));
  const page = await publish(ledger((tx, source) => {
    tx.category_name = 'Groceries';
    source.payload.transactions.push({ ...tx, id: 109, amount: -25, category_name: 'Credit Card Payment',
      notes: 'card payment: Travel Visa' });
  }), [proof]);
  assert.equal(page.line.paidBack.amount, null);
  assert.equal(page.line.paidBack.trust, 'unavailable');
  assert.ok(page.line.paidBack.reasons.includes('payment-direction-unresolved'));
  assert.equal(page.line.stillToPayBack.amount, null);
  assert.equal(page.line.minimumCovered.value, 'unknown');
  // BUILD 7: the reversal withholds the head's paid side and the Credit line's paid figure (dashes), never $0.
  assert.equal(page.view.stackSummary.credit.totals.paidBack.amount, null);
  assert.equal(page.view.stackSummary.creditBreakdown.stillToPayBack.amount, null);
  // #2281 (b): the head prints the withheld current-spending totals as one dash (it printed a dash over the target before).
  // 3.6 / R31: the head prints $0 for the withheld paid side over the $117 spent (display only); the engine's paid side above stays null.
  assert.match(page.tile.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' '), /^ ?Credit paid back \/ spent this pay period \$0 \/ \$117 /);
  assert.equal(page.view.stackSummary.credit.totals.minimumsPaidCapped.amount, null);
});

test('restoring the category return ahead of the proved receipt drops Paid back', async () => {
  const proof = proofOf(proved(ledger()));
  const file = path.join(__dirname, '..', 'public', 'forecast.js');
  const { readForecastSource } = require('./lib/engine-source');
  const source = readForecastSource(file);
  const anchor = '    const proof = provedPayerReceiptMatches(tx);\n    if (proof) {\n      if (provedPayerReceiptDisagrees(tx, proof)) {';
  assert.equal(source.split(anchor).length, 2);
  const read = fs.readFileSync;
  fs.readFileSync = function (target, ...rest) {
    if (path.resolve(String(target)) !== path.resolve(file)) return read.call(this, target, ...rest);
    return source.replace(anchor,
      'if ((!payment && !transfer) || [tx.atlasAccountId, tx.account, tx.accountId].some(isStackCreditLine)) return null;\n    ' + anchor);
  };
  try {
    const page = await publish(ledger(tx => { tx.category_name = 'Groceries'; }), [proof]);
    assert.equal(page.line.paidBack.amount, null); // 3.1-1, as above
    assert.equal(page.line.stillToPayBack.amount, 117);
    assert.equal(page.line.minimumCovered.value, false);
    assert.equal(page.row.includes('aria-label="Minimum covered'), false);
  } finally {
    fs.readFileSync = read;
  }
});

test('clearing the category after the receipt was proved still counts it', async () => {
  const proof = proofOf(proved(ledger()));
  const page = await publish(ledger(tx => { tx.category_name = null; tx.category_id = null; }), [proof]);
  assertKeepsPayment(page);
  assert.equal(page.payer.categoryLabel, null);
  assert.equal(page.payer.provedPayerReceipt.cardId, 'travelvisa');
});

test('a two-card note or an unknown card name counts the proved receipt toward nothing', async () => {
  const proof = proofOf(proved(ledger()));
  for (const notes of ['card payment: Travel Visa; card payment: MBNA', 'card payment: Not A Real Card']) {
    const page = await publish(ledger(tx => { tx.notes = notes; }), [proof]);
    assert.equal(page.line.paidBack.amount, 0, notes);
    assert.equal(page.line.paidBack.trust, 'estimated', notes);
    assert.ok(page.line.paidBack.reasons.includes('card-payment-destination-unconfirmed'), notes);
    assert.equal(page.payer.provedPayerReceipt.cardId, 'travelvisa');
    assert.equal(page.line.minimumCovered.value, false);
  }
});

function withPowerBill(linked) {
  return ledger((tx, source) => {
    if (linked) { tx.notes = null; tx.recurring_id = 777; }
    const identity = structuredClone(source.identity);
    identity.rules.push({
      eventId: 'invented-power',
      payeePatterns: [],
      atlasAccountId: 'chequing-a',
      direction: 'debit',
      requiredCurrency: 'cad',
      requiredPostingEvidence: 'posted',
      postingDateRule: 'covers-early-or-due-on-or-before-posting',
      lunchMoneyCategoryIds: [{ id: '7770001', name: 'Invented Power Bill' }],
      ...(linked ? { lunchMoneyRecurringIds: ['777'] } : {}),
    });
    source.identity = identity;
    source.data.plan.bills.push({
      id: 'invented-power', label: 'Invented power', frequency: 'monthly', day: 20,
      amount: 25, confidence: 'confirmed', householdObligation: true, payingAccount: 'chequing-a',
    });
    tx.category_id = 7770001;
    tx.category_name = 'Invented Power Bill';
  });
}

test('a proved receipt is not also a paid bill', async () => {
  const proof = proofOf(proved(ledger()));
  const open = await publish(withPowerBill());
  // 3.1-1 / D21(d) (zero only when verified, the dash accepted): the unproved $25 is a possible card payment, so the
  // card's paid back is a dash, not 0.
  assert.equal(open.line.paidBack.amount, null);
  const held = await publish(withPowerBill(), [proof]);
  assert.equal(held.view.stackSummary.bills.paid, 0);
  assert.equal(held.line.paidBack.amount, 25);
  assert.equal(held.line.paidBack.trust, 'calculated');
  assert.equal(held.observed.report.representedEventCandidates.some(row => row && row.id === 'invented-power'), false);
  assert.equal(held.payer.provedPayerReceipt.cardId, 'travelvisa');
  // Control without the proof: the $25 sits in the power bill's ledger category and its note names a card, not the bill. D24: a tick needs the
  // bill's own item note, a recurring link or an earlier payment of its own; a category alone never ticks. So the bill stays due with its whole
  // 25 held, and nothing is paid. (The old control read 25 paid, from the category.)
  assert.equal(open.view.stackSummary.bills.paid, 0);
  assert.equal(open.view.stackSummary.bills.other, 25);
  const ticksPower = result => result.observed.report.representedEventCandidates.some(row => row && row.id === 'invented-power');
  assert.equal(ticksPower(open), false);
  // The same debit with the bill's own recurring link does tick it, so the 0 above comes from the missing tie and not from a bill that can never be paid.
  const linked = await publish(withPowerBill(true));
  assert.equal(linked.view.stackSummary.bills.paid, 25);
  assert.equal(linked.view.stackSummary.bills.other, 25);
  assert.equal(ticksPower(linked), true);
});

test('a proved receipt is not also a savings-item charge', () => {
  const x = Savings.fixture();
  const input = { provider: 'lunchmoney', payload: x.payload, accountMap: x.map, data: x.data,
    identity: { rules: [] }, fetchedAt: x.payload.fetchedAt };
  const open = Observe.observe(input).currentPeriodActuals;
  assert.equal(open.savingsLinks.evidence[0].state, 'posted');
  assert.equal(open.savingsLinks.evidence[0].direction, 'charge');
  const row = open.transactions.find(tx => tx.amount === 12.34);
  const proof = { coverageRef: row.coverageRef, account: 'chequing-a', amountCents: 1234,
    cardId: 'travelvisa', trust: 'calculated' };
  const held = Observe.observe({ ...input, provedPayerReceipts: [proof] }).currentPeriodActuals;
  assert.equal(held.savingsLinks.evidence.some(item => item.direction === 'charge'), false);
  const stamped = held.transactions.find(tx => tx.coverageRef === row.coverageRef);
  assert.equal(stamped.provedPayerReceipt.cardId, 'travelvisa');
  assert.equal(Forecast.classifyCurrentPeriodTransaction(stamped, x.data.plan, {
    packet: held, currentPeriodActuals: held,
  }).kind, 'card-payment');
});

test('the same amount on another account or another row does not inherit the proof', async () => {
  const proof = proofOf(proved(ledger()));
  const otherAccount = {
    accountRole: 'household-cash', atlasAccountId: 'chequing-b', account: 'chequing-b',
    amount: 25, currency: 'cad', categoryLabel: 'Groceries', coverageRef: proof.coverageRef,
  };
  assert.equal(Forecast.payingSidePayment({ ...otherAccount, provedPayerReceipt: proof }), null);
  assert.equal(Forecast.carriedPayerReceipt(otherAccount, [proof]), null);
  const otherRow = {
    accountRole: 'household-cash', atlasAccountId: 'chequing-a', account: 'chequing-a',
    amount: 25, currency: 'cad', categoryLabel: 'Groceries', coverageRef: 'pc-' + 'ab'.repeat(12),
  };
  assert.equal(Forecast.payingSidePayment({ ...otherRow, provedPayerReceipt: proof }), null);
  assert.equal(Forecast.carriedPayerReceipt(otherRow, [proof]), null);
  const page = await publish(ledger((tx, source) => {
    source.payload.transactions.push({ ...tx, id: 110, category_name: 'Groceries', notes: null });
  }), [proof]);
  assert.equal(page.line.paidBack.amount, 25);
  const second = page.observed.data.liveOverlay.currentPeriodActuals.transactions
    .find(tx => tx.amount === 25 && tx.categoryLabel === 'Groceries');
  assert.ok(second);
  assert.notEqual(second.coverageRef, proof.coverageRef);
  assert.equal(second.provedPayerReceipt, undefined);
});

test('observation memory keeps a proved receipt and rejects a note stuffed into one', () => {
  const proof = proofOf(proved(ledger()));
  const x = ledger();
  const payload = { ...x.payload, categories: x.payload.categories || [], tags: x.payload.tags || [],
    provedPayerReceipts: [proof] };
  const projected = Memory.sourceInputs(payload);
  assert.deepEqual(projected.provedPayerReceipts, [proof]);
  const without = { ...x.payload, categories: [], tags: [] };
  assert.equal(Object.hasOwn(Memory.sourceInputs(without), 'provedPayerReceipts'), false);
  assert.throws(() => Memory.sourceInputs({ ...without, provedPayerReceipts: [{ ...proof, notes: 'card payment: Travel Visa' }] }),
    /observation-input-invalid/);
  assert.throws(() => Memory.sourceInputs({ ...without, provedPayerReceipts: [{ ...proof, coverageRef: 'tx-1' }] }),
    /observation-input-invalid/);
  const again = proved(ledger(tx => { tx.category_name = 'Groceries'; tx.notes = null; }), projected.provedPayerReceipts);
  const kept = Forecast.nextProvedPayerReceipts(again.data.liveOverlay.currentPeriodActuals.transactions, projected.provedPayerReceipts);
  assert.equal(kept.find(item => item.amountCents === 2500).cardId, 'travelvisa');
});
