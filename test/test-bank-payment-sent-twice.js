'use strict';
/* One bank payment that arrives twice comes off once (#2627, #2640; the cases of #2634).
 * What proves it: the bank's own transaction number, which a second ledger row cannot share with another payment. Equal
 * amount, day, shop and category prove nothing, so two rows without that number both stay (rule 17: no guessing).
 *
 * The rows go through the server's own read of the ledger, page by page, over loopback. Every case is read on the running
 * page, on the finished page, from the copy a restart reads, by both savers and on the next period.
 * By hand, invented: pay 1,400 every second Friday from Dec 18, Groceries planned 400. January: 1,400 - 400 = 1,000.
 *   one 500 of groceries, however often it is sent: 1,400 - 500 = 900
 *   two real payments of 450:                       1,400 - 900 = 500
 *   a payment of 500 beside 400 of groceries:       1,400 - 400 - 500 = 500
 *   500 of groceries and 100 back:                  1,400 - 400 = 1,000
 *   a guessed card payment of 40, pay 2,045:        2,045 - 400 - 40 = 1,605; two real ones 1,565
 *   the same toward a minimum of 40, pay 1,730:     1,730 - 400 - 40 = 1,290
 * `node test/test-bank-payment-sent-twice.js`; PLAY=1 prints every figure (ATLAS_TEST_APP_ROOT: of another checkout). */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs'), http = require('node:http'), path = require('node:path');
if (!fs.existsSync(path.join(__dirname, '..', '.git'))) Object.assign(process.env, { RENDER: 'true', RENDER_GIT_COMMIT: 'a'.repeat(40) });
const H = require('./acceptance/harness');
const ROOT = process.env.ATLAS_TEST_APP_ROOT || path.join(__dirname, '..');
const app = name => require(path.join(ROOT, name));
const Auto = app('scripts/period-history-auto-capture'), Capture = app('scripts/period-history-refresh-capture');
const Forecast = app('public/forecast'), Live = app('scripts/live-plan');
const { memoryArchive, projected } = require('./ledger-simulator/previous-day-period-close');

const START = '2026-12-18', END = '2026-12-31', NEXT = '2027-01-01', RUNNING = '2026-12-31', FINISHED = '2027-01-03';
const BILLS = 'chequing-a', CARD = 'travelvisa';
const row = (id, more = {}) => H.lm({ id, date: '2026-12-29', account: BILLS, amount: 500, category: 'Groceries', payee: 'Invented grocer', ...more });
const bank = (tx, number, more = {}) => ({ ...tx, plaid_metadata: { transaction_id: number, pending_transaction_id: null, pending: tx.is_pending },
  created_at: tx.date + 'T15:00:00.000Z', updated_at: tx.date + 'T15:00:00.000Z', ...more });
// The same payment again: the next ledger number, imported a little later.
const again = (tx, more = {}) => ({ ...structuredClone(tx), id: tx.id + 1, created_at: '2026-12-30T15:00:00.000Z', updated_at: '2026-12-30T15:00:00.000Z', ...more });

// `paid`: what really left or reached the accounts, so the balances never carry the copy.
function input(rows, day, { paid = rows.slice(0, 1), income = 1400, groceries = false, bill = false, card = false, payDown = false, minimum = 0, payTwice = false } = {}) {
  const w = H.baseWorld(day), at = day + 'T18:00:00Z';
  w.windowStart = '2026-12-04';
  w.income[0] = { ...w.income[0], anchor: START, amount: income };
  w.budget = w.budget.slice(0, 1); w.budget[0].plannedPayday = 400;
  if (bill) w.bills = [{ id: 'bill', label: 'Invented utility', payee: 'Invented utility', account: BILLS, amount: 500, frequency: 'once', date: END, confidence: 'confirmed' }];
  if (card) {
    w.accounts.push({ id: CARD, label: 'Invented card', providerId: 9101, role: 'revolving-credit', collection: 'debts', value: 1200, held: true, balanceDate: day, raw: { credit_limit: 5000 } });
    w.debts = [{ id: CARD, label: 'Invented card', structure: 'Revolving', secured: false, balance: 1200, pending: 0, limit: 5000, rate: 0, evidenceDate: day, statementCloseDay: 17 }];
  }
  if (minimum) w.obligations = [{ id: 'minimum-a', label: 'Invented minimum', debtId: CARD, effect: 'payment', frequency: 'once', date: END, amount: minimum, payingAccount: BILLS, confidence: 'confirmed' }];
  const always = [START, NEXT].map((date, i) => H.lm({ id: 78001 + i, date, account: BILLS, amount: -income, category: 'Payroll', payee: 'Invented employer' }))
    .concat(H.lm({ id: 78003, date: '2027-01-02', account: BILLS, amount: 400, category: 'Groceries', payee: 'Invented shop' }),
      groceries ? H.lm({ id: 78004, date: '2026-12-19', account: BILLS, amount: 400, category: 'Groceries', payee: 'Invented shop' }) : []);
  const seen = list => list.filter(tx => tx.date <= day);
  const wages = bank(always[0], 'invented-bank-p');
  w.transactions = seen(payTwice ? [wages, { ...again(wages), id: 78009 }, ...always.slice(1), ...rows] : [...always, ...rows]);
  for (const tx of seen([...always, ...paid]).filter(tx => !tx.is_pending)) {
    const account = w.accounts.find(a => a.providerId === tx.plaid_account_id);
    account.value += (account.held ? 1 : -1) * Number(tx.amount);
  }
  w.planPatch = plan => { plan.opening = { asOf: START, representedEvents: [] };
    if (card) plan.cardPurchaseCoverage = { rule: 'aggregate-per-card-per-pay-period', payDownOnly: payDown ? [CARD] : [], ...require('./fixtures/card-coverage-opening')(START) }; };
  H.productionOpening(w);
  const payload = { ...H.rawPayload(w), fetchedAt: at };
  for (const account of payload.plaid_accounts) Object.assign(account, { status: 'active', balance_last_update: at, last_fetch: at, plaid_last_successful_update: at });
  return { payload, data: H.canonicalOf(w, H.planOf(w)), accountMap: H.accountMapOf(w), identity: H.identityOf(w), periods: [] };
}
const IDENTITY = path.join(ROOT, 'docs', 'connectivity', 'transaction-identity.json'), readFile = fs.readFileSync;
// The server's own read of that feed. With `evidence` it is a restart: only the kept copy is read.
async function served(x, evidence) {
  const { payload } = x;
  const answers = { me: { id: 1, account_id: 424242 }, plaid_accounts: { plaid_accounts: payload.plaid_accounts }, manual_accounts: { manual_accounts: [] },
    categories: { categories: payload.categories }, tags: { tags: [] }, recurring_items: { recurring_items: [] }, summary: { aligned: false, categories: [] },
    'budgets/settings': { budget_period_granularity: 'month', budget_period_quantity: 1, budget_period_anchor_date: '2026-01-01' } };
  const feed = http.createServer((req, res) => {
    const url = new URL(req.url, 'http://127.0.0.1'), ask = name => url.searchParams.get(name), at = url.pathname.replace('/v2/', '');
    let body = answers[at];
    if (at === 'transactions') {
      const list = payload.transactions.filter(tx => (ask('is_pending') !== 'true' || tx.is_pending)
        && (!ask('start_date') || tx.date >= ask('start_date')) && (!ask('end_date') || tx.date <= ask('end_date')));
      const from = Number(ask('offset') || 0), size = Number(ask('limit'));
      body = { has_more: from + size < list.length, transactions: list.slice(from, from + size) };
    }
    res.writeHead(body ? 200 : 404, { 'content-type': 'application/json' }); res.end(JSON.stringify(body || {}));
  });
  await new Promise(done => feed.listen(0, '127.0.0.1', done));
  fs.readFileSync = (file, ...more) => typeof file === 'string' && path.resolve(file) === IDENTITY ? JSON.stringify(x.identity) : readFile(file, ...more);
  try {
    let check;
    const data = await Live.applyForServer(x.data, { ATLAS_LIVE_OVERLAY: 'live', LUNCHMONEY_ACCESS_TOKEN: 'INVENTED', ATLAS_LUNCHMONEY_API_BASE: `http://127.0.0.1:${feed.address().port}/v2`,
      ATLAS_LIVE_OVERLAY_NOW: payload.fetchedAt, ATLAS_PROVIDER_ACCOUNT_MAP_JSON: JSON.stringify({ ...x.accountMap, scope: 'live' }) },
    { ...(evidence ? { evidence } : {}), onObservation: value => { check = value; } });
    return { ...check, data };
  } finally { fs.readFileSync = readFile; feed.closeAllConnections(); await new Promise(done => feed.close(done)); }
}
function shown(data, day, start, saved = []) {
  if (!data.liveOverlay?.currentPeriodActuals) return null;
  const advice = Forecast.recommend(data.plan, day, { debts: data.debts, currentPeriodActuals: data.liveOverlay.currentPeriodActuals, periods: [], periodHistory: saved });
  return advice.payPeriodViews.find(view => view.start === start)?.stackSummary?.surplus?.amount ?? null;
}
// [running, finished, after a restart, saved by a refresh, saved by the timer, January, January beside the saved December]
async function figures(rows, { later = rows, ...world } = {}) {
  const open = await served(input(rows, RUNNING, world)), x = input(later, FINISHED, world), check = await served(x);
  const now = () => new Date(Date.parse(x.payload.fetchedAt) + 60000), stores = [memoryArchive(), memoryArchive()];
  const kept = check.evidence?.payload, period = { start: START, end: END };
  const answers = [kept ? (await Capture.captureOnce({ input: { ...x, payload: kept }, store: stores[0], now })).closing : 'nothing-kept',
    (await Auto.runOnce({ canonical: x.data, period, windowStart: x.payload.fetchedAt, now, openStore: async () => stores[1],
      buildInput: (data, payload) => ({ ...x, data, payload }), observe: async () => check })).closing];
  const closes = stores.map(store => store.rows.find(r => r.content.kind === 'closing' && r.content.period.start === START));
  const again = check.evidence ? shown((await served(x, check.evidence)).data, FINISHED, START) : null;
  return [shown(open.data, RUNNING, START), shown(check.data, FINISHED, START), again,
    ...closes.map((close, i) => close?.content.publication.closeStackSurplus?.amount ?? answers[i]),
    shown(check.data, FINISHED, NEXT), closes[1] ? shown(check.data, FINISHED, NEXT, [JSON.parse(JSON.stringify(projected(closes[1])))]) : null];
}

const grocery = bank(row(78101), 'invented-bank-a'), plain = row(78101);
const guess = bank(row(78101, { amount: 40, category: 'Transfer', payee: 'AB123 TFR-TO C/C', notes: 'card payment: Travel Visa (by amount)' }), 'invented-bank-c');
const GUESS = { card: true, payDown: true, groceries: true, income: 2045 }, MINIMUM = { ...GUESS, income: 1730, minimum: 40 };
const all = (surplus, january = 1000) => [...Array(5).fill(surplus), january, january];
const CASES = [
  // name, rows, by hand, world
  ['one payment', [grocery], all(900)],
  ['one ledger row listed twice', [plain, structuredClone(plain)], all(900)],
  ['one bank number under two ledger numbers', [grocery, again(grocery)], all(900)],
  ['the later copy listed first', [again(grocery), grocery], all(900), { paid: [grocery] }],
  ['three times', [grocery, again(grocery), again(again(grocery))], all(900)],
  ['the copy arrives after the period', [grocery], all(900), { later: [grocery, again(grocery)] }],
  ['the copy is gone after the period', [grocery, again(grocery)], all(900), { later: [grocery] }],
  ['two real payments of 450, two bank numbers', [bank(row(78101, { amount: 450 }), 'invented-bank-a'), bank(row(78102, { amount: 450 }), 'invented-bank-b')], all(500), { both: true }],
  ['two real payments of 450, no bank number', [row(78101, { amount: 450 }), row(78102, { amount: 450 })], all(500), { both: true }],
  ['a copy beside a real equal payment', [bank(row(78101, { amount: 450 }), 'invented-bank-a'), bank(row(78102, { amount: 450 }), 'invented-bank-a'), bank(row(78103, { amount: 450 }), 'invented-bank-b')], all(500),
    { paid: [row(78101, { amount: 450 }), row(78103, { amount: 450 })] }],
  ['one payment split in two halves', ['a', 'b'].map((_, i) => bank(row(78101 + i, { amount: 250 }), 'invented-bank-a', { split_parent_id: 78100 })), all(900), { both: true }],
  ['a card purchase', [bank(row(78101, { account: CARD, providerAccountId: 9101 }), 'invented-bank-a')], all(900), { card: true, twice: true }],
  ['a bill', [bank(row(78101, { category: 'Utilities', payee: 'Invented utility', date: END }), 'invented-bank-a')], all(500), { bill: true, groceries: true, twice: true }],
  ['a sent e-transfer', [bank(row(78101, { category: 'Uncategorised', payee: 'SEND E-TFR ***123' }), 'invented-bank-a')], all(500), { groceries: true, twice: true }],
  ['money back', [grocery, bank(row(78201, { amount: -100 }), 'invented-bank-r'), again(bank(row(78201, { amount: -100 }), 'invented-bank-r'))], all(1000), { paid: [grocery, row(78201, { amount: -100 })] }],
  ['a guessed card payment', [guess], all(1605, 1645), GUESS],
  ['a guessed card payment sent twice', [guess, again(guess)], all(1605, 1645), GUESS],
  ['two real guessed card payments', [guess, again({ ...guess, plaid_metadata: { ...guess.plaid_metadata, transaction_id: 'invented-bank-d' } })], all(1565, 1645), { ...GUESS, both: true }],
  ['two guessed card payments, no bank number', [guess, again(guess)].map(tx => ({ ...tx, plaid_metadata: null })), all(1565, 1645), { ...GUESS, both: true }],
  ['a guessed payment toward a minimum, sent twice', [guess, again(guess)], all(1290, 1330), MINIMUM],
];
// Not proved to be one payment: both rows stay, as before this change. 400 is right for two payments and 500 low for one.
const waiting = bank(row(78101, { pending: true }), 'invented-bank-x'), settled = id => bank(row(id), 'invented-bank-y',
  { plaid_metadata: { transaction_id: 'invented-bank-y', pending_transaction_id: 'invented-bank-x', pending: false } });
CASES.push(
  ['not proved: no bank number (cannot be known)', [plain, again(plain)], all(400)],
  ['not proved: a number on one row only', [grocery, again(plain)], all(400)],
  ['not proved: one number, another amount', [grocery, again(grocery, { amount: '501.00' })], all(399)],
  ['not proved: one number, another day', [grocery, again(grocery, { date: '2026-12-30' })], all(400)],
  ['not proved: one number, another note', [grocery, again(grocery, { notes: 'invented note' })], all(400)],
  ['not proved: one number, another account', [grocery, again(grocery, { plaid_account_id: 1002 })],
    [900, null, null, 'history-closing-incomplete', 'history-closing-incomplete', 1000, null]],
  // Neither save has it before the bank has decided (#2781).
  ['a pending payment sent twice', [waiting, again(waiting)], [900, 900, 900, 'history-closing-incomplete', 'history-closing-incomplete', 1000, null]],
  ['pending twice, then posted once', [waiting, again(waiting), settled(78105)], all(900), { paid: [settled(78105)] }],
  ['pending, then posted twice', [waiting, settled(78105), settled(78106)], all(900), { paid: [settled(78105)] }],
  ['pay sent twice', [grocery], all(900), { payTwice: true }],
  ['one ledger number, read again after an edit elsewhere', [grocery, { ...grocery, updated_at: '2026-12-30T16:00:00.000Z' }], all(900)],
);
const world = ([, rows, , { both, twice, ...more } = {}]) => [twice ? [rows[0], again(rows[0])] : rows, { ...(both ? { paid: rows } : {}), ...more }];

if (process.env.PLAY) (async () => {
  for (const one of CASES) { const got = JSON.stringify(await figures(...world(one))), hand = JSON.stringify(one[2]); console.log(got === hand ? 'right' : 'WRONG', one[0].padEnd(54), hand, got); }
})();
else {
  for (const one of CASES) test(one[0], async () => assert.deepEqual(await figures(...world(one)), one[2]));
  // The version Atlas runs on is part of every saved record, and any commit can hold one of the ledger numbers here by chance. One in the merge
  // queue did (1cec7dd7b, ...5d78101f2...), and every case failed. The privacy check leaves out the commit its own capture recorded.
  test('a commit that holds the ledger number of the payment', async t => {
    const lstat = fs.lstatSync, kept = { ...process.env }, commit = '5'.repeat(35) + '78101';
    t.after(() => { fs.lstatSync = lstat; for (const key of ['RENDER', 'RENDER_GIT_COMMIT']) if (kept[key] === undefined) delete process.env[key]; else process.env[key] = kept[key]; });
    // A checkout without .git takes its commit from the host.
    fs.lstatSync = (file, ...more) => file === path.join(ROOT, '.git') ? undefined : lstat(file, ...more);
    Object.assign(process.env, { RENDER: 'true', RENDER_GIT_COMMIT: commit });
    assert.deepEqual(await figures([grocery]), all(900));
  });
  // Not one figure alone: with a copy in the ledger the whole answer, and the copy a restart reads, are those of the single row.
  // The shapes that broke an earlier repair, where some readers still saw both rows (#2634).
  test('the whole answer is that of the single row, whatever the row is', async () => {
    const onCard = { account: CARD, providerAccountId: 9101 };
    const shapes = { bill: { category: 'Utilities', payee: 'Invented utility', raw: { recurring_id: 7001 } }, fee: { ...onCard, category: 'Yearly fee', payee: 'ANNUAL FEE' },
      dollars: { ...onCard, raw: { currency: 'usd' } }, refund: { ...onCard, amount: -60 }, wages: { amount: -1400, category: 'Payroll', payee: 'Invented employer', notes: 'early pay for scheduled payday ' + NEXT },
      card: { ...onCard, category: 'Transfer', amount: -40, payee: 'PAYMENT - THANK YOU' }, moved: { category: 'Transfer', payee: 'AB123 TFR-TO 7000002' }, waiting: { pending: true } };
    for (const [name, shape] of Object.entries(shapes)) for (const day of [RUNNING, FINISHED]) {
      const one = bank(row(78101, shape), 'invented-bank-s'), options = { card: true, bill: true, paid: [one] };
      const [single, twice] = [await served(input([one], day, options)), await served(input([again(one), one], day, options))];
      assert.ok(single.data.liveOverlay.currentPeriodActuals, name);
      assert.deepEqual([twice.data, twice.evidence, twice.qualified], [single.data, single.evidence, single.qualified], name + ' on ' + day);
    }
  });
}
