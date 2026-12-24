'use strict';
// #1723, read with OD-088. Pay 1,000; a 25 card minimum due today; 300 of card grocery purchases, all of
// them in the Household budget hold. The unpaid minimum still counts: Balance After Deductions and the
// Stack surplus are 1,000 − 300 − 25 = 675. A posted payment cancels only the part of that minimum it
// covers (20 leaves 695; the minimum or more leaves 700). The card-side receipt is an unconfirmed credit.
// Atlas matches nothing (rule 17): Spent stays withheld, and the bounded deduction does not take the
// minimum off a second time.
//
// Path: the invented observation -> the real live plan -> Forecast.recommend ->
// the real Stack page scripts (the waterfall). The simulator case
// card-payment-holds-bad proves the same ledger in the gate. Invented household only.
// `node test/test-card-payment-holds-bad.js`
//
// RE-POINTED (RP-CREDIT, 2026-12-19), rule 3.8 "one card, one hold": a held card purchase offsets that card's minimum once;
// the OD-088 spill above is gone. Same hand arithmetic as the gate case card-payment-holds-bad (not read back from Forecast):
//   Surplus = 1,000 − 300 − max(0, 25 − purchases sure to be held). No payment: 1,000 − 300 − max(0, 25 − 300) = 700 (was 675).
//   A posted payment c whose card-side receipt is an unconfirmed credit may be a refund of held purchases, so only
//   max(0, 300 − c) is sure to be held (3.1-1; 3.3: Surplus may be low, never high): 700 for c = 20, 25, 100; 675 for c = 300.
//   The Bills close moves with that figure (0, 0, 0, −25). A further 50 purchase: 1,000 − 350 − 0 = 650 (was 625).
//   Section 3: the 80 charge counted above, less the 40 credit it could refund, still holds 40 ≥ 25, so the bounded deduction
//   is max(25, 80) − 80 = 0 (was 25), at the same trust (estimated / unavailable): never surer than its inputs.
// RE-POINTED (owner ruling, 2026-12-22): a card credit the ledger files as a card payment holds the card's minimum no second time. It still
// proves no payment: Spent stays withheld and nothing is matched. The receipt here is filed "Credit Card Payment", so it refunds none of the
// 300: 1,000 − 300 − max(0, 25 − 300) = 700 for every amount (300 was 675), and the Bills close does not move (was −25 for 300).
// The same credit with no category, or filed as a transfer, may still be a refund: the figures above, 700 for 20, 25 and 100, 675 for 300.
// Card evidence (owner ruling 2026-12-18, test/lib/invented-card-evidence.js; MIG1 stage 0a card-evidence codemod): without
// card evidence Balance After Deductions is a dash by design (3.1-1), so the served world gets the same invented zero-balance
// roster cards the gate case uses; every identity assertion is left as it was.
const assert = require('node:assert/strict');
const Live = require('../scripts/live-plan');
const { loadStackPage } = require('./lib/budget-page-harness');
const { withSimulatorCardEvidence } = require('./lib/invented-card-evidence');
const Forecast = require('../public/forecast');

function loadInventedWorld() {
  const registry = require.resolve('../docs/connectivity/transaction-identity.json');
  const aggregate = require.resolve('./fixtures/card-coverage-aggregate-world');
  const modules = [registry, require.resolve('./fixtures/card-backfill-data'), aggregate];
  const previous = modules.map(id => [id, require.cache[id]]);
  require.cache[registry] = { id: registry, loaded: true, exports: { rules: [], billPaymentPayees: [] } };
  try { return require(aggregate).world; } finally {
    for (const [id, entry] of previous) {
      if (entry) require.cache[id] = entry;
      else delete require.cache[id];
    }
  }
}
const world = loadInventedWorld();

let checks = 0;
const eq = (actual, expected, label) => { assert.deepStrictEqual(actual, expected, label); checks++; console.log('  PASS  ' + label); };
const text = h => (h || '').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();

const MINIMUM = 25;
// 3.8 (RP-CREDIT): held purchases offset the minimum once; an unconfirmed credit c may net them (cautious side, 3.3).
const RESERVED = 1000 - 300 - Math.max(0, MINIMUM - 300);
const released = amount => 1000 - 300 - Math.max(0, MINIMUM - Math.max(0, 300 - amount));
const PURCHASES = [['card', 300, null, 'purchase']];
const payment = amount => [['bills', amount, null, 'cash'], ['card', -amount, null, 'credit']];
const creditFiled = (amount, category) => [['card', -amount, null, 'credit', { category_name: category }]];

async function serve(rows) {
  const identity = { rules: [], billPaymentPayees: [] };
  const paid = rows.filter(r => r[0] === 'bills').reduce((s, r) => s + r[1], 0);
  const input = world(rows, { identity, edit(c) {
    c.payload.accounts[0].balance = 2000 - paid;
    for (const account of c.payload.accounts) account.last_fetch = c.asOf + 'T17:00:00Z';
  } });
  const { data } = Live.fromObservation(input);
  withSimulatorCardEvidence(data, Forecast); // owner ruling 2026-12-18: invented card evidence, as the gate case
  const page = await loadStackPage({ data });
  assert.equal(page.status(), 'rendered', 'the Stack page renders');
  const view = page.context().recommendation.payPeriodViews.find(v => v.role === 'active');
  const waterfall = text(page.blockHtml('waterfall'));
  const line = view.stackSummary.credit.lines.find(l => l.id === 'travelvisa');
  return { bad: view.balanceAfterDeductions, surplus: view.stackSummary.surplus.amount, close: view.plannedPeriodClose,
    spent: line.spent.amount, surplusLine: (waterfall.match(/Surplus after deductions [+−-]?\$[\d,]+/) || [null])[0] };
}

(async () => {
  console.log('1. No payment yet');
  const none = await serve(PURCHASES);
  eq([none.bad, none.surplus], [RESERVED, RESERVED], 'both figures: the held purchases offset the minimum once: 1,000 − 300 − max(0, 25 − 300) = 700 (3.8)');
  eq(none.surplusLine, 'Surplus after deductions +$700', 'the Stack waterfall prints that surplus');

  // 300 returns the card to exactly its stored balance (ChatGPT Stand-in, #1845 blocker 1): the dated exact MATCH is proven since #1849.
  for (const amount of [20, 25, 100, 300]) {
    console.log(`2. A ${amount} card payment posts, nothing else changed`);
    const paid = await serve([...PURCHASES, ...payment(amount)]);
    eq(paid.spent, null, 'the unconfirmed card-side credit still withholds Spent (nothing matched)');
    eq([paid.bad, paid.surplus], [RESERVED, RESERVED], 'a receipt filed as a card payment refunds no purchase: the minimum is held no second time, 700 (3.8)');
    eq(paid.surplusLine, 'Surplus after deductions +$700', 'the waterfall surplus is that figure');
    eq(paid.close, none.close, 'the Bills close does not move');

    const expected = released(amount);
    for (const category of [null, 'Transfer']) {
      const unsorted = await serve([...PURCHASES, ...creditFiled(amount, category)]), as = `the same credit filed as ${category || 'nothing'}: `;
      eq(unsorted.spent, null, as + 'Spent is withheld');
      eq([unsorted.bad, unsorted.surplus], [expected, expected], as + `only the purchases it cannot have refunded offset the minimum, ${expected} (3.8, 3.3)`);
      eq(unsorted.surplusLine, 'Surplus after deductions +$' + expected, as + 'the waterfall surplus is that figure');
      eq(unsorted.close - none.close, expected - RESERVED, as + 'the Bills close moves with the minimum it may have uncovered');
    }
  }

  console.log('3. The bounded deduction is never surer than its inputs (ChatGPT Stand-in, #1845 blocker 2)');
  {
    // Forecast.stackCreditLines on an invented one-card publication: an 80 charge counted above and an unconfirmed -40
    // credit, its 25 minimum tagged calculated, estimated or unavailable by the bills split.
    const M = require('../public/forecast-card-period');
    const pub = { source: 'Forecast.cardPeriodMovements', currency: 'CAD', role: 'current',
      cards: [{ id: 'inv', label: 'Invented', pending: [], postedMovement: { trust: 'calculated', completeness: 'complete', reasons: [] },
        posted: [{ kind: 'charge', amount: 80, date: '2031-03-02' }, { kind: 'credit-unconfirmed', amount: -40, date: '2031-03-03' }] }] };
    const read = trust => {
      const l = M.stackCreditLines(pub, { cardMinimums: [{ debtId: 'inv', amount: 25 }], trust }, [], new Map()).lines.find(x => x.id === 'inv');
      return [l.target.trust, l.deduction.amount, l.deduction.trust];
    };
    // 3.8 (RP-CREDIT; was 25): the counted 80 less the 40 it could refund still holds 40 >= 25: max(25, 80) − 80 = 0.
    eq(read('calculated'), ['estimated', 0, 'estimated'], 'a calculated minimum offset by the counted charge (3.8), and the bounded deduction is estimated');
    eq(read('unavailable'), ['unavailable', 0, 'unavailable'], 'an unavailable minimum: the deduction stays unavailable, never promoted');
  }

  console.log('4. Control: a further 50 purchase is spending');
  const more = await serve([...PURCHASES, ['card', 50, null, 'purchase']]);
  eq([more.bad, more.surplus], [RESERVED - 50, RESERVED - 50], 'both figures fall by 50: 1,000 − 350 − 0 = 650 (3.8)');

  console.log(`\n${checks} checks passed`);
})().catch(error => { console.error(error); process.exit(1); });
