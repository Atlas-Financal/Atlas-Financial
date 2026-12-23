'use strict';
/* KNOWN RED (D801), a real fault, TOO HIGH without a limit, fix before January 15, 2027. Not run by the required check.
 *
 * A card purchase in another currency. World: income 1,000, a 150 grocery allowance, a 25 card minimum due today, Bills 500.
 * 200 in USD, pending or posted, the only purchase on the card: it does not come off at all. A US dollar is worth more than a Canadian one, so by
 * hand Surplus is below 1,000 - 200 = 800; it reads 1,000 - 150 - 25 = 825. The same 200 in CAD reads 800. The larger the purchase, the further
 * off. Beside a purchase in CAD on the same card it gives a dash for Surplus instead, pending or posted. A dash does not pass here: by amendment
 * 3.3 Surplus "always shows a number".
 * For the cure: the provider's row carries its own CAD value (to_base); Atlas ignores it on purpose today (scripts/provider-observe.js).
 *
 * When they are green, register this file as a test.
 *
 * `node test/test-card-purchase-other-currency.js` */
const Forecast = require('../public/forecast');
const Live = require('../scripts/live-plan');
const { world } = require('./fixtures/card-coverage-aggregate-world');

const PENDING = { is_pending: true, status: 'pending' };
const purchase = (amount, extra) => ['card', amount, null, 'purchase', extra];
function scenario(rows) {
  const input = world(rows, { edit(candidate) {
    candidate.identity = { rules: [], billPaymentPayees: [] };
    candidate.payload.accounts[0].balance = 500;
    // The issuer's posted balance holds posted rows only, never a pending copy.
    candidate.payload.accounts[3].balance = 400 + rows.filter(row => row[4]?.is_pending !== true).reduce((sum, row) => sum + row[1], 0);
    for (const account of candidate.payload.accounts) account.last_fetch = candidate.asOf + 'T17:00:00Z';
  } });
  const { data } = Live.fromObservation(input);
  const advice = Forecast.recommend(data.plan, input.asOf, Forecast.budgetRecommendInputs(data));
  return { advice, surplus: advice.payPeriodViews.find(view => view.role === 'active').stackSummary.surplus.amount };
}

let checks = 0, failures = 0;
const check = (pass, name, got) => { checks++; if (!pass) failures++; console.log(`  ${pass ? 'PASS' : 'FAIL'}  ${name} (got ${JSON.stringify(got)})`); };

for (const [how, extra] of [['pending', PENDING], ['posted', {}]]) {
  const { surplus } = scenario([purchase(200, { ...extra, currency: 'usd' })]);
  check(typeof surplus === 'number' && surplus < 1000 - 200, 'a lone ' + how + ' 200 in USD: Surplus is below 800', surplus);
}

console.log(`\n${failures ? 'FAIL' : 'PASS'} a card purchase in another currency (${checks - failures}/${checks})`);
if (failures) process.exit(1);
