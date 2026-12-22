'use strict';
// A second pay deposited in the pay account belongs to its payday's own pay period (D175, the lead's word of 2026-12-22). A move to Bills one
// to four days later, after the next period began, is the same money: it adds nothing there, whether the first period was saved or not.
// A pay on plan that the payer takes back is not received (Amendment 3.3). Everything invented.
//
// By hand: first earner 1,400.00 each payday; second pay planned at 1,800.25 for Thu Oct 22; Budget 400.00, nothing spent.
//   Pay period Oct 9 to Oct 22: open 1,400.00 + pay - 400.00, finished 1,400.00 + pay. 1,800.00: 3,200.00 and 2,800.00. 1,720.00: 3,120.00 and 2,720.00.
//   Pay period Oct 23 to Nov 5: 1,400.00, open 1,000.00, finished 1,400.00, whatever was moved in it.
// `node test/test-second-pay-keeps-its-payday.js`
const H = require('./acceptance/harness'), F = require('../public/forecast'), Live = require('../scripts/live-plan');
const History = require('../scripts/private-period-history'), Pg = require('../scripts/private-period-history-postgres');
const SRC = 9010, WHO = 'Invented studio payroll', ID = 'amandaSalary15';
let PAY = ['2026-10-09', '2026-10-23', '2026-11-06'], PAYDAY = '2026-10-22';
let n = 800000;
const src = (date, amount, payee, category = 'Payroll') => H.lm({ id: ++n, date, amount, category, account: 'tennis', providerAccountId: SRC, payee, raw: { original_name: payee } });
const move = (date, amount, ref) => [src(date, amount, ref ? ref + ' TFR-TO' : 'Invented move', 'Transfer'), H.lm({ id: ++n, date, amount: -amount, category: 'Transfer',
  account: 'chequing-a', payee: ref ? ref + ' TFR-FR' : 'Invented move', raw: { original_name: ref ? ref + ' TFR-FR' : 'Invented move' } })];
function input(day, rows) {
  const at = day + 'T17:00:00Z', w = H.baseWorld(day);
  w.accounts.push({ id: 'tennis', providerId: SRC, role: 'household-external', collection: 'cash', label: 'Invented pay account', value: 0, held: true, externalId: 'tennis-income' });
  w.income.push({ id: ID, label: 'Invented second pay', frequency: 'monthly', day: +PAYDAY.slice(8), firstDue: PAYDAY, amount: 1800.25, confidence: 'confirmed' });
  w.identityRules = w.identityRules.concat([{ eventId: ID, direction: 'credit', atlasAccountId: 'chequing-a', transactionKind: 'transfer', settlesWhen: 'near-scheduled-amount-and-payday',
    amountToleranceDollars: 5, postingBusinessDays: 3, counterpartExternalId: 'tennis-income', salaryReceiptPayeePatterns: [WHO] }]);
  w.transactions = [...PAY.map((date, i) => H.lm({ id: 700000 + i, date, amount: -1400, category: 'Payroll', account: 'chequing-a', payee: 'Invented employer' })), ...rows].filter(t => t.date <= day);
  w.planPatch = p => { p.opening.priorAsOf = day; };
  H.productionOpening(w);
  const payload = H.rawPayload(w), map = H.accountMapOf(w); payload.fetchedAt = at;
  for (const a of payload.plaid_accounts) a.balance_last_update = at;
  // The pay account is known by its name for the income rule only; it is no account of the plan.
  const accountMap = { ...map, mappings: map.mappings.map(({ canonical, ...row }) => (row.externalId ? row : { canonical, ...row })) };
  return { payload, data: H.canonicalOf(w, H.planOf(w)), accountMap, identity: H.identityOf(w) };
}
const figures = view => { const row = (view?.income || []).find(r => r.id === ID);
  return [view?.incomeTotal ?? null, view?.stackSummary?.surplus?.amount ?? view?.closeStackSurplus?.amount ?? null, view?.otherIncome?.amount ?? 0, row ? (row.actual == null ? 'plan' : -row.actual) : 'none'].join(' / '); };
const views = (day, rows, closes) => { const { data } = Live.fromObservation(JSON.parse(JSON.stringify(input(day, rows)))); if (closes) data.periodHistory = closes;
  const list = F.recommend(data.plan, day, F.budgetRecommendInputs(data)).payPeriodViews; return start => figures(list.find(v => v.start === start)); };
const close = (day, rows) => Pg.project(History.captureClosing({ ...input(day, rows), periods: [] }, { now: () => new Date(day + 'T17:00:00Z') }));
let failures = 0, cases = 0, checks = 0;
const only = process.argv[2];
function check(name, run) { if (only && !name.includes(only)) return;
  const wrong = []; cases++;
  run((where, got, want) => { checks++; if (got !== want) wrong.push(`${where}: ${got} for ${want}`); });
  if (wrong.length) failures++;
  console.log(`  ${wrong.length ? 'FAIL' : 'PASS'}  ${name}${wrong.length ? '\n        ' + wrong.join('\n        ') : ''}`); }

// Figures: income / Surplus / Other income / the second pay's row.
for (const [plan, amount, open, finished] of [['on plan', 1800, '3200 / 2800 / 0 / 1800', '3200 / 3200 / 0 / 1800'], ['off plan', 1720, '3120 / 2720 / 0 / 1720', '3120 / 3120 / 0 / 1720']])
  for (const ref of ['QX731', null]) for (const wait of [1, 2, 3, 4]) check(`${plan}, ${ref ? 'one bank reference' : 'no reference'}, moved ${wait} day${wait > 1 ? 's' : ''} later`, is => {
    const moved = '2026-10-' + (22 + wait), rows = [src('2026-10-22', -amount, WHO), ...move(moved, amount, ref)], first = close(PAY[1], rows);
    is('first period, open', views('2026-10-22', rows)(PAY[0]), open);
    is('first period, saved', figures(first.content.publication), finished);
    const bare = views(moved, rows), beside = views(moved, rows, [first]);
    is('first period, after the move', bare(PAY[0]), finished);
    is('next period, open', bare(PAY[1]), '1400 / 1000 / 0 / none');
    is('next period, open, beside the saved first', beside(PAY[1]), '1400 / 1000 / 0 / none');
    is('next period, finished', views(PAY[2], rows, [first])(PAY[1]), '1400 / 1400 / 0 / none');
    is('next period, saved', figures(close(PAY[2], rows).content.publication), '1400 / 1400 / 0 / none');
  });
// Over the turn of the year: deposited on Dec 31, the period from Dec 18 saved on Jan 1, moved to Bills on Jan 2.
const newYear = run => is => { const was = [PAY, PAYDAY]; [PAY, PAYDAY] = [['2026-12-18', '2027-01-01', '2027-01-15'], '2026-12-31']; try { run(is); } finally { [PAY, PAYDAY] = was; } };
for (const [plan, amount, finished] of [['on plan', 1800, '3200 / 3200 / 0 / 1800'], ['off plan', 1720, '3120 / 3120 / 0 / 1720']])
  for (const ref of ['QX731', null]) check(`${plan}, ${ref ? 'one bank reference' : 'no reference'}, deposited Dec 31, moved Jan 2`, newYear(is => {
    const rows = [src('2026-12-31', -amount, WHO), ...move('2027-01-02', amount, ref)], first = close(PAY[1], rows);
    is('older period, saved', figures(first.content.publication), finished);
    is('older period, after the move', views('2027-01-02', rows)(PAY[0]), finished);
    is('next period on Jan 2', views('2027-01-02', rows)(PAY[1]), '1400 / 1000 / 0 / none');
    is('next period on Jan 2, beside the saved one', views('2027-01-02', rows, [first])(PAY[1]), '1400 / 1000 / 0 / none');
    is('next period, finished', views(PAY[2], rows, [first])(PAY[1]), '1400 / 1400 / 0 / none');
    is('next period, saved', figures(close(PAY[2], rows).content.publication), '1400 / 1400 / 0 / none');
  }));
// Taken back: the plan stays open again. An open plan is counted while the period runs, and a finished period with one has no Surplus.
for (const [who, payee] of [['the payer', WHO], ['a reversal', 'Invented reversal']]) check('on plan, taken back by ' + who, is => {
  const rows = [src('2026-10-19', -1800, WHO), src('2026-10-20', 1800, payee, 'Payroll')], again = [...rows, src('2026-10-21', -1800, WHO)];
  is('posted', views('2026-10-19', rows)(PAY[0]), '3200 / 2800 / 0 / 1800');
  is('taken back', views('2026-10-20', rows)(PAY[0]), '3200.25 / 2800.25 / 0 / plan');
  is('saved', figures(close(PAY[1], rows).content.publication), '3200.25 /  / 0 / plan');
  is('paid again', views('2026-10-22', again)(PAY[0]), '3200 / 2800 / 0 / 1800');
});
console.log(failures ? `\n${failures} of ${cases} cases FAILED` : `\nAll ${checks} checks in ${cases} cases passed`);
process.exitCode = failures ? 1 : 0;
