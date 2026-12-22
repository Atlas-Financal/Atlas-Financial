'use strict';
/* A card with a known minimum due and no other credit reading prints "$0 / <that minimum>", never "$0 / $0", on every place that
 * lists cards: the Credit card and the Credit rows of the income list. Invented household (the repo's stack-card-summary
 * fixture): its Travel card has a 60 minimum in the pay period starting 2026-09-11 and none in the one starting 2026-08-28.
 * `node test/test-credit-known-minimum-pair.js` */
const assert = require('node:assert/strict');
const fixture = require('./fixtures/figures-inputs/stack-card-summary.json');
const { loadStackPage } = require('./lib/budget-page-harness');
const { publishCreditRows, creditDisplayView } = require('../public/forecast-card-period');

const text = html => html.replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim();
const incomeRow = (html, id) => text(html.match(new RegExp(`data-debt-id="${id}"[^>]*>[\\s\\S]*?</li>`))[0].replace(/^[^>]*>/, ''));
const cardRow = (html, id) => text(html.match(new RegExp(`data-stack-sheet="card:${id}"[^>]*>[\\s\\S]*?</button>`))[0].replace(/^[^>]*>/, ''));

(async () => {
  const page = await loadStackPage({ data: structuredClone(fixture.data), periods: fixture.periods });
  const show = start => {
    assert.equal(page.selectPeriod(start), start);
    const ctx = page.context();
    return { ctx, view: ctx.recommendation.payPeriodViews.find(view => view.start === start), card: page.blockHtml('credit'),
      income: () => page.sandbox.StackWaterfall.html(ctx, { creditOpen: true }) };
  };
  const due = show('2026-09-11');
  assert.equal(cardRow(due.card, 'travelvisa'), 'Travel $0 / $60');
  assert.equal(cardRow(due.card, 'cashback'), 'Cash Back $0 / $0', 'a card with no minimum keeps $0 / $0');
  assert.equal(incomeRow(due.income(), 'travelvisa'), 'Travel $0 / $60', 'the income list says the same');
  assert.match(text(due.card), /^Credit paid back \/ spent this pay period \$0 \/ \$60 /, 'the heading sums its rows');
  assert.equal(due.view.stackSummary.credit.totals.deduction.amount, 60, 'the deduction is the figure it was');

  const none = show('2026-08-28');
  assert.equal(cardRow(none.card, 'travelvisa'), 'Travel $0 / $0', 'no minimum due that period');

  // No Credit reading at all: the Bills split still knows the minimum.
  const bare = show('2026-09-11');
  const credit = bare.view.stackSummary.credit;
  bare.view.stackSummary.credit = null;
  assert.match(incomeRow(bare.income(), 'travelvisa'), / \$0 \/ \$60$/);
  bare.view.stackSummary.credit = credit;

  // A card on hold: its unknown spending is not a reason to hide the minimum; spending it does know stays as it is.
  const unknown = { amount: null, trust: 'unavailable', reasons: [] };
  const held = spent => publishCreditRows({ totals: {}, lines: [{ id: 'invented', cardActivityHold: true, spent, paidBack: unknown,
    currentPurchaseRepayment: unknown, minimum: { amount: 25, trust: 'calculated', reasons: [] } }] });
  const { lines: [line], totals } = held(unknown);
  assert.deepEqual([line.creditRow.paid, line.creditRow.total, totals.rowTotals.total], [0, 25, 25]);
  assert.equal(held({ amount: 12, trust: 'calculated', reasons: [] }).lines[0].creditRow.total, 12, 'its own proved spending stays');

  // A period that has not begun: a 25 minimum already covered by an earlier payment owes nothing there ($0 / $0); uncovered it is $0 / $25.
  const ahead = (value, role = 'future') => creditDisplayView({ role, stackSummary: { credit: { totals: {}, lines: [{ id: 'invented', spent: unknown,
    paidBack: unknown, currentPurchaseRepayment: unknown, minimum: { amount: 25, trust: 'calculated', reasons: [] }, minimumCovered: { value } }] } } })
    .stackSummary.credit.lines[0].creditRow;
  assert.deepEqual([ahead(true), ahead(false), ahead('unknown')].map(row => [row.paid, row.total]), [[0, 0], [0, 25], [0, 25]]);
  assert.equal(ahead(true, 'lookback').total, 25, 'a finished period keeps its minimum in the pair');
  console.log('credit known minimum pair: ok');
})().catch(error => { console.error(error); process.exitCode = 1; });
