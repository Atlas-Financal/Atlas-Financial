'use strict';
/* What is dated after a finished pay period does not keep that period from being saved: a Savings item whose day has passed and that
 * nobody has marked as spent (Amendment 3.5: it takes nothing off Surplus), a bill, a loan or a card minimum of the next period that is
 * not paid yet (Operating Manual, month end: it stays in its own due period). What is dated inside the period counts as before, and a
 * payment two rows could claim still refuses.
 * Invented world: pay 1,000 every second Friday, Budget 200 (spent), hydro 120 due and paid Oct 14, a trip of 300.
 * The period Oct 9 to 22 is saved on Nov 2, in the next one. By hand, wherever the trip is dated:
 *   Oct 9 to 22: 1,000 - 120 - 200 = 680. Oct 23 to Nov 5: 1,000 - 200 = 800.
 *   Internet 40, not paid: due Oct 23 or 27, 680 and 800 - 40 = 760. Due Oct 22, 680 - 40 = 640 and 800. A loan of 50 due Oct 28: 680, 750.
 * `node test/test-next-period-rows-close.js` */
const test = require('node:test');
const assert = require('node:assert/strict');
if (!require('node:fs').existsSync(require('node:path').join(__dirname, '..', '.git'))) Object.assign(process.env, { RENDER: 'true', RENDER_GIT_COMMIT: 'a'.repeat(40) });
const H = require('./acceptance/harness');
const Auto = require('../scripts/period-history-auto-capture');
const Capture = require('../scripts/period-history-refresh-capture');
const Forecast = require('../public/forecast');
const History = require('../scripts/private-period-history');
const Live = require('../scripts/live-plan');
const { project } = require('../scripts/private-period-history-postgres');
const { memoryArchive } = require('./ledger-simulator/previous-day-period-close');
const { world } = require('./fixtures/card-coverage-aggregate-world');

const PERIOD = { start: '2026-10-09', end: '2026-10-22' }, NEXT = '2026-10-23', SAVE = '2026-11-02', WAITS = 'history-closing-incomplete';
const DATES = ['2026-10-05', '2026-10-15', '2026-10-22', '2026-10-23', '2026-10-30', SAVE, '2026-11-04', '2026-12-15'];
const trip = (date, extra) => ({ id: 'trip', label: 'Invented trip', date, amount: 300, confidence: 'confirmed', sinkingFund: true, ...extra });
const HYDRO = { account: 'chequing-a', amount: 120, date: '2026-10-14', category: 'Utilities', payee: 'Invented hydro', raw: { recurring_id: 7001 } };
const ticket = (date, amount = 300, extra) => ({ account: 'savings', amount, date, category: 'Trip', payee: 'Invented airline', ...extra });
const LINK = { categoryId: 106, goalRef: { kind: 'commitment', id: 'trip' }, effectiveFrom: '2026-09-01', effectiveThrough: '2026-12-31' };

function input(item, { rows = [HYDRO], day = SAVE, more = [], loans = [], tagged = false } = {}) {
  const w = H.baseWorld(day), at = day + 'T18:00:00Z';
  w.budget = w.budget.slice(0, 1); w.budget[0].plannedPayday = 200; w.income[0].amount = 1000;
  w.bills = [{ id: 'hydro', label: 'Invented hydro', amount: 120, frequency: 'monthly', day: 14, confidence: 'confirmed', payee: 'Invented hydro',
    rule: { lunchMoneyItemNames: ['Invented hydro'], lunchMoneyRecurringIds: ['7001'] } }, ...more];
  w.obligations = loans;
  if (item) w.commitments = [item];
  if (tagged) { w.savingsPool = {}; w.links = [{ ...LINK, occurrenceDate: item.date }]; }
  w.transactions = [...[PERIOD.start, NEXT].flatMap(date => [
    { account: 'chequing-a', amount: -1000, date, category: 'Payroll', payee: 'Invented employer' },
    { account: 'chequing-b', amount: 200, date, category: 'Groceries', payee: 'Invented grocer' }]), ...rows]
    .filter(row => row.date <= day).map((row, i) => H.lm({ id: 600000 + i, ...row }));
  w.amountHistory = { transactions: ['07', '08', '09'].map((month, i) => H.lm({ ...HYDRO, id: 700000 + i, date: `2026-${month}-14` })) };
  H.productionOpening(w);
  const payload = H.rawPayload(w);
  payload.fetchedAt = at;
  for (const account of payload.plaid_accounts) Object.assign(account, { status: 'active', balance_last_update: at, last_fetch: at, plaid_last_successful_update: at });
  return { payload, data: H.canonicalOf(w, H.planOf(w)), accountMap: H.accountMapOf(w), identity: H.identityOf(w), periods: [] };
}
// Both ways of saving, each into its own archive (or the one given): what they answer, and the closes they wrote.
async function save(x, stores = [memoryArchive(), memoryArchive()]) {
  const now = () => new Date(Date.parse(x.payload.fetchedAt) + 60000);
  const timed = await Auto.runOnce({ canonical: x.data, period: PERIOD, windowStart: x.payload.fetchedAt, now, openStore: async () => stores[0],
    buildInput: (data, payload) => ({ ...x, data, payload }), observe: async () => ({ qualified: true, evidence: { payload: x.payload } }) });
  const refresh = await Capture.captureOnce({ input: x, store: stores[1], now });
  return { stores, answers: [timed.closing, refresh.closing], closes: stores.map(store => store.rows.find(row => row.content.kind === 'closing')) };
}
// Surplus of the two periods on the page, with the saved closes it is given, and how the item is shown there.
function page(x, saved = []) {
  const { data, report } = Live.fromObservation(x);
  const advice = Forecast.recommend(data.plan, x.payload.fetchedAt.slice(0, 10), { debts: data.debts, currentPeriodActuals: data.liveOverlay.currentPeriodActuals,
    periods: [], periodHistory: saved.map(project) });
  const surplus = view => view.stackSummary.surplus.amount ?? view.balanceAfterDeductions;
  return { surplus: [PERIOD.start, NEXT].map(start => surplus(advice.payPeriodViews.find(row => row.start === start))),
    item: (report || data.liveOverlay).obligationReconciliationReceipt?.occurrences.find(row => row.id === 'trip')?.settlement };
}
const reasons = x => History.captureClosing(x, { now: () => new Date(Date.parse(x.payload.fetchedAt) + 60000) }).content.sourceCompleteness.reasons;

const MARKS = { 'not marked': {}, 'paid from Bills': { sinkingFund: undefined }, 'marked spent': { settledOn: '2026-10-31' },
  'spent in part': { ownerPaid: { amount: 100, confirmedOn: '2026-10-31' } } };
for (const [name, mark] of Object.entries(MARKS)) test('the period is saved whole, wherever the trip is dated: ' + name, async () => {
  const plain = (await save(input(null))).closes[0].content.publication;
  for (const date of DATES) {
    const x = input(trip(date, mark)), { answers, closes } = await save(x);
    assert.deepEqual(answers, ['appended', 'appended'], date);
    for (const { content } of closes) {
      assert.deepEqual([content.sourceCompleteness.status, content.closeStackSurplus ?? content.publication.closeStackSurplus.amount], ['complete', 680], date);
      assert.deepEqual([content.publication.bills, content.publication.householdBudget], [plain.bills, plain.householdBudget], date);
    }
    assert.deepEqual(page(x).surplus, [680, 800], date);
    assert.deepEqual(page(x, [closes[0]]).surplus, [680, 800], date + ', from the saved close');
  }
});
test('the item stays unmarked where it is shown', () => {
  assert.equal(page(input(trip('2026-10-30'))).item, 'unverified');
  assert.equal(page(input(trip('2026-11-04'))).item, 'upcoming');
});
test('a trip paid after the save changes nothing in the saved record', async () => {
  const { stores, closes } = await save(input(trip('2026-10-30'))), kept = JSON.stringify(stores.map(store => store.rows));
  for (const x of [input(trip('2026-10-30', { settledOn: '2026-11-03' }), { day: '2026-11-04' }),
    input(trip('2026-10-30'), { day: '2026-11-04', rows: [HYDRO, ticket('2026-11-03')], tagged: true })]) {
    assert.deepEqual((await save(x, stores)).answers, ['already-captured', 'already-captured']);
    assert.equal(JSON.stringify(stores.map(store => store.rows)), kept);
    assert.deepEqual(page(x, [closes[0]]).surplus, [680, 800]);
  }
});
test('a goal purchase on a card is judged as before, with or without a passed item', () => {
  const payroll = date => ['bills', -1000, date, 'cash', { payee: 'Invented employer', original_name: 'Invented employer', category_name: 'Payroll', is_income: true }];
  const close = (item, extra) => {
    const w = world([payroll('2026-09-18'), payroll('2026-10-02'), ['card', 60, '2026-09-25', 'purchase', { payee: 'Invented airline', category_name: 'Trip', ...extra }]],
      { asOf: '2026-10-06', identity: { rules: [{ eventId: 'payroll', payeePattern: 'Invented employer', atlasAccountId: 'chequing-a', direction: 'credit' }], billPaymentPayees: [] } });
    Object.assign(w.data.plan.income[0], { anchor: '2026-09-18', amount: 1000, payeePattern: 'Invented employer' });
    w.data.plan.obligations = [];
    w.data.plan.commitments = item ? [item] : [];
    w.accountMap.scope = 'acceptance';
    w.payload.categories = [{ id: 108, name: 'Payroll', is_income: true }];
    for (const account of w.payload.accounts) account.last_fetch = account.plaid_last_successful_update = account.updated_at;
    const { sourceCompleteness, publication } = History.captureClosing({ data: w.data, payload: w.payload, accountMap: w.accountMap, identity: w.identity, periods: [] },
      { now: () => new Date('2026-10-06T18:01:00Z') }).content;
    return { reasons: sourceCompleteness.reasons, surplus: publication.closeStackSurplus?.amount, budget: publication.householdBudget };
  };
  const passed = trip('2026-10-03');
  assert.deepEqual(close(passed), close(null));
  const foreign = close(passed, { currency: 'usd' });
  assert.deepEqual(foreign, close(null, { currency: 'usd' }));
  assert.ok(foreign.reasons.length, 'a purchase nobody can value still refuses');
});
const NET = { id: 'net', label: 'Invented internet', amount: 40, frequency: 'monthly', day: 27, confidence: 'confirmed', payee: 'Invented internet',
  rule: { lunchMoneyItemNames: ['Invented internet'], lunchMoneyRecurringIds: ['7002'] } };
const LOAN = { id: 'loan', label: 'Invented loan', amount: 50, frequency: 'monthly', day: 28, confidence: 'confirmed', effect: 'payment', payee: 'Invented lender' };
const net = (date, extra) => ({ account: 'chequing-a', amount: 40, date, category: 'Internet', payee: 'Invented internet', raw: { recurring_id: 7002 }, ...extra });
for (const [name, world, surplus, bills] of [
  ['due on its first day', { more: [{ ...NET, day: 23 }] }, [680, 760], [[120, 0]]],
  ['due later in it', { more: [NET] }, [680, 760], [[120, 0]]],
  ['a loan', { loans: [LOAN] }, [680, 750], [[120, 0]]],
  ['beside a passed Savings item', { more: [NET], item: trip('2026-10-30') }, [680, 760], [[120, 0]]],
  ['due on the last day of the finished one: it stays there, still due', { more: [{ ...NET, day: 22 }] }, [640, 800], [[120, 0], [null, 40]]],
  ['paid a week early, not known as its payment: spent where the money left',
    { more: [NET], rows: [HYDRO, net('2026-10-20', { payee: 'Invented telecom', raw: {} })] }, [640, 760], [[120, 0]]],
]) test('a bill of the next period that is not paid does not stop the save: ' + name, async () => {
  const { stores, answers, closes } = await save(input(world.item, world));
  assert.deepEqual(answers, ['appended', 'appended']);
  for (const { content: { publication: pub } } of closes) {
    assert.deepEqual([pub.closeStackSurplus.amount, pub.bills.map(bill => [bill.actual, bill.remaining])], [surplus[0], bills]);
  }
  for (const saved of [[], [closes[0]]]) assert.deepEqual(page(input(world.item, world), saved).surplus, surplus);
  assert.deepEqual((await save(input(world.item, world), stores)).answers, ['already-captured', 'already-captured'], 'once');
});
test('what is not known refuses as before', async () => {
  const REFUSED = 'evidence:reconciliation-unresolved';
  const twice = input(null, { more: [NET], rows: [HYDRO, net('2026-10-27'), net('2026-10-27')] });
  assert.deepEqual(reasons(twice), [REFUSED]);
  assert.deepEqual((await save(twice)).answers, [WAITS, WAITS]);
  // The receipt itself: dated inside the period, two possible payments, and a count its rows do not explain.
  const { data, report } = Live.fromObservation(input(trip('2026-10-30'))), receipt = (report || data.liveOverlay).obligationReconciliationReceipt;
  const judge = edit => { const recon = structuredClone(receipt); edit?.(recon, recon.occurrences.find(row => row.id === 'trip'));
    return History.sourceCompletenessFor({ period: PERIOD, fetchedAt: SAVE + 'T18:00:00Z', report: { obligationReconciliationReceipt: recon } }).reasons.includes(REFUSED); };
  assert.equal(judge(), false);
  assert.equal(judge((recon, row) => { row.date = PERIOD.end; }), true, 'dated on the last day');
  assert.equal(judge((recon, row) => { row.date = NEXT; }), false, 'dated the day after');
  assert.equal(judge((recon, row) => { row.settlement = 'ambiguous'; recon.counts.unverified = 0; recon.counts.ambiguous = 1; }), true, 'two possible payments');
  assert.equal(judge(recon => { recon.counts.unverified = 2; }), true, 'one more than its rows');
  assert.equal(judge(recon => { delete recon.occurrences; }), true, 'no rows');
  assert.equal(judge(recon => { delete recon.counts.unverified; }), true, 'no count');
});
