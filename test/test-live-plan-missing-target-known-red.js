'use strict';
/* KNOWN RED, one check, moved unchanged from section 9 of test/test-live-plan.js so that the rest of that suite can be required and
 * green. On the household's own plan an essential category has no target, so Forecast withholds the figure this check reads. Move it
 * back once that target is set. As in that suite, the household file is read by the test's own code only: nothing here prints from it.
 */
const fs = require('fs');
const path = require('path');
const Live = require('../scripts/live-plan.js');
const Forecast = require('../public/forecast.js');

const ROOT = path.join(__dirname, '..');
const readJson = (...name) => JSON.parse(fs.readFileSync(path.join(ROOT, ...name), 'utf8'));
const OBSERVED = '2026-08-21T17:55:00.000Z';
const UNKNOWN_SAME_DAY_AT = '2026-08-20T18:00:00.000Z';
const CASH_AT = '2026-08-20T17:55:00.000Z';
const CCB_AS_OF = '2026-08-20';
const SYNTHETIC_CCB = 50;

let failures = 0;
const ok = (cond, label) => {
  if (!cond) failures++;
  console.log(`  ${cond ? 'PASS' : 'FAIL'}  ${label}`);
};
const near = (a, b, eps = 0.005) => Math.abs(Number(a) - Number(b)) <= eps;

const canonical = readJson('data.json');
const cashValue = (data, id) => Number(data.plan.startingCash.breakdown.find(row => row && row.id === id).value);
const debt = id => canonical.debts.find(row => row && row.id === id);

// The same reading section 9 builds: every account at the plan's own balance, no transactions, all invented provider ids.
const TD = 'TD Canada Trust';
const cash = (id, name, subtype, atlasId) => ({ id, name, type: 'cash', subtype, institution_name: TD, currency: 'cad',
  balance: cashValue(canonical, atlasId), updated_at: CASH_AT, balance_last_update: CASH_AT });
const card = (id, name, atlasId, bank = TD) => ({ id, name, type: 'credit', subtype: 'credit_card', institution_name: bank, currency: 'cad',
  balance: debt(atlasId).balance, credit_limit: debt(atlasId).limit, updated_at: OBSERVED });
const loan = (id, name, subtype, atlasId) => ({ id, name, type: 'loan', subtype, institution_name: TD, currency: 'cad',
  balance: debt(atlasId).balance, updated_at: OBSERVED });
const payload = {
  provider: 'lunchmoney',
  fetchedAt: UNKNOWN_SAME_DAY_AT,
  source: 'Synthetic live-plan fixture. Not a live institution pull. Fixture IDs 3001–3010 are not live provider IDs.',
  pendingCoverage: { complete: true, basis: 'is_pending-unbounded', hasMore: false, startDate: null, endDate: null },
  accounts: [
    cash(3001, 'BILLS ACCOUNT', 'checking', 'chequing-a'),
    cash(3002, 'WEEKLY SPENDING', 'checking', 'chequing-b'),
    cash(3003, 'EMERGENCY SAVING', 'savings', 'savings'),
    card(3004, 'PERSONAL CREDIT CARD', 'tdcc'),
    card(3005, 'TD CASH BACK VISA* CARD', 'cashback'),
    card(3006, 'TRAVEL VISA', 'travelvisa'),
    loan(3007, 'LINE OF CREDIT - HOME EQUITY', 'line_of_credit', 'heloc'),
    loan(3008, 'MORTGAGE', 'mortgage', 'mortgage'),
    card(3010, 'TRIANGLE MASTERCARD', 'triangle', 'Canadian Tire Bank'),
  ],
  transactions: [],
};

console.log('=== 9. unknown same-day income is not counted and does not discard cash: the check that needs every essential target ===');
{
  const independentCash = Math.round((
    Number(cashValue(canonical, 'chequing-a')) +
    Number(cashValue(canonical, 'chequing-b'))
  ) * 100) / 100;
  const result = Live.fromObservation({
    data: canonical,
    payload,
    accountMap: readJson('docs', 'connectivity', 'fixtures', 'b81-account-map.json'),
    identity: readJson('docs', 'connectivity', 'transaction-identity.json'),
  });
  const advice = Forecast.recommend(result.data.plan, CCB_AS_OF, {
    debts: result.data.debts,
    operatingPlan: result.data.liveOverlay.operatingPlan,
  });
  ok(advice.paydayAllocation && !near(advice.paydayAllocation.available,
      independentCash + SYNTHETIC_CCB)
      && near(advice.paydayAllocation.available, independentCash),
    'unproven child benefit is not added on top of observed cash');
}

console.log('\n' + '═'.repeat(60));
if (failures) {
  console.log(`FAILED — ${failures} live-plan check(s)`);
  process.exit(1);
}
console.log('ALL CHECKS PASSED');
