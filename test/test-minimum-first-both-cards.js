'use strict';
// Manual 17.1, Amendments 3.8 and 3.11, and the recorded rule that one payment does one job. Two gaps in it:
// 1. A minimum its own statement line settled in the period before is no longer due, so what Bills sends now is beyond it and comes off.
// 2. On a pay-down card, too, a payment sent after the statement closed whose note names it pays that minimum first and purchases with the rest.
// One whose note names only the card repays the purchases first, which came off already; it still counts toward the minimum.
// Everything invented. Paydays Oct 9, Oct 23 and Nov 6; the statement closes on Oct 12 and is due on Nov 4, minimum 60.
// `node test/test-minimum-first-both-cards.js`
const H = require('./acceptance/harness'), F = require('../public/forecast'), Live = require('../scripts/live-plan');
const History = require('../scripts/private-period-history'), Pg = require('../scripts/private-period-history-postgres');
const PAY = ['2026-10-09', '2026-10-23', '2026-11-06'], CARD = 9101, DUE = '2026-11-04';
const LINE = 'card payment: Travel Visa', BOTH = LINE + '\nminimum: TD Travel Visa, 2026-10-12 statement';
const sent = (date, amount, notes) => [{ account: 'chequing-a', amount, date, category: 'Transfer', payee: 'AB123 TFR-TO C/C', notes },
  { account: 'card', amount: -amount, date, category: 'Transfer', payee: 'PAYMENT - THANK YOU' }];
const bought = (date, amount) => ({ account: 'card', amount, date, category: 'Groceries', payee: 'Invented grocer' });

// pay: each payday. spend: the Budget of a pay period, spent whole on its first day; without it the Budget is 400 from Oct 23 on and nothing is spent.
function input(day, { down, pay, spend, rows }) {
  const at = day + 'T17:00:00Z', w = H.baseWorld(day);
  w.income[0].amount = pay;
  if (spend) { w.budget = w.budget.slice(0, 1); w.budget[0].plannedPayday = spend; } else if (day < PAY[1]) w.budget.forEach(b => { b.plannedPayday = 0; });
  w.debts = [{ id: 'travelvisa', label: 'Invented card', structure: 'Revolving', secured: false, balance: 500, pending: 0, rate: 0.2, limit: 5000, evidenceDate: day, statementCloseDay: 12 }];
  w.accounts.push({ id: 'travelvisa', providerId: CARD, role: 'revolving-credit', collection: 'debts', label: 'Invented card', value: 500, held: true, raw: { credit_limit: 5000 } });
  w.obligations = [{ id: 'invented-min', label: 'Invented minimum', debtId: 'travelvisa', effect: 'payment', frequency: 'once', date: DUE, amount: 60, payingAccount: 'chequing-a', confidence: 'confirmed',
    statementOccurrences: [{ scheduledDate: DUE, dueDate: DUE, minimum: 60, currency: 'cad', confidence: 'confirmed' }] }];
  w.transactions = [...PAY.map(date => ({ date, amount: -pay, account: 'chequing-a', category: 'Payroll', payee: 'Invented employer' })),
    ...(spend ? ['2026-10-09', '2026-10-24'].map(date => ({ account: 'chequing-b', amount: spend, date, category: 'Groceries', payee: 'Invented grocer' })) : []), ...rows]
    .filter(r => r.date <= day).map(({ account, ...f }) => H.lm(account === 'card' ? { ...f, account: 'none', providerAccountId: CARD } : { ...f, account }));
  w.planPatch = p => { p.opening.priorAsOf = day; p.cardPurchaseCoverage = { rule: 'aggregate-per-card-per-pay-period', ...(down ? { payDownOnly: ['travelvisa'] } : {}), ...require('./fixtures/card-coverage-opening')(PAY[0]) }; };
  H.productionOpening(w);
  const payload = H.rawPayload(w); payload.fetchedAt = at;
  for (const a of payload.plaid_accounts) a.balance_last_update = at;
  return { payload, data: H.canonicalOf(w, H.planOf(w)), accountMap: H.accountMapOf(w), identity: H.identityOf(w) };
}
const left = view => { const b = view?.bills?.find(x => x.id === 'invented-min'); return !b ? null : b.status === 'PAID' ? 0 : b.remaining; };
const views = (day, world, closes) => { const { data } = Live.fromObservation(JSON.parse(JSON.stringify(input(day, world)))); if (closes) data.periodHistory = closes;
  return F.recommend(data.plan, day, F.budgetRecommendInputs(data)).payPeriodViews; };
const close = (day, world) => Pg.project(History.captureClosing({ ...input(day, world), periods: [] }, { now: () => new Date(day + 'T17:00:00Z') }));

// By hand: [first period, second period, what is left of the 60, the second period on Nov 6 or null while a minimum is open].
// 1. Pay 1,400. First period: 1,400 less what left. Second: 1,400 - 400 of Budget less what is sent then beyond the open minimum, and less that minimum.
const EXTRA = [['60 and 60', 60, 60, [1340, 940, 0]], ['60 and 40', 60, 40, [1340, 960, 0]], ['40 and 60', 40, 60, [1360, 940, 0]]];
// 2. Pay 1,000, 150 spent, 40 bought on the card. After the close a payment that names the statement pays the 60 first; before it, only purchases.
const FIRST = [['40 after the close: 1,000 - 150 - 40 - 40, then 850 - 20', '2026-10-18', 40, BOTH, [770, 830, 20]],
  ['60 after the close: 1,000 - 150 - 60 - 40, then 850', '2026-10-18', 60, BOTH, [750, 850, 0]],
  ['100 after the close, 40 of it for the purchases: 1,000 - 150 - 100, then 850', '2026-10-18', 100, BOTH, [750, 850, 0]],
  // The card line alone. These read 770 and 750 before: 80 and 100 came off for 40 and 60 of cash, the purchase and its repayment both.
  ['40 after the close, for the 40 bought: 1,000 - 150 - 40, then 850 - 20', '2026-10-18', 40, LINE, [810, 830, 20]],
  ['60 after the close, 40 of it for the purchases: 1,000 - 150 - 40 - 20, then 850', '2026-10-18', 60, LINE, [790, 850, 0]],
  ['100 after the close, 40 of it for the purchases: 1,000 - 150 - 40 - 60, then 850', '2026-10-18', 100, LINE, [750, 850, 0]],
  ['40 before the close, for the purchases: 1,000 - 150 - 40, then 850 - 60', '2026-10-11', 40, LINE, [810, 790, 60]]];
// 3. Pay 1,400, bought on Oct 11, 20 sent before the close and 40 after it, the card line alone. All 60 repays the 100 bought: 1,400 - 100.
// Of 30 bought, 30 more was sent: 1,400 - 30 - 30. Then 1,400 - 400 - 20. (These read 1,260 and 1,330 before: the 40 came off beside the
// purchases it repaid.) Last: what a close saved before any of this missed, the cash beyond the purchases: 0, 30, and in 4 the 40.
const SPLIT = [[100, [1300, 980, 20], 0], [30, [1340, 980, 20], 30]];
// 4. The same with nothing bought, on a card being paid down: all that was sent before the close is gone too, 20 or 40.
const EMPTY = [[20, [1340, 980, 20]], [40, [1320, 980, 20]]];
const CASES = [];
for (const down of [false, true]) {
  for (const [what, a, b, hand] of EXTRA) for (const [notes, one, two] of [['the statement named first', BOTH, LINE], ['the statement named last', LINE, BOTH], ['the card line alone', LINE, LINE]])
    CASES.push({ what: what + ', ' + notes, hand, world: { down, pay: 1400, rows: [...sent('2026-10-18', a, one), ...sent('2026-10-26', b, two)] } });
  for (const [cost, hand, missed] of SPLIT) CASES.push({ missed, what: cost + ' bought, 20 before the close and 40 after it', hand,
    world: { down, pay: 1400, rows: [bought('2026-10-11', cost), ...sent('2026-10-10', 20, LINE), ...sent('2026-10-18', 40, LINE)] } });
  for (const [before, hand] of down ? EMPTY : []) CASES.push({ missed: 40, what: `0 bought, ${before} before the close and 40 after it`, hand,
    world: { down, pay: 1400, rows: [...sent('2026-10-10', before, LINE), ...sent('2026-10-18', 40, LINE)] } });
  for (const [what, day, amount, note, hand] of FIRST) CASES.push({ what: what + ', ' + (note === LINE ? 'card line' : 'both lines'), hand, world: { down, pay: 1000, spend: 150, rows: [bought('2026-10-10', 40), ...sent(day, amount, note)] } });
}
const surplus = view => view?.stackSummary?.surplus?.amount ?? null;
let failures = 0, checks = 0;
for (const { what, hand: [first, second, open], world, missed } of CASES) {
  const only = process.argv[2], name = (world.down ? 'pay-down' : 'everyday') + ': ' + what;
  if (only && !name.includes(only)) continue;
  const wrong = [], is = (where, got, want) => { checks++; if (got !== want) wrong.push(`${where} ${got} for ${want}`); };
  const saved = close(PAY[1], world), pub = saved.content.publication, on = (list, start) => list.find(v => v.start === start);
  is('open', surplus(on(views('2026-10-20', world), PAY[0])), first);
  is('finished', surplus(on(views(PAY[1], world), PAY[0])), first);
  is('saved', pub?.closeStackSurplus?.amount ?? null, first);
  for (const [with_, list] of [['', views('2026-10-27', world)], [' beside the saved one', views('2026-10-27', world, [saved])]]) {
    is('next period' + with_, surplus(on(list, PAY[1])), second);
    is('still owing' + with_, left(on(list, PAY[1])), open);
  }
  // A first period saved before this change had not taken that off: too high for good. The next one does not give it back: the two together stay right.
  if (world.down && /^\d+ bought/.test(what)) {
    const old = JSON.parse(JSON.stringify(saved)), p = old.content.publication, terms = p.predictedEndingBalanceTerms;
    p.closeStackSurplus.amount += missed; p.balanceAfterDeductions += missed; terms.balanceAfterDeductions += missed; terms.manualCardPaymentBeyondMinimum -= missed;
    is('next period beside an old saved one', surplus(on(views('2026-10-27', world, [old]), PAY[1])), second - missed);
    // The last 20 paid on Nov 2: 1,400 - 20 - what the old close had missed.
    const done = { ...world, rows: [...world.rows, ...sent('2026-11-02', 20, LINE)] };
    is('next period beside an old saved one, finished', surplus(on(views(PAY[2], done, [old]), PAY[1])), 1380 - missed);
  }
  if (wrong.length) failures++;
  console.log(`  ${wrong.length ? 'FAIL' : 'PASS'}  ${name}${wrong.length ? '  - ' + wrong.join(', ') : ''}`);
}
console.log(failures ? `\n${failures} of ${CASES.length} cases FAILED` : `\nAll ${checks} checks passed`);
process.exitCode = failures ? 1 : 0;
