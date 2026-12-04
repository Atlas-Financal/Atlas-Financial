'use strict';
// Rule 17 (Grok Bot, 2026-12-04): a debit lands under Other Spending only after it has failed every pairing rule, and a
// transfer between the household's own accounts whose other side has not posted stays neutral and unconfirmed in its held
// term. Invented ledger rows; the expected placements are hand-worked, not read back from Forecast.
const assert = require('node:assert/strict');
const { date, world } = require('./household');
const { observation } = require('./replay');
const { loadStackPage } = require('../lib/budget-page-harness');

async function place(rows) {
  const seed = 73, day = 5;
  const event = { start: day, rows: rows.map(row => ({ ...row, when: day, sync: day })),
    entries: rows.filter(row => !row.pending).map(({ id, key, cents }) => ({ id, key, cents, day })) };
  const input = world(seed, day, [event]);
  input.data.plan.obligations.find(row => row.id === 'sim-card-minimum').amount = 20;
  const { data, qualified } = await observation(seed, day, [event], undefined, input);
  assert.ok(qualified);
  const page = await loadStackPage({ data, periods: { monthly: [] } });
  assert.equal(page.status(), 'rendered');
  const view = page.context().recommendation.payPeriodViews.find(v => v.role === 'active');
  const other = view.householdBudget.find(row => row.id === 'other-spending');
  return {
    inOther: Array.from(other?.recon || [], row => row).filter(row => row.reclassifiedCashDebit === true).map(row => row.amount),
    held: Array.from(view.heldOutflowsToConfirm?.recon || [], row => row.amount),
    heldTerm: view.predictedEndingBalanceTerms?.heldOutflowSpending ?? 0,
    packet: JSON.stringify(data.liveOverlay.currentPeriodActuals),
    date: date(day),
  };
}

async function proveUnassignedCashPairingGuards() {
  // Control: a plain posted debit nothing pairs counts once under Other Spending and is not a held term.
  const plain = await place([{ id: 772101, key: 'bills', cents: 6200, label: 'Transfer', payee: 'Invented recipient' }]);
  assert.deepEqual([plain.inOther, plain.heldTerm], [[62], 0], 'the unpaired debit is a single Other Spending line item');

  // An own-account transfer whose other side has not posted is neutral and unconfirmed: held, never Other Spending.
  const own = await place([{ id: 772102, key: 'bills', cents: 6200, label: 'Payment, Transfer', payee: 'ZZ123 TFR-TO FAKE-WEEK-1111' }]);
  assert.deepEqual([own.inOther, own.heldTerm], [[], 62], 'the own-account transfer with an unposted other side stays held');
  assert.deepEqual(own.held, [62]);

  // A debit that pairs to a card payment (a real card-side credit of the same amount) never lands in Other Spending.
  const paired = await place([
    { id: 772103, key: 'bills', cents: 6200, label: 'Payment, Transfer', payee: 'Invented payment', notes: 'card payment: Travel Visa' },
    { id: 772104, key: 'card', cents: -6200, label: 'Credit Card Payment', payee: 'PAYMENT - THANK YOU' },
  ]);
  assert.deepEqual([paired.inOther, paired.heldTerm], [[], 0], 'the paired card payment is Credit, not Other Spending');

  // Atlas keeps no bank description for a moved row in the packet; the ledger keeps the original.
  assert.doesNotMatch(plain.packet, /Invented recipient/);
}

module.exports = { proveUnassignedCashPairingGuards };
if (require.main === module) proveUnassignedCashPairingGuards().catch(error => { console.error(error); process.exitCode = 1; });
