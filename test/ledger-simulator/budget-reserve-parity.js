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
  // 3.7 ONE POT (hand): plan 220+85+60+35+45+30+450 = 925. Row 1 spent 1,034.19 + 110.37 + 93.72 = 1,238.28 > 925, so the
  // Budget deduction is max(925, 1,238.28) = 1,238.28 (the 93.72 counted once). Row 2 spent 341.35 < 925: 925.
  // 3.7 (the larger of total budgeted and total spent) and 3.1-1: the plan figure after deductions is the planned pay 1,400
  // less that deduction, an estimate: 161.72 and 475. 3.3 decision 1: Surplus counts the pay as 0 while it is not confirmed
  // (due Sep 25, no verified receipt on Oct 4), so it reads -1,238.28 and -925. The plan figure is never money to spend.
  for (const [other, reserve, target, balance, surplus, invalidTarget] of [
    [1034.19, '$1,238', '$925', 161.72, -1238.28, false],
    [137.26, '$925', '$925', 475, -925, false],
    [137.26, '', '', null, null, true],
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
    // R14 (owner asked for it to go): the Budget card has no reserve row; the waterfall Budget line is the single home.
    assert.doesNotMatch(card, /data-row="budget-reserve"/, 'R14: no reserve row on the Budget card');
    assert.equal(value(waterfall), reserve);
    assert.equal(cardReserve, '', 'R14: the card prints no second Budget figure');
    const heading = card.split('</summary>')[0];
    if (target) assert.ok(heading.includes(target), 'the card keeps the plan target in its spent/target header');
    else assert.doesNotMatch(cardReserve, /\$0/, 'an unpublished reserve does not show a false zero');
    const view = page.context().recommendation.payPeriodViews.find(view => view.start === input.start);
    assert.equal(view.balanceAfterDeductions ?? null, balance, 'the Budget deduction counts the unassigned debit once');
    const current = view.stackSummary.surplus;
    assert.equal(current.amount, surplus, 'current Surplus excludes the pay that is not confirmed');
    if (surplus !== null) {
      assert.deepEqual([current.terms.income, current.terms.household, current.trust, current.incomeBasis],
        [0, -surplus, 'estimated', 'verified-only'], 'current Surplus is an estimate that counts no unconfirmed pay');
      const printed = page.blockHtml('waterfall').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
      const shown = require('../lib/whole-dollars').printed(surplus);
      assert.ok(printed.endsWith('Surplus after deductions ' + shown), 'the page prints current Surplus ' + shown);
    }
    if (reserve) await proveNoReserveOnRecordedBases(page, input.start);
  }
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
  assert.doesNotMatch(draw('calculated'), /data-row="budget-reserve"/, 'control: R14 prints no reserve row on any basis');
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
