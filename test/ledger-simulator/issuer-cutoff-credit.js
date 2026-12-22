'use strict';

const assert = require('node:assert/strict');
const Assistant = require('../../scripts/assistant-packet');
const { loadStackPage } = require('../lib/budget-page-harness');
const { observeStatement } = require('../fixtures/issuer-cutoff-credit-world');

function cardButton(html, id) {
  const button = html.match(new RegExp('<button\\b[^>]*data-stack-sheet="card:' + id + '"[^>]*>[\\s\\S]*?<\\/button>'))?.[0];
  assert.ok(button, id + ': Credit row opens this card sheet');
  return button;
}

async function proveIssuerCutoffCredit() {
  // Bills has 500 minus three posted debits (17, 16, 9). Reserve the
  // 150 budget, the control card's 10, and the issuer minimum still due.
  const cases = [
    ['2026-09-18', 0, 298],
    ['2026-09-19', 8, 290],
    ['2026-09-21', 24, 274]
  ];
  const marks = [];
  for (const [cutoff, due, close] of cases) {
    const data = observeStatement(cutoff);
    const page = await loadStackPage({ data });
    assert.equal(page.status(), 'rendered');
    assert.deepEqual(page.errors, []);
    const ctx = page.context();
    const advice = ctx.recommendation;
    const view = advice.payPeriodViews.find(period => period.role === 'active');
    const packet = Assistant.buildPacket({ data, periods: null, questionsMarkdown: '' }).forecast;
    const totals = packet.payPeriodTotals.periods.find(period => period.role === 'current' && period.offset === 0);

    assert.equal(view.bills.find(bill => bill.id === 'travel').remaining, due);
    assert.equal(view.bills.find(bill => bill.id === 'control').remaining, 10);
    assert.equal(advice.sim.totals.obligations, due + 10);
    assert.equal(view.billsAccountPeriodBalance.amount, close);
    assert.equal(packet.currentPeriodAction.bills.find(bill => bill.id === 'travel').remaining, due);
    assert.equal(totals.billsEndingBalance.amount, close);

    const creditHtml = page.blockHtml('credit');
    const card = cardButton(creditHtml, 'travelvisa');
    const control = cardButton(creditHtml, 'cashback');
    const lines = view.stackSummary.credit.lines;
    assert.equal(lines.find(line => line.id === 'travelvisa').paidBack.amount, 33);
    assert.equal(lines.find(line => line.id === 'cashback').paidBack.amount, 9);
    for (const id of ['travelvisa', 'cashback']) {
      const line = lines.find(item => item.id === id);
      assert.deepEqual([line.spent.amount, line.currentPurchaseRepayment.amount], [0, 0], id + ': nothing spent, nothing repaid');
    }
    // Each row is paid / total: the confirmed payments to the card (17 + 16 = 33, and 9; never capped) over the larger of its
    // spending (none) and its minimum (24, and 19).
    const pair = html => html.replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim().match(/(\S+) \/ (\S+)$/).slice(1);
    assert.deepEqual([pair(card), pair(control)], [['$33', '$24'], ['$9', '$19']], 'the Credit rows');
    assert.doesNotMatch(card + control, /aria-label="Minimum covered|stack-credit-tick|Minimum \$/, 'the Credit rows print no check and no Minimum words');
    // The sheets: what still counts after the issuer's cutoff decides Still owing, never the gross 33.
    const owing = html => html.match(/<dt>Still owing<\/dt><dd[^>]*>(?:<span[^>]*>)?([^<]*)</)[1];
    const sheet = page.sandbox.StackSheet.html(ctx, 'card:travelvisa');
    assert.equal(owing(page.sandbox.StackSheet.html(ctx, 'card:cashback')), '$10', 'the control card still owes 19 - 9');
    assert.equal(owing(sheet), '$' + due, 'the sheet owes exactly the minimum still due after the cutoff');
    assert.doesNotMatch(sheet, /✓/, 'and prints no check');
    marks.push(owing(sheet) === '$0');
  }
  assert.deepEqual(marks, [true, false, false], 'the card sheet reads settled only while the issuer cutoff leaves nothing due');
}

module.exports = { proveIssuerCutoffCredit };
if (require.main === module) proveIssuerCutoffCredit().catch(error => { console.error(error); process.exitCode = 1; });
