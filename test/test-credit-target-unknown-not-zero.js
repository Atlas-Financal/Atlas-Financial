'use strict';
/* #1979 (owner rule, Dale, 2026-12-01: "drop all the bullshit it should be clean and it should match the credit stack"): the Credit
 * card sheet, the card row and the Credit head print the plain published target, with no "≥", no word and no symbol. The one
 * exception is a target that is $0 only because Forecast cannot establish the period's new charges (published amount 0 with
 * the reason new-charges-unavailable): that prints the dash, never a false "$0".
 *
 *   1. An invented card with a $47 purchase, an unlinked $16 merchant credit and no payment, with a $25 minimum: Forecast
 *      publishes a target of 25 (reason new-charges-unavailable). The sheet and that card's row print the plain $25.
 *      A sibling row whose target is an unknown zero holds the Credit head, so the head does not print this partial $25.
 *   2. The same card with no minimum: the published target is 0 only because charges are unknown. The sheet, the row, the sheet
 *      headline and the head show the dash, never "$0", and the row keeps no bare "/ $0" divisor.
 *   3. Control: a published complete target prints plainly.
 *   4. Mutant: a Credit block that renders "≥" is caught by the no-"≥" check.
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
  const target = /<dt>Target<\/dt><dd[^>]*>([\s\S]*?)<\/dd>/.exec(sheet)[1];
  const credit = page.blockHtml('credit');
  const head = /data-stack-credit-total[^>]*>([\s\S]*?)<\/span><\/span><span class="stack-credit-go"/.exec(credit);
  const row = /stack-credit-fig[^>]*>([\s\S]*?)<\/span><svg class="stack-chev"/.exec(credit);
  return { card, sheet, target: visible(target), head: head ? visible(head[1]) : '', row: row ? visible(row[1]) : '',
    credit, page, ctx, cardId: input.cardId };
}

(async () => {
  const noBound = x => !/≥/.test(x);
  console.log('1. Unknown new charges, a $25 minimum: the plain published target prints');
  const a = await scenario(true);
  ok(a.card.target.amount === 25 && a.card.target.newCharges === null && a.card.target.reasons.includes('new-charges-unavailable'),
    'Forecast publishes a target of 25 with new-charges-unavailable', JSON.stringify(a.card.target));
  ok(a.target === '$25', 'the card sheet Target reads the plain "$25"', a.target);
  ok(/\/ —$/.test(a.head) && !/\/ \$25$/.test(a.head), 'a visible unknown-zero row holds the Credit head, so it does not print this card\'s partial $25', a.head);
  ok(/\/ \$25$/.test(a.row), 'the Credit row reads the plain "/ $25"', a.row);
  ok(noBound(a.sheet) && noBound(a.credit), 'no "≥" anywhere on the sheet or the Credit block');

  console.log('2. Unknown new charges, no minimum: a target of zero only because charges are unknown never prints as $0');
  const b = await scenario(false);
  ok(b.card.target.amount === 0 && b.card.target.reasons.includes('new-charges-unavailable'),
    'Forecast publishes a target of 0 with new-charges-unavailable', JSON.stringify(b.card.target));
  ok(b.target === '—', 'the card sheet Target is the unavailable dash', b.target);
  const zeroTarget = /\/ ?\$0(?![\d.])/;
  ok(noBound(b.sheet) && noBound(b.credit), 'no "≥" anywhere on the sheet or the Credit block');
  ok(!zeroTarget.test(b.target) && !zeroTarget.test(b.head) && !zeroTarget.test(b.row), 'no "$0" target on the sheet, the row or the head', [b.target, b.head, b.row].join(' | '));
  ok(/\/ —$/.test(b.head) && /\/ —$/.test(b.row), 'the Credit row and head show a dash after the slash', b.head + ' | ' + b.row);
  const big = /stack-credit-big[^>]*>([\s\S]*?)<\/div>/.exec(b.sheet);
  ok(big && !/\/ \$0\b/.test(visible(big[1])) && /\/ —/.test(visible(big[1])), 'the sheet headline figure shows a dash after the slash', big && visible(big[1]));

  console.log('3. Control: a published complete target prints exactly');
  {
    const line = a.card;
    // The block memoises its reading per context object: a fresh context reads the edited publication.
    line.target = { ...line.target, amount: 47, newCharges: 47, reasons: [] };
    const exact = visible(/<dt>Target<\/dt><dd[^>]*>([\s\S]*?)<\/dd>/.exec(a.page.sandbox.StackSheet.html({ ...a.ctx }, 'card:' + a.cardId))[1]);
    ok(exact === '$47', 'a complete published target prints "$47"', exact);
  }

  console.log('4. Mutant: a Credit block that renders a "≥" is caught');
  {
    const fs = require('node:fs');
    const original = fs.readFileSync;
    const target = path.resolve(__dirname, '..', 'public', 'stack-credit.js');
    const anchor = '${esc(repaymentMoney(r.target))}';
    let replacements = 0;
    fs.readFileSync = function (file, ...args) {
      const text = original.call(this, file, ...args);
      if (typeof file !== 'string' || path.resolve(file) !== target || typeof text !== 'string') return text;
      return text.replaceAll(anchor, match => {
        replacements++;
        return '≥ ' + match;
      });
    };
    let mutated;
    try { mutated = await scenario(true); } finally { fs.readFileSync = original; }
    assert.equal(replacements, 1, 'mutate exactly one Credit row target');
    ok(!noBound(mutated.credit) && /\/ ≥ \$25$/.test(mutated.row), 'MUTANT: a row printing "≥" fails the no-"≥" check', mutated.row);
  }
  console.log(checks + ' checks passed');
})().catch(error => { console.error(error); process.exitCode = 1; });
