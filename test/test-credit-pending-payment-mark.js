'use strict';
/* Credit marks a pending card payment as pending on the row, accessible label, and card detail sheet; once it posts,
 * the pending marker disappears. Display only: Forecast already publishes estimated trust and 'includes-pending' in
 * card.paidBack.reasons; public/stack-credit.js reads that published reason without moving any figure.
 *
 * #2281 (b): the stack's row and sheet figure are the card's PROVED repayment of current spending over its spending, and a
 * pending payment is never proved. So the pending mark no longer appears on a spend-card row or sheet figure, and the
 * paying-side Paid back (which still includes the pending 20, published) is not printed there. The sheet still lists the
 * pending payer debit as its own pending row.
 *
 *   1. Pending payment: Forecast still publishes paidBack $20 with includes-pending (control); the row reads "— / $2" with no
 *      pending mark and no $20, and the sheet's figure and Paid back row carry no pending mark, while the pending payer debit
 *      is listed as its own pending row.
 *   2. Posted payment: the same, with the minimum covered published; no pending marker anywhere.
 *   3. Mutant: restoring the pending flag on the repaid row (a pending payment passed off as repayment) prints the mark,
 *      which sections 1 and 2 reject.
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
  ok(pend.card.currentPurchaseRepayment.amount === null && /— \/ \$2$/.test(pend.rowText.replace(/^.*Invented card \w+ /, '')) && !/\$20|\u2026/.test(pend.rowText)
    && !/pending/i.test(pend.row) && !pend.row.includes('stack-credit-pend'),
  'Credit row reads "— / $2" (no proved repayment) with no pending mark and no paying-side $20', pend.rowText);
  ok(!/Minimum covered|stack-credit-tick/.test(pend.row),
    'Credit row prints no Minimum covered check (owner, Dale, 2026-12-02)');
  const bigFigure = /stack-sheet-big[^>]*>([\s\S]*?)<\/div>/.exec(pend.sheet);
  ok(bigFigure && !/stack-credit-pend|Payment pending/.test(bigFigure[1]) && !/<dt>Paid back<\/dt>/.test(pend.sheet) && !/Paid back[^<]*pending/.test(pend.sheet),
    'Credit card detail sheet: the big figure and Paid back row carry no pending mark (the repayment is not proved)', bigFigure && stripTags(bigFigure[1]));

  console.log('2. Posted card payment has no pending marker');
  const post = await renderCard(false);
  ok(!post.card.paidBack.reasons.includes('includes-pending') && post.card.paidBack.amount === 20 && post.card.minimumCovered.value === true,
    'control: posted Forecast publishes paidBack $20 without includes-pending');
  ok(!/pending/i.test(post.row) && !post.row.includes('stack-credit-pend') && !/\u2026/.test(post.rowText)
    && /— \/ \$2$/.test(post.rowText.replace(/^.*Invented card \w+ /, '')) && !/\$20/.test(post.rowText),
  'posted Credit row has no pending marker and reads "— / $2" (the paying-side $20 is not a proved repayment of current spending)', post.rowText);
  ok(!/pending/i.test(post.sheet.replace(/is-pending[^>]*>/g, '')) && !post.sheet.includes('stack-credit-pend') && !/\u2026/.test(post.sheetText),
    'posted Credit detail sheet has no pending marker');

  console.log('3. Mutant: restoring the pending flag on the repaid row prints the pending mark');
  const targetFile = path.resolve(__dirname, '..', 'public', 'stack-credit.js');
  const source = fs.readFileSync(targetFile, 'utf8');
  const anchor = 'out.repaidCurrent = true;';
  if (source.split(anchor).length !== 2) throw new Error('mutant anchor not found exactly once');
  const mutated = source.replace(anchor, () => "out.repaidCurrent = true; out.paidPending = Array.isArray(line.paidBack?.reasons) && line.paidBack.reasons.includes('includes-pending');");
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
  ok(/stack-credit-pend|pending/i.test(mutant.row) && !paidPendingMarks(pend.sheet) && !/pending/i.test(pend.row),
    'MUTANT (pending flag restored on the repaid row): the row prints the pending mark, which section 1 rejects');
  ok(/is-pending/.test(pend.sheet) && /Payment sent/.test(pend.sheet),
    'control: the real sheet still lists the pending payer debit as its own pending row');

  console.log(`\n${failures ? 'FAIL' : 'PASS'} credit pending payment mark (${checks - failures}/${checks})`);
  if (failures) process.exit(1);
})().catch(e => { console.error(e); process.exit(1); });
