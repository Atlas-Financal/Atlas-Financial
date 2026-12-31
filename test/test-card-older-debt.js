'use strict';
// What an earlier pay period already counted on a card, a purchase or interest, is older debt: a payment repays it without it coming off
// again (owner, Dec 21; card rules 1 and 3, Dec 23). What Weekly repaid is no longer there for Bills to repay. A note that names the minimum
// pays that first. Everything invented; hand sums from the money that leaves the accounts.

const assert = require('node:assert/strict');
const { printed: inDollars } = require('./lib/whole-dollars');
const H = require('./acceptance/harness');
const Live = require('../scripts/live-plan');
const Refresh = require('../scripts/period-history-refresh-capture');
const Auto = require('../scripts/period-history-auto-capture');
const Pg = require('../scripts/private-period-history-postgres');
const History = require('../scripts/period-history-read');
const { loadStackPage } = require('./lib/budget-page-harness');
const { pgWorld, withClaims } = require('./fixtures/period-history-pg-double');

const START = '2026-12-18', END = '2026-12-31', NEXT = '2027-01-01';
const A = 'mbna', B = 'triangle', TRAVEL = 'travelvisa', BILLS = 'chequing-a';
const row = (date, account, amount, category = 'Groceries', extra = {}) => ({ date, account, amount, category, ...extra });
const purchase = amount => row('2026-12-20', A, amount);
const WEEKLY = 'chequing-b';
const pay = (source, amount, date, pending = false, card = A) => [
  row(date, source, amount, 'Transfer', { pending, payee: 'AB123 TFR-TO C/C', notes: `card payment: ${card === TRAVEL ? 'Travel Visa' : 'MBNA'}` }),
  row(date, card, -amount, 'Transfer', { pending, payee: 'PAYMENT - THANK YOU' }),
];
const interest = (amount, date = '2026-12-25') => row(date, A, amount, 'Uncategorised', { payee: 'INTEREST CHARGES' });
const weekly = (amount = 60) => pay(WEEKLY, amount, '2026-12-22');
const bills = (amount = 100) => pay(BILLS, amount, '2026-12-27');
function group(id, original, credit) {
  const member = (tx, offset) => ({ ...tx, id: id * 10 + offset, raw: { group_parent_id: id } });
  const children = [member(original, 1), member(credit, 2)];
  return [...children, { ...credit, id, amount: original.amount + credit.amount,
    raw: { is_group_parent: true, plaid_account_id: null, manual_account_id: null,
      children: children.map(tx => ({ id: tx.id, plaid_account_id: 9101, group_parent_id: id })) } }];
}

function observation(asOf, extra, { direct = 90, minimum = 0, income = 1000, budget = 150, read,
  januaryDirect, bare, minimumCard = A, minimumDate = '2026-12-29', payDownOnly = [] } = {}) {
  const w = H.baseWorld(asOf);
  w.windowStart = '2026-12-04';
  w.income[0] = { ...w.income[0], anchor: START, amount: income };
  w.budget[0].plannedPayday = budget;
  w.budget[1].plannedPayday = 0;
  const cards = minimumCard === TRAVEL || extra.some(tx => tx.account === TRAVEL) ? [A, B, TRAVEL] : [A, B];
  w.debts = cards.map((id, i) => {
    const label = 'Invented Card ' + String.fromCharCode(65 + i);
    w.accounts.push({ id, label, providerId: 9101 + i, role: 'revolving-credit', collection: 'debts',
      value: 1000, held: true, balanceDate: asOf, raw: { credit_limit: 5000 } });
    return { id, label, structure: 'Revolving', secured: false, balance: 1000, pending: 0,
      limit: 5000, rate: 0, evidenceDate: asOf, statementCloseDay: id === TRAVEL ? 12 : 17 };
  });
  w.obligations = minimum ? [{ id: 'minimum-a', label: 'Invented minimum', debtId: minimumCard, effect: 'payment',
    frequency: 'once', date: minimumDate, amount: minimum, payingAccount: BILLS, confidence: 'confirmed' }] : [];
  if (minimum && (read || minimumCard === TRAVEL)) w.obligations[0].statementOccurrences = [{ scheduledDate: minimumDate, dueDate: minimumDate,
    minimum, currency: 'cad', confidence: 'confirmed', ...(read ? { paymentsReflectedThrough: read } : {}) }];
  const ordinary = [
    row(START, BILLS, -income, 'Payroll', { payee: 'Invented employer' }),
    row('2026-12-19', 'chequing-b', direct, 'Groceries'),
    row(NEXT, BILLS, -income, 'Payroll', { payee: 'Invented employer' }),
    row(januaryDirect == null ? '2027-01-02' : '2027-01-08', 'chequing-b', januaryDirect ?? 150, 'Groceries'),
    ...(januaryDirect == null ? [] : [row('2027-01-15', BILLS, -income, 'Payroll', { payee: 'Invented employer' })]),
  ];
  if (bare) ordinary.splice(0, ordinary.length, ...[START, NEXT, '2027-01-15', '2027-01-29'].map(date => row(date, BILLS, -income, 'Payroll', { payee: 'Invented employer' })));
  const incomplete = new Set(extra.filter(tx => tx.date > asOf).map(tx => tx.raw?.group_parent_id).filter(Boolean));
  for (const tx of [...ordinary, ...extra].filter(tx => tx.date <= asOf)) {
    const account = w.accounts.find(a => a.id === tx.account);
    w.transactions.push(H.lm({ ...tx, raw: incomplete.has(tx.raw?.group_parent_id) ? {} : tx.raw, providerAccountId: account.providerId }));
    if (!tx.pending && !tx.raw?.is_group_parent) account.value += account.held ? tx.amount : -tx.amount;
  }
  w.planPatch = plan => {
    plan.opening = { asOf: START, representedEvents: [] };
    plan.cardPurchaseCoverage = { rule: 'aggregate-per-card-per-pay-period', payDownOnly,
      ...require('./fixtures/card-coverage-opening')(w.windowStart) };
  };
  H.productionOpening(w);
  const payload = H.rawPayload(w);
  for (const tx of payload.transactions.filter(t => t.payee.includes('PAYMENT') || t.payee.includes('TFR-TO'))) Object.assign(tx, { category_id: null, category_name: 'Credit Card Payment' });
  for (const account of payload.plaid_accounts) {
    Object.assign(account, { status: 'active', balance_last_update: payload.fetchedAt, last_fetch: payload.fetchedAt, plaid_last_successful_update: payload.fetchedAt });
  }
  return { payload, data: H.canonicalOf(w, H.planOf(w)), accountMap: H.accountMapOf(w), identity: H.identityOf(w), periods: [] };
}

async function pageOf(input, records = []) {
  const { data } = Live.fromObservation(input);
  const page = await loadStackPage({ data: { ...data, periodHistory: records } });
  assert.equal(page.status(), 'rendered');
  return page;
}

function pageSurplus(page, start) {
  assert.equal(page.selectPeriod(start), start);
  const html = page.blockHtml('waterfall');
  const slab = html.match(/data-row="surplus"[^>]*>([\s\S]*?)<\/section>/)?.[1];
  assert.ok(slab, 'the selected period draws a Surplus row');
  const amount = slab.match(/data-source="stackSummary\.(surplus|finishedPendingSurplus)\.amount"[^>]*>([^<]*)</);
  assert.ok(amount, 'the Surplus row has an amount cell');
  if (amount[2] === '') return null;
  // The published amount, to the cent; the page prints it in whole dollars (Dale, 2026-12-29).
  const view = page.context().recommendation.payPeriodViews.find(view => view.start === page.selectedKey());
  const key = !view.capturedClose && view.stackSummary.finishedPendingSurplus ? 'finishedPendingSurplus' : 'surplus';
  assert.equal(amount[1], key, 'the selected page prints its own published Surplus source');
  const published = view.stackSummary[key], figure = published.amount ?? published.planningEstimate.amount;
  assert.equal(amount[2], inDollars(figure, true));
  return figure;
}

function archive() {
  const world = pgWorld();
  withClaims(world.catalog);
  const client = new world.Client({});
  client.seen = 4;
  const store = Pg.createPeriodHistoryPostgresStore({ client, claims: true });
  return {
    ...store,
    async records() { return History.recordsFrom(store, await store.read({ withRecords: true })); },
    onLoss: () => () => {},
    retire: async () => {},
  };
}

async function figures(rows, options, { start = START, end = END, observed = '2027-01-04' } = {}) {
  const current = pageSurplus(await pageOf(observation(end, rows, options)), start);
  const input = observation(observed, options?.posted || rows, options);
  const finishedPage = await pageOf(input), finished = pageSurplus(finishedPage, start);
  const finishedSummary = finishedPage.context().recommendation.payPeriodViews.find(view => view.start === start).stackSummary;
  const refresh = archive(), timer = archive(), now = () => new Date(input.payload.fetchedAt);
  const refreshed = await Refresh.captureOnce({ input, store: refresh, now });
  const timed = await Auto.runOnce({ canonical: input.data, env: {}, period: { start, end },
    windowStart: input.payload.fetchedAt, openStore: async () => timer,
    observe: async () => ({ qualified: true, evidence: { payload: input.payload } }), buildInput: () => input, now });
  const records = await Promise.all([refresh.records(), timer.records()]);
  const value = rows => rows.find(row => row.content.kind === 'closing' && row.content.period.start === start)
    ?.content.publication.closeStackSurplus.amount;
  return { actual: [current, finished, value(records[0]) ?? refreshed.closing, value(records[1]) ?? timed.closing],
    finishedCanonical: finishedSummary.surplus.amount, pendingReserve: finishedSummary.finishedPendingSurplus?.pendingCardPayments, records };
}

const a = [purchase(60), ...weekly(), ...bills()];
const december = [row('2026-12-20', TRAVEL, 120), ...pay(BILLS, 80, '2026-12-28', false, TRAVEL)];
const januaryBills = pay(BILLS, 100, '2027-01-10', false, TRAVEL);
const january = { start: NEXT, end: '2027-01-14', observed: '2027-01-16' };
const carried = { income: 2000, direct: 400, budget: 400, januaryDirect: 300, minimum: 80, minimumCard: TRAVEL,
  minimumDate: '2026-12-30' };
const older = row('2026-12-14', TRAVEL, 80), due = { direct: 150, minimum: 60, minimumCard: TRAVEL, minimumDate: '2026-12-30' };
const travel = (amount, note = '') => pay(BILLS, amount, '2026-12-22', false, TRAVEL).map((tx, i) => (i ? tx : { ...tx, notes: tx.notes + note }));
// Three periods, pay 1,400 and Budget 400 each, 400 of groceries on the card and 20 of interest in the first, nothing else spent. The minimum
// of 50 is due in the second. A running page holds the 400, a finished one takes only what was spent.
const third = { start: '2027-01-15', end: '2027-01-28', observed: '2027-01-30' };
const three = { income: 1400, budget: 400, bare: true, minimum: 50, minimumCard: TRAVEL, minimumDate: '2027-01-12' };
const spent = row('2026-12-20', TRAVEL, 400), charge = row('2026-12-30', TRAVEL, 20, 'Uncategorised', { payee: 'INTEREST CHARGES' });
const onCard = (amount, date) => pay(BILLS, amount, date, false, TRAVEL);
// #2556: no card-side receipt; a uniquely named payer is still its own payment.
const shortPay = name => row('2026-12-22', BILLS, 60, 'Transfer', { payee: 'AB123 TFR-TO C/C', notes: 'card payment: '+name });
const shortOpts = { direct:150, minimum:25, minimumCard:TRAVEL, minimumDate:'2026-12-30', payDownOnly:[TRAVEL] };
const worlds = [
  ['JOB66 full note', [shortPay('Travel Visa')], 790, shortOpts],
  ['JOB66 unique short note', [shortPay('Travel')], 790, shortOpts],
  ['JOB66 named and independent unnamed', [row('2026-12-22',BILLS,45,'Transfer',{payee:'AB123 TFR-TO C/C',notes:'card payment: Travel Visa'}), ...pay(BILLS,12,'2026-12-23',false,TRAVEL),row('2026-12-24',BILLS,137,'Transfer',{payee:'AB321 TFR-TO C/C'})], 656, shortOpts],
  ['board find', a, 1200 - 90 - 60 - 100, { income: 1200 }],
  ['A', a, 750],
  ['partial', [purchase(60), ...weekly(30), ...bills()], 780],
  ['smaller', [purchase(60), ...weekly(), ...bills(40)], 810],
  ['B', [purchase(60), ...bills()], 810],
  ['C', [purchase(60), ...weekly()], 850],
  ['returned', [purchase(60), ...weekly(),
    row('2026-12-23', A, 60, 'Transfer', { payee: 'PAYMENT REVERSAL' }),
    row('2026-12-23', WEEKLY, -60, 'Transfer', { payee: 'MBNA PAYMENT REVERSAL' }), ...bills()], 810],
  ['D', [purchase(90), row('2026-12-20', B, 20), ...weekly(35), ...bills()], 805, { direct: 40 }],
  ['Bills first', [purchase(60), ...bills(), ...pay(WEEKLY, 60, '2026-12-28')], 810],
  ['minimum', a, 750, { minimum: 25 }],
  ['later-read minimum', [purchase(29.70), ...weekly(29.70), ...bills(84.80)],
    // The 29.70 real groceries also enter Budget during the running period.
    [1015.50, 1250 - 120 - 29.70 - 84.80, 1015.50, 1015.50],
    { direct: 120, budget: 120, income: 1250, minimum: 84.80, read: '2026-12-24' }],
  ['older', [row('2026-12-15', A, 60), ...weekly(), ...bills()], 750, { direct: 150 }],
  ['older Bills alone', [row('2026-12-15', A, 60), ...bills()], 810, { direct: 150 }],
  // Pay 1,000, direct groceries 90 + card purchase 60, Bills paid 100:
  // 60 repays the purchase and 40 is beyond it, so canonical 810. The separate
  // 60 Weekly debit names its card as well. It isn't an unidentified extra:
  // the finished page remains 810, neither saver settles the pending payment.
  ['pending', [purchase(60), ...bills(), ...pay(WEEKLY, 60, '2026-12-22', true)], [810, 810, 'history-closing-incomplete', 'history-closing-incomplete']],
  ['posted January', [purchase(60), ...bills(), ...pay(WEEKLY, 60, '2026-12-22', true)], 810,
    { posted: [purchase(60), ...bills(), ...pay(WEEKLY, 60, '2027-01-02')] }],
  ['refund', [...group(9201, purchase(60), row('2026-12-29', A, -20)), ...weekly(), ...bills()], [750, 770, 770, 770]],
  // Case 78. December counted the $120, and its $80 payment left $40 open.
  // In January Weekly repays that $40. Bills can use zero of its $100 against purchases.
  ['Case 78 carried purchase', [...december, ...pay(WEEKLY, 40, '2027-01-04', false, TRAVEL), ...januaryBills],
    [2000 - 400 - 100, 2000 - 300 - 100, 1600, 1600], carried, january],
  ['Case 78 Bills-only control', [...december, ...januaryBills],
    [2000 - 400 - (100 - 40), 2000 - 300 - (100 - 40), 1640, 1640], carried, january],
  // The card's interest is one cost beside the Budget, once, whoever pays it. A close deducts it itself.
  ['interest paid by Bills', [purchase(60), ...weekly(), interest(5), ...bills(5)], 1000 - 90 - 60 - 5],
  ['interest, larger household', [purchase(100), ...weekly(100), interest(18.40), ...bills(18.40)],
    2000 - 300 - 100 - 18.40, { income: 2000, direct: 300, budget: 400 }],
  ['interest beside a half repaid purchase', [purchase(60), ...weekly(30), interest(5), ...bills(35)], 1000 - 90 - 30 - 35],
  ['interest in the second period', [row('2027-01-03', A, 60), ...pay(WEEKLY, 60, '2027-01-05'),
    interest(5, '2027-01-07'), ...pay(BILLS, 5, '2027-01-10')], 1000 - 90 - 60 - 5, { direct: 150, januaryDirect: 90 }, january],
  ['interest inside a larger Bills payment', [purchase(60), ...weekly(), interest(5), ...bills()], 1000 - 90 - 60 - 100],
  ['interest nobody paid yet', [purchase(60), ...weekly(), interest(5)], 1000 - 90 - 60 - 5],
  ['interest without Weekly', [purchase(60), interest(5), ...bills(65)], 1000 - 90 - 65],
  ['interest alone', [interest(5), ...bills(5)], 1000 - 150 - 5, { direct: 150 }],
  // Weekly already repaid the interest: all of Bills' payment is beyond the card.
  ['interest repaid by Weekly', [purchase(60), interest(5, '2026-12-21'), ...weekly(65), ...bills()],
    1000 - 90 - 65 - 100],
  // 30 of Weekly's 60 came back, so 30 of the purchase is open again: 90 + 30 + 100 left the accounts.
  ['Weekly 60, 30 of it returned', [purchase(60), ...weekly(), row('2026-12-29', A, 30, 'Transfer', { payee: 'PAYMENT REVERSAL' }),
    row('2026-12-29', WEEKLY, -30, 'Transfer', { payee: 'MBNA PAYMENT REVERSAL' }), ...bills()], 1000 - 90 - 30 - 100],
  // Interest of the last day comes off then, 1000 - 150 - 5. The next period pays it: nothing more comes off.
  ['interest of the last day, its own period', [interest(5, END), ...pay(BILLS, 5, '2027-01-05')], 845, { direct: 150, januaryDirect: 150 }],
  ['interest of the last day, paid in January', [interest(5, END), ...pay(BILLS, 5, '2027-01-05')], 850, { direct: 150, januaryDirect: 150 }, january],
  ['the same, 20 paid: 15 beyond', [interest(5, END), ...pay(BILLS, 20, '2027-01-05')], 1000 - 150 - 15, { direct: 150, januaryDirect: 150 }, january],
  ['the same beside a purchase Weekly repays', [interest(5, END), row('2027-01-03', A, 60), ...pay(WEEKLY, 60, '2027-01-05'),
    ...pay(BILLS, 5, '2027-01-10')], 850, { direct: 150, januaryDirect: 90 }, january],
  ['the interest was paid at once', [interest(5, '2026-12-28'), ...pay(BILLS, 5, '2026-12-30'), ...pay(BILLS, 5, '2027-01-05')], 845,
    { direct: 150, januaryDirect: 150 }, january],
  // 80 bought before, counted then. The payment meets the minimum of 60 and repays the 80: nothing comes off twice.
  ['older 80, minimum 60 paid', [older, ...travel(60)], 850, due],
  ['older 80, 100 paid: 20 beyond', [older, ...travel(100)], 830, due],
  ['older 80, 60 paid, the note names the minimum', [older, ...travel(60, '\nminimum: TD Travel Visa, 2026-12-12 statement')], 790, due],
  ['older 80, the note speaks of the minimum', [older, ...travel(60, ' (December 12 statement minimum)')], 790, due],
  ['older 80 returned before, 60 paid', [older, row('2026-12-16', TRAVEL, -80), ...travel(60)], 790, due],
  ['older 30, 60 paid: 30 beyond', [row('2026-12-14', TRAVEL, 30), ...travel(60)], 820, due],
  ['older 80 and 40 now, 60 paid', [older, row('2026-12-20', TRAVEL, 40), ...travel(60)], 850, { ...due, direct: 110 }],
  ['nothing older, 60 paid', travel(60), 790, due],
  ['older interest 20 and 60, a minimum of 50 paid', [row('2026-12-14', TRAVEL, 60), row('2026-12-15', TRAVEL, 20, 'Uncategorised', { payee: 'INTEREST CHARGES' }), ...travel(50)], 850, { ...due, minimum: 50 }],
  ['older 40, 60 paid: 20 beyond', [row('2026-12-14', TRAVEL, 40), ...travel(60)], 830, due],
  ['93 now over the plan, the minimum of 37 paid', [row('2026-12-20', TRAVEL, 93), ...travel(37)], 1000 - 150 - 93, { ...due, minimum: 37 }],
  ['17 now over the plan, the minimum of 37 paid', [row('2026-12-20', TRAVEL, 17), ...travel(37)], 1000 - 150 - 37, { ...due, minimum: 37 }],
  ['older interest 5 inside a minimum of 25', [row('2026-12-14', TRAVEL, 5, 'Uncategorised', { payee: 'INTEREST CHARGES' }), ...travel(25)], 1000 - 150 - 20, { ...due, minimum: 25 }],
  ['three periods, the first', [spent, charge, ...onCard(50, '2027-01-08'), ...onCard(370, '2027-01-20')], 1400 - 400 - 20, three],
  ['three periods, the second: the 50 repays', [spent, charge, ...onCard(50, '2027-01-08'), ...onCard(370, '2027-01-20')], [1000, 1400, 1400, 1400], three, january],
  ['three periods, the third: the 370 repays', [spent, charge, ...onCard(50, '2027-01-08'), ...onCard(370, '2027-01-20')], [1000, 1400, 1400, 1400], three, third],
  ['three periods, 500 for 420: 80 beyond', [spent, charge, ...onCard(500, '2027-01-08')], [1000 - 80, 1400 - 80, 1320, 1320], three, january],
  ['three periods, the interest paid at once', [spent, charge, ...onCard(20, '2026-12-31')], 980, three],
  ['three periods, no interest, 50 then 350', [spent, ...onCard(50, '2027-01-08'), ...onCard(350, '2027-01-20')], [1000, 1400, 1400, 1400], three, third],
];

module.exports = { archive, pageOf, pageSurplus };

if (require.main === module) (async () => {
  const differences = [];
  for (const [name, rows, expected, options, period] of worlds) {
    if (process.argv[2] && !new RegExp(process.argv[2]).test(name)) continue;
    const { actual, finishedCanonical, pendingReserve, records } = await figures(rows, options, period);
    console.log(name, JSON.stringify(actual));
    if (name === 'pending') {
      assert.deepEqual([finishedCanonical, pendingReserve], [810, undefined], 'named Weekly pending is not an extra unidentified payment');
      assert.ok(records.every(list => list.every(record => record.content.kind !== 'closing' || record.content.closingState !== 'complete-at-capture')), 'neither saver finalizes while the debit is pending');
    }
    const wanted = Array.isArray(expected) ? expected : Array(4).fill(expected);
    if (JSON.stringify(actual) !== JSON.stringify(wanted)) differences.push(name);
    if (name === 'A' || name === 'board find') {
      for (const saved of records) {
        assert.equal(saved.filter(record => record.content.kind === 'closing').length, 1);
        assert.ok(saved.some(record => record.content.period.start === START));
        const page = await pageOf(observation('2027-01-04', rows, options), saved);
        assert.equal(pageSurplus(page, START), actual[2]);
        assert.equal(pageSurplus(page, NEXT), (options?.income || 1000) - 150);
      }
    }
    if (period === january) {
      for (const saved of records) {
        const page = await pageOf(observation(january.observed, rows, options), saved);
        assert.equal(pageSurplus(page, january.start), actual[2]);
        assert.equal(pageSurplus(page, '2027-01-15'), (options.income || 1000) - (options.budget || 150));
      }
    }
  }
  assert.deepEqual(differences, []);
})().catch(error => { console.error(error); process.exitCode = 1; });
