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
let n = 800000, readFrom = null; // readFrom: the first day the ledger read reaches; null reads everything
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
  if (readFrom) { w.windowStart = readFrom; w.transactions = w.transactions.filter(t => t.date >= readFrom); }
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
// The same Dec 31 pay day by day, its own planned day Dec 31 and the first earner's payday Jan 1: once in Dec 18 to 31 every time, nothing in January.
for (const [plan, amount, open, finished] of [['on plan', 1800, '3200 / 2800 / 0 / 1800', '3200 / 3200 / 0 / 1800'], ['off plan', 1720, '3120 / 2720 / 0 / 1720', '3120 / 3120 / 0 / 1720']])
  for (const ref of ['QX731', null]) check(`day by day, ${plan}, ${ref ? 'one bank reference' : 'no reference'}`, newYear(is => {
    const paid = src('2026-12-31', -amount, WHO), soon = [paid, ...move('2027-01-02', amount, ref)], late = [paid, ...move('2027-01-04', amount, ref)];
    const both = (when, day, rows, older, newer, closes) => { const shown = views(day, rows, closes); is(when + ', Dec 18 to 31', shown(PAY[0]), older); is(when + ', Jan 1 to 14', shown(PAY[1]), newer); };
    const january = '1400 / 1000 / 0 / none', saved = [close('2027-01-01', soon)];
    both('Dec 31, just deposited', '2026-12-31', soon, open, january);
    both('Jan 1, not moved', '2027-01-01', soon, finished, january);
    both('Jan 1, not moved, older saved', '2027-01-01', soon, finished, january, saved);
    both('Jan 2, moved', '2027-01-02', soon, finished, january);
    both('Jan 2, moved, older saved', '2027-01-02', soon, finished, january, saved);
    both('Jan 3, still not moved', '2027-01-03', late, finished, january, saved);
    both('Jan 4, moved', '2027-01-04', late, finished, january);
    both('Jan 4, moved, older saved', '2027-01-04', late, finished, january, saved);
    is('close of Dec 18 to 31 on Jan 1, before the move', figures(saved[0].content.publication), finished);
    is('close of Dec 18 to 31 on Jan 3, after the move', figures(close('2027-01-03', soon).content.publication), finished);
    for (const [when, rows] of [['Jan 2', soon], ['Jan 4', late]]) is('close of Jan 1 to 14 on Jan 15, moved ' + when, figures(close(PAY[2], rows).content.publication), '1400 / 1400 / 0 / none');
  }));
// The newer period closes on a read that starts at its own first day, with nothing older in sight: the move is still the older period's money.
const shortRead = (day, run) => { readFrom = day; try { return run(); } finally { readFrom = null; } };
const closedAlone = (rows, want) => is => {
  const first = close(PAY[1], rows);
  shortRead(PAY[1], () => {
    is('newer period, saved', figures(close(PAY[2], rows).content.publication), want);
    is('newer period, finished', views(PAY[2], rows)(PAY[1]), want);
    is('newer period, finished, beside the saved one', views(PAY[2], rows, [first])(PAY[1]), want);
  });
};
for (const [plan, amount] of [['on plan', 1800], ['off plan', 1720]]) for (const ref of ['QX731', null]) {
  const how = `${plan}, ${ref ? 'one bank reference' : 'no reference'}`;
  check('short read, ' + how + ', deposited Dec 31, moved Jan 2', newYear(closedAlone([src('2026-12-31', -amount, WHO), ...move('2027-01-02', amount, ref)], '1400 / 1400 / 0 / none')));
  for (const wait of [1, 4]) check(`short read, ${how}, deposited Oct 22, moved ${wait} days later`, closedAlone([src('2026-10-22', -amount, WHO), ...move('2026-10-' + (22 + wait), amount, ref)], '1400 / 1400 / 0 / none'));
}
// Deposited late on Jan 4, the first business day after Dec 31, and moved the next day. Changed expectation (#2509, tech lead, 2026-12-23): inside
// three business days the pay belongs to the period it was planned for, whole or in pieces. It was: the newer period's own, 3200 / 3200.
check('short read, on plan, deposited late on Jan 4, moved Jan 5', newYear(closedAlone([src('2027-01-04', -1800, WHO), ...move('2027-01-05', 1800, 'QX731')], '1400 / 1400 / 0 / none')));
check('short read, on plan, deposited in two pieces on Jan 4, moved whole on Jan 5', newYear(closedAlone([src('2027-01-04', -1000, WHO), src('2027-01-04', -800, WHO), ...move('2027-01-05', 1800, 'QX731')], '1400 / 1400 / 0 / none')));
// Later than the wait (Jan 7 is the fourth business day): the newer period has it once, and the move adds nothing.
check('short read, on plan, deposited on Jan 7, moved Jan 8', newYear(closedAlone([src('2027-01-07', -1800, WHO), ...move('2027-01-08', 1800, 'QX731')], '3200 / 3200 / 0 / 1800')));
// The bank's text on the deposit says nothing, or the debit that left the pay account is not in the ledger yet: still one pay, in its payday's period.
const other = H.lm({ id: ++n, date: '2026-10-22', amount: -1800, category: 'Payroll', account: 'tennis', providerAccountId: SRC, payee: WHO, raw: { original_name: 'DIRECT DEPOSIT' } });
const bare = H.lm({ id: ++n, date: '2026-10-24', amount: -1800, category: 'Payroll', account: 'chequing-a', payee: 'Invented move', raw: { original_name: 'Invented move' } });
for (const [what, rows] of [['another bank text', [other, ...move('2026-10-24', 1800, 'QX731')]], ['the debit still missing', [src('2026-10-22', -1800, WHO), bare]]]) check('on plan, ' + what, is => {
  const first = close(PAY[1], rows);
  is('first period, saved', figures(first.content.publication), '3200 / 3200 / 0 / 1800');
  is('next period, open, beside the saved first', views('2026-10-24', rows, [first])(PAY[1]), '1400 / 1000 / 0 / none');
  // A credit whose debit never shows is not explained: the close names no Surplus.
  is('next period, saved', figures(close(PAY[2], rows).content.publication), rows.includes(bare) ? '1400 /  / 0 / none' : '1400 / 1400 / 0 / none');
});
// Moved on the evening of its deposit, Jan 14, before a payday that opens a new period (Jan 15). Changed expectation (#2509, tech lead, 2026-12-23:
// "the planned payday decides the period, also when the pay lands the evening before"): the newer period has it, the older one nothing. It was the
// other way round.
for (const [plan, amount, sum] of [['on plan', 1800, 3200], ['off plan', 1720, 3120]])
  check(`evening before, ${plan}, moved the same evening`, is => { const was = [PAY, PAYDAY]; [PAY, PAYDAY] = [['2027-01-01', '2027-01-15', '2027-01-29'], '2027-01-15']; try {
    const rows = [src('2027-01-14', -amount, WHO), ...move('2027-01-14', amount, 'QX731')], income = view => view.split(' / ').slice(0, 3).join(' / ');
    is('older period, open', income(views('2027-01-14', rows)(PAY[0])), '1400 / 1000 / 0');
    const first = close(PAY[1], rows); is('older period, saved', income(figures(first.content.publication)), '1400 / 1400 / 0');
    is('newer period, open', views('2027-01-18', rows)(PAY[1]), `${sum} / ${sum - 400} / 0 / none`);
    is('newer period, open, beside the saved one', views('2027-01-18', rows, [first])(PAY[1]), `${sum} / ${sum - 400} / 0 / none`);
    is('newer period, saved', figures(close(PAY[2], rows).content.publication), `${sum} / ${sum} / 0 / none`);
  } finally { [PAY, PAYDAY] = was; } });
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
