'use strict';
/* A bill whose payment is still pending reads as pending on the Bills card, not as paid; once it posts it reads paid.
 * Display only: Forecast already publishes stackBillPaymentEvidence 'pending-tied' and counts the plan, estimated, in
 * Bills paid; the Stack card (public/stack-cards.js stateRow) must not draw Paid or the Paid check for it.
 *
 *   1. Pending tied payment: the row's accessible amount reads "Bill $90, payment pending", the mark reads "Payment pending", and
 *      neither "Paid" nor the check appears, through the real Stack page (loadStackPage over the served document).
 *   2. The same payment posted (tied): "Paid $84" and the check, as before.
 *   3. Totals unchanged: Bills paid still counts the pending row (estimated) and the posted row (calculated).
 *   4. Mutant: the card change removed, the pending row reads Paid again, which section 1 rejects.
 *
 * Invented world: test/acceptance/harness.js as of 2026-10-14, one invented $90 hydro bill due Oct 12, recurring item
 * id 777 (invented). No household data. `node test/test-pending-bill-not-paid.js`
 */
const fs = require('fs');
const path = require('path');
const H = require('./acceptance/harness.js');
const { loadStackPage } = require('./lib/budget-page-harness');

let checks = 0, failures = 0;
const ok = (cond, label, detail = '') => {
  checks++;
  if (!cond) failures++;
  console.log(`  ${cond ? 'PASS' : 'FAIL'}  ${label}${detail !== '' ? ' - ' + detail : ''}`);
};

const HYDRO = { id: 'hydro', label: 'Invented hydro', amount: 90, frequency: 'monthly', day: 12, confidence: 'confirmed', payee: 'Invented hydro',
  rule: { lunchMoneyRecurringIds: ['777'], lunchMoneyItemNames: ['Invented hydro'] } };
const pay = (date, amount, extra = {}) => H.lm({ date, amount, category: 'Utilities', account: 'chequing-a', payee: 'Invented hydro', ...extra });
function served(october) {
  const w = H.baseWorld();
  w.bills = [HYDRO];
  w.transactions = [pay('2026-09-12', 90), ...october];
  const r = H.dataOf(w);
  if (r.error) throw r.error;
  return r.data;
}
// The Bills card row for the invented hydro bill, as the real Stack page draws it, and its card head.
async function hydroRow(data) {
  const page = await loadStackPage({ data });
  if (page.status() !== 'rendered') throw new Error('the Stack page did not render: ' + page.status());
  const html = page.blockHtml('cards');
  const card = (html.match(/<details\b[^>]*data-stack-card="bills"[\s\S]*?<\/details>/) || [''])[0];
  const li = card.split('<li class="sc-row sc-bill').slice(1).map(x => x.split('</li>')[0]).find(x => x.includes('Invented hydro')) || '';
  const view = page.context().recommendation.payPeriodViews.find(v => (v.bills || []).some(b => b.id === 'hydro' && b.date === '2026-10-12'));
  const row = view.bills.find(b => b.id === 'hydro' && b.date === '2026-10-12');
  return { li, row, paid: view.stackSummary.bills.paid, paidTrust: view.stackSummary.bills.paidTrust };
}

(async () => {
  console.log('1. A tied payment that is still pending reads pending, not paid');
  const pending = await hydroRow(served([pay('2026-10-12', 84, { pending: true, notes: 'bill paid: Invented hydro' })]));
  ok(pending.row.stackBillPaymentEvidence === 'pending-tied', 'control: Forecast publishes pending-tied evidence', pending.row.stackBillPaymentEvidence);
  ok(/aria-label="Bill [$]90, payment pending"/.test(pending.li), 'the row amount is named as the bill amount with the payment pending ("Bill $90, payment pending")');
  ok(/aria-label="Payment pending"/.test(pending.li), 'the row carries a "Payment pending" mark');
  ok(!/Paid/.test(pending.li) && !pending.li.includes('sc-check') && !pending.li.includes('✓'), 'the row says nothing of Paid and draws no paid check');

  console.log('2. The same payment once it posts reads paid');
  const posted = await hydroRow(served([pay('2026-10-12', 84, { notes: 'bill paid: Invented hydro' })]));
  ok(/aria-label="Paid \$84"/.test(posted.li) && /aria-label="Paid"/.test(posted.li) && posted.li.includes('sc-check'), 'posted: "Paid $84" with the paid check');
  ok(!/Pending|Payment pending/.test(posted.li), 'posted: no pending wording');

  console.log('3. Totals are unchanged by the display');
  ok(pending.paid === 90 && pending.paidTrust === 'estimated', 'pending: Bills paid still counts the plan 90, estimated', JSON.stringify([pending.paid, pending.paidTrust]));
  ok(posted.paid === 84 && posted.paidTrust === 'calculated', 'posted: Bills paid is 84, calculated', JSON.stringify([posted.paid, posted.paidTrust]));

  console.log('4. Mutant');
  const original = path.join(__dirname, '..', 'public', 'stack-cards.js');
  const source = fs.readFileSync(original, 'utf8');
  const anchor = "var pending = exact && evidence === 'pending-tied';";
  if (source.split(anchor).length !== 2) throw new Error('mutant anchor not found exactly once');
  const mutated = source.replace(anchor, () => 'var pending = false;');
  const real = fs.readFileSync;
  fs.readFileSync = function (file, ...rest) {
    return path.resolve(String(file)) === original ? mutated : real.call(this, file, ...rest);
  };
  let mutant;
  try { mutant = await hydroRow(served([pay('2026-10-12', 84, { pending: true, notes: 'bill paid: Invented hydro' })])); }
  finally { fs.readFileSync = real; }
  ok(/aria-label="Paid \$90"/.test(mutant.li) && mutant.li.includes('sc-check'), 'MUTANT (pending branch removed): the pending row reads Paid again, which section 1 rejects');

  console.log(`\n${failures ? 'FAIL' : 'PASS'} pending bill payment is not shown as paid (${checks - failures}/${checks})`);
  if (failures) process.exit(1);
})().catch(e => { console.error(e); process.exit(1); });
