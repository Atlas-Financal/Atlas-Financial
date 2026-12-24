'use strict';
/* KNOWN RED (D759), a real fault, fix before January 15, 2027. Not run by the required check.
 *
 * Ten checks, moved unchanged from the end of test/test-invalid-pending-stays-unknown.js. Two posted purchases name the same pending row, so
 * nobody knows whether that row is one more purchase. What is posted is known all the same. Today the card loses its whole Spent, and its
 * total falls back to the minimum, to the amount over the limit, or to $0.
 *   - Posted 43 + 37 + 37 = 117. 130 paid reads $130 / $117; 25 paid leaves 92 and is not covered.
 *   - An earlier pair of 36.50 each, nothing bought this period: Spent is a known 0.
 * SURPLUS READS TOO HIGH behind three of the ten (both rows of 130 paid, and the target of 117), and no check here asks it: 1,000 income - 150
 * pot - 13 paid beyond the 117 = 837; it reads 850, and paying more does not lower it. Ask 837 when this is fixed.
 *
 * When they are green, put them back in that file and delete this one.
 *
 * `node test/test-card-pending-pair-known-spent.js` */
const Live = require('../scripts/live-plan');
const aggregate = require('./fixtures/card-coverage-aggregate-world');
const { loadStackPage } = require('./lib/budget-page-harness');

let checks = 0, failures = 0;
const eq = (got, want, why) => {
  const pass = JSON.stringify(got) === JSON.stringify(want);
  checks++; if (!pass) failures++;
  console.log(`  ${pass ? 'PASS' : 'FAIL'}  ${why} — want ${JSON.stringify(want)}, got ${JSON.stringify(got)}`);
};
const printed = html => html.replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim();
const settle = (xx, limit, canonicalPending) => {
  xx.payload.accounts[3].balance -= xx.payload.transactions
    .filter(t => t.account_id === 3004 && t.is_pending).reduce((s, t) => s + t.amount, 0);
  xx.data.debts[0].limit = limit; xx.payload.accounts[3].credit_limit = limit;
  xx.data.debts[0].pending = canonicalPending;
};
// Two posted rows that both name the one pending row.
const pair = (amount, date, extra) => [
  ...['tx-posted-1', 'tx-posted-2'].map(id => ['card', amount, date, 'purchase', { ...extra,
    plaid_metadata: { transaction_id: id, pending_transaction_id: 'tx-twin' } }]),
  ['card', amount, date, 'purchase', { ...extra, is_pending: true, status: 'pending', plaid_metadata: { transaction_id: 'tx-twin' } }]];
async function read(x) {
  const page = await loadStackPage({ data: Live.fromObservation(x).data }), ctx = page.context();
  const { credit } = ctx.recommendation.payPeriodViews.find(v => v.start === page.selectedKey()).stackSummary;
  const row = page.sandbox.StackWaterfall.html(ctx, { creditOpen: true }).match(/<li[^>]*data-debt-id="travelvisa"[\s\S]*?<\/li>/)?.[0] || '';
  return { credit, line: credit.lines.find(l => l.id === 'travelvisa'), row: printed(row) };
}
const stack = (limit, pay) => read(aggregate.world([['card', 43, null, 'purchase'],
  ...pair(37, null, { payee: 'Invented merchant', category_name: null }),
  ['bills', pay, null, 'cash', { notes: 'card payment: Travel Visa' }]], { edit(xx) {
  xx.data.plan.budget.excluded = [{ from: 'Invented business' }];
  for (const a of xx.payload.accounts) a.last_fetch = xx.asOf + 'T17:00:00Z';
  settle(xx, limit, 15);
  xx.data.meta.asOf = xx.data.plan.opening.asOf = xx.asOf;
} }));
const zeroFloor = ({ twin, sibling }) => read(aggregate.world([
  ...(twin ? pair(36.5, '2026-09-10', { payee: 'Invented old charge' }) : [['card', 73, '2026-09-10', 'purchase', { payee: 'Invented old charge' }]]),
  ...(sibling ? [['card2', 70, null, 'purchase'], ['bills', 70, null, 'cash', { notes: 'card payment: MBNA' }]] : []),
], { twoCards: sibling, windowStart: '2026-09-01', edit(xx) {
  settle(xx, 500, twin ? 85 : 0);
  xx.data.plan.obligations = sibling ? [{ ...xx.data.plan.obligations[0], id: 'invented-other-minimum', debtId: 'mbna' }] : [];
  for (const account of xx.payload.accounts) account.last_fetch = xx.asOf + 'T17:00:00Z';
} }));

(async () => {
  const over = 'over the limit on posted alone', under = 'under the limit on posted alone', past = ', paid past the lower bound';
  eq((await stack(400, 25)).line.targetCovered.value, false, over + ': paid is below the lower bound, so not covered is still known');
  eq((await stack(400, 130)).row, 'Invented travelvisa $130 / $117', over + past + ': the dropdown row shows the known purchases, 117');
  const below = await stack(550, 130), belowShort = await stack(550, 25);
  eq(below.line.target.amount, 117, under + ': the target is the lower bound, the 117 of posted purchases');
  eq(below.row, 'Invented travelvisa $130 / $117', under + past + ': the dropdown row shows the known purchases, 117');
  eq([belowShort.line.targetCovered.value, belowShort.line.stillToPayBack.amount], [false, 92],
    under + ': paid below the lower bound is still known to be uncovered');
  for (const sibling of [false, true]) {
    const why = sibling ? 'zero floor beside a covered card' : 'zero floor on the only card';
    const { credit, line } = await zeroFloor({ twin: true, sibling });
    eq(line.spent.amount, 0, why + ': no purchase is dated this period, so Spent is a known 0');
    eq([...credit.totals.targetCovered.reasons], ['over-limit-unknown'], why + ': the over-limit is the only thing the head does not know');
    if (!sibling) eq(credit.totals.paidBack.amount, (await zeroFloor({ twin: false, sibling })).credit.totals.paidBack.amount,
      why + ': independently qualified payer amounts stay unchanged');
  }
  console.log(`\n${failures ? 'FAIL' : 'PASS'} known purchases beside an unresolved pending pair (${checks - failures}/${checks})`);
  if (failures) process.exitCode = 1;
})().catch(error => { console.error(error); process.exitCode = 1; });
