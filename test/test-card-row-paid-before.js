'use strict';
/* What an earlier pay period already paid of a card's minimum is not asked for again on the card's row.
 * The row reads paid / total. Paid is what was sent in this period. Total is the larger of what was bought in this period and what is still
 * open of the minimum when the period begins (Amendment 3.8). The Credit heading is the sum of the rows. By hand, minimum 60:
 *   60 or more sent before: 0 / 0.   40 sent before: 0 / 20, as the bill says.   40 before and 100 bought: 0 / 100.
 * Whoever paid (Bills or Savings) and however the payment is named. What settles nothing of that minimum leaves the whole 60:
 * a payment from before the statement closed, and one the issuer had already counted when it read the 60.
 *
 * Invented world: paydays Oct 9, Oct 23 and Nov 6 (pay 1,400, Budget 400); the statement closes Oct 12 and is due Nov 4. The period is Oct 23
 * to Nov 5, read before it opens (Oct 20), while it runs (Oct 27, Nov 5) and when it is over (Nov 6). A finished period that has no saved
 * close does not know what was bought on a card, so there the total is only what was open of the minimum.
 * `node test/test-card-row-paid-before.js`
 */
const assert = require('node:assert/strict');
if (!require('node:fs').existsSync(require('node:path').join(__dirname, '..', '.git'))) Object.assign(process.env, { RENDER: 'true', RENDER_GIT_COMMIT: 'a'.repeat(40) });
const H = require('./acceptance/harness'), F = require('../public/forecast'), Live = require('../scripts/live-plan'), Card = require('../public/forecast-card-period');

const PAYDAYS = ['2026-10-09', '2026-10-23', '2026-11-06'], CARD = 9101, DUE = '2026-11-04', NOTE = 'card payment: Travel Visa';
const NAMED = { 'card line': { category: 'Transfer', notes: NOTE }, 'both lines': { category: 'Transfer', notes: NOTE + '\nminimum: TD Travel Visa, 2026-10-12 statement' } };
const sent = (date, amount, account = 'chequing-a') => [{ date, amount, account }, { date, amount: -amount, account: 'card' }];
const bought = amount => [{ date: '2026-10-26', amount, account: 'card', shop: true }];

function read(asOf, rows, { named, payDown, reading }) {
  const w = H.baseWorld(asOf), at = asOf + 'T17:00:00Z';
  w.debts = [{ id: 'travelvisa', label: 'Invented card', structure: 'Revolving', secured: false, balance: 500, pending: 0, rate: .2, limit: 5000, evidenceDate: asOf, statementCloseDay: 12 }];
  w.accounts.push({ id: 'travelvisa', providerId: CARD, role: 'revolving-credit', collection: 'debts', label: 'Invented card', value: 500, held: true, balanceDate: asOf, raw: { credit_limit: 5000 } });
  w.obligations = [{ id: 'invented-min', label: 'Invented minimum', debtId: 'travelvisa', effect: 'payment', frequency: 'once', date: DUE, amount: 60, payingAccount: 'chequing-a', confidence: 'confirmed',
    statementOccurrences: [{ scheduledDate: DUE, dueDate: DUE, minimum: 60, currency: 'cad', confidence: 'confirmed', ...(reading <= asOf ? { paymentsReflectedThrough: reading } : {}) }] }];
  w.transactions = [...PAYDAYS.map(date => ({ date, amount: -1400, account: 'chequing-a', category: 'Payroll', payee: 'Invented employer' })), ...rows.flat()].filter(row => row.date <= asOf)
    .map(({ account, shop, ...row }) => H.lm({ ...row, ...(row.payee ? {} : shop ? { category: 'Groceries', payee: 'Invented grocer' }
      : account === 'card' ? { category: 'Transfer', payee: 'PAYMENT - THANK YOU' } : { payee: 'AB123 TFR-TO C/C', ...NAMED[named] }),
    ...(account === 'card' ? { account: 'none', providerAccountId: CARD } : { account }) }));
  w.planPatch = plan => { plan.cardPurchaseCoverage = { rule: 'aggregate-per-card-per-pay-period', ...(payDown ? { payDownOnly: ['triangle', 'mbna', 'travelvisa'] } : {}),
    ...require('./fixtures/card-coverage-opening')(PAYDAYS[0]) }; };
  H.productionOpening(w);
  const payload = H.rawPayload(w);
  payload.fetchedAt = at;
  for (const account of payload.plaid_accounts) Object.assign(account, { status: 'active', balance_last_update: at, last_fetch: at, plaid_last_successful_update: at });
  const { data } = Live.fromObservation({ payload, data: H.canonicalOf(w, H.planOf(w)), accountMap: H.accountMapOf(w), identity: H.identityOf(w), periods: [] });
  // As the Credit card draws it: a finished or upcoming period gets its pairs from the same rule.
  const view = Card.creditDisplayView(F.recommend(data.plan, asOf, F.budgetRecommendInputs(data)).payPeriodViews.find(one => one.start === PAYDAYS[1]));
  const { lines, totals } = view.stackSummary.credit, line = lines.find(one => one.id === 'travelvisa'), bill = view.bills.find(row => row.id === 'invented-min' && !row.carriedRemainder);
  return { row: [line.creditRow.paid, line.creditRow.total], heading: [totals.rowTotals.paid, totals.rowTotals.total], left: bill.status === 'PAID' ? 0 : bill.remaining, hold: line.deduction.amount };
}

function proveCardRow() {
  let checks = 0;
  const same = (got, want, label) => { assert.deepEqual(got, want, label); checks++; };
  const before = (amount, from) => sent('2026-10-18', amount, from), within = amount => sent('2026-10-26', amount);
  for (const payDown of [false, true]) for (const named of Object.keys(NAMED)) {
    // What, the lines, the total before the period opens (= what is open of the minimum), the pair while it runs, what the bill still asks then.
    for (const [what, rows, open, running, left, reading] of [
      ['nothing sent', [], 60, [0, 60], 60],
      ['60 before', before(60), 0, [0, 0], 0],
      ['40 before', before(40), 20, [0, 20], 20],
      ['40 and 20 before', [before(40), sent('2026-10-20', 20)], 0, [0, 0], 0],
      ['100 before', before(100), 0, [0, 0], 0],
      ['60 from Savings before', before(60, 'savings'), 0, [0, 0], 0],
      ['40 from Savings before', before(40, 'savings'), 20, [0, 20], 20],
      ['40 from Savings and 20 from Bills before', [before(40, 'savings'), sent('2026-10-20', 20)], 0, [0, 0], 0],
      ['60 before, 30 bought', [before(60), bought(30)], 0, [0, 30], 0],
      ['40 before, 10 bought', [before(40), bought(10)], 20, [0, 20], 20],
      ['40 before, 100 bought', [before(40), bought(100)], 20, [0, 100], 20],
      ['40 before, 20 in the period', [before(40), within(20)], 20, [20, 20], 0],
      ['60 in the period', within(60), 60, [60, 60], 0],
      ['60 sent before the statement closed', sent('2026-10-10', 60), 60, [0, 60], 60],
      ['60 before, and the issuer read the 60 after it', before(60), 60, [0, 60], 60, '2026-10-20'],
    ]) {
      const name = `${payDown ? 'pay-down' : 'everyday'} card, ${named}: ${what}, `, at = day => read(day, rows, { named, payDown, reading });
      const early = at('2026-10-20'), over = at('2026-11-06');
      same([early.row, early.heading], [[0, open], [0, open]], name + 'before the period opens');
      for (const day of ['2026-10-27', '2026-11-05']) { const now = at(day); same([now.row, now.heading, now.left], [running, running, left], name + 'on ' + day); }
      same([over.row, over.heading], [[running[0], open], [running[0], open]], name + 'when the period is over');
    }
  }
  // A payment that was taken back, or a card whose own activity is to confirm: the row asks for the whole 60 again.
  const returned = [{ date: '2026-10-26', amount: -60, account: 'chequing-a' }, { date: '2026-10-26', amount: 60, account: 'card' }]
    .map(row => ({ ...row, category: 'Transfer', payee: 'Invented returned payment', notes: NOTE }));
  for (const [what, rows, open] of [['60 before, taken back in the period', [before(60), returned], 0], ['60 before, and the card shows it twice', [before(60), before(60)[1]], 60]]) {
    const at = day => read(day, rows, { named: 'card line', payDown: false }), early = at('2026-10-20');
    same([early.row, early.heading], [[0, open], [0, open]], what + ', before the period opens');
    for (const day of ['2026-10-27', '2026-11-05']) { const now = at(day); same([now.row, now.heading], [[0, 60], [0, 60]], what + ', on ' + day); }
  }
  console.log(checks + ' checks passed');
}
if (require.main === module) proveCardRow();
module.exports = { proveCardRow };
