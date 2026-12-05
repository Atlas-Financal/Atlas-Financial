'use strict';

// #1742: after a live overlay on a later day, an opening cash row held today's bank reading but kept the
// canonical opening's evidence date. A real Bills shortfall then read as "backing unconfirmed", and every other
// surface that needs a current chequing balance was withheld ("This chequing balance is not current for the
// proposal date"). The overlay now dates an already-dated cash row with the reading that replaced its value.
//
// The invented household, seed and day are the simulator's (production's shape: opening rows dated the canonical
// day). The independent expectation is main's own rules applied to the same reading with the overlaid rows dated
// that day: the served page and Forecast's output must equal that exactly, so no figure or tag is stronger than a
// correctly dated row already gets. Controls: the no-shortfall day publishes exactly the listed surfaces and nothing
// else moves; a Bills reading from before today is still refused and withheld.
const assert = require('node:assert/strict');
const path = require('node:path');
const { world, providerId, date } = require('./household');
const { observation } = require('./replay');
const F = require('../../public/forecast');
const { capturePages } = require('../../scripts/figures-page-capture');

const ROOT = path.join(__dirname, '..', '..');
const SEED = 73;
const DAY = 5;
const BILLS_ID = 'chequing-a';
const NOT_CURRENT = 'This chequing balance is not current for the proposal date.';

function text(html) {
  return String(html || '').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
}

async function reading(bills, mutate) {
  const input = world(SEED, DAY, []);
  if (bills != null) input.payload.plaid_accounts.find(a => a.id === providerId('bills')).balance = bills;
  if (mutate) mutate(input);
  return { input, obs: await observation(SEED, DAY, [], null, input) };
}

function served({ input, obs }) {
  const advice = F.recommend(obs.data.plan, obs.data.meta.asOf, F.budgetRecommendInputs(obs.data, { periods: input.periods }));
  const { runs: [page] } = capturePages(obs.data, input.periods, ROOT, { instrument: false, recordHtml: true });
  assert.deepEqual(page.loadErrors, [], '#1742: the Budget page scripts load');
  const state = page.states.at(-1);
  assert.equal(state.error, null, '#1742: the Budget page renders');
  return { advice, html: state.html, shown: text(state.html['operating-surface-body']) };
}

// Main's rules on a correctly dated row: the same reading, each overlaid cash row dated the reading's day.
async function correctlyDated(bills) {
  const r = await reading(bills);
  const day = r.obs.data.meta.asOf;
  const overlaid = new Set(r.obs.data.liveOverlay.overlays.filter(o => o.field === 'value').map(o => o.locator));
  for (const row of r.obs.data.plan.startingCash.breakdown) if (overlaid.has('cash:' + row.id)) row.evidenceDate = day;
  return served(r);
}

async function proveOverlaidCashRowDate() {
  // 1. The shortfall: Bills below the uncovered card purchases it must hold back.
  const short = await reading('1.00');
  assert.ok(short.obs.qualified, '#1742: the later-day simulator reading is qualified');
  const day = short.obs.data.meta.asOf;
  assert.equal(day, date(DAY));
  assert.ok(short.obs.data.liveOverlay.historicalOpeningAsOf < day, '#1742: the opening is older than the reading');
  const bills = short.obs.data.plan.startingCash.breakdown.find(row => row.id === BILLS_ID);
  assert.equal(bills.value, 1, '#1742: the Bills row holds today\'s reading');
  assert.equal(bills.evidenceDate, day, '#1742: the Bills row is dated by the reading that replaced its value');
  const savings = short.obs.data.plan.startingCash.breakdown.find(row => row.id === 'savings');
  assert.equal(savings.evidenceDate, short.obs.data.liveOverlay.historicalOpeningAsOf,
    '#1742: a row no reading replaced keeps the opening\'s date');
  const shortPage = served(short);
  const coverage = shortPage.advice.cardPurchaseCoverage;
  assert.deepEqual([coverage.status, coverage.estimateBasis], ['ready', 'card-bills-backing-shortfall'],
    '#1742: a real Bills shortfall after the opening day is the verified shortfall, not "backing unconfirmed"');
  assert.ok(coverage.reservedCash > 1, '#1742: the purchases held back exceed the Bills balance');
  assert.ok(!shortPage.shown.includes(NOT_CURRENT), '#1742: the page no longer calls today\'s balance not current');
  const shortDated = await correctlyDated('1.00');
  assert.deepEqual(shortPage.html, shortDated.html, '#1742: the served page equals main\'s rules on a correctly dated row');
  assert.deepEqual(shortPage.advice, shortDated.advice, '#1742: Forecast\'s output equals main\'s rules on a correctly dated row');

  // 2. Control, no shortfall: equal to the correctly dated row, coverage unchanged, and only the listed surfaces
  //    now publish (each estimated).
  const normal = served(await reading(null));
  const normalDated = await correctlyDated(null);
  assert.deepEqual(normal.html, normalDated.html, 'control: the no-shortfall page equals main\'s rules on a correctly dated row');
  assert.deepEqual(normal.advice, normalDated.advice, 'control: no-shortfall Forecast output equals the correctly dated row');
  assert.equal(normal.advice.cardPurchaseCoverage.status, 'ready', 'control: no-shortfall card coverage stays ready');
  assert.equal(normal.advice.cardPurchaseCoverage.estimateBasis, undefined, 'control: no-shortfall coverage takes no estimate basis');
  assert.ok(!normal.shown.includes(NOT_CURRENT), 'control: no false "not current" note');
  const sf = normal.advice.savingsFunding;
  assert.equal(sf.status, 'ready', 'control: the savings proposal is published');
  assert.equal(sf.period.trust, 'estimated', 'control: the savings proposal period is estimated');
  assert.equal(sf.timeline.trust, 'estimated', 'control: the savings timeline is estimated');
  for (const lens of Object.values(sf.lenses)) {
    assert.deepEqual([lens.trust, lens.fundingTrust], ['estimated', 'estimated'], 'control: each funding lens is estimated');
  }
  const views = normal.advice.payPeriodViews;
  const current = views.find(v => v.fromTodayFunding && v.fromTodayFunding.status === 'ready');
  assert.ok(current, 'control: the current period\'s cash needed / available now is published');
  assert.equal(current.fromTodayFunding.trust, 'estimated', 'control: cash needed / available now is estimated');
  for (const v of views.filter(v => v.plannedPeriodClose != null && v.openingSource === 'carry-forward')) {
    assert.equal(v.plannedPeriodCloseTrust, 'estimated', 'control: a later period\'s projected close is estimated');
  }
  const json = JSON.stringify(normal.advice);
  assert.ok(!/"(trust|confidence|status)":"verified"/.test(json), 'control: nothing is tagged verified');

  // 3. Control, stale: a Bills reading two days old is still refused, and the shortfall is not recognised.
  //    (#1714: ONE day behind is no longer a refusal; see the next block.)
  const stale = await reading('1.00', input => {
    input.payload.plaid_accounts.find(a => a.id === providerId('bills')).balance_last_update = date(DAY - 2) + 'T12:00:00Z';
  });
  assert.equal(stale.obs.qualified, false, 'control: a Bills reading dated two days before today is refused');
  assert.equal(stale.obs.data.liveOverlay.applied, false, 'control: the refused overlay is not applied');
  const staleRow = (stale.obs.data.plan.startingCash.breakdown || []).find(row => row.id === BILLS_ID);
  assert.ok(!staleRow || staleRow.evidenceDate !== day, 'control: a refused reading never dates the Bills row today');

  // 4. #1714 / #2196: ONE day behind advances the period, but the Bills row is never dated today and
  //    its balance is withheld (never summed with today's readings).
  const oneBehind = await reading('1.00', input => {
    input.payload.plaid_accounts.find(a => a.id === providerId('bills')).balance_last_update = date(DAY - 1) + 'T12:00:00Z';
  });
  const behindRow = (oneBehind.obs.data.plan.startingCash.breakdown || []).find(row => row.id === BILLS_ID);
  assert.ok(!behindRow || behindRow.evidenceDate !== day, 'one day behind: the Bills row is never dated today');
  assert.ok(!behindRow || behindRow.value === null, 'one day behind: the Bills balance is withheld, not carried');
}

module.exports = { proveOverlaidCashRowDate };

if (require.main === module) {
  proveOverlaidCashRowDate().then(() => console.log('PASS overlaid cash row takes its reading\'s date (#1742)'), error => {
    console.error(error);
    process.exitCode = 1;
  });
}
