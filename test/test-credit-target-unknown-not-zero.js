'use strict';
/* #1979. Forecast retains the planning target. The simplified Credit sheet shows
 * Spent, Paid back and Still owing. An unlinked merchant credit leaves current
 * spending unknown with or without a minimum. No figure should imply zero.
 * Mutant: a Credit block that renders "≥" is caught by the no-"≥" check.
 *
 * The page path is the real one (the provider reader, Forecast, the Stack shell and Credit block); nothing is computed here.
 * Invented data only. `node test/test-credit-target-unknown-not-zero.js`
 */
const assert = require('node:assert/strict');
const path = require('node:path');
const from = require('node:module').createRequire(path.join(__dirname, '..', 'package.json'));
// Invented identity map: no household rules are read.
const identity = { rules: [], billPaymentPayees: [] };
const reg = from.resolve('./docs/connectivity/transaction-identity.json');
require.cache[reg] = { id: reg, loaded: true, exports: identity };
from('./test/acceptance/harness');
const { world } = from('./test/fixtures/card-coverage-aggregate-world');
const Live = from('./scripts/live-plan');
const { loadStackPage } = from('./test/lib/budget-page-harness');

let checks = 0;
const ok = (cond, label, detail = '') => { assert.ok(cond, label + (detail ? ' — ' + detail : '')); checks++; console.log('  PASS  ' + label); };
const visible = html => html.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();

async function scenario(hasMinimum) {
  const input = world([['card', 47, null, 'purchase'], ['card', -16, null, 'refund']],
    { identity, edit(w) {
      if (!hasMinimum) w.data.plan.obligations = [];
      for (const account of w.payload.accounts) account.last_fetch = w.asOf + 'T17:00:00Z';
    } });
  const { data } = Live.fromObservation({ ...input, periods: [] });
  const page = await loadStackPage({ data });
  assert.equal(page.status(), 'rendered');
  const ctx = page.context();
  const active = ctx.recommendation.payPeriodViews.find(view => view.role === 'active');
  const card = active.stackSummary.credit.lines.find(line => line.id === input.cardId);
  const sheet = page.sandbox.StackSheet.html(ctx, 'card:' + input.cardId);
  const owing = /<dt>Still owing<\/dt><dd[^>]*>([\s\S]*?)<\/dd>/.exec(sheet)[1];
  const credit = page.blockHtml('credit');
  const head = /data-stack-credit-total[^>]*>([\s\S]*?)<\/span><\/span><span class="stack-credit-go"/.exec(credit);
  const row = /stack-credit-fig[^>]*>([\s\S]*?)<\/span><svg class="stack-chev"/.exec(credit);
  return { card, sheet, owing: visible(owing), head: head ? visible(head[1]) : '', row: row ? visible(row[1]) : '',
    credit, page, ctx, cardId: input.cardId };
}

(async () => {
  const noBound = x => !/≥/.test(x);
  console.log('1. Unknown new charges, a $25 minimum: only Forecast retains the planning minimum');
  const a = await scenario(true);
  ok(a.card.target.amount === 25 && a.card.target.newCharges === null && a.card.target.reasons.includes('new-charges-unavailable'),
    'Forecast publishes a target of 25 with new-charges-unavailable', JSON.stringify(a.card.target));
  ok(a.owing === '—' && !a.sheet.includes('<dt>Target</dt>'), 'unknown spending keeps Still owing unavailable', a.owing);
  ok(a.head === '— / —', 'both unknown figures stay unavailable', a.head);
  const rowNoBalance = a.row.replace(/ \$[\d,]+(?= — \/ —$)/, ''); // Owner, 2026-12-10: the card's balance sits under its name
  ok(/— \/ —$/.test(a.row) && !/\$/.test(rowNoBalance), 'the Credit row reads "— / —", not the old "/ $25"', a.row);
  ok(noBound(a.sheet) && noBound(a.credit), 'no "≥" anywhere on the sheet or the Credit block');

  console.log('2. Unknown new charges, no minimum: a target of zero only because charges are unknown never prints as $0');
  const b = await scenario(false);
  ok(b.card.target.amount === 0 && b.card.target.reasons.includes('new-charges-unavailable'),
    'Forecast publishes a target of 0 with new-charges-unavailable', JSON.stringify(b.card.target));
  ok(b.owing === '—', 'Still owing is unavailable', b.owing);
  const zeroTarget = /\/ ?\$0(?![\d.])/;
  ok(noBound(b.sheet) && noBound(b.credit), 'no "≥" anywhere on the sheet or the Credit block');
  ok(!zeroTarget.test(b.owing) && !zeroTarget.test(b.head) && !zeroTarget.test(b.row), 'no "$0" target on the sheet, the row or the head', [b.owing, b.head, b.row].join(' | '));
  ok(b.head === '— / —' && /\/ —$/.test(b.row), 'the Credit head shows both dashes and the row a dash after the slash', b.head + ' | ' + b.row);
  ok(/data-stack-credit-row-balance/.test(b.credit), 'the separate balance is preserved');

  console.log('3. A published spent amount prints exactly');
  {
    const line = a.card;
    line.spent = { amount: 47, trust: 'calculated', reasons: [] };
    const exact = visible(/<dt>Spent<\/dt><dd[^>]*>([\s\S]*?)<\/dd>/.exec(a.page.sandbox.StackSheet.html({ ...a.ctx }, 'card:' + a.cardId))[1]);
    ok(exact === '$47', 'a complete published spend prints exactly', exact);
  }

  console.log('4. Mutant: a Credit block that renders a "≥" is caught');
  {
    // Control (the same injection on the unmutated page): the row reads the plain "/ $25" and no "≥".
    a.card.spent = { amount: 25, trust: 'calculated', reasons: [] };
    a.card.currentPurchaseRepayment = { amount: 0, trust: 'calculated', reasons: [] };
    a.page.selectPeriod(a.page.selectedKey());
    const plain = a.page.blockHtml('credit');
    const plainRow = visible((/stack-credit-fig[^>]*>([\s\S]*?)<\/span><svg class="stack-chev"/.exec(plain) || [, ''])[1]);
    ok(noBound(plain) && /\/ \$25$/.test(plainRow), 'control: with a published spent of 25 the unmutated row reads the plain "/ $25"', plainRow);
    const fs = require('node:fs');
    const original = fs.readFileSync;
    const target = path.resolve(__dirname, '..', 'public', 'stack-credit.js');
    const anchor = '> / ${esc(spentName(r))}</i>';
    let replacements = 0;
    fs.readFileSync = function (file, ...args) {
      const text = original.call(this, file, ...args);
      if (typeof file !== 'string' || path.resolve(file) !== target || typeof text !== 'string') return text;
      return text.replaceAll(anchor, match => {
        replacements++;
        return match.replace('/ ', '/ ≥ ');
      });
    };
    let mutated;
    try { mutated = await scenario(true); } finally { fs.readFileSync = original; }
    assert.equal(replacements, 1, 'mutate exactly one Credit row target');
    // #2281 (b): the unconfirmed card prints a dash for spent, so give the published line a spent figure (an invented 25) and redraw, so the
    // mutated target position actually prints (the mutant must be reachable, or the check proves nothing).
    mutated.card.spent = { amount: 25, trust: 'calculated', reasons: [] };
    mutated.card.currentPurchaseRepayment = { amount: 0, trust: 'calculated', reasons: [] };
    mutated.page.selectPeriod(mutated.page.selectedKey());
    const redrawn = mutated.page.blockHtml('credit');
    const redrawnRow = visible((/stack-credit-fig[^>]*>([\s\S]*?)<\/span><svg class="stack-chev"/.exec(redrawn) || [, ''])[1]);
    ok(!noBound(redrawn) && /\/ ≥ \$25$/.test(redrawnRow), 'MUTANT: a row printing "≥" fails the no-"≥" check', redrawnRow);
  }
  console.log(checks + ' checks passed');
})().catch(error => { console.error(error); process.exitCode = 1; });
