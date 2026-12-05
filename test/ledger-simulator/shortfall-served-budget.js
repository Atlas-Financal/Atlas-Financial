'use strict';

// #1725: the simulator's own invented household with its Bills balance below the card purchases it must hold back,
// read through Forecast's publication and the real Stack Budget page scripts (the old page's hidden diagnostic mounts
// went with that page, so every assertion reads Forecast's advice or the Stack blocks' printed text).
//
// Two openings are read:
//   - re-dated: the opening cash rows carry the reading's own day (as a canonical refresh on that day leaves them).
//     This is the verified Bills shortfall (estimate basis card-bills-backing-shortfall).
//   - production-shaped: the rows keep the canonical opening's day. #1742 records that this reads as "backing
//     unconfirmed" instead; its classification is deliberately not asserted here.
// In both, the Stack prints the posted Bills balance at the simulator's projected stock on its Bills account card,
// Forecast publishes the payday check as unavailable, and the Stack shows no spending permission, no "Money
// available" and no pooled cash figure.
const assert = require('node:assert/strict');
const { world, providerId } = require('./household');
const { observation } = require('./replay');
const F = require('../../public/forecast');
const { loadStackPage, stripMarkup } = require('../lib/budget-page-harness');
const BILLS = '1.00';
// The printed spellings of a whole-dollar or cent amount (the Stack prints whole dollars without cents).
const whole = value => '$' + value.toLocaleString('en-US');
const money = value => [...new Set([
  '$' + value.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 }),
  '$' + value.toLocaleString('en-US', { maximumFractionDigits: 0 }),
].filter(text => Number.isInteger(value) || text.includes('.')))];

const MARKER = /<span[^>]+data-shortfall-(?:reported|unavailable)[^>]*>([^<]*)<\/span>/g;
function assertPaydayMarker(cards, expected) {
  const billSummary = cards.match(/data-stack-card="billsacct"[^>]*>\s*<summary[^>]*>([\s\S]*?)<\/summary>/)?.[1];
  assert.ok(billSummary, '#2095: the Bills account card has a closed summary');
  const markers = html => [...html.matchAll(MARKER)].map(match => match[1]);
  assert.deepEqual(markers(billSummary), expected, '#2095: the closed Bills account card prints one plain verdict or none');
  assert.deepEqual(markers(cards), expected, '#2095: no marker on a different card or in the details');
}

async function proveShortfallServedBudget(seed = 73, day = 5) {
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
    const page = await loadStackPage({ data: reading.data, periods: input.periods, Forecast: F });
    assert.deepEqual([page.status(), page.errors], ['rendered', []], '#1725: the Stack page scripts load and render');
    const cards = page.blockHtml('cards');
    const shown = stripMarkup(['waterfall', 'cards', 'credit'].map(name => page.blockHtml(name)).join(' '));
    const current = advice.payPeriodViews.find(view => view.timelineRole === 'current');
    const label = redate ? 'verified shortfall' : 'production-shaped opening (#1742)';
    assert.ok(cards.includes('data-stack-card="billsacct"') && cards.includes('<span class="sc-f">' + whole(Number(BILLS)) + '<i> now</i>'),
      '#1725 ' + label + ': the Stack Bills account card prints the posted Bills balance ' + whole(Number(BILLS)));
    // The payday check is Forecast's to publish: the payday funding schedule is unavailable and the from-today
    // contribution is withheld, so the Stack has nothing to print as a spending permission.
    assert.deepEqual([current.paydaySchedule.status, current.fromTodayFunding.contribution], ['unavailable', null],
      '#1725 ' + label + ': Forecast publishes the payday check as unavailable');
    assertPaydayMarker(cards, ['Payday check unavailable']);
    for (const phrase of ['Money available', 'Stay under this', 'This is the spending permission', 'Safe to spend', 'safe to spend', '/wk']) {
      assert.ok(!shown.includes(phrase), '#1725 ' + label + ': shows no "' + phrase + '"');
    }
    for (const form of money(pooled)) {
      assert.ok(!shown.includes(form), '#1725 ' + label + ': shows no pooled chequing figure ' + form);
    }
  }

  // Three invented pictures: not enough Bills stock to back the purchases, enough to back purchases but
  // not obligations and essentials, and enough for both. The first reports shortfall in allocation but is unready.
  for (const [balance, reported, available] of [['1.00', true, false], ['100.00', true, true], ['10000.00', false, true]]) {
    const input = world(seed, day, []);
    input.payload.plaid_accounts.find(row => row.id === providerId('bills')).balance = balance;
    input.payload.plaid_accounts.find(row => row.id === providerId('weekly')).balance = '0.00';
    const reading = await observation(seed, day, [], null, input);
    assert.ok(reading.qualified, '#2095: the invented provider reading is qualified');
    for (const row of reading.data.plan.startingCash.breakdown) row.evidenceDate = reading.data.meta.asOf;
    const page = await loadStackPage({ data: reading.data, periods: input.periods, Forecast: F });
    assert.deepEqual([page.status(), page.errors], ['rendered', []]);
    const { recommendation, selectedPeriodKey } = page.context();
    const current = recommendation.payPeriodViews.find(view => view.start === selectedPeriodKey);
    assert.equal(current.timelineRole, 'current');
    assert.equal(Number.isFinite(current.fromTodayFunding.contribution), available, '#2095: check availability');
    assert.equal(recommendation.paydayAllocation.obligations.shortfall > 0, reported, '#2095: the obligations verdict is known');
    assert.equal(recommendation.paydayAllocation.essentials.shortfall > 0, reported, '#2095: the essentials verdict is known');
    assertPaydayMarker(page.blockHtml('cards'), !available ? ['Payday check unavailable']
      : reported ? ['Payday shortfall reported'] : []);
    for (const other of page.periodKeys().filter(key => key !== selectedPeriodKey)) {
      assert.equal(page.selectPeriod(other), other);
      assert.doesNotMatch(page.blockHtml('cards'), /Payday (?:shortfall reported|check unavailable)/, '#2095: no current check on another period');
    }
  }
}

module.exports = { proveShortfallServedBudget };

if (require.main === module) {
  proveShortfallServedBudget().then(() => console.log('PASS simulator shortfall on the served Budget page (#1725)'), error => {
    console.error(error);
    process.exitCode = 1;
  });
}
