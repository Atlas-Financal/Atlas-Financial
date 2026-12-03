'use strict';

const assert = require('node:assert/strict');
const { loadStackPage } = require('../lib/budget-page-harness');
const { world } = require('./household');
const { observation } = require('./replay');

// Dale's live-page report D3: the Credit header read "paid / —" while every card row under it showed a total. The header's
// right side was the Surplus deduction, which a period with unconfirmed income or bills withholds (Forecast publishes
// surplus { amount: null, terms: null } with no deductions) while the Credit rows, built from the cards alone, stay published.
// The invented household (seed 73, day 1) has three cards with a target in its first future period: 34.37 + 11.03 + 80.90 =
// 126.30 by hand. The Surplus is withheld exactly as Forecast publishes it for such a period; the Credit lines and totals are
// Forecast's own, read through the real Stack page.
const SEED = 73, DAY = 1;
const text = html => html.replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim();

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
  view.stackSummary.surplus = { amount: null, terms: null, trust: 'unavailable', projected: true, reason: 'invented withheld Surplus' };
  assert.equal(page.selectPeriod(view.start), view.start);
  const html = page.sandbox.StackWaterfall.html(page.context(), { creditOpen: true });
  const head = text(html.match(/<li class="wf-line wf-credit[\s\S]*?<\/button>/)[0]);
  assert.equal(head, '− Credit $0 / $126', 'the header shows the total of its rows, not a dash: ' + head);
  const rows = [...html.matchAll(/data-debt-id="(travelvisa|cashback|heloc)">([\s\S]*?)<\/li>/g)]
    .map(match => match[1] + ' ' + text(match[2].split('</b></span>')[1]));
  assert.deepEqual(rows, ['travelvisa $0 / $34', 'cashback $0 / $11', 'heloc $0 / $81'], 'each row shows its own total');
}

module.exports = { proveCreditHeaderTotalMatchesRows };
