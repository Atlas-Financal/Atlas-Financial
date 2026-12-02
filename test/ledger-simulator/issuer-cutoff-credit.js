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
    assert.match(card, /aria-label="Paid back [^"]*\$33"/);
    assert.match(control, /aria-label="Paid back [^"]*\$9"/);
    assert.doesNotMatch(card + control, /aria-label="Minimum covered|stack-credit-tick/, 'the Credit rows print no check');
    const sheet = page.sandbox.StackSheet.html(ctx, 'card:travelvisa');
    const covered = html => /<dt>Minimum<\/dt><dd[^>]*>(?:(?!<\/dd>)[\s\S])*✓/.test(html);
    assert.equal(covered(page.sandbox.StackSheet.html(ctx, 'card:cashback')), false, 'the control card\'s sheet shows no check');
    assert.match(sheet, /<dt>Paid back<\/dt>.*?\$33/s);
    marks.push(covered(sheet));
  }
  assert.deepEqual(marks, [true, false, false], 'the card sheet\'s minimum check follows the issuer cutoff');
}

module.exports = { proveIssuerCutoffCredit };
if (require.main === module) proveIssuerCutoffCredit().catch(error => { console.error(error); process.exitCode = 1; });
