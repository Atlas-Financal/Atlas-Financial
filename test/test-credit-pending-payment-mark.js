'use strict';
/* Credit marks a pending card payment as pending on the row, accessible label, and card detail sheet; once it posts,
 * the pending marker disappears. Display only: Forecast already publishes estimated trust and 'includes-pending' in
 * card.paidBack.reasons; public/stack-credit.js reads that published reason without moving any figure.
 *
 *   1. Pending payment: Credit row visible text shows the pending mark (…), accessible labels include "Payment pending"
 *      and "Paid back $20, payment pending", minimum covered check stays intact, and StackSheet.html marks both the
 *      headline figure and the Paid back detail row as pending.
 *   2. Posted payment: no pending marker on the row or sheet; "Paid back $20" and "+$20 / $20" unchanged.
 *   3. Mutant: with the paidPending flag forced false in public/stack-credit.js, the pending case loses its markers,
 *      which section 1 rejects.
 *
 * Invented world: test/ledger-simulator/household.js (invented card, $20 obligation, $20 noted payment).
 * `node test/test-credit-pending-payment-mark.js`
 */
const fs = require('node:fs');
const path = require('node:path');
const { world, account } = require('./ledger-simulator/household');
const { observation } = require('./ledger-simulator/replay');
const { loadStackPage } = require('./lib/budget-page-harness');

const fixture = fs.readFileSync(path.join(__dirname, 'ledger-simulator', 'noted-pending-card-payment.js'), 'utf8');
const notes = /notes: '([^']+)'/.exec(fixture)[1];
const payee = /payee: '([^']+)'/.exec(fixture)[1];

let checks = 0, failures = 0;
const ok = (cond, label, detail = '') => {
  checks++;
  if (!cond) failures++;
  console.log(`  ${cond ? 'PASS' : 'FAIL'}  ${label}${detail !== '' ? ' - ' + detail : ''}`);
};

const stripTags = html => html.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();

async function renderCard(pending) {
  const debit = { id: 750001, key: 'bills', cents: 2000, label: 'Payment, Transfer', payee, notes, pending, when: 3, sync: 3 };
  const event = { start: 3, rows: [debit], entries: pending ? [] : [{ id: debit.id, key: 'bills', cents: 2000, day: 3 }] };
  const input = world(73, 3, [event]);
  input.data.plan.obligations.find(r => r.debtId === account.card).amount = 20;
  const { data } = await observation(73, 3, [event], undefined, input);
  const page = await loadStackPage({ data });
  if (page.status() !== 'rendered') throw new Error('the Stack page did not render: ' + page.status());
  const ctx = page.context();
  const view = ctx.recommendation.payPeriodViews.find(v => v.role === 'active');
  const card = view.stackSummary.credit.lines.find(c => c.id === account.card);
  const creditHtml = page.blockHtml('credit');
  const marker = 'data-stack-sheet="card:' + account.card + '"';
  const start = creditHtml.indexOf(marker);
  const row = start >= 0 ? creditHtml.slice(start).split('</button>')[0] : '';
  const sheet = page.sandbox.StackSheet.html(ctx, 'card:' + account.card) || '';
  return { card, row, rowText: stripTags(row), sheet, sheetText: stripTags(sheet) };
}

(async () => {
  console.log('1. Pending card payment is marked as pending on the row, aria-label, and sheet');
  const pend = await renderCard(true);
  ok(pend.card.paidBack.reasons.includes('includes-pending') && pend.card.paidBack.amount === 20 && pend.card.minimumCovered.value === false,
    'control: Forecast publishes paidBack $20 with includes-pending, and the minimum stays not yet paid (OD-088)',
    JSON.stringify({ amount: pend.card.paidBack.amount, reasons: pend.card.paidBack.reasons, covered: pend.card.minimumCovered.value }));
  ok(/\u2026\s*\+\$20\s*\/\s*\$20/.test(pend.rowText),
    'Credit row visible text shows the pending mark beside +$20 / $20', pend.rowText);
  ok(/aria-label="Payment pending"/.test(pend.row) && /aria-label="Paid back \$20, payment pending"/.test(pend.row),
    'Credit row accessible labels announce Payment pending and Paid back $20, payment pending');
  ok(!/Minimum covered|stack-credit-tick/.test(pend.row),
    'Credit row prints no Minimum covered check (owner, Dale, 2026-12-02); the pending mark and figure stay');
  ok(/aria-label="Payment pending"/.test(pend.sheet) && /aria-label="Paid back \$20, payment pending"/.test(pend.sheet)
    && /Paid back[\s\S]*stack-credit-pend/.test(pend.sheet),
    'Credit card detail sheet (StackSheet.html) marks both the big figure and Paid back row as pending');

  console.log('2. Posted card payment has no pending marker');
  const post = await renderCard(false);
  ok(!post.card.paidBack.reasons.includes('includes-pending') && post.card.paidBack.amount === 20 && post.card.minimumCovered.value === true,
    'control: posted Forecast publishes paidBack $20 without includes-pending');
  ok(!/pending/i.test(post.row) && !post.row.includes('stack-credit-pend') && !/\u2026/.test(post.rowText)
    && /aria-label="Paid back \$20"/.test(post.row) && /\+\$20\s*\/\s*\$20/.test(post.rowText),
    'posted Credit row has no pending marker and keeps Paid back $20', post.rowText);
  ok(!/pending/i.test(post.sheet) && !post.sheet.includes('stack-credit-pend') && !/\u2026/.test(post.sheetText)
    && /aria-label="Paid back \$20"/.test(post.sheet),
    'posted Credit detail sheet has no pending marker');

  console.log('3. Mutant: removing paidPending from public/stack-credit.js loses the pending markers');
  const targetFile = path.resolve(__dirname, '..', 'public', 'stack-credit.js');
  const source = fs.readFileSync(targetFile, 'utf8');
  const anchor = "out.paidPending = toward != null && Array.isArray(line.paidBack?.reasons) && line.paidBack.reasons.includes('includes-pending');";
  if (source.split(anchor).length !== 2) throw new Error('mutant anchor not found exactly once');
  const mutated = source.replace(anchor, () => 'out.paidPending = false;');
  const realRead = fs.readFileSync;
  fs.readFileSync = function (file, ...rest) {
    return path.resolve(String(file)) === targetFile ? mutated : realRead.call(this, file, ...rest);
  };
  let mutant;
  try { mutant = await renderCard(true); }
  finally { fs.readFileSync = realRead; }
  // D10 (#2208): the sheet also lists the pending payer debit in its own "Payments in" list, with that row's own pending
  // marker. That marker is not the paidPending mark mutated here, so the mutant check names the markers section 1 requires.
  const paidPendingMarks = html => /aria-label="Payment pending"|aria-label="Paid back[^"]*pending|stack-credit-pend/i.test(html);
  ok(!/pending/i.test(mutant.row) && !paidPendingMarks(mutant.sheet) && paidPendingMarks(pend.sheet),
    'MUTANT (pending mark removed): pending row and sheet lose every paid-back pending marker, which section 1 rejects');
  ok(/is-pending/.test(mutant.sheet) && /Payment sent/.test(mutant.sheet),
    'control: the mutant sheet still lists the pending payer debit as its own row, so only the paid-back marker went');

  console.log(`\n${failures ? 'FAIL' : 'PASS'} credit pending payment mark (${checks - failures}/${checks})`);
  if (failures) process.exit(1);
})().catch(e => { console.error(e); process.exit(1); });
