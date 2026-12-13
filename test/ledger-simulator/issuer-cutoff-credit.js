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
    // #2281 (b): the rows print the proved repayment of current spending (none is proved in this invented world), so the paying-side 33 and 9 are
    // asserted on the published lines and the rows print no Paid back amount; the minimum check below is what follows the issuer cutoff.
    const lines = view.stackSummary.credit.lines;
    assert.equal(lines.find(line => line.id === 'travelvisa').paidBack.amount, 33);
    assert.equal(lines.find(line => line.id === 'cashback').paidBack.amount, 9);
    // Nothing was spent on either card this period and nothing is proved repaid against current spending, so each row reads "$0" (spent 0 prints no
    // slash), never the paying-side 33 or 9.
    for (const id of ['travelvisa', 'cashback']) {
      const line = lines.find(item => item.id === id);
      assert.deepEqual([line.spent.amount, line.currentPurchaseRepayment.amount], [0, 0], id + ': nothing spent, nothing repaid');
    }
    // Owner, 2026-12-10: spending proved zero means no pair on the row; the right side is the card's published minimum (or nothing).
    assert.doesNotMatch(card + control, /aria-label="Paid back|stack-credit-x/, 'a proved-zero card prints no paid back figure');
    assert.match(card, /stack-credit-mn">Minimum \$\d/);
    assert.match(control, /stack-credit-mn">Minimum \$\d/);
    assert.doesNotMatch(card + control, /\$33|\$9\b/, 'the rows print no paying-side amount');
    assert.doesNotMatch(card + control, /aria-label="Minimum covered|stack-credit-tick/, 'the Credit rows print no check');
    const sheet = page.sandbox.StackSheet.html(ctx, 'card:travelvisa');
    const summary = html => html.split('</dl>')[0].replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim();
    assert.match(summary(page.sandbox.StackSheet.html(ctx, 'card:cashback')), /Minimum \$19 Paid back \$9 Still owing \$10$/);
    assert.ok(summary(sheet).endsWith('Minimum $24 Paid back $' + (24 - due) + ' Still owing $' + due));
    const dropdown = page.blockHtml('waterfall').split('data-debt-id="travelvisa"')[1]?.split('</li>')[0];
    if (due) assert.ok(summary(dropdown).endsWith('Minimum $' + (24 - due) + ' / $24'));
    marks.push(!dropdown);
  }
  assert.deepEqual(marks, [true, false, false], 'only the settled card drops out at the issuer cutoff');
}

module.exports = { proveIssuerCutoffCredit };
if (require.main === module) proveIssuerCutoffCredit().catch(error => { console.error(error); process.exitCode = 1; });
