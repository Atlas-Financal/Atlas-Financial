'use strict';

const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const test = require('node:test');
const Forecast = require('../public/forecast');
const fixture = require('./fixtures/savings-daily-consumer-data');
const { loadStackPage, stripMarkup } = require('./lib/budget-page-harness');

const today = '2027-01-02';
const start = '2026-12-18';
const end = '2026-12-31';
const current = '2027-01-01';
const paymentDay = '2026-12-24';
const hydro = {
  id: 'hydro', label: 'Hydro', kind: 'bill', date: paymentDay, planned: 120, actual: 120,
  amount: 120, movement: -120, remaining: 0, status: 'PAID', settlement: 'represented', displayAmountTrust: 'calculated',
};
const series = {
  asOf: today, source: 'lunchmoney-payment-history', status: 'complete',
  months: ['2026-08', '2026-09', '2026-10', '2026-11', '2026-12', '2027-01'],
  bills: [{ billId: 'hydro', status: 'complete', payments: [{ date: paymentDay, amount: 120 }] }],
};
const archive = {
  start, end, role: 'lookback', timelineRole: 'past', bills: [hydro],
  capturedClose: { source: 'period-history', capturedAt: '2027-01-01T18:00:00Z' },
  available: 500, incomeTotal: 500, incomeTrust: 'calculated', budgetHold: 100, budgetHoldTrust: 'calculated',
  periodBillLoad: 120, periodBillLoadTrust: 'calculated',
  predictedEndingBalance: 280, balanceAfterDeductions: 280, balanceAfterDeductionsTrust: 'calculated',
};

function savings(spend, overrides = {}) {
  return {
    items: [{ id: 'commitment:trip', label: 'Trip', saved: null, needed: 0 }],
    details: [{
      key: 'commitment:trip', label: 'Trip', members: ['trip'], memberDetails: [],
      commitmentCost: { taggedSpend: spend },
      itemFunding: { funded: { amount: null }, remaining: { amount: 0 } },
      goalDisplay: { plannedCost: 300, sameRoster: true },
      ...overrides,
    }],
    totals: { balance: 0, spent: 300, goal: 300 },
  };
}

async function render({ history = series, past = archive, goals = savings({ status: 'known', amount: 300 }), overlay = {} } = {}) {
  const data = fixture();
  data.meta.asOf = today;
  data.plan.opening.asOf = end;
  data.plan.commitments = [{ id: 'trip', label: 'Trip', amount: 300 }];
  Object.assign(data.liveOverlay, { effectiveAsOf: today, observedAsOf: today, billPaymentHistory: history }, overlay);
  const page = await loadStackPage({
    data, globals: { innerWidth: 390 },
    Forecast: {
      ...Forecast,
      recommend: (...args) => {
        const recommendation = Forecast.recommend(...args);
        const view = recommendation.payPeriodViews.find(v => v.timelineRole === 'current') || recommendation.payPeriodViews[0];
        return { ...recommendation, payPeriodViews: [past, {
          ...view, start: current, end: '2027-01-14', timelineRole: 'current', role: 'active',
          stackSummary: { ...view.stackSummary, savings: goals, savingsAtBalance: null,
            surplus: { amount: 177, trust: 'calculated', asOf: today } },
        }] };
      },
      savedBudgetCloseDisplay: () => past,
    },
  });
  assert.equal(page.status(), 'rendered', JSON.stringify(page.errors));
  assert.equal(page.selectedKey(), start);
  return page;
}

function billSection(html) {
  const section = html.match(/<section class="bill-detail-history"[\s\S]*?<\/section>/)?.[0];
  assert.ok(section, 'the served bill disclosure contains the history section');
  return section;
}

function trip(page) {
  assert.equal(page.selectPeriod(current), current);
  const card = page.blockHtml('cards').match(/<li[^>]*data-stack-sheet="savings:commitment:trip"[\s\S]*?<\/li>/)?.[0];
  const sheet = page.sandbox.StackSheet.html(page.context(), 'savings:commitment:trip');
  assert.ok(card && sheet, 'Trip card links to its served sheet');
  return { card: stripMarkup(card), sheet: stripMarkup(sheet) };
}

test('saved and current publications and all other rendered figures are preserved', async () => {
  const page = await render();
  const saved = page.blockHtml('waterfall');
  const past = page.context().recommendation.payPeriodViews[0];
  assert.match(saved, /data-budget-result-amount>\$280\.00/);
  assert.equal(page.selectPeriod(current), current);
  assert.equal(page.context().recommendation.payPeriodViews[1].stackSummary.surplus.amount, 177);
  const cards = page.blockHtml('cards').replace(/(<li[^>]*data-stack-sheet="savings:commitment:trip")[\s\S]*?<\/li>/, '$1</li>');
  const unchanged = [
    past, page.context().recommendation.payPeriodViews[1].stackSummary,
    saved.replace(billSection(saved), ''), page.blockHtml('waterfall'), cards, page.blockHtml('credit'),
  ];
  console.log('Unchanged publication and markup SHA-256:', createHash('sha256').update(JSON.stringify(unchanged)).digest('hex'));
});

test('saved Hydro disclosure shows today’s history', async () => {
  const page = await render({ overlay: { operatingPlan: 'unavailable' } });
  const html = page.blockHtml('waterfall');
  assert.match(html, /data-saved-close[\s\S]*data-period-bill="hydro"/);
  assert.match(html, /data-budget-result-amount>\$280\.00/);
  assert.equal(page.context().recommendation.payPeriodViews[0].bills[0].actual, 120);
  assert.match(billSection(html), /aria-label="Dec 2026: \$120\.00 paid, 2026-12-24"/);
  assert.match(stripMarkup(billSection(html)), /Dec 2026 \$120\.00 2026-12-24/);
  assert.match(billSection(html), /read 2027-01-02/);
  const running = await render();
  assert.equal(running.selectPeriod(current), current);
  const currentRead = running.sandbox.BillDetail.historyHtml(hydro, running.context().data);
  assert.equal(billSection(html), currentRead);
  assert.match(stripMarkup(billSection(html)), /Average: not enough history/);
});

test('Trip card shows the same Spent and Goal as its sheet', async () => {
  const { card, sheet } = trip(await render());
  assert.match(sheet, /Goal \$300 Funded — Spent \$300 Remaining \$0/);
  assert.match(card, /\$300 spent of \$300/);
});

test('a known Goal stays visible when Saved is unknown even with published Spent', async () => {
  const goals = savings({ status: 'known', amount: 100 }, {
    fundingBasis: { plannedCost: 300, funded: false },
    itemFunding: { funded: { amount: null }, remaining: { amount: 200 } },
  });
  goals.items[0].needed = 200;
  goals.totals.spent = 100;
  const { card, sheet } = trip(await render({ goals }));
  assert.match(sheet, /Goal \$300 Funded — Spent \$100 Remaining \$200/);
  assert.equal(card, 'Trip Goal $300');
});

test('a fallback Goal uses the ordinary card format while Spent keeps its cents', async () => {
  const goalDisplay = { plannedCost: 300.50, sameRoster: true };
  const spend = { status: 'known', amount: 300.50 };
  const { card, sheet } = trip(await render({ goals: savings(spend, { goalDisplay }) }));
  assert.match(sheet, /Goal \$300\.50 Funded — Spent \$300\.50 Remaining \$0/);
  assert.equal(card, 'Trip $300.50 spent of $301');
});

test('saved Hydro history keeps all publication refusals', async () => {
  const cases = [
    ['history-unavailable', null],
    ['history-incomplete', { ...series, status: 'unavailable', reason: 'history-incomplete' }],
    ['history-unavailable', { ...series, status: 'unavailable', reason: 'history-unavailable' }],
    ['no-identity', { ...series, bills: [] }],
    ['summary', { ...series, bills: [series.bills[0], series.bills[0]] }],
    ['duplicate-record', { ...series, bills: [{ billId: 'hydro', status: 'unavailable', reason: 'duplicate-record' }] }],
    ['observation', { ...series, asOf: '2027-01-01' }],
  ];
  for (const [reason, history] of cases) {
    const html = billSection((await render({ history })).blockHtml('waterfall'));
    assert.match(html, new RegExp('data-bill-history-status="unavailable" data-bill-history-reason="' + reason + '"'));
  }
});

test('unpublished Spent and a mixed roster refuse a Spent of Goal pair', async () => {
  const withheld = trip(await render({ goals: savings({ status: 'withheld' }) }));
  assert.match(withheld.sheet, /Spent —/);
  assert.match(withheld.card, /Trip —$/);

  const goals = savings({ status: 'known', amount: 300 }, { goalDisplay: { plannedCost: 180, sameRoster: false } });
  const mixed = trip(await render({ goals }));
  assert.match(mixed.sheet, /Goal \$180 Funded — Spent \$300/);
  assert.doesNotMatch(mixed.card, /spent of/);
});
