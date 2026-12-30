'use strict';
/* A monthly fee the bank takes in two halves, one from each account, is paid once both have posted: a check, the day, and its part of the
 * paid figure (2026-12-29). The counted amount is the plan either way, so no other figure moves; one half alone, and halves that
 * are not the plan, give no check.
 *
 * The real refresh and the real page, in an invented household (test/lib/refresh-household). `node test/test-fee-from-two-accounts.js` */
const assert = require('node:assert/strict');
const path = require('node:path');
const { H, at, rowsFor, identity } = require('./lib/refresh-household/scenario');
const { loadStackPage } = require('./lib/budget-page-harness');
const rules = structuredClone(identity);
for (const atlasAccountId of ['chequing-a', 'chequing-b']) {
  rules.rules.push({ eventId: 'fees', requiredCurrency: 'cad', payeePattern: 'Invented Account Fee', payeePatterns: ['Invented Account Fee'], payeeMatchMode: 'exact',
    atlasAccountId, direction: 'debit', postingDateRule: 'covers-early-or-due-on-or-before-posting', earlyPayLookaheadDays: 1, settlesWhen: 'two-leg-sum' });
}
const driver = require('./lib/refresh-household/driver')(path.join(__dirname, '..'), { identity: rules });
driver.setMap(H.accountMap);

async function read(halves) {
  const canonical = H.canonical();
  canonical.plan.bills.push({ id: 'fees', label: 'Invented account fees', amount: 30, day: 30, payee: 'Invented Account Fee', frequency: 'monthly', confidence: 'confirmed', payingAccount: 'chequing-a' });
  const rows = rowsFor({ rows: () => halves.map(([acct, cents]) => ({ acct, cents, date: '2026-09-30', cat: 'Misc', payee: 'Invented Account Fee', from: at('2026-09-30', 8) })) });
  const session = driver.session();
  let data;
  for (const day of ['2026-09-22', '2026-10-05']) ({ data } = await session.refresh(canonical, H.iso(at(day, 12)), H.snapshot(rows, at(day, 12) - 600000), 'ok', false));
  const page = await loadStackPage({ data, periods: [] });
  page.selectPeriod('2026-09-18');
  const view = page.context().recommendation.payPeriodViews.find(v => v.start === '2026-09-18'), row = view.bills.find(b => b.id === 'fees');
  const line = (page.blockHtml('cards').match(/<li class="sc-row sc-bill(?:(?!<\/li>).)*Invented account fees.*?<\/li>/) || [''])[0].replace(/<[^>]*>/g, '|').replace(/\|+/g, '|');
  return { line, paid: view.stackSummary.bills.paid, total: view.stackSummary.bills.other, trust: row.stackBillAmountTrust, sheet: /stack-sheet-check/.test(page.sandbox.StackSheet.html(page.context(), 'bill:fees@' + row.date).split('stack-sheet-hist')[0]) };
}

(async () => {
  await driver.ready;
  const both = await read([['chequing-a', 1500], ['chequing-b', 1500]]);
  assert.deepEqual([both.line, both.paid, both.total, both.trust, both.sheet], ['|Invented account fees|Paid Sep 30|$30|\u2713|', 280, 280, 'calculated', true]);
  console.log('PASS both halves posted: paid');
  for (const [halves, why] of [[[['chequing-a', 1500]], 'one half'], [[['chequing-a', 1500], ['chequing-b', 1400]], 'not the plan']]) {
    const other = await read(halves);
    assert.deepEqual([other.line.includes('\u2713'), other.paid, other.total, other.sheet], [false, 250, 280, false], why);
  }
  console.log('PASS anything less: no check');
})().catch(error => { console.error(error); process.exitCode = 1; }).finally(() => driver.close());
