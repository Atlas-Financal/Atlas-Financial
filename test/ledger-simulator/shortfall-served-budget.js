'use strict';

// #1725: the simulator's own invented household with its Bills balance below the card purchases it must hold back,
// rendered through the real Budget page scripts and read the way the served page shows it (what sits under a
// `hidden` element is dropped; see test/lib/served-visibility.js).
//
// Two openings are read:
//   - re-dated: the opening cash rows carry the reading's own day (as a canonical refresh on that day leaves them).
//     This is the verified Bills shortfall (estimate basis card-bills-backing-shortfall).
//   - production-shaped: the rows keep the canonical opening's day. #1742 records that this reads as "backing
//     unconfirmed" instead; its classification is deliberately not asserted here.
// In both, the shown Budget surface carries the posted Bills balance at the simulator's projected stock, says the
// payday check is unavailable, and shows no spending permission, no "Money available" and no pooled cash figure.
const assert = require('node:assert/strict');
const path = require('node:path');
const { world, providerId } = require('./household');
const { observation } = require('./replay');
const F = require('../../public/forecast');
const { capturePages } = require('../../scripts/figures-page-capture');
const { walk, servedBudget, DIAGNOSTIC_MOUNTS, money } = require('../lib/served-visibility');

const ROOT = path.join(__dirname, '..', '..');
const BILLS = '1.00';

async function proveShortfallServedBudget(seed = 73, day = 5) {
  const served = servedBudget(ROOT);
  assert.equal(served.ids.get('operating-surface-body')?.hidden, false, 'the served Budget surface is shown');
  for (const id of DIAGNOSTIC_MOUNTS) assert.equal(served.ids.get(id)?.hidden, true, 'served page: #' + id + ' is under a hidden root');

  for (const redate of [true, false]) {
    const input = world(seed, day, []);
    const bills = input.payload.plaid_accounts.find(a => a.id === providerId('bills'));
    const weekly = input.payload.plaid_accounts.find(a => a.id === providerId('weekly'));
    bills.balance = BILLS;
    // Independent expectations from the simulator's provider projection: the Bills stock, and the pooled chequing
    // cash a page must not print as available while card purchases are held back.
    const pooled = Number(BILLS) + Number(weekly.balance);
    const reading = await observation(seed, day, [], null, input);
    assert.ok(reading.qualified, '#1725: the simulator reading is qualified');
    if (redate) for (const row of reading.data.plan.startingCash.breakdown) row.evidenceDate = reading.data.meta.asOf;
    const advice = F.recommend(reading.data.plan, reading.data.meta.asOf, F.budgetRecommendInputs(reading.data, { periods: input.periods }));
    const coverage = advice.cardPurchaseCoverage;
    if (redate) {
      assert.deepEqual([coverage.status, coverage.estimateBasis], ['ready', 'card-bills-backing-shortfall'],
        '#1725: with the opening dated the reading day, the simulator household is in the verified Bills shortfall');
      assert.ok(coverage.reservedCash > Number(BILLS), '#1725: the purchases held back exceed the Bills balance');
    }
    const { runs: [page] } = capturePages(reading.data, input.periods, ROOT, { instrument: false, recordHtml: true });
    assert.deepEqual(page.loadErrors, [], '#1725: the Budget page scripts load');
    const state = page.states.at(-1);
    assert.equal(state.error, null, '#1725: the Budget page renders');
    const shown = walk(state.html['operating-surface-body'] || '').text;
    const label = redate ? 'verified shortfall' : 'production-shaped opening (#1742)';
    assert.ok(shown.includes('Current balance | ' + money(Number(BILLS)) + ' | Bills account only'), '#1725 ' + label + ': shows the posted Bills balance');
    assert.ok(shown.includes('Payday check unavailable'), '#1725 ' + label + ': shows the payday check as unavailable');
    for (const phrase of ['Money available', 'Stay under this', 'This is the spending permission', 'Safe to spend', 'safe to spend', '/wk']) {
      assert.ok(!shown.includes(phrase), '#1725 ' + label + ': shows no "' + phrase + '"');
    }
    assert.ok(!shown.includes(money(pooled)), '#1725 ' + label + ': shows no pooled chequing figure ' + money(pooled));
    for (const id of DIAGNOSTIC_MOUNTS) if (state.html[id] != null) assert.equal(served.ids.get(id).hidden, true,
      '#1725 ' + label + ': #' + id + ' is written only under a hidden root');
  }
}

module.exports = { proveShortfallServedBudget };

if (require.main === module) {
  proveShortfallServedBudget().then(() => console.log('PASS simulator shortfall on the served Budget page (#1725)'), error => {
    console.error(error);
    process.exitCode = 1;
  });
}
