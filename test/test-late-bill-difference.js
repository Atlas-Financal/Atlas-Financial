'use strict';
/* A bill paid after its own pay period ended costs that period what its close took for it (Operating Manual, month end: a bill stays in its
 * own due period). When the payment was higher, the rest left the account in the later period, so it comes off there, once, as Other
 * spending. When it was lower, nothing is given back. What the close took is read from the saved close; without one it is the plan.
 * Invented world: pay 1,000 every second Friday, Budget 200 (spent), hydro planned 120, due Oct 14 and not paid by Oct 22.
 * By hand, paid on Oct 26. Oct 9 to 22: 1,000 - 200 - 120 = 680. Oct 23 to Nov 5: 1,000 - 200 = 800, less what was not taken yet:
 *   120: 800. 126: 794. 132: 788. 180, linked or noted: 740. 112: 800.
 *   A close that took 100 (the plan of that day): 700, and 126 leaves 800 - 26 = 774. One that did not know the bill: 800, and 800 - 126 = 674.
 *   With 50 of the Budget spent and 126 paid, as with any other purchase of 6: 800 while it is open (the 200 are set aside anyway),
 *   1,000 - 50 - 6 = 944 once it is over.
 * Nov 6 to 19 is not touched: 1,000 - 200 = 800, less hydro of Nov 14: 680.
 * The writers are given what the server keeps of a reading, and only when reading that copy again gives the same page.
 * `node test/test-late-bill-difference.js` */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs'), http = require('node:http'), path = require('node:path');
if (!fs.existsSync(path.join(__dirname, '..', '.git'))) Object.assign(process.env, { RENDER: 'true', RENDER_GIT_COMMIT: 'a'.repeat(40) });
const H = require('./acceptance/harness');
const Auto = require('../scripts/period-history-auto-capture');
const Capture = require('../scripts/period-history-refresh-capture');
const Forecast = require('../public/forecast');
const Live = require('../scripts/live-plan');
const { project } = require('../scripts/private-period-history-postgres');
const { memoryArchive } = require('./ledger-simulator/previous-day-period-close');

const [FIRST, NEXT, AFTER] = ['2026-10-09', '2026-10-23', '2026-11-06'], PAYEE = 'Invented hydro', LATE = '2026-10-26';
const PERIODS = { [FIRST]: { start: FIRST, end: '2026-10-22' }, [NEXT]: { start: NEXT, end: '2026-11-05' } };
const TIES = { history: {}, link: { raw: { recurring_id: 7001 } }, note: { notes: 'bill paid: ' + PAYEE } };
const paid = (date, amount = 120, tie = 'history', extra) => ({ account: 'chequing-a', amount, date, category: 'Utilities', payee: PAYEE, ...TIES[tie], ...extra });

// The household's reading of that day: every row dated up to it.
function input(rows, day, { due = 14, planned = 120, known = true, spent = 200 } = {}) {
  const w = H.baseWorld(day), at = day + 'T18:00:00Z';
  w.budget = w.budget.slice(0, 1); w.budget[0].plannedPayday = 200; w.income[0].amount = 1000;
  w.bills = known ? [{ id: 'hydro', label: PAYEE, amount: planned, frequency: 'monthly', day: due, confidence: 'confirmed', payee: PAYEE,
    rule: { lunchMoneyItemNames: [PAYEE], lunchMoneyRecurringIds: ['7001'] } }] : [];
  w.transactions = [...[FIRST, NEXT, AFTER].flatMap(date => [
    { account: 'chequing-a', amount: -1000, date, category: 'Payroll', payee: 'Invented employer' },
    { account: 'chequing-b', amount: date === NEXT ? spent : 200, date, category: 'Groceries', payee: 'Invented grocer' }]), ...rows]
    .filter(row => row.date <= day).map((row, i) => H.lm({ id: 600000 + i, ...row }));
  w.amountHistory = { transactions: ['07', '08', '09'].map((month, i) => H.lm({ id: 700000 + i, ...paid(`2026-${month}-${due}`) })) };
  H.productionOpening(w);
  const payload = H.rawPayload(w), plan = H.planOf(w);
  plan.budget.excluded = [{ label: 'Gifts' }]; // left out of household spending
  payload.fetchedAt = at;
  for (const account of payload.plaid_accounts) Object.assign(account, { status: 'active', balance_last_update: at, last_fetch: at, plaid_last_successful_update: at });
  return { payload, data: H.canonicalOf(w, plan), accountMap: H.accountMapOf(w), identity: H.identityOf(w), periods: [] };
}
// An archive that gives a saved close back, as the hosted one does.
function archive() {
  const store = memoryArchive(), list = store.read;
  return Object.assign(store, { read: async ({ revisionId } = {}) => revisionId ? project(store.rows.find(row => row.revisionId === revisionId)) : list() });
}
// The server's own read of that feed, over loopback: the check it hands to the writers, with the copy it keeps (none when the copy reads otherwise).
const IDENTITY = path.join(__dirname, '..', 'docs', 'connectivity', 'transaction-identity.json'), readFile = fs.readFileSync;
async function served(x, { evidence, calls = [] } = {}) {
  const { payload } = x, all = [...payload.amountHistory.transactions, ...payload.transactions];
  const answers = { me: { id: 1, account_id: 424242 }, plaid_accounts: { plaid_accounts: payload.plaid_accounts }, manual_accounts: { manual_accounts: [] },
    categories: { categories: payload.categories }, tags: { tags: [] }, recurring_items: { recurring_items: [] }, summary: { aligned: false, categories: [] },
    'budgets/settings': { budget_period_granularity: 'month', budget_period_quantity: 1, budget_period_anchor_date: '2026-01-01' } };
  const feed = http.createServer((req, res) => {
    calls.push(req.method + ' ' + req.url);
    const url = new URL(req.url, 'http://127.0.0.1'), ask = name => url.searchParams.get(name), at = url.pathname.replace('/v2/', '');
    const body = at !== 'transactions' ? answers[at] : { has_more: false, transactions: ask('is_pending') === 'true' ? []
      : all.filter(row => (!ask('start_date') || row.date >= ask('start_date')) && (!ask('end_date') || row.date <= ask('end_date'))) };
    res.writeHead(body ? 200 : 404, { 'content-type': 'application/json' }); res.end(JSON.stringify(body || {}));
  });
  await new Promise(done => feed.listen(0, '127.0.0.1', done));
  fs.readFileSync = (file, ...more) => typeof file === 'string' && path.resolve(file) === IDENTITY ? JSON.stringify(x.identity) : readFile(file, ...more);
  try {
    let check;
    const data = await Live.applyForServer(x.data, { ATLAS_LIVE_OVERLAY: 'live', LUNCHMONEY_ACCESS_TOKEN: 'INVENTED', ATLAS_LUNCHMONEY_API_BASE: `http://127.0.0.1:${feed.address().port}/v2`,
      ATLAS_LIVE_OVERLAY_NOW: payload.fetchedAt, ATLAS_PROVIDER_ACCOUNT_MAP_JSON: JSON.stringify({ ...x.accountMap, scope: 'live' }) }, { ...(evidence ? { evidence } : {}), onObservation: value => { check = value; } });
    return { ...check, data };
  } finally { fs.readFileSync = readFile; feed.closeAllConnections(); await new Promise(done => feed.close(done)); }
}
// Both ways of saving a finished period: what they answer, and the close as the page is given it later.
async function save(x, start, stores = [archive(), archive()]) {
  const now = () => new Date(Date.parse(x.payload.fetchedAt) + 60000), answers = [], check = await served(x);
  const { closing } = await Auto.runOnce({ canonical: x.data, period: PERIODS[start], windowStart: x.payload.fetchedAt, now, openStore: async () => stores[0],
    buildInput: (data, payload) => ({ ...x, data, payload }), observe: async () => check });
  answers.push(closing);
  if (start === FIRST) answers.push((await Capture.captureOnce({ input: { ...x, payload: check.evidence?.payload }, store: stores[1], now })).closing);
  const close = stores[0].rows.find(row => row.content.kind === 'closing' && row.content.period.start === start);
  return { answers, close, stores, surplus: close?.content.publication.closeStackSurplus.amount };
}
// Surplus of the periods on the page of that day, and what the page counts as Other spending in the later one.
function page(rows, day, saved = [], world = {}, starts = [FIRST, NEXT], served = false) {
  const x = input(rows, day, world), { data } = Live.fromObservation(x);
  const advice = Forecast.recommend(data.plan, day, { debts: data.debts, currentPeriodActuals: data.liveOverlay.currentPeriodActuals,
    periods: [], periodHistory: JSON.parse(JSON.stringify(served ? saved : saved.map(project))) });
  return starts.map(start => { const view = advice.payPeriodViews.find(row => row.start === start); return view.stackSummary.surplus.amount ?? view.balanceAfterDeductions; });
}
const OPEN = '2026-11-02', OVER = '2026-11-09';
const TABLE = [[120, 'history', 800], [126, 'history', 794], [132, 'history', 788], [112, 'history', 800], [180, 'link', 740], [180, 'note', 740]];

test('what a late payment cost beyond the plan comes off once, in the period the money left', () => {
  for (const [amount, tie, next] of TABLE) for (const day of [OPEN, OVER]) {
    assert.deepEqual(page([paid(LATE, amount, tie)], day), [680, next], `${amount} by ${tie}, read on ${day}`);
  }
  assert.deepEqual(page([paid(LATE, 126)], OVER, [], {}, [AFTER]), [680], 'the period after that');
});

test('the same beside the saved close of the period it was due in', async () => {
  const { answers, close, surplus } = await save(input([], NEXT), FIRST);
  assert.deepEqual([answers, surplus], [['appended', 'appended'], 680]);
  for (const [amount, tie, next] of TABLE) for (const day of [OPEN, OVER]) {
    assert.deepEqual(page([paid(LATE, amount, tie)], day, [close]), [680, next], `${amount} by ${tie}, read on ${day}`);
  }
});

test('a close that took another amount, or did not know the bill', async () => {
  for (const [world, first, next] of [[{ planned: 100 }, 700, 774], [{ known: false }, 800, 674]]) {
    const { close, stores, surplus } = await save(input([], NEXT, world), FIRST);
    assert.equal(surplus, first);
    for (const day of [OPEN, OVER]) assert.deepEqual(page([paid(LATE, 126)], day, [close]), [first, next], JSON.stringify(world) + ' read on ' + day);
    const later = await save(input([paid(LATE, 126)], OVER), NEXT, stores);
    assert.deepEqual([later.answers, later.surplus], [['appended'], next], 'the next close reads the same close');
  }
});

test('a late payment never keeps either period from being saved, and the saved figures are the page\'s', async () => {
  for (const [amount, tie, next] of TABLE) {
    const rows = [paid(LATE, amount, tie)], first = await save(input(rows, OPEN), FIRST);
    assert.deepEqual([first.answers, first.surplus], [['appended', 'appended'], 680], `${amount} by ${tie}`);
    const second = await save(input(rows, OVER), NEXT);
    assert.deepEqual([second.answers, second.surplus], [['appended'], next], `${amount} by ${tie}, next period`);
    assert.deepEqual(page(rows, OVER, [first.close, second.close]), [680, next], `${amount} by ${tie}, both reopened`);
  }
});

test('the copy of a reading keeps the answer of the payment history, not the history', async () => {
  const x = input([paid(LATE, 126)], OPEN), calls = [], live = await served(x, { calls }), { evidence } = live;
  const held = data => data.liveOverlay.currentPeriodActuals.transactions.filter(tx => tx.nearDueBillCandidate).length;
  assert.ok(evidence, 'the copy reads the same');
  const [row] = evidence.payload.transactions.filter(tx => tx.date === LATE), [{ seal, ...answer }, ...more] = evidence.payload.billPieces;
  assert.deepEqual([answer, more], [{ billId: 'held:hydro', date: '2026-10-14', usual: null, paid: null, ids: [String(row.id)] }, []]);
  assert.ok(!/70000[0-2]/.test(JSON.stringify(evidence)), 'no history row');
  assert.ok(!/held:|billPieces|heldAnswers/.test(JSON.stringify(live.data)), 'nothing of it in what is served');
  const asked = calls.length, again = await served(x, { evidence, calls });
  assert.deepEqual([again.data, calls.length], [live.data, asked], 'read again from the copy: the same, and nothing asked');
  // The check is as strict as before: a changed answer, or one for a changed payment, refuses the copy.
  for (const change of [kept => { kept.billPieces[0].date = '2026-09-14'; }, kept => { kept.billPieces[0].billId = 'held:gas'; },
    kept => { kept.transactions.find(tx => tx.id === row.id).amount = '127.0000'; }]) {
    const other = structuredClone(evidence); change(other.payload);
    const refused = await served(x, { evidence: other });
    assert.deepEqual([refused.data.liveOverlay.applied === true, refused.qualified === true], [false, false]);
  }
  // A copy from before this answer existed is read as it was then: the payment is ordinary spending.
  const old = structuredClone(evidence); delete old.payload.billPieces;
  const before = await served(x, { evidence: old });
  assert.deepEqual([before.data.liveOverlay.applied, before.qualified, held(live.data), held(before.data)], [true, true, 1, 0]);
  for (const rows of [[paid(LATE, 126, 'link')], [paid('2026-10-14')], []]) {
    const other = await served(input(rows, OPEN));
    assert.ok(other.evidence && !JSON.stringify(other.evidence).includes('held:'), 'no answer where none is needed');
  }
});

test('however the payment is filed, and with the Budget not used up as any other purchase', () => {
  for (const day of [OPEN, OVER]) {
    for (const category of ['Utilities', 'Groceries', 'Gifts']) {
      assert.deepEqual(page([paid(LATE, 126, 'link', { category })], day), [680, 794], `${category}, read on ${day}`);
    }
    const next = day === OPEN ? 800 : 944, shop = { account: 'chequing-a', amount: 6, date: LATE, category: 'Utilities', payee: 'Invented shop' };
    for (const rows of [[paid(LATE, 126)], [paid(LATE), shop]]) assert.deepEqual(page(rows, day, [], { spent: 50 }), [680, next], `${rows.length}, read on ${day}`);
  }
});

test('a second payment linked to the bill, or the whole of it, after its period was saved', async () => {
  // Before the save, after it, [Surplus of the finished and the next period] with the save and without it.
  for (const [due, early, late, saved, rebuilt, day0 = NEXT] of [
    [22, [paid('2026-10-22')], paid('2026-10-25', 120, 'link'), [680, 680], [560, 800]], // once each: 120 in both, or 240 in the first
    [14, [paid('2026-10-14', 50, 'link')], paid(LATE, 70, 'link'), [750, 730], [680, 800]], // 50 taken, 70 later
    [22, [], paid('2026-10-24', 126, 'link'), [680, 794], [674, 800]], // 120 taken as still due, 126 paid two days late
    [22, [], paid('2026-10-24', 180, 'link'), [680, 740], [620, 800]],
    [22, [], paid('2026-10-25', 126), [680, 794], [680, 794]], // known by its name only: held on the bill, not linked to it
    [22, [], paid('2026-10-24', 120, 'link'), [680, 800], [680, 800]],
    [14, [paid('2026-10-14', 126, 'link')], null, [674, 800], [674, 800]],
    [22, [paid('2026-10-24', 126, 'link')], null, [674, 800], [674, 800], OPEN], // two days late, and the save had seen it
    [22, [], paid('2026-10-24', 126, 'link'), [680, 794], [674, 800], '2026-10-26'], // dated before the save, in the feed after it
  ]) {
    const { close } = await save(input(early, day0, { due }), FIRST), rows = [...early, late].filter(Boolean), what = JSON.stringify([due, rows.map(row => [row.date, row.amount])]);
    for (const day of [OPEN, OVER]) {
      assert.deepEqual(page(rows, day, [close], { due }), saved, what + ' beside the save, read on ' + day);
      assert.deepEqual(page(rows, day, [], { due }), rebuilt, what + ' without it, read on ' + day);
    }
    // A close first saved after the next period had ended is not shown while this one can still be rebuilt, so it takes nothing here.
    const record = project(close);
    assert.deepEqual(page(rows, OVER, [{ ...record, content: { ...record.content, asOf: OVER } }], { due }, undefined, true), rebuilt, what + ' beside a save that waits');
  }
});

test('a payment dated inside the saved period is not taken off the next one', async () => {
  const { close } = await save(input([], NEXT), FIRST);
  for (const day of [OPEN, OVER]) assert.deepEqual(page([paid('2026-10-14', 126, 'link')], day, [close], {}, [NEXT]), [800], day);
});

test('two payments of the same size to one payee both count, once each', () => {
  for (const [due, first, second, want] of [[21, paid('2026-10-21'), paid('2026-10-24'), [680, 680]], [22, paid('2026-10-22'), paid('2026-10-25'), [680, 680]],
    [23, paid('2026-10-21'), paid('2026-10-24'), [800, 560]], [23, paid('2026-10-22'), paid('2026-10-25'), [800, 560]],
    [14, paid(LATE, 120, 'link'), paid('2026-10-29'), [680, 680]], [14, paid(LATE, 126, 'link'), paid('2026-10-29'), [680, 674]]]) {
    for (const day of [OPEN, OVER]) assert.deepEqual(page([first, second], day, [], { due }), want, `due ${due}, paid ${first.date} and ${second.date}, read on ${day}`);
  }
});
