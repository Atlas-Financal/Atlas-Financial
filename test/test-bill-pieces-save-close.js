'use strict';
/* D148: a period with a cheaper bill, or with one bill paid in two pieces on different days, saves its close with the right
 * Surplus. The pieces count to the period that owed the bill, also when the second posts after the payday. Another payment of
 * the same size at the same shop is spending. While a piece is still to come, the old period holds the rest and the new one holds nothing.
 * Payee history alone ties a short payment only at a shop where every payment in view, this month's too, is or could be the bill's.
 * Invented world: pay 1,400, Budget 400 (fully spent), one bill planned at 90, due on the 12th or the 22nd; periods Oct 9 to 22
 * and Oct 23 to Nov 5. By hand: Surplus = 1,400 - bill - 400 - other. `node test/test-bill-pieces-save-close.js` */
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
// As test/lib/test-admission-b-world.js does: an invented engine commit, so a tree without git can save a close.
if (!require('node:fs').existsSync(path.join(__dirname, '..', '.git'))) Object.assign(process.env, { RENDER: 'true', RENDER_GIT_COMMIT: 'a'.repeat(40) });
const H = require('./acceptance/harness');
const Live = require('../scripts/live-plan');
const History = require('../scripts/private-period-history');
const { loadStackPage } = require('./lib/budget-page-harness');

const PAYEE = 'Invented hydro', LINK = 7001, MONTHS = ['2026-07', '2026-08', '2026-09'];
const bill = (day, rule = {}) => ({ id: 'hydro', label: PAYEE, amount: 90, frequency: 'monthly', day, confidence: 'confirmed', payee: PAYEE,
  rule: { lunchMoneyRecurringIds: [String(LINK)], ...rule } });
const legs = extra => ({ settlesWhen: 'two-leg-sum', sameAccountSplitLegs: true, payeeMatchMode: 'exact', ...extra });
const link = { raw: { recurring_id: LINK } };
const paid = (amount, day, tie = {}) => ({ account: 'chequing-a', amount, date: '2026-10-' + day, category: 'Utilities', payee: PAYEE, ...tie });
const past = (day, ...amounts) => MONTHS.flatMap(month => amounts.map((amount, i) => ({ ...paid(amount, 0), date: month + '-' + (day + 2 * i) })));

function input(rows, { due = 12, rule, history = [] }, day, at) {
  const w = H.baseWorld(day);
  w.bills = [bill(due, rule)];
  const all = ['2026-10-09', '2026-10-23'].flatMap(date => [{ account: 'chequing-a', amount: -1400, date, category: 'Payroll', payee: 'Invented employer' },
    { account: 'chequing-b', amount: 300, date, category: 'Groceries', payee: 'Invented grocer' },
    { account: 'chequing-b', amount: 100, date, category: 'Restaurants', payee: 'Invented cafe' }]).concat(rows);
  w.transactions = all.filter(row => row.date <= day).map((row, i) => H.lm({ id: 600000 + i, ...row }));
  w.amountHistory = { transactions: history.map((row, i) => H.lm({ id: 700000 + i, ...row })) };
  // Every card is known and owes nothing, so the close waits on no card.
  w.debts = ['travelvisa', 'cashback', 'tdcc', 'triangle', 'mbna'].map(id => ({ id, label: 'Invented card ' + id, structure: 'Revolving',
    secured: false, balance: 0, pending: 0, rate: 0.2, limit: 1000, evidenceDate: day }));
  w.accounts.push(...w.debts.map((card, i) => ({ id: card.id, providerId: 9101 + i, role: 'revolving-credit', collection: 'debts', label: card.label,
    value: 0, held: true, raw: { credit_limit: 1000 } })));
  w.planPatch = plan => {
    if (day >= '2026-10-23') plan.opening.priorAsOf = '2026-10-23';
    plan.cardPurchaseCoverage = { rule: 'aggregate-per-card-per-pay-period', ...require('./fixtures/card-coverage-opening')('2026-10-09') };
  };
  H.productionOpening(w);
  const payload = H.rawPayload(w);
  payload.fetchedAt = at;
  for (const account of payload.plaid_accounts) Object.assign(account, { status: 'active', balance_last_update: at, last_fetch: at, plaid_last_successful_update: at });
  return { payload, data: H.canonicalOf(w, H.planOf(w)), accountMap: H.accountMapOf(w), identity: H.identityOf(w), periods: [] };
}
// The page: [what the bill's row says was paid, Other spending, Surplus].
async function page(rows, world, day, start) {
  const { data } = Live.fromObservation(input(rows, world, day, day + 'T18:00:00Z'));
  const shown = await loadStackPage({ data });
  assert.equal(shown.status(), 'rendered');
  const view = shown.context().recommendation.payPeriodViews.find(period => period.start === start);
  const other = (view.stackSummary.budgetRows || view.householdBudget).filter(row => ['other-spending', 'shopping'].includes(row.id))
    .reduce((sum, row) => sum + (row.spent || 0), 0);
  return [view.bills.find(row => row.id === 'hydro')?.actual || 0, other, view.stackSummary.surplus.amount];
}
// The close a refresh would store on that morning (period-history-refresh-capture.js stores only a complete one): its Surplus, else why not.
function close(rows, world, day) {
  const at = day + 'T07:01:00Z';
  const { sourceCompleteness, publication } = History.captureClosing(input(rows, world, day, at), { now: () => new Date(at) }).content;
  return sourceCompleteness.status === 'complete' ? publication.closeStackSurplus?.amount ?? 'stored without a Surplus' : sourceCompleteness.reasons.join(' ');
}

// A bill still open at the close: how that close is stored is the saved-history suites' subject. Here: a Surplus it stores is the right one.
const OPEN = 'open', storedRight = (saved, surplus) => assert.ok(typeof saved === 'string' || saved === surplus, 'the close stored ' + saved + ', not ' + surplus);
const two = [paid(40, 12), paid(50, 14)], linked = two.map(row => ({ ...row, ...link })), COVER = { postingDateRule: 'covers-due-on-or-before-posting' };
const MIXED = [...past(12, 90), ...past(20, 45)], DUE = OPEN, WAITS = OPEN;
for (const [name, rows, world, expected, saved = expected[2]] of [
  ['84 by the recurring link', [paid(84, 12, link)], {}, [84, 0, 916]],
  ['84 by payee history, two days late', [paid(84, 14)], { history: past(12, 90) }, [84, 0, 916]],
  ['84 by payee history, then the real 90: it corrects itself', [paid(84, 13), paid(90, 14)], { history: past(12, 90) }, [90, 84, 826]],
  ['84 by payee history, then the real 88', [paid(84, 13), paid(88, 14)], { history: past(12, 90) }, [88, 84, 828]],
  ['84 by payee history, then the real 95', [paid(84, 13), paid(95, 14)], { history: past(12, 90) }, [95, 84, 821]],
  ['84 by payee history, the shop also sold other things', [paid(84, 13)], { history: MIXED }, [0, 84, 826], DUE],
  ['84 by payee history, other things were bought there from the other account', [paid(84, 13)],
    { history: [...past(12, 90), ...past(20, 45).map(row => ({ ...row, account: 'chequing-b' }))] }, [0, 84, 826], DUE],
  ['a plain 40 from Bills and a plain 50 from the other account', [paid(40, 12), paid(50, 13, { account: 'chequing-b' })], { history: past(12, 90) }, [0, 90, 820], DUE],
  ['84 by the recurring link, the shop also sold other things', [paid(84, 13, link)], { history: MIXED }, [84, 0, 916]],
  ['40 and 50 two days apart, by the recurring link', linked, {}, [90, 0, 910]],
  ['40 and 50 two days apart, usually paid whole', two, { history: past(12, 90) }, [90, 0, 910]],
  ['40 and 50 two days apart, usually two pieces', two, { history: past(12, 40, 50) }, [90, 0, 910]],
  ['40 a day late and 50 three days late', [paid(40, 13), paid(50, 15)], { history: past(12, 40, 50) }, [90, 0, 910]],
  ['40 on the due date and 50 four days late, usually two pieces', [paid(40, 12), paid(50, 16)], { history: past(12, 40, 50) }, [90, 0, 910]],
  ['a third 40 at the shop, pieces linked', [...linked, paid(40, 14)], {}, [90, 40, 870]],
  ['a third 40 at the shop, usually paid whole', [...two, paid(40, 14)], { history: past(12, 90) }, [90, 40, 870]],
  ['a third 40 at the shop, usually two pieces', [...two, paid(40, 14)], { history: past(12, 40, 50) }, [90, 40, 870]],
  ['a third 50 between the two', [...two, paid(50, 13)], { history: past(12, 40, 50) }, [90, 50, 860]],
  ['40 and 44 in a cheaper month, and a third 40', [paid(40, 12), paid(44, 14), paid(40, 14)], { history: past(12, 40, 50) }, [84, 40, 876]],
  ['a linked 40 and a plain 50, the shop also sold other things', [paid(40, 12, link), paid(50, 13)], { history: [...past(12, 40, 50), ...past(20, 45)] }, [40, 50, 860], WAITS],
  ['49 and 50 by payee history, more than the plan and the usual total', [paid(49, 12), paid(50, 13)], { history: past(12, 40, 50) }, [49, 50, 860], WAITS],
  ['70 and 65 by payee history, neither like an earlier piece', [paid(70, 12), paid(65, 13)], { history: past(12, 40, 50) }, [0, 135, 775], DUE],
  ['a 20 there first, then 84 by payee history', [paid(20, 10), paid(84, 13)], { history: past(12, 90) }, [0, 104, 806], DUE],
  ['84 by payee history, then a 20 there', [paid(84, 13), paid(20, 14)], { history: past(12, 90) }, [0, 104, 806], DUE],
  ['a 20 there six days before the due date, then 84 by payee history', [paid(20, '09'), paid(84, 16)], { due: 15, history: past(15, 90) }, [0, 104, 806], DUE],
  ['a 20 there from the other account, then 84 by payee history', [paid(20, 10, { account: 'chequing-b' }), paid(84, 13)], { history: past(12, 90) }, [0, 104, 806], DUE],
  ['a 200 there first, then 84 by payee history', [paid(200, 10), paid(84, 13)], { history: past(12, 90) }, [0, 284, 626], DUE],
  ['84 by payee history and an 80 four days after the due date', [paid(84, 13), paid(80, 16)], { history: past(12, 90) }, [0, 164, 746], DUE],
  ['84 by payee history, last month only a 20 there', [paid(84, 13)], { history: [...past(12, 90).slice(0, 2), { ...paid(20, 0), date: '2026-09-12' }] }, [0, 84, 826], DUE],
  ['a 20 there, 84 by payee history, then the real linked 90', [paid(20, 10), paid(84, 13), paid(90, 14, link)], { history: past(12, 90) }, [90, 104, 806]],
  ['a 20 there, then a linked 40 and a plain 50', [paid(20, 10), paid(40, 12, link), paid(50, 13)], { history: past(12, 40, 50) }, [40, 70, 840], WAITS],
  ['a 20 there, a linked 40, a plain 50, then the real linked 50', [paid(20, 10), paid(40, 12, link), paid(50, 13), paid(50, 14, link)], { history: past(12, 40, 50) }, [90, 70, 840]],
  ['a two-leg rule: 40 and 50 two days apart', two, { rule: legs(COVER) }, [90, 0, 910]],
  ['a two-leg rule that names no posting day', two, { rule: legs() }, [90, 0, 910]],
  ['a two-leg rule and a third 40', [...two, paid(40, 14)], { rule: legs({ ...COVER, singleLegSettles: true }) }, [90, 40, 870]],
]) test(name + ': the open page and the close', async () => {
  assert.deepEqual(await page(rows, world, '2026-10-16', '2026-10-09'), expected);
  if (saved === OPEN) storedRight(close(rows, world, '2026-10-23'), expected[2]);
  else assert.equal(close(rows, world, '2026-10-23'), saved);
});

test('84 by payee history, and a 20 there next month: the bill is due again', async () => {
  const rows = [paid(84, 13), { ...paid(20, 0), date: '2026-11-02' }], world = { history: past(12, 90) };
  assert.deepEqual((await page(rows, world, '2026-11-03', '2026-10-09')).slice(0, 2), [0, 84]);
  assert.deepEqual(await page(rows.slice(0, 1), world, '2026-11-03', '2026-10-09'), [84, 0, 916]);
});

test('84 by payee history, and two whole payments for next month\'s one due date: one is a purchase there, so the bill is due again', async () => {
  const rows = [paid(84, 13), { ...paid(90, 0), date: '2026-11-12' }, { ...paid(90, 0), date: '2026-11-10' }], world = { history: past(12, 90) };
  assert.deepEqual((await page(rows, world, '2026-11-15', '2026-10-09')).slice(0, 2), [0, 84]);
  assert.deepEqual((await page(rows.slice(0, 2), world, '2026-11-15', '2026-10-09')).slice(0, 2), [84, 0]);
});

test('no history and no link: 40 and 50 that make the plan still leave the bill due', async () => {
  assert.deepEqual(await page(two, {}, '2026-10-16', '2026-10-09'), [0, 90, 820]);
  storedRight(close(two, {}, '2026-10-23'), 820);
});

for (const [name, extra, other] of [['', [], 0], [', and a third 40 at the shop', [paid(40, 24)], 40]]) {
  test('40 before the payday and 50 after it' + name + ': both periods, before and after the second piece', async () => {
    const rows = [paid(40, 22), paid(50, 24), ...extra], world = { due: 22, history: past(22, 40, 50) };
    assert.deepEqual(await page(rows, world, '2026-10-24', '2026-10-09'), [90, 0, 910]);
    assert.deepEqual(await page(rows, world, '2026-10-24', '2026-10-23'), [0, other, 1000 - other]);
    assert.deepEqual(await page(rows, world, '2026-10-23', '2026-10-23'), [0, 0, 1000]);
    storedRight(close(rows, world, '2026-10-23'), 910);
    assert.equal(close(rows, world, '2026-10-24'), 910);
  });
}
