'use strict';
// Invented Ledger spending and targets through the provider sanitizer, Forecast, and Stack entry point.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { build } = require('../fixtures/other-period-target');
const { loadStackPage } = require('../lib/budget-page-harness');

const row = (html, key) => html.match(new RegExp('<li[^>]*data-row="' + key + '"[^>]*>[\\s\\S]*?</li>'))?.[0] || '';
// The Budget figure's published source, wherever OD-095 puts it: the folded surplus term,
// the folded reserve a withheld surplus carries, or the hold itself. The case's expectations
// are unchanged — both Budget readings are still held to the one reserve figure.
const value = html => html.match(/data-source="(?:budgetHold|stackSummary\.surplus\.terms\.household|stackSummary\.surplus\.budgetReserve)"[^>]*>([^<]*)<\/span>/)?.[1];

async function proveBudgetReserveParity() {
  // Each case carries one invented posted 93.72 debit that fits no other row; it is a line item under Other spending.
  // Row 1: spent 1,127.91 is over target, so the reserve rises by the debit and the balance is unchanged (it was deducted separately before).
  // Row 2: spent 230.98 is under the 925 target, so the reserve holds and the balance rises by the debit (381.28 + 93.72).
  for (const [other, reserve, target, balance, invalidTarget] of [
    [1034.19, '$1,602.91', '$925', -202.91, false],
    [137.26, '$925', '$925', 475, false],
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
    if (reserve && reserve !== target) {
      assert.ok(heading.includes(reserve) && heading.includes('Spent / set aside'));
      assert.match(card, /Original plan[^]*?\$925<[^]*?Over category limits[^]*?\$677\.91</);
    } else if (target) assert.ok(heading.includes(target), 'no overrun means the original pair stays');
    else assert.doesNotMatch(cardReserve, /\$0/, 'an unpublished reserve does not show a false zero');
    const view = page.context().recommendation.payPeriodViews.find(view => view.start === input.start);
    assert.equal(view.balanceAfterDeductions ?? null, balance, 'the Budget deduction counts the unassigned debit once');
    if (reserve) await proveNoReserveOnRecordedBases(page, input.start);
  }

  // One category is over by 130.61 while overall spending is below
  // the plan. The other categories retain their 364.63. Both readings
  // of the amount set aside must be 925 + 130.61 = 690.98 + 364.63.
  const input = build(580.61, undefined, { noTransfer: true });
  const page = await loadStackPage({ data: input.data });
  const view = page.context().recommendation.payPeriodViews.find(v => v.role === 'active');
  assert.equal(view.budgetProgress.household.planned.amount, 925);
  assert.equal(view.budgetProgress.household.actual.amount, 690.98);
  assert.equal(view.stackSummary.categoryOverage, 130.61);
  assert.equal(value(row(page.blockHtml('waterfall'), 'budget')), '$1,055.61');
  const card = page.blockHtml('cards').split('data-stack-card="budget"')[1].split('</details>')[0];
  assert.match(card.split('</summary>')[0], /Spent \/ set aside[^]*?\$1,055\.61/);
  assert.match(card, /Original plan[^]*?\$925<[^]*?Over category limits[^]*?\$130\.61/);
}

// A completed period's surplus can be a recorded snapshot or a posted payday transfer. The waterfall prints no Budget
// deduction then, so the Budget card must print no reserve row either (a stale deduction beside a recorded result).
// The real card renderer draws the same published view with only the surplus basis changed.
async function proveNoReserveOnRecordedBases(page, start) {
  const ctx = page.context();
  const view = ctx.recommendation.payPeriodViews.find(v => v.start === start);
  const cardsFile = path.join(__dirname, '..', '..', 'public', 'stack-cards.js');
  const draw = basis => {
    const exported = { exports: {} };
    vm.runInNewContext(fs.readFileSync(cardsFile, 'utf8'), { window: { StackBlocks: page.sandbox.StackBlocks }, module: exported });
    const changed = { ...view, stackSummary: { ...view.stackSummary, surplus: { ...view.stackSummary.surplus, basis } } };
    return exported.exports.buildCardsHTML({ ...ctx, recommendation: { ...ctx.recommendation, payPeriodViews: [changed] } });
  };
  assert.match(draw('calculated'), /data-row="budget-reserve"/, 'control: another basis still prints the reserve row');
  for (const basis of ['last-recorded-snapshot', 'posted-payday-transfer']) {
    const html = draw(basis);
    assert.ok(html.includes('data-stack-card="budget"'), 'the Budget card still renders on ' + basis);
    assert.doesNotMatch(html, /data-row="budget-reserve"|data-source="budgetHold"/, 'no reserve row on ' + basis);
  }
}

module.exports = { proveBudgetReserveParity };
if (require.main === module) {
  proveBudgetReserveParity().catch(error => { console.error(error); process.exitCode = 1; });
}
