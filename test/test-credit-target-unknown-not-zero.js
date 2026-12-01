'use strict';
/* #1979: when Forecast cannot establish a card's new charges for the period, its published repayment target is a lower bound
 * (reason new-charges-unavailable). The Credit card sheet and the card row must never print that bound as an exact target, and
 * a bound of zero must never print "$0" on the sheet, the row or the Credit head (Dale, 2026-12-01: totals never go blank, never
 * a false zero). The head's positive total stays exactly as Forecast publishes it: Forecast's totals.target carries no bound
 * reason and its covered-state tests pin that exact head, so marking it is a separate Forecast-side change:
 *
 *   1. An invented card with a $47 purchase, an unlinked $16 merchant credit and no payment, with a $25 minimum: Forecast
 *      publishes a target of 25 with the bound reason. The sheet and the row read "≥ $25"; the head stays Forecast's exact total
 *      (asserted, so the limit is tested and a later change to it is deliberate).
 *   2. The same card with no minimum: the published bound is 0. The sheet, the row, the sheet headline and the head show the unavailable dash, never
 *      "$0", and the row keeps no bare "/ $0" divisor.
 *   3. Control: a published complete target (no bound reason) still prints exactly, with no "≥".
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
  console.log('1. Unknown new charges, a $25 minimum: the lower bound prints with "≥"');
  const a = await scenario(true);
  ok(a.card.target.amount === 25 && a.card.target.newCharges === null && a.card.target.reasons.includes('new-charges-unavailable'),
    'Forecast publishes a bound of 25 with new-charges-unavailable', JSON.stringify(a.card.target));
  ok(a.target === '≥ $25', 'the card sheet Target reads "≥ $25"', a.target);
  ok(/\/ \$25$/.test(a.head), 'the Credit head stays Forecast\'s exact total (known limit, a follow-up to #1979)', a.head);
  ok(/\/ ≥ \$25$/.test(a.row), 'the Credit row reads "/ ≥ $25"', a.row);

  console.log('2. Unknown new charges, no minimum: a bound of zero never prints as $0');
  const b = await scenario(false);
  ok(b.card.target.amount === 0 && b.card.target.reasons.includes('new-charges-unavailable'),
    'Forecast publishes a bound of 0 with new-charges-unavailable', JSON.stringify(b.card.target));
  ok(b.target === '—', 'the card sheet Target is the unavailable dash', b.target);
  const zeroTarget = /(\/|≥) ?\$0(?![\d.])/;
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
    ok(exact === '$47', 'a target with no bound reason prints "$47", no "≥"', exact);
  }
  console.log(checks + ' checks passed');
})().catch(error => { console.error(error); process.exitCode = 1; });
