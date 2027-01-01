'use strict';

// #2091: pin words at the Stack entry point using invented evidence only.
// Mutants are in-memory substitutions of the real renderer, never file edits.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const Forecast = require('../public/forecast');
const fixture = require('./fixtures/savings-daily-consumer-data');
const { loadStackPage, stripMarkup } = require('./lib/budget-page-harness');

const publicDir = path.resolve(__dirname, '../public');
const trustWords = /\b(?:estimated|calculated|to\s+confirm)\b|[≈≥]/i;

// Snapshots enter at the Forecast publication seam. The real Stack boot,
// period selection, block printers and saved-close renderer still run.
async function render(overrides, mutation) {
  const data = fixture();
  data.debts = [{ id: 'invented-blue', label: 'Invented Blue Card' }];
  data.plan.budget.categories.push({ id: "other-spend", label: "Other spend", class: "essential",
    plannedMonthly: 140, ownerLine: "Other spend", futurePayPeriodReserve: 70, futurePayPeriodReserveSource: "invented" });
  const read = fs.readFileSync;
  try {
    if (mutation) {
      const [file, before, after] = mutation;
      fs.readFileSync = function (name, ...args) {
        const source = read.call(this, name, ...args);
        if (name !== path.join(publicDir, file)) return source;
        assert.equal(source.split(before).length, 2, 'mutant must hit exactly one production expression');
        return source.replace(before, after);
      };
    }
    const page = await loadStackPage({ data, Forecast: { ...Forecast, ...overrides } });
    assert.equal(page.status(), 'rendered', 'the real Stack entry point rendered');
    assert.deepEqual(page.errors, []);
    return page;
  } finally {
    fs.readFileSync = read;
  }
}

const fig = (amount, trust) => ({ amount, trust, reasons: [] });
const blue = {
  id: 'invented-blue', label: 'Invented Blue Card',
  paidBack: fig(27, 'calculated'), target: fig(83, 'estimated'),
  // #2281 (b): the stack row prints repaid over spent. This invented estimated line states both (27 of 83) so the printed row and the mutants stay observable.
  currentPurchaseRepayment: fig(27, 'calculated'), spent: fig(83, 'estimated'),
  minimum: fig(16, 'calculated'), stillToPayBack: fig(56, 'estimated'),
  balance: fig(407, 'estimated'), cardActivityHold: true, cardActivityAsOf: '2026-10-03',
};
const credit = {
  lines: [blue], totals: { paidBack: blue.paidBack, target: blue.target, currentRepaid: blue.currentPurchaseRepayment, currentSpent: blue.spent },
};
function withInventedCredit(...args) {
  const advice = Forecast.recommend(...args);
  return { ...advice, payPeriodViews: advice.payPeriodViews.map(view => ({
    ...view,
    stackSummary: { ...view.stackSummary, credit,
      creditBreakdown: { basis: 'targets', rows: [{ debtId: blue.id, amount: 56, trust: 'estimated' }] } },
  })) };
}

const creditProof = async mutant => {
  const page = await render({ recommend: withInventedCredit }, mutant);
  const ctx = page.context();
  const rows = [
    page.blockHtml('credit').match(/<li><button[^>]+data-stack-sheet="card:invented-blue">[\s\S]*?<\/li>/)?.[0],
    page.sandbox.StackWaterfall.html(ctx, { creditOpen: true })
      .match(/<li class="wf-card"[^>]+data-debt-id="invented-blue">[\s\S]*?<\/li>/)?.[0],
  ];
  assert.ok(rows.every(Boolean), 'both Credit rows exist');
  assert.deepEqual(rows.map(stripMarkup), ['Invented Blue Card $407 $27 / $83', 'Invented Blue Card $27 / $83'],
    'Credit rows print only the name and paid / total');
  const labels = rows.flatMap(html => [...html.matchAll(/(?:aria-label|title)="([^"]*)"/g)].map(match => match[1]));
  assert.doesNotMatch(labels.join(' '), trustWords, 'Credit accessible labels do not expose trust words');
};

test('Credit dropdown and stack rows keep plain paid / total on a held, estimated card', async () => {
  await creditProof();
  const waterfall = '${due}</span></span></li>`';
  const stack = '${esc(spentName(r))}</i>`';
  const name = '<b>${esc(line.label)}${star}</b></span>';
  for (const [mutation, message] of [
    [['stack-waterfall.js', waterfall, waterfall.replace('</span>', ' calculated</span>')], /only the name and paid \/ total/],
    [['stack-credit.js', stack, stack.replace('</i>', ' to confirm</i>')], /only the name and paid \/ total/],
    [['stack-credit.js', name, name.replace('<b>', '<b title="estimated">')], /accessible labels do not expose trust words/],
    [['stack-credit.js', name, name.replace('</b>', ' Minimum</b>')], /only the name and paid \/ total/],
  ]) await assert.rejects(() => creditProof(mutation), message);
});

const bill = (id, label, props) => ({
  id, label, kind: 'bill', date: '2026-09-29', planned: 91, amount: 91,
  confidence: 'confirmed', status: 'PAID', settlement: 'represented', remaining: 0, ...props,
});
const archive = {
  start: '2026-09-25', end: '2026-10-08', role: 'lookback', timelineRole: 'past',
  lookback: true, capturedClose: { source: 'period-history' },
  bills: [
    bill('invented-short', 'Invented water', {
      actual: 44, paymentState: 'partly-paid', shortfall: 47, shortfallTrust: 'estimated',
    }),
    bill('invented-over', 'Invented heat', { actual: 98, excess: 7, excessTrust: 'calculated' }),
    bill('invented-carried', 'Invented service', { status: 'carried', settlement: 'carried', actual: null }),
  ],
};
const archivedProof = async (id, expected, mutation) => {
  const page = await render({ savedBudgetCloseDisplay: () => archive }, mutation);
  assert.equal(page.selectedKey(), archive.start, 'the saved close is the selected Stack view');
  const html = page.blockHtml('waterfall');
  assert.match(html, /data-payday-period-bills/, 'the saved Bills list is on the rendered Stack');
  const rows = [...html.matchAll(/<details class="bill-detail"[^>]*>[\s\S]*?<\/details>/g)]
    .map(match => match[0]).filter(row => row.includes('data-period-bill="' + id + '"'));
  assert.equal(rows.length, 1, 'the saved occurrence prints once');
  assert.match(stripMarkup(rows[0]), expected, 'saved bill wording matches its own occurrence');
};

test('saved-close bill wording keeps the partial amount, excess amount and carry distinct', async () => {
  for (const [id, wording, file, original, broken] of [
    ['invented-short', /Partly paid \$47\.00 still to pay/i, 'bill-detail.js', "' still to pay'", "' paid in full'"],
    ['invented-over', /Paid over planned \$7\.00 excess/, 'bill-detail.js', "fact('Paid over planned',", "fact('Paid in full',"],
    ['invented-carried', /Invented service.*carried at close/i, 'stack-waterfall.js', "? 'carried at close'", "? 'paid at close'"],
  ]) {
    await archivedProof(id, wording);
    await assert.rejects(() => archivedProof(id, wording, [file, original, broken]), /saved bill wording/);
  }
});

const futureProof = async mutation => {
  const page = await render({}, mutation);
  const future = page.context().recommendation.payPeriodViews.find(view => view.role === 'future');
  assert.ok(future, 'the invented plan offers a future period');
  assert.equal(page.selectPeriod(future.start), future.start);
  const row = page.blockHtml('cards').match(/<li\b[^>]*data-stack-sheet="budget:other-spend"[\s\S]*?<\/li>/)?.[0];
  const sheet = page.sandbox.StackSheet.html(page.context(), 'budget:other-spend');
  assert.ok(row && sheet, 'the future Other Spend row and its sheet both render');
  const blocks = ['waterfall', 'cards', 'credit'].map(name => page.blockHtml(name));
  assert.ok(blocks.every(Boolean), 'all the future Stack blocks render');
  assert.doesNotMatch([...blocks, sheet].map(stripMarkup).join(' '), trustWords,
    'future Stack figures do not print a trust tag or estimate marker');
  assert.equal(stripMarkup(row), 'Other Spend $0 / $70', 'the future row prints the projected zero and reserve, not posted spending');
  // Wording: spent is not posted in a future period, so the sheet's spent side prints the withheld dash (no figure); the
  // reserve ($70) stays printed, with no Left row (manual 10.2).
  assert.match(stripMarkup(sheet), /Other Spend — \/ \$70$/, 'the sheet prints the reserve and no Left row');
};

test('future Other Spend and the future Stack blocks do not print trust tags', async () => {
  await futureProof();
  const amount = "esc(targetText) + '</i>'";
  await assert.rejects(() => futureProof(['stack-cards.js', amount, "esc(targetText) + ' estimated</i>'"]),
    /do not print a trust tag/);
});
