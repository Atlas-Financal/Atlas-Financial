'use strict';
/* A finished pay period with a bill nobody has paid saves its close whole. The bill stays in its own due period (Operating Manual,
 * month end): the close keeps it as still due, 0 paid, and takes its plan off Surplus once. The next period never takes it off.
 * Invented world: pay 800 every second Friday, Budget 160. Lake 70 is due Dec 10, Pine 30 on Dec 14. The period Dec 4 to 17 ends
 * on a Thursday; payday is Dec 18. By hand:
 *   800 - 70 - 30 = 700, whether none, one or both are paid. With 160 spent: 540. The next period: 800 - 160 = 640.
 *   Jan 1 to 14 holds the next Lake and Pine, once each: 800 - 160 - 100 = 540.
 * A payment that is linked to the bill, marked verified or still pending, and does not settle it, keeps the close from being saved. The
 * bill's name alone or a similar amount does not (Amendment 3.1): the debit is spending, the bill is unpaid: 700 - 70 = 630.
 * A second invented world for a bill that is usually paid in two pieces, 40 and 50: pay 1,400, groceries 100, Internet 30 unpaid.
 *   1,400 - 90 - 100 = 1,210; with Internet 1,180, whether none, one or both pieces have posted. Spent stays 100: no piece counts there.
 *   With a card minimum of 60 due Nov 4, 40 of it sent before the payday of Oct 23 and 20 after: 1,400 - 100 - 40 = 1,260, then, with a
 *   phone bill of 90 due Oct 28 and not paid, 1,400 - 20 - 90 = 1,290. All 60 after it: 1,300, then 1,400 - 60 - 90 = 1,250.
 * `node test/test-unpaid-bill-close.js` */
const test = require('node:test');
const assert = require('node:assert/strict');
if (!require('node:fs').existsSync(require('node:path').join(__dirname, '..', '.git'))) Object.assign(process.env, { RENDER: 'true', RENDER_GIT_COMMIT: 'a'.repeat(40) });
const Auto = require('../scripts/period-history-auto-capture');
const Capture = require('../scripts/period-history-refresh-capture');
const Live = require('../scripts/live-plan');
const Forecast = require('../public/forecast');
const History = require('../scripts/private-period-history');
const H = require('./acceptance/harness');
const { memoryArchive, projected } = require('./ledger-simulator/previous-day-period-close');
const { world } = require('./fixtures/card-coverage-aggregate-world');

const EMPLOYER = 'Invented employer', PERIOD = { start: '2026-12-04', end: '2026-12-17' }, PAYDAY = '2026-12-18', WAITS = 'history-closing-incomplete';
const DEC = day => '2026-12-' + String(day).padStart(2, '0');
const LAKE = { id: 'lake', label: 'Lake hydro', frequency: 'monthly', day: 10, amount: 70, confidence: 'confirmed', payingAccount: 'chequing-a' };
const PINE = { id: 'pine', label: 'Pine internet', frequency: 'monthly', day: 14, amount: 30, confidence: 'confirmed', payingAccount: 'chequing-a' };
const row = (account, amount, date, payee, category, extra) => [account, amount, date, 'cash', { payee, original_name: payee, category_name: category, ...extra }];
const lake = (date, amount = 70, extra = {}, account = 'bills') => row(account, amount, date, 'LAKE HYDRO', 'Bills', extra);
const pine = (date, extra) => row('bills', 30, date, 'PINE INTERNET', 'Bills', extra);
const EARLIER = [lake('2026-11-10'), pine('2026-11-14')];

function household(rows = [], { asOf = PAYDAY, bills = [LAKE, PINE], earlier = EARLIER, spent = 0, pays = [PERIOD.start, PAYDAY], edit } = {}) {
  const paydays = ['2026-11-06', '2026-11-20', ...pays].map(date => row('bills', -800, date, EMPLOYER, 'Payroll', { is_income: true }));
  const all = [...paydays, ...earlier, ...(spent ? [['bills', spent, DEC(8), 'purchase']] : []), ...rows].filter(tx => tx[2] <= asOf)
    .map(([account, amount, date, kind, extra], i) => [account, amount, date, kind, { id: 70000 + i, ...extra }]);
  const debit = (eventId, payeePattern) => ({ eventId, payeePattern, atlasAccountId: 'chequing-a', direction: 'debit' });
  const x = world(all, { asOf, card: 'mbna', savingsOpening: 1000, windowStart: '2026-11-06',
    identity: { rules: [{ eventId: 'payroll', payeePattern: EMPLOYER, atlasAccountId: 'chequing-a', direction: 'credit' },
      debit('lake', 'LAKE HYDRO'), debit('pine', 'PINE INTERNET')], billPaymentPayees: [] },
    policy: { rule: 'aggregate-per-card-per-pay-period', payDownOnly: ['mbna'],
      opening: { asOf: '2026-11-06', confirmed: true, currency: 'cad', fundingAccountId: 'chequing-a', purchases: [] } } });
  const { plan, debts, meta } = x.data;
  meta.asOf = plan.opening.asOf = '2026-11-06';
  Object.assign(plan.income[0], { anchor: '2026-11-06', amount: 800, payeePattern: EMPLOYER });
  Object.assign(plan.budget.categories[0], { plannedPayday: 160, plannedWeekly: 80 });
  plan.bills = structuredClone(bills);
  plan.obligations = [];
  plan.startingCash.breakdown[0].value = 2000;
  x.payload.accounts[0].balance += 1500;
  for (const account of x.payload.accounts) account.last_fetch = account.plaid_last_successful_update = account.updated_at;
  x.payload.accounts[3].balance = debts[0].balance = 0;
  x.payload.categories = [{ id: 108, name: 'Payroll', is_income: true }];
  x.accountMap.scope = 'acceptance';
  if (edit) edit(x);
  return x;
}

// Both ways of saving, each into its own archive (or the one given): what they answer, and the close each one wrote.
async function save(x, stores = [memoryArchive(), memoryArchive()]) {
  const input = { data: x.data, payload: x.payload, accountMap: x.accountMap, identity: x.identity, periods: [] };
  const now = () => new Date(Date.parse(x.payload.fetchedAt) + 60000);
  const timed = await Auto.runOnce({ canonical: input.data, period: PERIOD, windowStart: input.payload.fetchedAt, now, openStore: async () => stores[0],
    buildInput: (data, payload) => ({ ...input, data, payload }), observe: async () => ({ qualified: true, evidence: { payload: input.payload } }) });
  const refresh = await Capture.captureOnce({ input, store: stores[1], now });
  return { stores, answers: [timed.closing, refresh.closing], closes: stores.map(store => store.rows.find(saved => saved.content.kind === 'closing')) };
}
// What the page shows for a period on that day, with the saved closes it is given.
function page(x, start, saved = [], coverage = {}) {
  const { data } = Live.fromObservation(x), packet = { ...data.liveOverlay.currentPeriodActuals, ...coverage };
  return Forecast.recommend(data.plan, x.asOf, { debts: data.debts, currentPeriodActuals: packet, periods: [], periodHistory: saved.map(projected) })
    .payPeriodViews.find(view => view.start === start);
}
const surplus = view => view.stackSummary.surplus.amount;
const held = ({ bills }) => bills.map(({ id, date, planned, actual, remaining, status }) => [id, date.slice(8), planned, actual, remaining, status === 'PAID']);
const DUE = [['lake', '10', 70, null, 70, false], ['pine', '14', 30, null, 30, false]];

// Saved whole by both: Surplus, Bills paid of Bills planned, what each bill's row says; and the page prints the same before and after.
async function whole(x, amount, paid, planned, rows) {
  const { answers, closes, stores } = await save(x);
  assert.deepEqual(answers, ['appended', 'appended']);
  for (const { content: { sourceCompleteness, publication } } of closes) {
    const { bills } = publication.budgetProgress;
    assert.deepEqual([sourceCompleteness, publication.closeStackSurplus.amount, bills.actual.amount, bills.actual.completeness, bills.planned.amount],
      [{ status: 'complete', reasons: [] }, amount, paid, 'complete', planned]);
    if (rows) assert.deepEqual(held(publication), rows);
    const shown = page(x, PERIOD.start, [closes[0]]);
    assert.deepEqual([shown.capturedClose.kind, surplus(shown), surplus(page(x, PERIOD.start))], ['closing', amount, amount], 'the page, with the close and without');
  }
  return { closes, stores };
}

for (const [day, asOf] of [['on payday', PAYDAY], ['a day later', DEC(19)], ['three days later', DEC(21)]]) {
  test('two unpaid bills, read ' + day, () => whole(household([], { asOf }), 700, 0, 100, DUE));
}
test('one bill paid, one not', () => whole(household([lake(DEC(10))]), 700, 70, 100, [['lake', '10', 70, 70, 0, true], DUE[1]]));
test('both paid: as before', () => whole(household([lake(DEC(10)), pine(DEC(14))]), 700, 100, 100));
test('due on the last day', () => whole(household([], { bills: [LAKE, PINE].map(bill => ({ ...bill, day: 17 })), earlier: [] }), 700, 0, 100,
  [['lake', '17', 70, null, 70, false], ['pine', '17', 30, null, 30, false]]));
test('with the Budget spent, groceries of the same amount are no payment', () => whole(household([['bills', 70, DEC(10), 'purchase']], { spent: 90 }), 540, 0, 100, DUE));
test('a bill paid by card, not charged yet', () => whole(household([], { bills: [{ ...LAKE, cardPaid: true, payingAccount: 'mbna' }, PINE] }), 700, 0, 100, DUE));
test('due Dec 5: last month\'s payment ten days late is not this month\'s', () => whole(household([], { bills: [{ ...LAKE, day: 5 }, PINE], earlier: [lake('2026-11-15'), pine('2026-11-14')] }),
  700, 0, 100, [['lake', '05', 70, null, 70, false], DUE[1]]));
// A debit that only has a similar amount or the bill's name: the bill stays unpaid with its whole plan, the debit is spending where the ledger
// sorted it. Surplus can be too low that way until the debit is linked, never too high.
const other = (amount, { account = 'bills', category = null, date = DEC(10), ...extra } = {}) => row(account, amount, date, 'LKE 0012', category, extra);
const DUE5 = { bills: [{ ...LAKE, day: 5 }, PINE], earlier: [lake('2026-11-05'), pine('2026-11-14')] };
const LINK = { recurring_id: 901 }, linked = x => { x.identity.rules.find(rule => rule.eventId === 'lake').lunchMoneyRecurringIds = ['901']; };
const PENDING = { date: DEC(17), is_pending: true, status: 'pending' };
for (const [what, rows, amount, options, due = DUE] of [
  ['12, far below', [other(12, { category: 'Bills' })], 688],
  ['60, a little below, unsorted', [other(60)], 640],
  ['70, equal, sorted as a bill', [other(70, { category: 'Bills' })], 630],
  ['70, equal, unsorted', [other(70)], 630],
  ['70, equal, unsorted, from another account', [other(70, { account: 'weekly' })], 630],
  ['140, twice the bill', [other(140)], 560],
  ['70, a debit in an income category', [other(70, { category: 'Payroll' })], 630],
  ['70, sorted as Mortgage with no mortgage in the plan', [other(70, { category: 'Mortgage' })], 630],
  ['70, two days before a bill due Dec 5, in the period before', [other(70, { date: DEC(3), category: 'Bills' })], 700, DUE5, [['lake', '05', 70, null, 70, false], DUE[1]]],
  ['one of 50 beside two bills, 70 and 30', [other(50)], 650],
  ['its name, three days late', [lake(DEC(13))], 630],
  ['its name, three days early', [lake(DEC(7))], 630],
  ['its name, three days late, 75', [lake(DEC(13), 75)], 625],
  ['its name, six days late', [lake(DEC(16))], 630],
  ['its name, which nothing has proved before', [lake(DEC(10))], 630, { earlier: [] }],
  ['its name, from another account', [lake(DEC(10), 70, {}, 'weekly')], 630],
  ['its name, 12 of the 70', [lake(DEC(10), 12)], 688],
  ['its name, 12 from another account', [lake(DEC(10), 12, {}, 'weekly')], 688],
  ['its name, 12 sorted as groceries', [row('bills', 12, DEC(10), 'LAKE HYDRO', 'Groceries')], 688],
  ['its name, 40 of the 70', [lake(DEC(10), 40)], 660],
  ['its name, twice the bill', [lake(DEC(10), 140)], 560],
  ['its name, far more than the bill', [lake(DEC(10), 200)], 500],
  ['its name, two debits that could both be it', [lake(DEC(10)), lake(DEC(10))], 560],
  ['its name, five days before a bill due Dec 5, in the period before', [lake('2026-11-30')], 700, DUE5, [['lake', '05', 70, null, 70, false], DUE[1]]],
  // Held on the bill, so the period before does not count it: the bill alone does.
  ['its name, three days before a bill due Dec 5, in the period before', [lake('2026-12-02')], 700, DUE5, [['lake', '05', 70, null, 70, false], DUE[1]]],
]) test('no payment of a bill: ' + what, () => whole(household(rows, options), amount, 0, 100, due));
test('no payment of the rest of a bill paid in part: 50 under another name', () => {
  const rest = { account: 'chequing-a', amount: 50, date: '2026-10-14', payee: 'LKE 0012' };
  assert.deepEqual(second([FIRST], { bills: ['hydro'], more: [rest] }), ['complete', 1160, 150, [40, 50]]);
});
for (const [what, early, rows] of [['another name', [other(70)], [lake(DEC(10))]], ['its name, three days late', [lake(DEC(13))], [lake(DEC(13), 70, LINK)]]]) {
  test('linked to the bill after the save: the saved close stays as it is: ' + what, async () => {
    const { stores, closes } = await whole(household(early), 630, 0, 100, DUE), before = structuredClone(closes);
    const x = household(rows, { asOf: DEC(19), edit: linked }), { answers } = await save(x, stores);
    assert.deepEqual([answers.includes('appended'), stores.map(store => store.rows.filter(saved => saved.content.kind === 'closing'))], [false, before.map(close => [close])]);
    // The page keeps the saved figure; without the save it would be 700. The next period is the same either way.
    assert.deepEqual([[closes[0]], []].map(saved => [surplus(page(x, PERIOD.start, saved)), surplus(page(x, PAYDAY, saved))]), [[630, 640], [700, 640]]);
  });
}
test('while the period runs, a payment under the name three days early is held on the bill, not spent', () => {
  const x = household([lake(DEC(7))], { asOf: DEC(12), pays: [PERIOD.start] }), view = page(x, PERIOD.start);
  assert.deepEqual([view.budgetProgress.household.actual.amount, held(view)[0]], [0, DUE[0]]);
});
test('40 under the bill\'s own name counts once, as spending, in the open and in the finished period', () => {
  for (const options of [{ asOf: DEC(12), pays: [PERIOD.start] }, {}]) {
    const view = page(household([lake(DEC(10), 40)], options), PERIOD.start);
    assert.deepEqual([view.budgetProgress.household.actual.amount, view.budgetProgress.bills.actual.amount || 0, held(view)[0]], [40, 0, DUE[0]]);
  }
});

test('the next period takes nothing off for them, and holds their next dates once each', async () => {
  const x = household(), { closes } = await save(x);
  for (const saved of [[], [closes[0]]]) {
    const next = page(x, PAYDAY, saved), january = page(x, '2027-01-01', saved);
    assert.deepEqual([surplus(next), next.bills.length], [640, 0]);
    assert.deepEqual([surplus(january), january.bills.map(bill => [bill.id, bill.date])], [540, [['lake', '2027-01-10'], ['pine', '2027-01-14']]]);
  }
});

test('a payment one or two days after the payday stays with the bill: the next period is the same with its Budget spent', async () => {
  const bills = [LAKE, { ...PINE, day: 17 }], shop = ['bills', 160, DEC(19), 'purchase'];
  for (const day of [18, 19]) {
    const x = household([pine(DEC(day)), shop], { asOf: DEC(19), bills }), { closes } = await whole(x, 700, 30, 100);
    for (const saved of [[], [closes[0]]]) assert.equal(surplus(page(x, PAYDAY, saved)), 640);
  }
});
test('a saved close is never written again when a payment comes later', async () => {
  const { stores } = await save(household()), before = structuredClone(stores.map(store => store.rows));
  await save(household([lake(DEC(19))], { asOf: DEC(19) }), stores);
  assert.deepEqual(stores.map((store, i) => store.rows.slice(0, before[i].length)), before);
  assert.deepEqual(stores.map(store => store.rows.filter(saved => saved.content.kind === 'closing').length), [1, 1]);
});
test('a Surplus moved to Savings on the payday morning stays that move', async () => {
  const transfer = (account, amount, payee) => row(account, amount, PAYDAY, payee, 'Transfer');
  const { closes } = await whole(household([transfer('bills', 640, 'AB123 TFR-TO SAVINGS'), transfer('savings', -640, 'AB123 TFR-FR CHEQUING')]), 640, 0, 100, DUE);
  assert.deepEqual(closes.map(saved => saved.content.publication.closeStackSurplus.basis), ['posted-payday-transfer', 'posted-payday-transfer']);
});

// A second debit sorted as Mortgage beside the planned mortgage payment is counted in no period: 800 - 100 - 300 = 400 whatever its amount.
// The bill stands for it only when it bears the bill's name and is not more than the bill.
const lender = row('bills', 300, DEC(9), 'INVENTED LENDER', 'Mortgage'), mortgage = { edit: x => {
  x.data.plan.obligations = [{ id: 'mortgage', label: 'Invented mortgage', debtId: 'mortgage', effect: 'payment', frequency: 'monthly', day: 9, amount: 300, payingAccount: 'chequing-a', confidence: 'confirmed' }];
  x.data.debts.push({ id: 'mortgage', label: 'Invented mortgage', structure: 'Mortgage', secured: true, balance: 50000, rate: 5, evidenceDate: '2026-11-06' });
  x.identity.rules.push({ eventId: 'mortgage', payeePattern: 'INVENTED LENDER', atlasAccountId: 'chequing-a', direction: 'debit' });
} };
for (const [what, rows] of [['no other debit', []], ['12 of the 70 under its name', [row('bills', 12, DEC(10), 'LAKE HYDRO', 'Mortgage')]]]) {
  test('beside a paid mortgage: ' + what, () => whole(household([lender, ...rows], mortgage), 400, 300, 400));
}

// What could be a bill's payment and is not proven.
for (const [what, rows, options] of [
  ['a payment still pending under the bill\'s name', [lake(DEC(17), 70, PENDING)]],
  ['a payment linked to the bill, six days late', [lake(DEC(16), 70, LINK)], { edit: linked }],
  ['two payments linked to the bill, on its due day', [lake(DEC(10), 70, LINK), lake(DEC(10), 70, LINK)], { edit: linked }],
  ['a payment linked to the bill, three times its amount', [lake(DEC(10), 210, LINK)], { edit: linked }],
  ['a payment under its name marked verified, six days late', [lake(DEC(16), 70, { notes: 'bill verified' })]],
  ['the bill\'s amount sorted as Mortgage, which no period counts', [lender, other(70, { category: 'Mortgage' })], mortgage],
  ['three times the bill under its name, sorted as Mortgage', [lender, row('bills', 210, DEC(10), 'LAKE HYDRO', 'Mortgage')], mortgage],
  ['more than the bill due Dec 5, held on it since three days before, in the period before', [lake('2026-12-02', 75)], DUE5],
]) test('not saved: ' + what, async () => {
  const x = household(rows, options), { answers, stores } = await save(x);
  assert.deepEqual(answers, [WAITS, WAITS]);
  assert.deepEqual(stores.flatMap(store => store.rows.filter(saved => saved.content.kind === 'closing')), []);
  assert.equal(surplus(page(x, PERIOD.start)), null, 'nor does the page name a Surplus');
});

// Any pending row of the period waits for the bank (#2781): the page has the figure, the debit off once, 700 - 70. Posted, both save it (above).
test('not saved: a debit of the same amount, still pending', async () => {
  const x = household([other(70, PENDING)]), { answers } = await save(x);
  assert.deepEqual([answers, surplus(page(x, PERIOD.start))], [[WAITS, WAITS], 630]);
});

// An incomplete reading never says a bill is unpaid.
for (const [what, options] of [
  ['a reading cut short', { edit: x => { x.payload.transactionWindow = { ...x.payload.transactionWindow, complete: false }; } }],
  ['a reading that begins too late', { edit: x => { x.payload.transactionWindow = { ...x.payload.transactionWindow, startDate: DEC(8) }; } }],
  ['an account that is missing', { edit: x => { x.payload.accounts.splice(2, 1); } }],
  ['balances from before the last day', { edit: x => { for (const account of x.payload.accounts) for (const key of ['updated_at', 'balance_last_update', 'last_fetch', 'plaid_last_successful_update']) account[key] = '2026-12-15T12:00:00Z'; } }],
  ['a payday without its deposit', { pays: [PAYDAY] }],
]) test('not saved: ' + what, async () => {
  const { answers, closes } = await save(household([], options));
  assert.deepEqual([answers.includes('appended'), closes], [false, [undefined, undefined]], String(answers));
});

test('without the pending payments nothing says a bill is unpaid', () => {
  const shown = page(household(), PERIOD.start, [], { pendingCoverage: 'unknown' });
  const read = shown.budgetProgress.bills.actual;
  assert.deepEqual([read.completeness, read.amount, read.evidence.filter(row => row.unpaid).length, surplus(shown)], ['partial', null, 0, null]);
});

// The second world.
function second(rows, { bills, day = '2026-10-23', card = [], more = [] } = {}) {
  const w = H.baseWorld(day), at = day + 'T18:00:00Z', payee = 'Invented hydro';
  const hydro = (amount, date) => ({ account: 'chequing-a', amount, date, category: 'Utilities', payee });
  w.bills = [{ id: 'hydro', label: payee, payee, amount: 90, frequency: 'monthly', day: 12, confidence: 'confirmed', payingAccount: 'chequing-a' },
    { id: 'internet', label: 'Invented internet', payee: 'Invented internet', amount: 30, frequency: 'monthly', day: 14, confidence: 'confirmed', payingAccount: 'chequing-a' },
    { id: 'phone', label: 'Invented phone', payee: 'Invented phone', amount: 90, frequency: 'monthly', day: 28, confidence: 'confirmed', payingAccount: 'chequing-a' }]
    .filter(bill => bills.includes(bill.id));
  w.transactions = [...['2026-10-09', '2026-10-23', '2026-11-06'].filter(date => date <= day).map(date => ({ account: 'chequing-a', amount: -1400, date, category: 'Payroll', payee: 'Invented employer' })),
    { account: 'chequing-b', amount: 100, date: '2026-10-10', category: 'Groceries', payee: 'Invented grocer' }, ...rows.map(([amount, date]) => hydro(amount, date)), ...more,
    ...card.filter(([, date]) => date <= day).flatMap(([amount, date]) => [{ account: 'chequing-a', amount, date, category: 'Transfer', payee: 'AB123 TFR-TO C/C', notes: 'card payment: Travel Visa' },
      { account: 'none', providerAccountId: 9101, amount: -amount, date, category: 'Transfer', payee: 'PAYMENT - THANK YOU' }])]
    .map((one, i) => H.lm({ id: 600000 + i, ...one }));
  w.amountHistory = { transactions: ['07', '08', '09'].flatMap(month => [hydro(40, '2026-' + month + '-12'), hydro(50, '2026-' + month + '-14')])
    .map((one, i) => H.lm({ id: 700000 + i, ...one })) };
  w.debts = ['travelvisa', 'cashback', 'tdcc', 'triangle', 'mbna'].map(id => ({ id, label: 'Invented card ' + id, structure: 'Revolving',
    secured: false, balance: 0, pending: 0, rate: 0.2, limit: 1000, evidenceDate: day }));
  w.accounts.push(...w.debts.map((card, i) => ({ id: card.id, providerId: 9101 + i, role: 'revolving-credit', collection: 'debts', label: card.label,
    value: 0, held: true, raw: { credit_limit: 1000 } })));
  if (card.length) {
    Object.assign(w.debts[0], { statementCloseDay: 14, balance: 500, limit: 5000 });
    w.accounts.find(account => account.providerId === 9101).value = 500;
    w.obligations = [{ id: 'minimum', label: 'Invented minimum', debtId: 'travelvisa', effect: 'payment', frequency: 'once', date: '2026-11-04', amount: 60, payingAccount: 'chequing-a', confidence: 'confirmed',
      statementOccurrences: [{ scheduledDate: '2026-11-04', dueDate: '2026-11-04', minimum: 60, currency: 'cad', confidence: 'confirmed' }] }];
  }
  w.planPatch = plan => {
    plan.opening.priorAsOf = day;
    plan.cardPurchaseCoverage = { rule: 'aggregate-per-card-per-pay-period', ...require('./fixtures/card-coverage-opening')('2026-10-09') };
  };
  H.productionOpening(w);
  const payload = H.rawPayload(w);
  payload.fetchedAt = at;
  for (const account of payload.plaid_accounts) Object.assign(account, { status: 'active', balance_last_update: at, last_fetch: at, plaid_last_successful_update: at });
  const { sourceCompleteness, publication } = History.captureClosing({ payload, data: H.canonicalOf(w, H.planOf(w)), accountMap: H.accountMapOf(w),
    identity: H.identityOf(w), periods: [] }, { now: () => new Date(at) }).content;
  return [sourceCompleteness.status, publication.closeStackSurplus?.amount ?? null, publication.budgetProgress.household.actual.amount, ...publication.bills.map(bill => [bill.actual, bill.remaining])];
}
const BOTH = ['hydro', 'internet'], FIRST = [40, '2026-10-12'], REST = [50, '2026-10-14'];
for (const [what, rows, bills, expected] of [
  ['one of two pieces paid', [FIRST], ['hydro'], ['complete', 1210, 100, [40, 50]]],
  ['one of two pieces paid, and a bill not paid at all', [FIRST], BOTH, ['complete', 1180, 100, [40, 50], [null, 30]]],
  ['no piece paid', [], BOTH, ['complete', 1180, 100, [null, 90], [null, 30]]],
  ['both pieces paid', [FIRST, REST], BOTH, ['complete', 1180, 100, [90, 0], [null, 30]]],
]) test('a bill in two pieces: ' + what, () => assert.deepEqual(second(rows, { bills }), expected));
// A card minimum of 60 on the statement of Oct 14, due Nov 4, beside the phone bill of 90 due Oct 28 that nobody paid.
for (const [what, card, first, then] of [
  ['40 before the payday, 20 after it', [[40, '2026-10-18'], [20, '2026-10-26']], 1260, 1290],
  ['all 60 after it', [[60, '2026-10-26']], 1300, 1250],
]) test('a minimum sent in the period it is due or before, and a bill not paid at all: ' + what, () => {
  const [older, newer] = ['2026-10-23', '2026-11-06'].map(day => second([], { bills: ['phone'], day, card }));
  assert.deepEqual([older, newer.slice(0, 4)], [['complete', first, 100], ['complete', then, 0, [null, 90]]]);
});
