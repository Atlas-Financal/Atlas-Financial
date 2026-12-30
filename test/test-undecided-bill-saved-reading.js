'use strict';
/* A payment that two bill names could claim settles neither, and the saved copy leaves it undecided too, so the reading can be saved.
 * The live reading knows from the 200-day history that the payment is the monthly bill's as well as the old item's: two claims, undecided.
 * A saved copy never keeps that history. Without the answer (kept with the payment, sealed) only the old item claimed it there, the copy
 * settled it, live and copy differed, and no saver kept anything: not at this reading and not at any later one.
 * Invented household, by hand: pay 1,000 every second Friday from Oct 9, Groceries 200 of 200 spent, "Invented hydro" 120 due the 14th, paid
 * on the day every month since July; an old hydro item of 120, once, due Oct 14. The Oct 14 payment of 120 is one payment and two names.
 *   Nov 20 to Dec 3: 1,000 - 200 = 800. Dec 4 to Dec 17: 1,000 - 120 - 200 = 680.
 * Bill due Dec 22, paid by name on Dec 25, its earlier payments only June to August (known from the history alone): Dec 4 to 17 has no bill,
 *   1,000 - 200 = 800, and both savers save it on Dec 26, although the payment lies in the running period.
 * Whether a period can be saved while an older payment is undecided is judged apart, by the save itself; here it is never refused for the reading.
 * The real refresh in the real server (worker, memory, archive in memory) and the scheduled save. `node test/test-undecided-bill-saved-reading.js` */
const fs = require('node:fs');
const { budgetsAnswer } = require('./lib/ledger-without-budgets');
const path = require('node:path');
const threads = require('node:worker_threads');
// The refresh worker loads this file too: the invented bill rules stand in for the household's there as well.
let identity = process.env.INVENTED_IDENTITY;
const useIdentity = () => { const read = fs.readFileSync;
  fs.readFileSync = (file, ...more) => typeof file === 'string' && path.basename(file) === 'transaction-identity.json' ? identity : read(file, ...more); };
if (threads.isMainThread) main(); else useIdentity();

function main() {
const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
if (!fs.existsSync(path.join(__dirname, '..', '.git'))) Object.assign(process.env, { RENDER: 'true', RENDER_GIT_COMMIT: 'a'.repeat(40) });
const Worker = threads.Worker;
threads.Worker = class extends Worker { constructor(file, options) { super(file, { ...options, env: { ...options.env, INVENTED_IDENTITY: identity,
  NODE_OPTIONS: options.env.NODE_OPTIONS + ` --require "${__filename.replaceAll('\\', '/')}"` } }); } };
const Atlas = require('./release-replay/atlas');
const H = require('./acceptance/harness');
const Live = require('../scripts/live-plan');
const Auto = require('../scripts/period-history-auto-capture');
const Helpers = require('./test-server-observation-memory');
const { memoryArchive } = require('./ledger-simulator/previous-day-period-close');
useIdentity();
// The household's monthly file is never read: the save gets an empty one.
const monthlyFile = file => typeof file === 'string' && path.basename(file) === 'periods.json', readFile = fs.readFileSync, exists = fs.existsSync;
fs.existsSync = file => monthlyFile(file) || exists(file);
fs.readFileSync = (file, ...more) => monthlyFile(file) ? '{"monthly":[]}' : readFile(file, ...more);

const HYDRO = 'Invented hydro', T = 'T22:00:00.000Z';
const monthly = (id, day, amount, rule) => ({ id, label: 'Invented ' + id, amount, frequency: 'monthly', day, confidence: 'confirmed', payee: HYDRO, rule });
const old = (date, rule) => ({ id: 'hydro-old', label: 'Invented hydro, old', amount: 120, frequency: 'once', date, confidence: 'confirmed', payee: HYDRO, rule });
const paid = (date, amount = 120, extra = {}) => ({ account: 'chequing-a', amount, date, category: 'Utilities', payee: HYDRO, ...extra });
const ITEM = { lunchMoneyRecurringIds: ['7001'] }; // with an item of its own the bill is not known by its shop alone, and leaves no receipt
const BEFORE = ['2026-07-14', '2026-08-14', '2026-09-14'].map(date => paid(date)), SINCE = ['2026-10-14', '2026-11-14', '2026-12-14'].map(date => paid(date));
const PAYDAYS = ['2026-10-09', '2026-10-23', '2026-11-06', '2026-11-20', '2026-12-04', '2026-12-18', '2027-01-01'];

function household({ bills = [monthly('hydro', 14, 120, ITEM), old('2026-10-14')], before = BEFORE, since = SINCE, settled = [], paydays = PAYDAYS } = {}) {
  const rows = [...before, ...since, ...paydays.flatMap(date => [{ account: 'chequing-a', amount: -1000, date, category: 'Payroll', payee: 'Invented employer' },
    { account: 'chequing-b', amount: 200, date, category: 'Groceries', payee: 'Invented grocer' }])].map((row, i) => H.lm({ id: 600000 + i, ...row }));
  return day => {
    const w = H.baseWorld(day), at = day + 'T17:00:00Z';
    w.budget = w.budget.slice(0, 1); w.budget[0].plannedPayday = 200; Object.assign(w.income[0], { amount: 1000, anchor: paydays[0] }); w.bills = structuredClone(bills);
    w.debts = ['travelvisa', 'cashback', 'tdcc', 'triangle', 'mbna'].map(id => ({ id, label: 'Invented card ' + id, structure: 'Revolving', secured: false, balance: 0, pending: 0, rate: 0.2, limit: 1000, evidenceDate: day }));
    w.accounts.push(...w.debts.map((card, i) => ({ id: card.id, providerId: 9101 + i, role: 'revolving-credit', collection: 'debts', label: card.label, value: 0, held: true, raw: { credit_limit: 1000 } })));
    w.planPatch = plan => { plan.opening.representedEvents = settled;
      plan.cardPurchaseCoverage = { rule: 'aggregate-per-card-per-pay-period', ...require('./fixtures/card-coverage-opening')('2026-10-09') }; };
    H.productionOpening(w);
    const { plaid_accounts: accounts, categories } = H.rawPayload(w);
    for (const account of accounts) Object.assign(account, { status: 'active', balance_last_update: at, last_fetch: at, last_import: at, plaid_last_successful_update: at });
    return { canonical: H.canonicalOf(w, H.planOf(w)), accountMap: H.accountMapOf(w), identity: JSON.stringify(H.identityOf(w)), accounts, categories, rows: rows.filter(row => row.date <= day) };
  };
}

// The invented bank and ledger. Rows are answered by the dates asked for, so the window and the 200-day history are what the server really reads.
async function feed(world) {
  let now, failing = false; const asked = [];
  const server = http.createServer((req, res) => {
    const url = new URL(req.url, 'http://127.0.0.1'), at = url.pathname.replace(/^\/v2/, ''), q = url.searchParams;
    asked.push(req.method + ' ' + at);
    const rows = now.rows.filter(row => q.get('is_pending') === 'true' ? row.is_pending : row.date >= (q.get('start_date') || '') && row.date <= (q.get('end_date') || '9'));
    const body = { '/me': { id: 1, account_id: 424242 }, '/plaid_accounts': { plaid_accounts: now.accounts }, '/manual_accounts': { manual_accounts: [] }, '/categories': { categories: now.categories },
      '/tags': { tags: [] }, '/recurring_items': { recurring_items: [] }, '/transactions': { transactions: rows, has_more: false } }[at] || budgetsAnswer(at);
    res.writeHead(failing ? 503 : body ? 200 : 404, { 'content-type': 'application/json' }); res.end(JSON.stringify(failing || !body ? {} : body));
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${server.address().port}/v2`;
  const day = value => { now = world(value); identity = now.identity; Object.assign(Atlas.World.ACCOUNT_MAP, now.accountMap, { scope: 'live' }); delete Atlas.World.ACCOUNT_MAP.savingsLinks;
    Atlas.clock.set(value + T); return now.canonical; };
  const env = value => ({ ...Helpers.environment(base), ATLAS_LIVE_OVERLAY_NOW: value + T, ATLAS_PROVIDER_ACCOUNT_MAP_JSON: JSON.stringify(Atlas.World.ACCOUNT_MAP) });
  return { base, asked, day, env, fail(value) { failing = value; }, async close() { server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); },
    // One reading as the server takes it, with the copy it would keep.
    async reading(value, evidence) { let check; const canonical = day(value);
      const data = await Live.applyForServer(canonical, env(value), { ...(evidence ? { evidence } : {}), onObservation: seen => { check = seen; } });
      return { data, check, evidence: check?.evidence || null }; },
    // The scheduled save of the pay period that ended before this day.
    async scheduled(value, period) { const store = memoryArchive(), canonical = day(value);
      const answer = await Auto.runOnce({ canonical, env: env(value), period, windowStart: value + T, now: () => new Date(value + T), openStore: async () => store });
      return [answer.closing, store.rows[0]?.content.publication.closeStackSurplus?.amount]; } };
}
const using = async (shape, run) => { const it = await feed(household(shape)); try { return await run(it); } finally { await it.close(); } };
const hydro = data => data.liveOverlay.currentPeriodActuals.representedActuals.filter(row => /hydro|water/.test(row.id)).map(row => row.id + ' ' + row.date);
const undecided = data => data.liveOverlay.currentPeriodActuals.transactions.filter(row => row.billNames?.length > 1).map(row => row.date + ' ' + row.billNames.join('+'));
const answers = evidence => (evidence.payload.billPieces || []).filter(row => /^undecided:/.test(row.billId)).map(row => [row.billId, row.date, row.usual, row.paid]);
const surplus = async (data, start) => { const page = await Atlas.loadStackPage({ data }); assert.equal(page.status(), 'rendered');
  return page.context().recommendation.payPeriodViews.find(view => view.start === start)?.stackSummary.surplus.amount; };
const LATE = { bills: [{ id: 'hydro', label: 'Invented hydro', amount: 120, frequency: 'once', date: '2026-12-22', confidence: 'confirmed', payee: HYDRO }],
  before: ['2026-06-22', '2026-07-22', '2026-08-22'].map(date => paid(date)), since: [paid('2026-12-25')] };
const closesOf = store => store.rows.filter(row => row.content.kind === 'closing').map(row => [row.content.period.start, row.content.publication.closeStackSurplus?.amount]);
const NOVEMBER = { start: '2026-11-20', end: '2026-12-03' }, DECEMBER = { start: '2026-12-04', end: '2026-12-17' };
module.exports = { using, household, monthly, old, paid, ITEM, BEFORE, SINCE, hydro, undecided, answers, surplus, closesOf, LATE, NOVEMBER, DECEMBER, Atlas, Live, T };
if (require.main !== module) return;

test('the server: first refresh, second refresh, a failed refresh, a restart and the next payday are all right', () => using({}, async it => {
  const store = Atlas.archive();
  let server = Atlas.server(it.base, store);
  const read = async (day, archive) => { const canonical = it.day(day); return server.read(day, { canonical, archive }); };
  const right = async (data, day, names) => { assert.equal(data?.liveOverlay?.observedAsOf, day, day);
    assert.deepEqual([undecided(data), hydro(data)], [['2026-10-14 hydro+hydro-old'], names], day + ': Oct 14 stays undecided'); };
  const first = await read('2026-12-10', true);
  await right(first.data, '2026-12-10', ['hydro 2026-11-14']);
  assert.equal(await surplus(first.data, '2026-12-04'), 680);
  await right((await read('2026-12-10', false)).data, '2026-12-10', ['hydro 2026-11-14']);
  it.fail(true);
  const failed = (await read('2026-12-10', false)).data;
  it.fail(false);
  assert.ok(failed.liveOverlay.retainedRefresh, 'a failed refresh shows the kept copy');
  await right(failed, '2026-12-10', ['hydro 2026-11-14']);
  server = Atlas.server(it.base, store);
  const payday = await read('2026-12-18', true);
  await right(payday.data, '2026-12-18', ['hydro 2026-11-14', 'hydro 2026-12-14']);
  for (const [start, amount] of closesOf(store)) assert.equal(amount, { '2026-11-20': 800, '2026-12-04': 680 }[start], 'what is saved is the hand figure');
  const told = JSON.stringify([first.data, failed, payday.data, Atlas.logged, server.codes]);
  assert.doesNotMatch(told, /undecided:|billPieces/, 'nothing of the answer is served or logged');
}));

for (const [name, shape, day, receipts, kept, names, open] of [
  ['the old item open, no receipt', {}, '2026-12-10', 0, [['undecided:hydro', '2026-10-14', null, 120]], ['hydro 2026-11-14'], ['2026-10-14 hydro+hydro-old']],
  ['the old item open, one receipt', { bills: [monthly('hydro', 14, 120), old('2026-10-14')] }, '2026-12-10', 1, [['undecided:hydro', '2026-10-14', null, 120]], ['hydro 2026-11-14'], ['2026-10-14 hydro+hydro-old']],
  ['the old item open, two receipts', { bills: [monthly('hydro', 14, 120), old('2026-10-14')] }, '2026-12-18', 2, [['undecided:hydro', '2026-10-14', null, 120]], ['hydro 2026-11-14', 'hydro 2026-12-14'], ['2026-10-14 hydro+hydro-old']],
]) test(name, () => using(shape, async it => {
  const live = await it.reading(day);
  assert.ok(live.evidence, 'the reading is kept');
  assert.deepEqual([live.evidence.postedBillReceipts?.length || 0, answers(live.evidence), hydro(live.data), undecided(live.data)], [receipts, kept, names, open]);
  assert.equal(Object.hasOwn(live.evidence.payload, 'amountHistory'), false, 'the history itself is not kept');
  assert.deepEqual((await it.reading(day, structuredClone(live.evidence))).data, live.data, 'the copy gives the same picture');
  assert.equal(await surplus(live.data, '2026-12-04'), 680);
  const [said, amount] = await it.scheduled(day, day < '2026-12-18' ? NOVEMBER : DECEMBER);
  assert.notEqual(said, 'history-observation-unavailable', 'the scheduled save has a reading to judge');
  if (said === 'appended') assert.equal(amount, day < '2026-12-18' ? 800 : 680);
}));

for (const [name, shape, billPieces] of [
  ['the old item settled by the opening', { settled: [{ id: 'hydro-old', date: '2026-10-14' }] }, null],
  ['no old item', { bills: [monthly('hydro', 14, 120, ITEM)] }, [['hydro', '2026-10-14', null, 120], ['hydro', '2026-11-14', null, 120]]],
]) test(name + ': the payment is the bill\'s', () => using(shape, async it => {
  const live = await it.reading('2026-12-10');
  assert.ok(live.evidence, 'the reading is kept');
  if (billPieces) assert.deepEqual([hydro(live.data), undecided(live.data)], [['hydro 2026-10-14', 'hydro 2026-11-14'], []]);
  if (billPieces) assert.deepEqual(live.evidence.payload.billPieces.map(row => [row.billId, row.date, row.usual, row.paid]), billPieces, 'the copy holds what it held before, no more');
  assert.deepEqual((await it.reading('2026-12-10', structuredClone(live.evidence))).data, live.data);
  assert.equal(await surplus(live.data, '2026-12-04'), 680);
  if (billPieces) assert.deepEqual(await it.scheduled('2026-12-18', DECEMBER), ['appended', 680]);
}));

test('two real bills with one payee, one payment that fits both: no guess, in the reading or in the copy', () => using({
  bills: [monthly('hydro', 14, 120, ITEM), monthly('water', 14, 120, { lunchMoneyRecurringIds: ['7002'] })] }, async it => {
  const live = await it.reading('2026-12-10');
  assert.ok(live.evidence);
  assert.deepEqual([hydro(live.data), undecided(live.data)], [[], ['2026-10-14 hydro+water', '2026-11-14 hydro+water']]);
  assert.deepEqual((await it.reading('2026-12-10', structuredClone(live.evidence))).data, live.data);
}));

test('paid three days late in the running period: both savers save the period that ended', () => using(LATE, async it => {
  const day = '2026-12-26', store = Atlas.archive(), live = await it.reading(day);
  assert.ok(live.evidence, 'the reading is kept');
  assert.deepEqual(live.evidence.payload.billPieces.map(row => [row.billId, row.date, row.usual, row.paid]), [['near:hydro', '2026-12-22', null, null]]);
  assert.deepEqual((await it.reading(day, structuredClone(live.evidence))).data, live.data, 'the copy gives the same picture');
  assert.equal(await surplus(live.data, '2026-12-04'), 800);
  assert.deepEqual(await it.scheduled(day, DECEMBER), ['appended', 800], 'the scheduled save');
  let server = Atlas.server(it.base, store);
  const read = async (archive = true) => { const canonical = it.day(day); return (await server.read(day, { canonical, archive })).data; };
  const first = await read();
  assert.deepEqual(closesOf(store), [['2026-12-04', 800]], 'the save after the refresh');
  const second = await read(false);
  server = Atlas.server(it.base, store);
  await read();
  assert.deepEqual(closesOf(store), [['2026-12-04', 800]], 'once');
  assert.doesNotMatch(JSON.stringify([first, second, Atlas.logged, server.codes]), /near:hydro|billPieces/, 'nothing of the answer is served or logged');
}));

// The other ways a payment stays open only because of the history. Each was live one thing and in the copy another.
// A payment by name is held on its bill while their pay period runs (Amendment 3.1), so those two are read in it: Oct 9 to 22 = 1,000 - 120 - 200.
for (const [name, shape, day, kept, held] of [
  ['paid three days late, one bill: held on it', { bills: [monthly('hydro', 14, 120)], since: [paid('2026-10-17'), ...SINCE.slice(1)] }, '2026-10-20', [['near:hydro', '2026-10-14', null, null]], ['2026-10-17 hydro 2026-10-14 3']],
  ['paid three days late, two names: held on the bill', { bills: [monthly('hydro', 14, 120), old('2026-10-01')], since: [paid('2026-10-17'), ...SINCE.slice(1)] }, '2026-10-20', [['near:hydro', '2026-10-14', null, null]], ['2026-10-17 hydro 2026-10-14 3']],
  ['two payments on the due date, one bill: neither is chosen', { bills: [monthly('hydro', 14, 120, ITEM)], since: [paid('2026-10-14'), ...SINCE] }, '2026-12-10',
    [['undecided:hydro', '2026-10-14', null, 120], ['undecided:hydro', '2026-10-14', null, 120]], null],
  ['two payments below the plan, one settles the due date: the other adds nothing to it', { bills: [monthly('hydro', 14, 120, ITEM)], since: [paid('2026-10-14', 112), paid('2026-10-14', 112), ...SINCE.slice(1)] }, '2026-12-10', [], null],
  ['pending, two names', { bills: [monthly('hydro', 14, 120, ITEM), old('2026-12-14')], since: [paid('2026-12-14', 120, { pending: true })] }, '2026-12-15', [['undecided:hydro', '2026-12-14', null, 120]], null],
]) test(name, () => using(shape, async it => {
  const live = await it.reading(day);
  assert.ok(live.evidence, 'the reading is kept');
  assert.deepEqual((live.evidence.payload.billPieces || []).filter(row => row.billId.includes(':')).map(row => [row.billId, row.date, row.usual, row.paid]), kept);
  if (held) assert.deepEqual(live.data.liveOverlay.currentPeriodActuals.transactions.filter(row => row.nearDueBillCandidate).map(row => [row.date, ...Object.values(row.nearDueBillCandidate)].join(' ')), held);
  assert.deepEqual((await it.reading(day, structuredClone(live.evidence))).data, live.data, 'the copy gives the same picture');
  // Pending: both bills are still due and one of the two is what the 120 pays: 1,000 - 240 - 200 = 560 at most.
  if (day === '2026-12-15') assert.ok(await surplus(live.data, '2026-12-04') <= 560, 'never above the hand figure: ' + await surplus(live.data, '2026-12-04'));
  else assert.equal(await surplus(live.data, day === '2026-10-20' ? '2026-10-09' : '2026-12-04'), 680);
}));

test('an altered copy is refused, an older copy without the answer still opens', () => using({}, async it => {
  const day = '2026-12-10', live = await it.reading(day), mine = copy => copy.payload.billPieces.find(row => row.billId === 'undecided:hydro');
  for (const [name, edit] of [
    ['the amount', row => { row.paid = 119; }], ['no amount', row => { row.paid = null; }], ['the due date', row => { row.date = '2026-11-14'; }], ['the bill', row => { row.billId = 'undecided:hydro-old'; }],
    ['settled instead of undecided', row => { row.billId = 'hydro'; }], ['the payment', row => { row.ids = ['600004']; }], ['the seal', row => { row.seal = 'a'.repeat(64); }],
    ['the payment\'s own amount', (row, copy) => { copy.payload.transactions.find(tx => String(tx.id) === row.ids[0]).amount = '119.00'; }],
  ]) {
    const copy = structuredClone(live.evidence); edit(mine(copy), copy);
    const { data, check } = await it.reading(day, copy);
    assert.deepEqual([data.liveOverlay.applied === true, check?.qualified === true], [false, false], 'refused after a change to ' + name);
  }
  const older = structuredClone(live.evidence);
  older.payload.billPieces = older.payload.billPieces.filter(row => row !== mine(older));
  assert.equal((await it.reading(day, older)).data.liveOverlay.applied, true);
}));

test('no request more than for a household without the old item', async () => {
  const asked = shape => using(shape, async it => { await it.reading('2026-12-10'); return it.asked.sort(); });
  assert.deepEqual(await asked({}), await asked({ bills: [monthly('hydro', 14, 120, ITEM)] }));
});
}
