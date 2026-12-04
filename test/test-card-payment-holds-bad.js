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
const assert = require('node:assert/strict');
const Live = require('../scripts/live-plan');
const { loadStackPage } = require('./lib/budget-page-harness');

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
const RESERVED = 1000 - 300 - MINIMUM;
const released = amount => 1000 - 300 - Math.max(0, MINIMUM - Math.min(amount, MINIMUM));
const PURCHASES = [['card', 300, null, 'purchase']];
const payment = amount => [['bills', amount, null, 'cash'], ['card', -amount, null, 'credit']];

async function serve(rows) {
  const identity = { rules: [], billPaymentPayees: [] };
  const paid = rows.filter(r => r[0] === 'bills').reduce((s, r) => s + r[1], 0);
  const input = world(rows, { identity, edit(c) {
    c.payload.accounts[0].balance = 2000 - paid;
    for (const account of c.payload.accounts) account.last_fetch = c.asOf + 'T17:00:00Z';
  } });
  const { data } = Live.fromObservation(input);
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
  eq([none.bad, none.surplus], [RESERVED, RESERVED], 'both figures keep the unpaid minimum: 1,000 − 300 − 25 = 675');
  eq(none.surplusLine, 'Surplus after deductions +$675', 'the Stack waterfall prints that surplus');

  // 300 returns the card to exactly its stored balance (ChatGPT Stand-in, #1845 blocker 1): the dated exact MATCH is proven since #1849.
  for (const amount of [20, 25, 100, 300]) {
    const expected = released(amount);
    console.log(`2. A ${amount} card payment posts, nothing else changed`);
    const paid = await serve([...PURCHASES, ...payment(amount)]);
    eq(paid.spent, null, 'the unconfirmed card-side credit still withholds Spent (nothing matched)');
    eq([paid.bad, paid.surplus], [expected, expected], 'the posted payment cancels only the minimum it covers');
    eq(paid.surplusLine, 'Surplus after deductions +$' + expected, 'the waterfall surplus is that figure');
    eq(paid.close - none.close, expected - RESERVED, 'the Bills close moves with the released minimum');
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
    eq(read('calculated'), ['estimated', 25, 'estimated'], 'a calculated minimum stays reserved, and the bounded deduction is estimated');
    eq(read('unavailable'), ['unavailable', 25, 'unavailable'], 'an unavailable minimum: the deduction stays unavailable, never promoted');
  }

  console.log('4. Control: a further 50 purchase is spending');
  const more = await serve([...PURCHASES, ['card', 50, null, 'purchase']]);
  eq([more.bad, more.surplus], [RESERVED - 50, RESERVED - 50], 'both figures fall by 50');

  console.log(`\n${checks} checks passed`);
})().catch(error => { console.error(error); process.exit(1); });
