'use strict';
/* #1979 (owner rule, Dale, 2026-12-01: "drop all the bullshit it should be clean and it should match the credit stack"): the Credit
 * card sheet, the card row and the Credit head print the plain published target, with no "≥", no word and no symbol. The one
 * exception is a target that is $0 only because Forecast cannot establish the period's new charges (published amount 0 with
 * the reason new-charges-unavailable): that prints the dash, never a false "$0".
 *
 *   1. An invented card with a $47 purchase, an unlinked $16 merchant credit and no payment, with a $25 minimum: Forecast
 *      publishes a target of 25 (reason new-charges-unavailable). The sheet, the row and the head print the plain $25.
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
  // The sheet is the plain list Spent / Paid back / Still owing (owner's clean Credit list, D70 item 3c): it has no Target pair any more.
  const fields = Object.fromEntries([...sheet.matchAll(/<dt>([^<]*)<\/dt><dd[^>]*>([\s\S]*?)<\/dd>/g)].map(m => [m[1], visible(m[2])]));
  const credit = page.blockHtml('credit');
  const head = /data-stack-credit-total[^>]*>([\s\S]*?)<\/span><\/span><span class="stack-credit-go"/.exec(credit);
  const row = /stack-credit-fig[^>]*>([\s\S]*?)<\/span><svg class="stack-chev"/.exec(credit);
  return { card, sheet, fields, head: head ? visible(head[1]) : '', row: row ? visible(row[1]) : '',
    credit, page, ctx, cardId: input.cardId };
}

(async () => {
  const noBound = x => !/≥/.test(x);
  console.log('1. Unknown new charges, a $25 minimum: the plain published target prints');
  const a = await scenario(true);
  ok(a.card.target.amount === 25 && a.card.target.newCharges === null && a.card.target.reasons.includes('new-charges-unavailable'),
    'Forecast publishes a target of 25 with new-charges-unavailable', JSON.stringify(a.card.target));
  // Hand value (a): the card has a posted $47 purchase and an unlinked $16 credit of unknown purpose. Amendment 3.3 item 2: a credit of unknown
  // purpose is ignored until identified, so $47 is owed; 3.8: one hold = max(purchases 47, minimum 25) = 47; nothing is paid. The published target
  // (25) is no longer printed on the sheet, which lists Spent / Paid back / Still owing.
  ok(JSON.stringify(a.fields) === JSON.stringify({ Spent: '$47', 'Paid back': '$0', 'Still owing': '$47' }) && !/Target/.test(a.sheet),
    'the card sheet lists Spent $47, Paid back $0, Still owing $47 and no Target pair', JSON.stringify(a.fields));
  // #2281 (b) + 3.6 + 3.8: the head and row print paid / total, the total being the card's one hold, max(purchases 47, minimum 25) = $47,
  // and nothing paid is $0 (never a dash: Amendment 3.6). Never the old "/ $25".
  ok(a.head === '$0 / $47', 'the Credit head reads "$0 / $47", not the old "/ $25"', a.head);
  ok(a.row.endsWith(' $0 / $47') && !/\/ \$25/.test(a.row) && !/—/.test(a.row), 'the Credit row reads "$0 / $47", not the old "/ $25"', a.row);
  ok(noBound(a.sheet) && noBound(a.credit), 'no "≥" anywhere on the sheet or the Credit block');

  console.log('2. Unknown new charges, no minimum: a target of zero only because charges are unknown never prints as $0');
  const b = await scenario(false);
  ok(b.card.target.amount === 0 && b.card.target.reasons.includes('new-charges-unavailable'),
    'Forecast publishes a target of 0 with new-charges-unavailable', JSON.stringify(b.card.target));
  // Hand value (b): no minimum, but the same posted $47 purchase: hold = max(47, 0) = 47, so the sheet and the row print $47 and never a $0 total.
  ok(JSON.stringify(b.fields) === JSON.stringify({ Spent: '$47', 'Paid back': '$0', 'Still owing': '$47' }) && !/Target/.test(b.sheet),
    'the card sheet lists Spent $47, Paid back $0, Still owing $47 and no Target pair', JSON.stringify(b.fields));
  const zeroTarget = /\/ ?\$0(?![\d.])/;
  ok(noBound(b.sheet) && noBound(b.credit), 'no "≥" anywhere on the sheet or the Credit block');
  ok(!zeroTarget.test(JSON.stringify(b.fields)) && !zeroTarget.test(b.head) && !zeroTarget.test(b.row), 'no "$0" target on the sheet, the row or the head', [JSON.stringify(b.fields), b.head, b.row].join(' | '));
  ok(b.head === '$0 / $47' && b.row.endsWith(' $0 / $47'), 'the Credit head and the row read "$0 / $47", never a "/ $0" total', b.head + ' | ' + b.row);
  // The sheet is the plain Spent / Paid back / Still owing list: it never prints a "/ $0" total or a "≥".
  ok(Object.keys(b.fields).join() === 'Spent,Paid back,Still owing' && !/\/ \$0\b/.test(visible(b.sheet)) && !/≥/.test(b.sheet),
    'the sheet is never a "$0" target: it lists Spent, Paid back and Still owing only', visible(b.sheet));

  console.log('3. Control: a published complete target prints exactly');
  {
    const line = a.card;
    // The block memoises its reading per context object: a fresh context reads the edited publication.
    line.target = { ...line.target, amount: 63, newCharges: 63, reasons: [] };
    // The sheet no longer prints the target (OD-100: the sheet lists Spent, Paid back and Still owing). The target here is 63, a value no other
    // figure has, so a sheet that printed the target anywhere, for example as Still owing, fails.
    const html = a.page.sandbox.StackSheet.html({ ...a.ctx }, 'card:' + a.cardId);
    const exact = Object.fromEntries([...html.matchAll(/<dt>([^<]*)<\/dt><dd[^>]*>([\s\S]*?)<\/dd>/g)].map(m => [m[1], visible(m[2])]));
    ok(JSON.stringify(exact) === JSON.stringify({ Spent: '$47', 'Paid back': '$0', 'Still owing': '$47' }) && !/Target/.test(html) && !/63/.test(visible(html)), 'a complete published target of 63 leaves the sheet at Spent $47, Paid back $0, Still owing $47', JSON.stringify(exact));
  }

  console.log('4. Mutant: a Credit block that renders a "≥" is caught');
  {
    // Control (the same injection on the unmutated page): the row reads the plain "/ $25" and no "≥".
    // CORE1-r4 R29 (C8): a current-period row prints Forecast's one published pair (line.creditRow), so the control publishes the pair 0 / 25.
    a.card.creditRow = { paid: 0, total: 25, exact: false };
    a.page.selectPeriod(a.page.selectedKey());
    const plain = a.page.blockHtml('credit');
    const plainRow = visible((/stack-credit-fig[^>]*>([\s\S]*?)<\/span><svg class="stack-chev"/.exec(plain) || [, ''])[1]);
    ok(noBound(plain) && /\$0 \/ \$25$/.test(plainRow), 'control: with a published row pair of 0 / 25 the unmutated row reads the plain "$0 / $25"', plainRow);
    const fs = require('node:fs');
    const original = fs.readFileSync;
    const target = path.resolve(__dirname, '..', 'public', 'stack-credit.js');
    const anchor = '${esc(spentName(r))}</i>'; // the printed total of a Credit row (CORE1-r4 R29)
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
    // Give the published line a row pair of 0 / 25 (an invented figure) and redraw, so the mutated total position actually prints (the mutant must be reachable, or the check proves nothing).
    mutated.card.creditRow = { paid: 0, total: 25, exact: false };
    mutated.page.selectPeriod(mutated.page.selectedKey());
    const redrawn = mutated.page.blockHtml('credit');
    const redrawnRow = visible((/stack-credit-fig[^>]*>([\s\S]*?)<\/span><svg class="stack-chev"/.exec(redrawn) || [, ''])[1]);
    ok(!noBound(redrawn) && /\$0 \/ ≥ \$25$/.test(redrawnRow), 'MUTANT: a row printing "≥" fails the no-"≥" check', redrawnRow);
  }
  console.log(checks + ' checks passed');
})().catch(error => { console.error(error); process.exitCode = 1; });
