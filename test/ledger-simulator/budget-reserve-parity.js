'use strict';
// Invented Ledger spending and targets through the provider sanitizer, Forecast, and Stack entry point.
const assert = require('node:assert/strict');
const { build } = require('../fixtures/other-period-target');
const { loadStackPage } = require('../lib/budget-page-harness');

const row = (html, key) => html.match(new RegExp('<li[^>]*data-row="' + key + '"[^>]*>[\\s\\S]*?</li>'))?.[0] || '';
const value = html => html.match(/data-source="budgetHold"[^>]*>([^<]*)<\/span>/)?.[1];

async function proveBudgetReserveParity() {
  for (const [other, reserve, target, balance, invalidTarget] of [
    [1034.19, '$1,509.19', '$925', -202.91, false],
    [137.26, '$925', '$925', 381.28, false],
    [137.26, '', '', null, true],
  ]) {
    const input = build(other);
    if (invalidTarget) input.plan.budget.categories[0].plannedPayday = 'invalid';
    const page = await loadStackPage({ data: input.data });
    assert.equal(page.status(), 'rendered', 'Stack reaches the real renderers');
    assert.equal(page.selectPeriod(input.start), input.start);
    const waterfall = row(page.blockHtml('waterfall'), 'budget');
    const cards = page.blockHtml('cards');
    const card = cards.match(/<details[^>]*data-stack-card="budget"[^>]*>[\s\S]*?<\/details>/)?.[0];
    assert.ok(card, 'the Budget card rendered');
    const cardReserve = row(card, 'budget-reserve');
    assert.match(waterfall, /Budget/);
    assert.match(cardReserve, />Budget</);
    assert.equal(value(waterfall), reserve);
    assert.equal(value(cardReserve), reserve || '—');
    const heading = card.split('</summary>')[0];
    if (target) assert.ok(heading.includes(target), 'the card keeps the plan target in its spent/target header');
    else assert.doesNotMatch(cardReserve, /\$0/, 'an unpublished reserve does not show a false zero');
    const view = page.context().recommendation.payPeriodViews.find(view => view.start === input.start);
    assert.equal(view.balanceAfterDeductions ?? null, balance, 'the financial deduction itself did not move');
  }
}

module.exports = { proveBudgetReserveParity };
if (require.main === module) {
  proveBudgetReserveParity().catch(error => { console.error(error); process.exitCode = 1; });
}
