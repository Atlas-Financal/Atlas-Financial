'use strict';
// Credit stack, Dale 2026-12-09 (Grok Bot's ledger answer, rule 17; Dot's FINISH on #2307): the stack measures card
// spending not yet paid back. A card with known spending and no paying-side debit publishes a KNOWN ZERO repaid
// (estimated: never surer than the paying-side total, which only says "no confirmed payment") only when the period's
// payment evidence is complete AND every outgoing Bills debit in the window, posted or pending, whatever its category, is
// accounted for: an authoritative card note assigns it to another card, or Lunch Money marks it reviewed (the observer's
// literal savingsSpendReviewUncertain === false; a missing bit is not reviewed). Reviewed is not repayment proof. Invented
// data only: a 40 purchase, debits of 12 and 20.
const assert = require('node:assert/strict');
const Live = require('../../scripts/live-plan');
const { loadStackPage } = require('../lib/budget-page-harness');
const identity = { rules: [], billPaymentPayees: [] };
const registry = require.resolve('../../docs/connectivity/transaction-identity.json');
const worldPath = require.resolve('../fixtures/card-coverage-aggregate-world');
const backfill = require.resolve('../fixtures/card-backfill-data');
const DAY = '2026-10-06';
const purchase = ['card', 40, '2026-10-03', 'purchase'];
const named = { payee: 'AB123 TFR-TO C/C', original_name: 'AB123 TFR-TO C/C', category_name: 'Transfer', notes: 'card payment: Travel Visa' };
const unnamed = { payee: 'AB123 TFR-TO C/C', original_name: 'AB123 TFR-TO C/C', category_name: 'Transfer' };
const grocer = { payee: 'Corner Grocer', original_name: 'Corner Grocer', category_name: 'Groceries' };
const receipt = { payee: 'PAYMENT - THANK YOU', original_name: 'PAYMENT - THANK YOU', category_name: 'Transfer' };
const unreviewed = { status: 'cleared' };
const pending = { is_pending: true, status: 'pending' };
function loadWorld() {
  const modules = [registry, backfill, worldPath];
  const prior = modules.map(id => require.cache[id]);
  require.cache[registry] = { id: registry, loaded: true, exports: identity };
  try { return require(worldPath).world; }
  finally {
    modules.forEach((id, i) => { if (prior[i]) require.cache[id] = prior[i]; else delete require.cache[id]; });
  }
}
// linked: the observation carries a savings-link block, so the real observer emits the reviewed bit on every row (reviewed
// rows false, unreviewed true). An unlinked observation emits no bit at all.
async function read(world, rows, extra = {}) {
  const { linked = true, mutate, proofs, card = 'travelvisa', ...worldOptions } = extra;
  const input = world(rows, { asOf: DAY, minimumDate: worldOptions.minimumDate || '2026-09-25', identity, ...worldOptions, edit(candidate) {
    if (!worldOptions.minimumDate) candidate.data.plan.obligations.length = 0;
    if (linked) candidate.accountMap.savingsLinks = { version: 3, anchorRevision: 1, links: [{ categoryId: 'invented-category',
      goalRef: { kind: 'commitment', id: 'near' }, occurrenceDate: '2026-10-21', effectiveFrom: '2026-10-02', effectiveThrough: '2026-10-31' }] };
    if (mutate) mutate(candidate);
    for (const account of candidate.payload.accounts)
      account.last_fetch = account.plaid_last_successful_update = account.updated_at = account.balance_last_update = DAY + 'T17:00:00Z';
  } });
  if (proofs) input.provedPayerReceipts = proofs;
  const { data } = Live.fromObservation(input);
  const page = await loadStackPage({ data });
  assert.equal(page.status(), 'rendered');
  const view = page.context().recommendation.payPeriodViews.find(row => row.role === 'active');
  const line = view.stackSummary.credit.lines.find(row => row.id === card);
  assert.ok(line, 'the Credit stack lists the card');
  return line;
}
const repaid = line => [line.currentPurchaseRepayment.amount, line.currentPurchaseRepayment.trust];
async function proveNoPaymentIsAKnownZero() {
  const world = loadWorld();
  const zero = line => assert.deepEqual([...repaid(line), [...line.currentPurchaseRepayment.reasons]], [0, 'estimated', []]);
  const withheld = line => assert.deepEqual(repaid(line), [null, 'unavailable']);

  // No outgoing Bills debit at all: a complete read needs no bit. Never surer than the paying-side total.
  const quiet = await read(world, [purchase], { linked: false });
  assert.deepEqual([quiet.spent.amount, quiet.spent.trust], [40, 'calculated'], 'known spending');
  zero(quiet);
  assert.equal(quiet.currentPurchaseRepayment.trust, quiet.paidBack.trust, 'the zero is never surer than the paying-side total');

  // 3.3 item 3: unsorted everyday items sit in Other spending. An ordinary-category or
  // uncategorised Bills debit with no card identity is spending, not a candidate card payment, so reviewed or not, posted or pending, it hides
  // nothing: the card's repaid stays the known zero (estimated). (The 2026-12-09 rule that an unreviewed debit withheld it is superseded.)
  zero(await read(world, [purchase, ['bills', 12, '2026-10-04', 'purchase']]));
  zero(await read(world, [purchase, ['bills', 12, '2026-10-04', 'purchase', pending, { status: 'reviewed' }]].map(r => r.length > 5 ? [...r.slice(0, 4), { ...r[4], ...r[5] }] : r)));
  zero(await read(world, [purchase, ['bills', 12, '2026-10-04', 'purchase', unreviewed]]));
  zero(await read(world, [purchase, ['bills', 12, '2026-10-04', 'purchase', pending]]));
  // Whatever its category: an uncategorised unnoted unreviewed Bills debit is the same unsorted everyday item (3.3 item 3).
  zero(await read(world, [purchase, ['bills', 20, '2026-10-04', 'cash', { payee: 'Mystery Co', original_name: 'Mystery Co', category_name: 'Uncategorized', ...unreviewed }]]));
  // An absent bit (an unlinked observation) changes nothing for an ordinary spending debit.
  zero(await read(world, [purchase, ['bills', 12, '2026-10-04', 'purchase']], { linked: false }));

  // Another card's authoritative note accounts for the debit even when unreviewed; a generic note, an inferred destination
  // and a card-payment identity with no note do not. The same-card note is a payment, not a zero.
  const other = { ...named, notes: 'card payment: MBNA', ...unreviewed };
  zero(await read(world, [purchase, ['bills', 20, '2026-10-04', 'cash', other]], { twoCards: true }));
  // 3.1-3 an unidentified payment counts once overall and on no card and 3.3 item 2: a generic-note or
  // identity-only card payment names no card, so this card's own repaid is its known zero (estimated, never surer) while the payment counts once
  // against Surplus elsewhere. (The 2026-12-09 reading that withheld it is superseded.)
  zero(await read(world, [purchase, ['bills', 20, '2026-10-04', 'cash', { ...named, notes: 'card payment', ...unreviewed }]], { twoCards: true }));
  zero(await read(world, [purchase, ['bills', 20, '2026-10-04', 'cash', { ...unnamed, ...unreviewed }]], { twoCards: true }));
  assert.notEqual((await read(world, [purchase, ['bills', 20, '2026-10-04', 'cash', { ...named, ...unreviewed }]])).currentPurchaseRepayment.amount, 0,
    'a same-card payment is not the quiet-card zero');

  // A receipt-proved destination (an earlier observation proved this debit paid another card) with NO authoritative note does
  // not clear an unreviewed Bills debit: only the explicit note does. The proof is carried on the observation exactly as the
  // observer stamps it (row tx-2, canonical Bills account, 20.00, the other card).
  const proof = { id: 'tx-2', account: 'chequing-a', amountCents: 2000, cardId: 'mbna', trust: 'calculated' };
  // Superseded: a payment with no authoritative note names no card (3.1-3), and here the receipt proof even places it on the OTHER card, so this
  // card's repaid is its known zero (estimated).
  zero(await read(world, [purchase, ['bills', 20, '2026-10-04', 'cash', { ...unnamed, ...unreviewed }]],
    { twoCards: true, proofs: [proof] }));
  // The same proof on a REVIEWED debit is still not repayment proof, but the reviewed debit is accounted for; the stamped
  // receipt-proved payment to the other card is that card's, so this card stays quiet.
  zero(await read(world, [purchase, ['bills', 20, '2026-10-04', 'cash', unnamed]],
    { twoCards: true, proofs: [proof] }));

  // Reviewed is not repayment proof: a card-side receipt with no paying debit and an in-flight named payment each keep the figure withheld.
  // A reviewed card payment that names no card is not repayment proof either: it counts once elsewhere and this card reads its known zero (3.1-3).
  zero(await read(world, [purchase, ['bills', 20, '2026-10-04', 'cash', unnamed]]));
  withheld(await read(world, [purchase, ['card', -20, '2026-10-04', 'credit', receipt]]));
  withheld(await read(world, [purchase, ['bills', 20, '2026-10-04', 'cash', { ...named, ...pending }]]));
  // A note naming no existing card names no card (3.1-3): the card reads its known zero.
  zero(await read(world, [purchase, ['bills', 20, '2026-10-04', 'cash', { ...named, notes: 'card payment: Nonexistent Card' }]]));
  // An incomplete read window, and missing or empty pending coverage (the live reading is refused: nothing publishes).
  withheld(await read(world, [purchase], { windowStart: '2026-10-05' }));
  for (const mutate of [candidate => { candidate.payload.pendingCoverage = {}; }, candidate => { delete candidate.payload.pendingCoverage; }])
    await assert.rejects(() => read(world, [purchase], { mutate }), /pending-freshness-unproven|live-plan-failed/);

  // Non-Bills accounts: unrelated spend never vetoes, and the reviewed requirement does not extend to them; a possible
  // repayment from another account (named, posted or pending) keeps the prior safeguard.
  zero(await read(world, [purchase, ['weekly', 12, '2026-10-04', 'purchase', unreviewed]]));
  zero(await read(world, [purchase, ['weekly', 12, '2026-10-04', 'purchase', pending]]));
  // 3.3 item 2: a posted payment from a household account to a card; the note names the card (a ledger note always wins),
  // so a posted Weekly-account payment is read like a Bills one: 20.00 repaid, calculated.
  assert.deepEqual(repaid(await read(world, [purchase, ['weekly', 20, '2026-10-04', 'cash', named]])), [20, 'calculated']);
  withheld(await read(world, [purchase, ['weekly', 20, '2026-10-04', 'cash', { ...named, ...pending }]]));

  // A payment sent BEFORE this period started covers the minimum but is no debit inside the period: zero repaid of this
  // period's spending (the minimum is covered). A named debit inside the period takes the existing path.
  const earlier = await read(world, [purchase, ['bills', 25, '2026-10-01', 'cash', named], ['card', -25, '2026-10-01', 'credit', receipt]],
    { minimumDate: '2026-10-05' });
  assert.equal(earlier.minimumCovered.value, true, 'the earlier payment credits this period\'s minimum');
  assert.deepEqual(repaid(earlier), [0, 'estimated']);
  const inPeriod = await read(world, [purchase, ['bills', 20, '2026-10-04', 'cash', named], ['card', -20, '2026-10-04', 'credit', receipt]]);
  assert.deepEqual(repaid(inPeriod), [20, 'calculated']);
}
module.exports = { proveNoPaymentIsAKnownZero };
if (require.main === module) {
  proveNoPaymentIsAKnownZero().then(() => console.log('PASS no payment is a known zero repaid'))
    .catch(error => { console.error(error); process.exit(1); });
}
