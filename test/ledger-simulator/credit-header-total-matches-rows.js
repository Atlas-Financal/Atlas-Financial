'use strict';

const assert = require('node:assert/strict');
const { loadStackPage } = require('../lib/budget-page-harness');
const { world } = require('./household');
const { observation } = require('./replay');

// Dale's live-page report D3, repaired for the three blockers. The invented household (seed 73, day 1) has a future
// period whose published card total is 34.37 + 11.03 + 80.90 = 126.30, and three other shown rows whose targets are
// unknown zeros (a published 0 with new-charges-unavailable). Those rows print a dash, so neither Credit headline may
// print the partial 126.30. The Surplus Credit term stays its own figure.
const SEED = 73, DAY = 1;
const text = html => html.replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim();
const creditLine = html => text(html.match(/<li class="wf-line wf-credit[\s\S]*?<\/button>/)[0]);
const cardHead = html => {
  const figure = html.match(/data-stack-credit-total[^>]*>([\s\S]*?)<\/span><\/span><span class="stack-credit-go"/);
  return figure ? text(figure[1]) : '';
};

async function proveCreditHeaderTotalMatchesRows() {
  const observed = await observation(SEED, DAY, [], undefined, world(SEED, DAY, []));
  assert.ok(observed.qualified, 'the invented reading qualifies');
  const page = await loadStackPage({ data: observed.data, periods: null });
  assert.equal(page.status(), 'rendered');
  const view = page.context().recommendation.payPeriodViews.find(period => period.role === 'future'
    && period.stackSummary?.credit?.totals?.target?.amount === 126.3);
  assert.ok(view, 'a future period publishes the three targets summing to 126.30');
  const targets = view.stackSummary.credit.lines.filter(line => line.target.amount > 0)
    .map(line => [line.id, Math.round(line.target.amount * 100)]);
  assert.deepEqual(JSON.parse(JSON.stringify(targets)), [['travelvisa', 3437], ['cashback', 1103], ['heloc', 8090]], 'the rows with a total, in cents');
  const placeholders = view.stackSummary.credit.lines.filter(line => line.target.amount === 0
    && line.target.reasons.includes('new-charges-unavailable')).map(line => line.id);
  assert.deepEqual(JSON.parse(JSON.stringify(placeholders)), ['tdcc', 'triangle', 'mbna'], 'three shown rows are unknown-zero placeholders');
  view.stackSummary.surplus = { amount: null, terms: null, trust: 'unavailable', projected: true, reason: 'invented withheld Surplus' };
  assert.equal(page.selectPeriod(view.start), view.start);
  const html = page.sandbox.StackWaterfall.html(page.context(), { creditOpen: true });
  const credit = page.blockHtml('credit');
  assert.equal(creditLine(html), '− Credit $0 / —', 'the waterfall withholds the partial rows total: ' + creditLine(html));
  assert.equal(cardHead(credit), '$0 / —', 'the Credit card head withholds the same partial total: ' + cardHead(credit));
  const rows = [...html.matchAll(/data-debt-id="(travelvisa|cashback|tdcc|triangle|mbna|heloc)">([\s\S]*?)<\/li>/g)]
    .map(match => match[1] + ' ' + text(match[2].split('</b></span>')[1]));
  assert.deepEqual(rows, [
    'travelvisa $0 / $34', 'cashback $0 / $11', 'tdcc $0 / —', 'triangle $0 / —', 'mbna $0 / —', 'heloc $0 / $81',
  ], 'known rows keep their own totals and unknown rows stay dashes');
  view.stackSummary.surplus = { amount: 100, terms: { income: 226.3, bills: 0, household: 0, mortgage: 0, credit: 9 }, trust: 'calculated', projected: true };
  assert.equal(page.selectPeriod(view.start), view.start);
  const again = page.sandbox.StackWaterfall.html(page.context(), { creditOpen: true });
  assert.equal(creditLine(again), '− Credit $0 / —', 'a published deduction does not replace the withheld rows total');
  assert.equal(cardHead(page.blockHtml('credit')), '$0 / —', 'the Credit card head stays withheld after the deduction is published');
  assert.equal(view.stackSummary.surplus.terms.credit, 9, 'the Surplus Credit term stays the published deduction');
}

module.exports = { proveCreditHeaderTotalMatchesRows };
