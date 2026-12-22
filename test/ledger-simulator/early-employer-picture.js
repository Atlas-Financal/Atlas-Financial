'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { isMainThread } = require('node:worker_threads');
const Fixture = require('../fixtures/budget-surface-data');
const savingsFixture = require('../fixtures/planned-savings-clarity-data');
const { provider, environment, CLOCK } = require('../test-server-observation-memory');
const { loadStackPage } = require('../lib/budget-page-harness');

if (!isMainThread && process.env.ATLAS_INVENTED_EARLY_EMPLOYER === '1') {
  const root = path.resolve(__dirname, '../..');
  const inventedFiles = new Map([
    [path.join(root, 'docs/connectivity/transaction-identity.json'), JSON.stringify(Fixture.identity)],
    [path.join(root, 'public/periods.json'), 'null'],
  ]);
  const read = fs.readFileSync;
  fs.readFileSync = (file, ...options) => {
    const contents = typeof file === 'string' ? inventedFiles.get(path.resolve(file)) : undefined;
    if (contents === undefined) return read(file, ...options);
    return options[0] ? contents : Buffer.from(contents);
  };
}

function providerPayload(early, syncMinute = early ? '17:55' : '17:45') {
  const payload = Fixture.payload();
  const sync = `${Fixture.AS_OF}T${syncMinute}:00.000Z`;
  payload.tags = [];
  for (const account of payload.accounts) {
    account.updated_at = account.balance_last_update = sync;
  }
  if (early) {
    const originalPay = payload.transactions.find(row => row.payee === 'Synthetic payroll');
    payload.transactions.push({ ...originalPay, id: 991483, date: Fixture.AS_OF, amount: -733.11 });
    payload.accounts.find(account => account.id === originalPay.account_id).balance += 733.11;
  }
  return payload;
}

async function render(data) {
  const page = await loadStackPage({ data });
  assert.equal(page.status(), 'rendered');
  const advice = page.context().recommendation;
  const active = advice.payPeriodViews.find(view => view.role === 'active');
  assert.ok(active);
  return { active, advice, waterfall: page.blockHtml('waterfall'), cards: page.blockHtml('cards') };
}

const displayedAmounts = html => (html.match(/\$[\d,]+(?:\.\d{2})?/g) || []).sort();

// The trust the Stack page's own inputs carry for the money terms: Forecast's published tags, no markup involved.
function publishedTrust(active) {
  return {
    income: active.stackSummary.income.total.trust,
    householdBudgetHold: active.budgetHoldTrust,
    surplus: active.stackSummary.surplus.trust,
  };
}

function checkCardBalance(data, active, pageTrust, asOf, pendingUnknown = false) {
  const { buildPacket } = require('../../scripts/assistant-packet');
  const id = 'travelvisa';
  const credit = active.stackSummary.credit.lines.find(line => line.id === id).balance;
  const packet = buildPacket({ data, periods: { monthly: [] }, questionsMarkdown: '', env: {}, now: CLOCK });
  const facility = packet.current.debts.facilities.find(line => line.id === id);
  assert.equal(credit.amount, 2000);
  assert.equal(credit.trust, pageTrust);
  assert.equal(credit.asOf, asOf);
  assert.equal(facility.posted, credit.amount);
  assert.equal(facility.available, pendingUnknown ? null : 3000);
  assert.equal(facility.trust, pendingUnknown ? 'unknown' : credit.trust, 'the packet respects Credit and unknown pending');
  assert.equal(facility.balanceAsOf, credit.asOf, 'the posted balance carries the date published by Credit');
}

async function proveDatedSavingsStillVisible() {
  const data = savingsFixture('backed-ready');
  const retained = { ...data, liveOverlay: { retainedRefresh: {
    asOf: data.meta.asOf, observedAt: `${data.meta.asOf}T17:45:00.000Z`, figureTrust: 'estimated',
  } } };
  const page = await loadStackPage({ data: retained });
  assert.equal(page.status(), 'rendered');
  // Forecast's own publication, as the Stack page receives it: two dated account reports of 300.01 and 200.02
  // (500.03 together), each dated, with the two backed allocations of 169.37 and 45.67 (215.04 together).
  // (Read through JSON: the page's sandbox arrays are another realm's.)
  const pools = JSON.parse(JSON.stringify(page.context().recommendation.savingsInventory.pools));
  assert.deepEqual(pools.map(pool => [pool.observedCash, pool.observedAsOf, pool.status]),
    [[300.01, data.meta.asOf, 'backed'], [200.02, data.meta.asOf, 'backed']]);
  assert.deepEqual(pools.map(pool => pool.allocations.map(row => row.backed)), [[169.37], [45.67]]);
  // The removed calendar never drew this active period in production.
  // Keep both independent totals checked on Forecast's dated publication.
  const stock = page.context().recommendation.savingsInventory.reportedStock;
  assert.equal(stock.amount, 500.03);
  assert.equal(stock.asOf, data.meta.asOf);
  assert.equal(pools.flatMap(pool => pool.allocations).reduce((sum, row) => sum + Math.round(100 * row.backed), 0), 21504);
}

async function proveHeldPayrollUsesRegime() {
  const H = require('../acceptance/harness');
  const Forecast = require('../../public/forecast');
  const asOf = '2026-12-30';
  const payday = '2027-01-01';
  const previousPayday = '2026-12-18';
  const streamAmount = 1400;
  const w = H.baseWorld(asOf);
  w.savingsPool = {};
  w.productionOpened = true;
  w.canonicalAsOf = previousPayday;
  Object.assign(w.income[0], { anchor: '2026-12-04', label: 'Synthetic Seaspan payroll', amount: streamAmount });
  w.planPatch = plan => {
    plan.payrollPlanningAssumptions = { salaryRaiseFactor: 1, bonusRate: 0, authorizedThroughYear: 2027 };
    plan.opening = { asOf: previousPayday, representedEvents: [{ id: 'payroll', date: previousPayday }] };
    for (const row of plan.startingCash.breakdown) row.evidenceDate = previousPayday;
  };
  const employerCredit = (date, amount) =>
    H.lm({ date, amount, category: 'Payroll', account: 'chequing-a', payee: 'Invented employer' });
  w.transactions = [employerCredit(previousPayday, -streamAmount), employerCredit(asOf, -387.53)];
  H.resetCaptures();
  const { data, error } = H.dataOf(w);
  assert.equal(error, null);
  assert.equal(data.liveOverlay.operatingPlan, 'unavailable');
  assert.equal(data.plan.opening.incomeReconciliation?.issues[0]?.date, payday);
  assert.equal(data.liveOverlay.retainedRefresh, undefined);

  const regime = Forecast.projectedDalePayroll(data.plan, payday, payday, { asOf });
  const scheduled = regime.deposits.find(row => row.kind === 'regular' && row.date === payday);
  assert.ok(Number.isFinite(scheduled?.net) && scheduled.net !== streamAmount,
    'the invented schedule must distinguish the 2027 regime from the stored stream amount');
  const view = await render(data);
  const planned = view.active.stackSummary.income.earlyDeposit?.planned;
  assert.equal(planned?.length, 1);
  assert.equal(planned[0].date, payday);
  assert.ok(planned[0].amount === scheduled.net, 'the held occurrence uses the dated payroll regime amount');
  assert.equal(planned[0].trust, 'estimated');
  assert.equal(view.active.stackSummary.income.total.amount, null);
  assert.equal(view.active.stackSummary.surplus.amount, null);
  assert.match(view.waterfall, /<span class="lab">Planned income · Jan 1<\/span>/);
  assert.doesNotMatch(view.waterfall, /to confirm/i);
  assert.doesNotMatch(view.waterfall, /\$387(?:\.53)?\b/);
}

async function proveEarlyEmployerPicture() {
  const refreshPath = require.resolve('../../scripts/server-live-refresh');
  const savedRefresh = require.cache[refreshPath];
  const savedClock = Date.now;
  const mock = await provider({ accountId: 731001 });
  const canonical = Fixture.canonical();
  canonical.debts.find(debt => debt.id === 'travelvisa').evidenceDate = Fixture.AS_OF;
  canonical.plan.income = canonical.plan.income.filter(row => row.id === 'payroll');
  Date.now = () => Date.parse(CLOCK);
  const env = { ...environment(mock.base), ATLAS_INVENTED_EARLY_EMPLOYER: '1',
    NODE_OPTIONS: '--require "' + __filename.replace(/\\/g, '/') + '"' };
  // Each provider answer is a later one: a reading at the same instant as the picture already held is not newer than it.
  const checkAt = minute => {
    env.ATLAS_LIVE_OVERLAY_NOW = `${Fixture.AS_OF}T18:${minute}:00.000Z`;
    Date.now = () => Date.parse(env.ATLAS_LIVE_OVERLAY_NOW);
  };
  const freshController = () => {
    delete require.cache[refreshPath];
    return require(refreshPath);
  };
  try {
    const seeded = freshController();
    mock.payload(providerPayload(false));
    const prior = await seeded.serve(canonical, env, { forceRefresh: true });
    assert.equal(prior.liveOverlay.operatingPlan, 'live');
    const shown = await render(prior);
    assert.equal(shown.active.stackSummary.income.total.amount, 2600);
    assert.equal(shown.active.stackSummary.income.total.trust, 'calculated');
    const clearTrust = { income: 'calculated', householdBudgetHold: null, surplus: 'estimated' };
    assert.deepEqual(publishedTrust(shown.active), clearTrust);
    const priorOptions = Object.fromEntries(['simOptions', 'planOptions']
      .map(key => [key, JSON.parse(JSON.stringify(shown.advice[key]))]));
    for (const options of Object.values(priorOptions)) assert.equal(Object.hasOwn(options, 'retainedEarlyDepositNotice'), false);

    mock.mode('failure');
    const failed = await seeded.serve(canonical, env, { forceRefresh: true });
    assert.equal(failed.liveOverlay.retainedRefresh?.attempt?.reason, 'provider-unavailable');
    assert.equal(failed.liveOverlay.retainedRefresh.figureTrust, undefined);
    assert.deepEqual(failed.plan, prior.plan);
    const failedView = await render(failed);
    assert.equal(failedView.active.stackSummary.income.total.trust, 'calculated');
    assert.deepEqual(publishedTrust(failedView.active), clearTrust);
    assert.deepEqual(displayedAmounts(failedView.waterfall), displayedAmounts(shown.waterfall));
    assert.doesNotMatch(failedView.waterfall, /data-row="income-plan-to-confirm"/);
    mock.mode('ok');

    mock.payload(providerPayload(true));
    checkAt('01');
    const cold = await freshController().serve(canonical, env, { forceRefresh: true });
    const issue = cold.plan.opening.incomeReconciliation?.issues[0];
    assert.deepEqual(issue, { id: 'payroll', date: '2026-08-28', reason: 'posted-income-occurrence-unresolved' });
    assert.equal(cold.liveOverlay.operatingPlan, 'unavailable');
    assert.equal(cold.liveOverlay.retainedRefresh, undefined);
    const coldView = await render(cold);
    assert.equal(coldView.active.stackSummary.income.total.amount, null);
    assert.equal(coldView.active.stackSummary.income.total.trust, 'unavailable');
    assert.match(coldView.waterfall, /Surplus after deductions.*wf-dash/s);
    assert.deepEqual(structuredClone(coldView.active.stackSummary.income.earlyDeposit), {
      status: 'to-confirm',
      planned: [{ date: '2026-08-28', amount: 2600, trust: 'estimated' }],
    });
    // Owner, Dec 7, 2026 ("no label and no discriptor"): the planned pay is printed with its own date and amount (2,600 due
    // Aug 28) and no confirmation words; the totals stay blank. The published status above still says 'to-confirm'.
    assert.match(coldView.waterfall, /<span class="lab">Planned income · Aug 28<\/span>/);
    assert.match(coldView.waterfall, /data-source="stackSummary\.income\.earlyDeposit\.planned\.0\.amount"[^>]*>\$2,600</);
    assert.doesNotMatch(coldView.waterfall, /to confirm/i);
    assert.doesNotMatch(coldView.waterfall, /\$733(?:\.11)?\b/);
    assert.ok(coldView.advice.payPeriodViews.filter(view => view !== coldView.active)
      .every(view => !view.stackSummary.income.earlyDeposit));

    let replayed;
    for (const options of [{ forceRefresh: true }, { preferObservation: true }]) {
      const providerReads = mock.calls.length;
      const held = await seeded.serve(canonical, env, options);
      assert.equal(held.liveOverlay.retainedRefresh?.attempt?.reason, 'current-plan-withheld');
      assert.equal(held.liveOverlay.retainedRefresh?.attempt?.source, options.forceRefresh ? 'provider' : null);
      if (options.preferObservation) assert.equal(mock.calls.length, providerReads, 'the next ordinary load replays the held observation');
      assert.deepEqual(held.plan, prior.plan, 'the new deposit never reaches the held plan');
      assert.deepEqual(held.liveOverlay.currentPeriodActuals, prior.liveOverlay.currentPeriodActuals);
      const view = await render(held);
      if (options.preferObservation) replayed = { data: held, active: view.active };
      assert.equal(view.active.stackSummary.income.total.amount, 2600);
      assert.equal(view.active.stackSummary.surplus.amount, shown.active.stackSummary.surplus.amount);
      assert.equal(view.active.stackSummary.income.total.trust, 'estimated', '#1713 retained income is at most estimated');
      assert.deepEqual(publishedTrust(view.active), { ...clearTrust, income: 'estimated' },
        '#1713 retained income is at most estimated; the other published tags do not rise');
      assert.doesNotMatch(view.waterfall, /\bdata-(?:[\w-]+-)?trust="(?:calculated|verified|confirmed)"/);
      assert.equal(held.refreshTrust.exactFiguresAvailable, false);
      for (const [key, priorOptionsForKey] of Object.entries(priorOptions)) {
        assert.deepEqual(JSON.parse(JSON.stringify(view.advice[key])),
          { ...priorOptionsForKey, retainedEarlyDepositNotice: true }, key + ' adds only the display notice');
      }
      assert.match(view.waterfall, /\$2,600/);
      assert.deepEqual(displayedAmounts(view.waterfall), displayedAmounts(shown.waterfall));
      assert.doesNotMatch(view.waterfall, /to confirm/i);
      assert.deepEqual(structuredClone(view.active.stackSummary.income.earlyDeposit), { status: 'to-confirm', planned: [] });
      assert.doesNotMatch(view.waterfall, /data-row="income-plan-to-confirm"|733\.11|3,333\.11/);
    }

    mock.payload(providerPayload(false, '17:57'));
    checkAt('02');
    const recovered = await seeded.serve(canonical, env, { forceRefresh: true });
    assert.equal(recovered.liveOverlay.retainedRefresh, undefined);
    const recoveredView = await render(recovered);
    assert.equal(recoveredView.active.stackSummary.income.total.trust, 'calculated');
    assert.deepEqual(publishedTrust(recoveredView.active), clearTrust);
    await proveDatedSavingsStillVisible();

    // Loading the packet adds modules to the refresh controller's runtime identity.
    // Read the saved outputs after the controller has finished its replay and recovery.
    checkCardBalance(replayed.data, replayed.active, 'estimated', Fixture.AS_OF);
    checkCardBalance(prior, shown.active, 'calculated', Fixture.AS_OF);

    const undated = structuredClone(prior);
    delete undated.debts.find(debt => debt.id === 'travelvisa').evidenceDate;
    const undatedView = await render(undated);
    checkCardBalance(undated, undatedView.active, 'estimated', null);
    assert.ok(undatedView.active.stackSummary.credit.lines.find(line => line.id === 'travelvisa')
      .balance.reasons.includes('balance-date-unavailable'));

    const unknown = structuredClone(prior);
    unknown.debts.find(debt => debt.id === 'travelvisa').pendingUnknown = true;
    checkCardBalance(unknown, (await render(unknown)).active, 'calculated', Fixture.AS_OF, true);
  } finally {
    Date.now = savedClock;
    if (savedRefresh) require.cache[refreshPath] = savedRefresh;
    else delete require.cache[refreshPath];
    await mock.close();
  }
  await proveHeldPayrollUsesRegime();
}

module.exports = { proveEarlyEmployerPicture, providerPayload };
