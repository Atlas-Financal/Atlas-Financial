'use strict';
/* A pending bill payment that is tied to its bill counts as paid, once, without a pending marker (OD-089). An untied pending
 * payment pays nothing. The file keeps its name; the rule it first stated is replaced.
 *
 *   1. Pending 84 of a 90 plan, tied by the note: paid at 84 with the paid check, nothing left, no pending wording (OD-050).
 *   2. The same payment posted reads the same.
 *   3. Bills paid counts 84 once, pending or posted.
 *   4. Control: a pending 90 that nothing ties (payee only, no earlier payment) pays nothing, though it is the plan amount.
 *   5. Mutant: the card draws Paid for pending evidence, which section 4 rejects.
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
function served(october, { history = true } = {}) {
  const w = H.baseWorld();
  w.bills = [HYDRO];
  w.transactions = (history ? [pay('2026-09-12', 90)] : []).concat(october);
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
  const paidAt84 = x => /aria-label="Paid \$84"/.test(x.li) && /aria-label="Paid"/.test(x.li) && x.li.includes('sc-check');
  console.log('1. A tied pending payment is paid');
  const pending = await hydroRow(served([pay('2026-10-12', 84, { pending: true, notes: 'bill paid: Invented hydro' })]));
  ok(pending.row.status === 'PAID' && pending.row.remaining === 0 && pending.row.stackBillPaid === true,
    'the bill is paid with nothing left', JSON.stringify([pending.row.status, pending.row.remaining, pending.row.stackBillPaid]));
  ok(paidAt84(pending), '"Paid $84" with the paid check');
  ok(!/Pending|Payment pending|Planned/.test(pending.li), 'no pending wording and no plan amount');

  console.log('2. The same payment once it posts reads the same');
  const posted = await hydroRow(served([pay('2026-10-12', 84, { notes: 'bill paid: Invented hydro' })]));
  ok(paidAt84(posted), 'posted: "Paid $84" with the paid check');
  ok(!/Pending|Payment pending/.test(posted.li), 'posted: no pending wording');

  console.log('3. Bills paid counts the payment once');
  ok(pending.paid === 84, 'pending: Bills paid is 84', JSON.stringify([pending.paid, pending.paidTrust]));
  ok(posted.paid === 84 && posted.paidTrust === 'calculated', 'posted: Bills paid is 84, calculated', JSON.stringify([posted.paid, posted.paidTrust]));

  console.log('4. Control: an untied pending payment pays nothing');
  const untiedRows = () => served([pay('2026-10-12', 90, { pending: true })], { history: false });
  const untied = await hydroRow(untiedRows());
  ok(untied.row.status !== 'PAID' && untied.row.remaining === 90 && untied.row.stackBillPaid !== true && untied.paid === 0,
    'not paid, 90 still owed, Bills paid 0', JSON.stringify([untied.row.status, untied.row.remaining, untied.row.stackBillPaid, untied.paid]));
  ok(!/Paid/.test(untied.li) && !untied.li.includes('sc-check') && !untied.li.includes('✓'), 'the row says nothing of Paid and draws no paid check', untied.li.replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').slice(0, 120));

  console.log('5. Mutant');
  const original = path.join(__dirname, '..', 'public', 'stack-cards.js');
  const source = fs.readFileSync(original, 'utf8');
  const anchor = "return pending ? 'pending' : exact ? 'paid' : r.stackBillPaid === false ? 'none' : null;";
  if (source.split(anchor).length !== 2) throw new Error('mutant anchor not found exactly once');
  const mutated = source.replace(anchor, () => "return evidence === 'pending' ? 'paid' : pending ? 'pending' : exact ? 'paid' : r.stackBillPaid === false ? 'none' : null;");
  const real = fs.readFileSync;
  fs.readFileSync = function (file, ...rest) {
    return path.resolve(String(file)) === original ? mutated : real.call(this, file, ...rest);
  };
  let mutant;
  try { mutant = await hydroRow(untiedRows()); }
  finally { fs.readFileSync = real; }
  ok(/aria-label="Paid[^"]*"/.test(mutant.li) && mutant.li.includes('sc-check'), 'MUTANT (pending evidence drawn as Paid): the untied row reads Paid, which section 4 rejects', mutant.li.replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').slice(0, 120));

  console.log(`\n${failures ? 'FAIL' : 'PASS'} pending bill payment: tied is paid, untied is not (${checks - failures}/${checks})`);
  if (failures) process.exit(1);
})().catch(e => { console.error(e); process.exit(1); });
