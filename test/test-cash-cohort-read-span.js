'use strict';
const workerFree = require('./lib/worker-free');
// #1716 (adversarial read of #1695, F3): the check that the required cash balances were read together compared
// their DAYS only. Bills read in the morning before a transfer out, the spending account read late that night after
// it arrived: both carry the same household day, so they passed as one reading and the transfer was counted on one
// side only. Since OD-068 that reading stays current all the next day.
//
// Rule under test: a cohort whose required balances were read more than READ_SPAN_MINUTES apart is not one reading,
// so it is never served as current; it keeps the incumbent dated (stale-evidence) view.
//
// Invented household only (test/fixtures/budget-surface-data.js). The repository identity file is substituted in
// memory; data.json is never read. Every expected figure is worked by hand.
//
// Invented world: bills account 1,215 and spending account 160 before the transfer; at noon Pacific on Aug 19 the
// household moves 300 from bills to spending, so after it bills is 915 and spending 460.
//   true cash on hand, any time after the transfer       915 + 460 = 1,375
//   bills read before it, spending read after it        1,215 + 460 = 1,675   (the 300 counted twice)
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const threads = require('node:worker_threads');
const root = path.join(__dirname, '..');
const Fixture = require('./fixtures/budget-surface-data');

const IDENTITY = path.join(root, 'docs', 'connectivity', 'transaction-identity.json');
const realRead = fs.readFileSync;
const identity = { schema: 'atlas-provider-transaction-identity/v1', billPaymentPayees: [], rules: [
  { eventId: 'payroll', payeePattern: 'Synthetic payroll', atlasAccountId: 'chequing-a', direction: 'credit' },
  { eventId: 'mortgage', payeePattern: 'Synthetic mortgage', atlasAccountId: 'chequing-a', direction: 'debit' },
] };
function useInventedInputs() {
  fs.readFileSync = function (file, ...args) {
    if (typeof file === 'string' && path.resolve(file) === IDENTITY) return JSON.stringify(identity);
    if (typeof file === 'string' && path.resolve(file) === path.join(root, 'data.json')) throw new Error('invented observations only');
    return realRead.call(this, file, ...args);
  };
}
if (!threads.isMainThread) useInventedInputs();
const Live = require('../scripts/live-plan');
const Memory = require('../scripts/server-observation-memory');

// The stated span this suite holds the code to (the value proposed on #1716).
const READ_SPAN_MINUTES = 60;

let checks = 0;
const eq = (actual, expected, label) => { assert.deepStrictEqual(actual, expected, label); checks++; };
const quiet = async fn => { const log = console.log, error = console.error; console.log = console.error = () => {};
  try { return await fn(); } finally { console.log = log; console.error = error; } };
const env = { ATLAS_LIVE_OVERLAY: 'live', LUNCHMONEY_ACCESS_TOKEN: 'SYNTHETIC-CREDENTIAL-CANARY',
  ATLAS_LUNCHMONEY_API_BASE: 'http://127.0.0.1:9/v2',
  ATLAS_PROVIDER_ACCOUNT_MAP_JSON: JSON.stringify({ ...Fixture.map, scope: 'live' }) };
const canonical = () => {
  const data = Fixture.canonical();
  data.plan.bills = data.plan.bills.filter(row => row.id !== 'hydro');
  return data;
};
const REQUEST = '2026-08-20T18:00:00.000Z';   // Aug 20, 11:00 a.m. Pacific: the next household day
const TRANSFER_DAY = '2026-08-19';
const tx = (id, account, date, amount, payee, category = 17) => ({ id, account_id: account, date, amount, currency: 'cad',
  payee, category_id: category, is_pending: false, status: 'cleared' });
// bills (1001) and spending (1002) balances, each with its own read instant; savings (1003) read with bills.
function payload({ at = REQUEST, bills, billsAt, spending, spendingAt, transfer = true }) {
  const p = { ...Fixture.payload(), tags: [], fetchedAt: at };
  p.categories = [...p.categories, { id: 17, name: 'Transfer', is_income: false, exclude_from_totals: true }];
  p.accounts = p.accounts.map(a => ({ ...a, balance_last_update: billsAt, updated_at: billsAt }));
  p.accounts[0] = { ...p.accounts[0], balance: bills };
  p.accounts[1] = { ...p.accounts[1], balance: spending, balance_last_update: spendingAt, updated_at: spendingAt };
  if (transfer) p.transactions = [...p.transactions,
    tx(97001, 1001, '2026-08-19', 300, 'Synthetic own transfer out'),
    tx(97002, 1002, '2026-08-19', -300, 'Synthetic own transfer in')];
  return p;
}
async function evaluate(p, replayAt = p.fetchedAt) {
  let check = null;
  const served = await quiet(() => Live.applyForServer(canonical(), { ...env, ATLAS_LIVE_OVERLAY_NOW: replayAt }, {
    evidence: { schema: Memory.SCHEMA, payload: Memory.sourceInputs(p) }, onObservation: v => { check = v; } }));
  const cash = served.plan.startingCash.breakdown.filter(row => row.id === 'chequing-a' || row.id === 'chequing-b')
    .reduce((sum, row) => sum + row.value, 0);
  return { observed: !!check, qualified: !!check && check.qualified === true, cohort: Memory.completeTransactionCohort(served),
    asOf: served.meta.asOf, reason: served.liveOverlay.retainedRefresh?.attempt?.reason || served.liveOverlay.reason || null,
    observedCash: served.liveOverlay.observedCash, cashEvidenceAt: check?.cashEvidenceAt, cash };
}
const pacific = (day, hm) => { // Aug is UTC-7 for the household
  const [h, m] = hm.split(':').map(Number);
  return new Date(Date.parse(day + 'T00:00:00.000Z') + ((h + 7) * 60 + m) * 60000).toISOString();
};

const chequing = data => data.plan.startingCash.breakdown
  .filter(row => row.id === 'chequing-a' || row.id === 'chequing-b').map(row => row.value);

// Run through the real refresh worker and display selection so a rejected
// fresh reading must serve the independently seeded prior dated picture.
async function proveServedCashReadSpan() {
  const { provider, environment } = require('./test-server-observation-memory');
  const mock = await provider({ accountId: 731016 });
  const request = pacific(TRANSFER_DAY, '23:10');
  const priorDay = '2026-08-18';
  const priorAt = pacific(priorDay, '22:55');
  const lateAt = pacific(TRANSFER_DAY, '23:00');
  const earlyAt = pacific(TRANSFER_DAY, '10:00');
  const serverEnv = { ...environment(mock.base), ATLAS_LIVE_OVERLAY_NOW: request };
  const Worker = threads.Worker;
  const realNow = Date.now;
  const exits = [];
  threads.Worker = class extends Worker {
    constructor(file, options) {
      super(file, { ...options, execArgv: [...process.execArgv, '--require', __filename] });
      exits.push(workerFree(this));
    }
  };
  Date.now = () => Date.parse(request);
  const refreshPath = require.resolve('../scripts/server-live-refresh');
  const previousRefresh = require.cache[refreshPath];
  const newRefresh = () => {
    delete require.cache[refreshPath];
    return require(refreshPath);
  };
  const serve = async (refresh, answer, options) => {
    mock.payload(answer);
    const before = mock.calls.length;
    let check;
    const data = await quiet(() => refresh.serve(canonical(), serverEnv, { ...options, onCheck: value => { check = value; } }));
    await Promise.all(exits);
    return { data, check, calls: mock.calls.length - before };
  };
  try {
    // Before the two Aug 19 purchases (96.15 and 22.99) and transfer,
    // spending held 160 + 96.15 + 22.99 = 279.14. Bills held 1,215.
    const prior = payload({ at: request, bills: 1215, billsAt: priorAt, spending: 279.14,
      spendingAt: priorAt, transfer: false });
    prior.transactions = prior.transactions.filter(row => row.date <= priorDay);
    const refresh = newRefresh();
    const seed = await serve(refresh, prior, { forceRefresh: true });
    assert.deepEqual([seed.check.qualified, seed.data.meta.asOf, chequing(seed.data)],
      [true, priorDay, [1215, 279.14]], 'the preceding coherent bank reading can seed the dated view');

    // A 300 transfer leaves 915 and 460. Reading Bills before and Spending
    // after it would publish 1,215 + 460 = 1,675 instead of 915 + 460 = 1,375.
    const straddled = payload({ at: request, bills: 1215, billsAt: earlyAt, spending: 460, spendingAt: lateAt });
    // Generic record updates and request time must not replace the original
    // balance times. Both sides can have the same metadata update instant.
    for (const account of straddled.accounts) account.updated_at = lateAt;
    const held = await serve(refresh, straddled, { forceRefresh: true });
    assert.deepEqual([held.check.qualified, held.data.meta.asOf, chequing(held.data),
      held.data.liveOverlay.retainedRefresh?.attempt?.reason, held.data.refreshTrust.displayState],
      [false, priorDay, [1215, 279.14], 'stale-live-cash-evidence', 'attention-needed'],
      '#1716: a same-day transfer straddled by bank reads serves the prior dated picture');

    const cold = await serve(newRefresh(), straddled, { preferObservation: true });
    assert.deepEqual([cold.check.qualified, cold.data.liveOverlay.operatingPlan, cold.data.liveOverlay.observedCash],
      [false, 'unavailable', null], 'without a retained picture the incoherent reading stays unavailable');
    await assert.rejects(() => serve(newRefresh(), straddled, { forceRefresh: true }),
      { code: 'live-refresh-unavailable' }, 'manual Refresh with no retained picture cannot serve the incoherent reading');

    const coherent = payload({ at: request, bills: 915, billsAt: pacific(TRANSFER_DAY, '22:00'),
      spending: 460, spendingAt: lateAt });
    const current = await serve(refresh, coherent, { forceRefresh: true });
    assert.deepEqual([current.check.qualified, current.data.meta.asOf, chequing(current.data), current.data.liveOverlay.retainedRefresh],
      [true, TRANSFER_DAY, [915, 460], undefined], 'a later refresh at the 60-minute limit serves the current same-day balances');

    const replay = await serve(refresh, coherent, { preferObservation: true });
    assert.deepEqual([replay.calls, replay.check.source, replay.check.qualified, chequing(replay.data)],
      [0, 'memory', true, [915, 460]], 'same-day replay preserves the qualified source balances');
  } finally {
    for (const exit of exits) await exit;
    if (previousRefresh) require.cache[refreshPath] = previousRefresh;
    else delete require.cache[refreshPath];
    threads.Worker = Worker;
    Date.now = realNow;
    await mock.close();
  }
}

async function provePreviousDayReadSpan() {
  // 1. Control: both read at 12:55 p.m., after the transfer. One reading: current, 915 + 460 = 1,375.
  const together = await evaluate(payload({ bills: 915, billsAt: pacific('2026-08-19', '12:55'), spending: 460, spendingAt: pacific('2026-08-19', '12:55') }));
  eq([together.qualified, together.cohort, together.asOf, together.cash], [true, true, '2026-08-19', 1375],
    'control: both balances read together after the transfer: current, 915 + 460 = 1,375');

  // 2. The defect: bills read at 10:00 a.m. before the transfer (still 1,215), spending read at 11:00 p.m. after it
  //    (460). Same household day, thirteen hours apart. Served as current it would say 1,675, overstated by 300.
  const apart = await evaluate(payload({ bills: 1215, billsAt: pacific('2026-08-19', '10:00'), spending: 460, spendingAt: pacific('2026-08-19', '23:00') }));
  eq([apart.observed, apart.qualified], [true, false],
    '#1716: balances read thirteen hours apart on one day are not one reading: never a current check (it would show 1,675 for a true 1,375)');
  eq(apart.reason, 'stale-live-cash-evidence', '#1716: the cohort keeps the incumbent dated view');
  // #1863 acts only on the request day: this previous-day cohort keeps the incumbent served observation (not withheld).
  assert.notEqual(apart.observedCash, null, '#1863: a previous-day straddle keeps its incumbent observed cash');checks++;

  // 3. The same spread with nothing moving between the reads is held too: the rule cannot see what happened between
  //    them, so it does not guess. (The cost: such a cohort waits for the next sync.)
  const quiet13h = await evaluate(payload({ bills: 1215, billsAt: pacific('2026-08-19', '10:00'), spending: 160, spendingAt: pacific('2026-08-19', '23:00'), transfer: false }));
  eq(quiet13h.qualified, false, '#1716: thirteen hours apart with no transfer is still not one reading');

  // 4. The boundary: exactly the stated span apart is one reading; one minute more is not.
  const atSpan = await evaluate(payload({ bills: 915, billsAt: pacific('2026-08-19', '12:00'), spending: 460,
    spendingAt: new Date(Date.parse(pacific('2026-08-19', '12:00')) + READ_SPAN_MINUTES * 60000).toISOString() }));
  eq([atSpan.qualified, atSpan.cash], [true, 1375], 'reads exactly ' + READ_SPAN_MINUTES + ' minutes apart are one reading (1,375)');
  const overSpan = await evaluate(payload({ bills: 915, billsAt: pacific('2026-08-19', '12:00'), spending: 460,
    spendingAt: new Date(Date.parse(pacific('2026-08-19', '12:00')) + (READ_SPAN_MINUTES + 1) * 60000).toISOString() }));
  eq(overSpan.qualified, false, 'reads ' + (READ_SPAN_MINUTES + 1) + ' minutes apart are not one reading');

  // 5. Order does not matter: spending read first, bills last.
  const reversed = await evaluate(payload({ bills: 915, billsAt: pacific('2026-08-19', '23:00'), spending: 160, spendingAt: pacific('2026-08-19', '10:00') }));
  eq(reversed.qualified, false, '#1716: the spread is measured whichever account was read first');
}

async function proveSameDayReplay() {
  const at = pacific(TRANSFER_DAY, '23:10');
  const late = pacific(TRANSFER_DAY, '23:00');
  const straddled = payload({ at, bills: 1215, billsAt: pacific(TRANSFER_DAY, '10:00'), spending: 460, spendingAt: late });
  const replay = await evaluate(straddled);
  eq([replay.qualified, replay.reason, replay.observedCash], [false, 'stale-live-cash-evidence', null],
    'source retained by an earlier runtime is refused on replay when the balance times are incoherent');
  const dayOnly = payload({ at, bills: 915, billsAt: TRANSFER_DAY, spending: 460, spendingAt: late });
  const refused = await evaluate(dayOnly);
  eq([refused.qualified, refused.reason, refused.observedCash], [false, 'stale-live-cash-evidence', null],
    'a date-only same-day balance cannot prove a read span');
}

async function proveCashExistedAtAcquisition() {
  const morning = pacific(TRANSFER_DAY, '09:00');
  const laterReplay = pacific(TRANSFER_DAY, '20:00');
  const read = (billsAt, spendingAt) => evaluate(payload({ at: morning, bills: 600, spending: 400,
    billsAt, spendingAt, transfer: false }), laterReplay);

  const early = await read(pacific(TRANSFER_DAY, '08:00'), pacific(TRANSFER_DAY, '08:10'));
  eq([early.qualified, early.cash, early.cashEvidenceAt], [true, 1000, pacific(TRANSFER_DAY, '08:10')],
    'a morning acquisition retains its original observed sum and bank instant on evening replay');
  const equal = await read(morning, '2026-08-19T09:00:00.000-07:00');
  eq([equal.qualified, equal.cash, equal.cashEvidenceAt], [true, 1000, morning],
    'a bank reading exactly at acquisition qualifies across equivalent UTC offsets');
  const future = await read(pacific(TRANSFER_DAY, '18:00'), pacific(TRANSFER_DAY, '18:10'));
  eq([future.qualified, future.observedCash, future.cashEvidenceAt], [false, null, undefined],
    '#1871: an evening replay cannot qualify evening balances from a morning acquisition');
  const mixed = await read(morning, '2026-08-19T09:00:00.001-07:00');
  eq([mixed.qualified, mixed.observedCash, mixed.cashEvidenceAt], [false, null, undefined],
    'one spending account one millisecond after acquisition withholds the whole reading');

  // The direct observation path also feeds period-close writers. Its incumbent
  // accepts date-only cash (a reading time that is merely unproven, not provably
  // straddled — #1863 withholds only the provable straddle for every caller),
  // but a date-only sibling cannot hide a known future time.
  const direct = p => Live.fromObservation({ data: canonical(), payload: p, accountMap: Fixture.map, identity }).data;
  const dateOnly = payload({ at: morning, bills: 600, billsAt: TRANSFER_DAY,
    spending: 400, spendingAt: TRANSFER_DAY, transfer: false });
  eq(chequing(direct(dateOnly)), [600, 400], 'the direct observation keeps its date-only cash behavior');
  const futureSibling = structuredClone(dateOnly);
  futureSibling.accounts[1].balance_last_update = pacific(TRANSFER_DAY, '18:10');
  for (const accounts of [futureSibling.accounts, [...futureSibling.accounts].reverse()]) {
    assert.throws(() => direct({ ...futureSibling, accounts }), /stale-live-cash-evidence/,
      'a known future reading is rejected in either order alongside a date-only balance');
  }

  // #1863 (review of the first repair): a date-only sibling cannot mask a straddle
  // that the known instants already prove. Savings is the third required balance.
  // Acquired after every instant so the acquisition refusal cannot stand in for the span rule.
  const lateAt = pacific(TRANSFER_DAY, '23:00');
  const acquired = pacific(TRANSFER_DAY, '23:30');
  const withDateOnlySavings = base => {
    const next = structuredClone(base);
    next.accounts[2] = { ...next.accounts[2], balance_last_update: TRANSFER_DAY, updated_at: TRANSFER_DAY };
    return next;
  };
  const masked = withDateOnlySavings(payload({ at: acquired, bills: 1215, billsAt: pacific(TRANSFER_DAY, '10:00'),
    spending: 460, spendingAt: lateAt }));
  for (const accounts of [masked.accounts, [...masked.accounts].reverse()]) {
    assert.throws(() => direct({ ...masked, accounts }), /stale-live-cash-evidence/,
      'a date-only third balance does not hide two known instants thirteen hours apart (direct observation)');
  }
  const maskedPage = await evaluate(masked);
  eq([maskedPage.qualified, maskedPage.reason], [false, 'stale-live-cash-evidence'],
    'a date-only third balance does not hide a proven straddle from the page either');
  // Known instants that do not prove a straddle keep the incumbent split: the direct path
  // accepts the merely unproven reading, the page still withholds it.
  const unproven = withDateOnlySavings(payload({ at: acquired, bills: 600, billsAt: pacific(TRANSFER_DAY, '22:30'),
    spending: 400, spendingAt: lateAt, transfer: false }));
  eq(chequing(direct(unproven)), [600, 400], 'known instants within the span beside a date-only sibling keep the direct incumbent');
  eq((await evaluate(unproven)).qualified, false, 'the page still withholds a merely unproven same-day reading');
}

module.exports = { proveServedCashReadSpan };

if (require.main === module) {
  (async () => {
    useInventedInputs();
    try {
      await proveCashExistedAtAcquisition();
      await proveServedCashReadSpan();
      await provePreviousDayReadSpan();
      await proveSameDayReplay();
    } finally {
      fs.readFileSync = realRead;
    }
    console.log('PASS required cash balances read together (#1716): served controls and ' + checks + ' source checks');
  })().catch(error => { console.error(error); process.exitCode = 1; });
}
