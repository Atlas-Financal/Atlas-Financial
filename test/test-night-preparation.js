'use strict';
// From midnight to the bank's first delivery the balances are yesterday's (OD-068). Such a reading is told by its balances
// alone, so its rows are prepared once for the answer and once for the replay check, not also as of today and thrown away.
// Counted, and compared in full with the whole way: this same file with the short way switched off. Invented household only.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const Module = require('node:module');
const { world, date } = require('./ledger-simulator/household');
const { fetchPayload } = require('./ledger-simulator/transport');
const Live = require('../scripts/live-plan');
const Observer = require('../scripts/provider-observe');
const Memory = require('../scripts/server-observation-memory');
const StageTiming = require('../scripts/refresh-stage-timing');
const Forecast = require('../public/forecast');

const FILE = path.join(__dirname, '..', 'scripts', 'live-plan.js');
const IDENTITY = path.join(__dirname, '..', 'docs', 'connectivity', 'transaction-identity.json');
const NOON = 'T18:00:00.000Z', SHORT = 'function previousDayFromBalances(';
function compile(source) {
  const m = new Module(FILE, module);
  m.filename = FILE; m.paths = module.paths;
  m._compile(source, FILE);
  return m.exports;
}
function wholeWay() {
  const source = fs.readFileSync(FILE, 'utf8');
  assert.equal(source.split(SHORT).length, 2, 'the short way is one function');
  return compile(source.replace(SHORT, () => SHORT.replace('(', '() { return null; }\nfunction unused(')));
}

async function table(before, seen = () => {}) {
  const restore = [];
  const replace = (target, key, value) => { const own = target[key]; target[key] = value; restore.push(() => { target[key] = own; }); };
  const read = fs.readFileSync, observe = Observer.observe, fetchLive = Observer.fetchLunchMoneyLive, log = console.log, error = console.error;
  let input = null, reading = null, prepared = 0, asked = 0, lines = [];
  replace(fs, 'readFileSync', function (file, ...args) {
    return typeof file === 'string' && path.resolve(file) === IDENTITY ? JSON.stringify(input.identity) : read.call(this, file, ...args);
  });
  replace(Observer, 'resolveLiveCredential', async () => ({ source: 'env', token: 'SYNTHETIC-CREDENTIAL-CANARY' }));
  replace(Observer, 'loadLiveAccountMap', () => ({ ...input.accountMap, scope: 'live' }));
  replace(Observer, 'fetchLunchMoneyLive', async (...args) => reading ? structuredClone(reading) : fetchLive(...args));
  replace(Observer, 'observe', value => { asked++; if (value.payload.transactions?.length) prepared++; return observe(value); });
  const quiet = async work => {
    console.log = console.error = (...args) => { lines.push(args.join(' ')); };
    try { return await work(); } finally { console.log = log; console.error = error; }
  };
  // Everything one refresh tells: the document, the check with its kept evidence, each count, each log line, the stages told.
  async function serve(live, evidence) {
    prepared = asked = 0; lines = [];
    const checks = [], counts = [];
    let stages = null;
    const env = { ATLAS_LIVE_OVERLAY: 'live', ATLAS_LIVE_OVERLAY_NOW: reading.fetchedAt, [Observer.API_BASE_ENV]: 'http://127.0.0.1:9/v2' };
    const data = await quiet(() => StageTiming.run(() => live.applyForServer(structuredClone(input.data), env, {
      ...(evidence ? { evidence: structuredClone(evidence) } : {}),
      onObservation: value => checks.push(value), onCoverageDiagnostic: value => counts.push(value) }), value => { stages = value; }));
    const told = Object.keys(stages).filter(key => key !== 'providerReads' && stages[key] !== null);
    return { answer: structuredClone({ data, checks, counts, lines, told }), prepared };
  }
  async function same(label, expected, evidence) {
    const whole = await serve(before, evidence), now = await serve(Live, evidence);
    seen(label, whole.prepared, now.prepared, now.answer);
    assert.deepStrictEqual(now.answer, whole.answer, label + ': the same in every part');
    assert.deepEqual([whole.prepared, now.prepared], expected, label + ': preparations of the rows, the whole way and now');
    return now.answer;
  }
  const household = async day => {
    input = world(73, day, []); reading = null;
    const own = await fetchPayload(input.payload, day, null);
    // The long read behind the bill sheet, as on the server.
    own.amountHistory = { transactions: structuredClone(own.transactions), transactionWindow: { ...own.transactionWindow } };
    return (at = day + 1, change = () => {}) => {
      reading = structuredClone(own);
      reading.fetchedAt = date(at) + NOON;
      reading.transactionWindow.endDate = reading.amountHistory.transactionWindow.endDate = date(at);
      change(reading);
    };
  };
  const cash = (p, id) => p.accounts.find(a => String(a.id) === String(input.accountMap.mappings
    .find(m => m.canonical?.collection === 'cash' && m.canonical.id === id).providerAccountId));
  const move = (account, day) => { account.balance_last_update = date(day) + account.balance_last_update.slice(10); };
  const row = (p, extra) => ({ ...p.transactions.find(t => t.date === p.transactions.map(x => x.date).sort().at(-1) && !t.is_pending), id: 999001, ...extra });

  try {
    const D = 5, read1 = await household(D), good = answer => {
      assert.deepEqual([answer.checks[0].qualified, answer.data.meta.asOf], [true, date(D)], 'a current reading dated yesterday');
      return answer;
    };
    read1(D); const day = await same('by day', [2, 2]);
    assert.equal(asked, 2, 'by day nothing is asked besides, not even without rows');
    assert.deepEqual([day.checks[0].qualified, day.data.meta.asOf], [true, date(D)]);
    read1(); const night = good(await same('yesterday, coherent: answer and replay hit', [4, 2]));
    assert.ok(night.checks[0].evidence && night.checks[0].cashEvidenceAt, 'the replay is kept');
    assert.equal(night.counts.length, 1, 'counts are told once');
    good(await same('a restart reads the kept evidence', [2, 1], night.checks[0].evidence));
    read1(D + 1, p => { p.transactions.push(row(p, { is_pending: true, status: 'pending' })); });
    good(await same('a pending row dated yesterday', [4, 2]));
    // A bank row delivered twice on an account outside the household is counted and holds nothing.
    const map = input.accountMap, outside = { account_id: 987654, plaid_account_id: 987654 };
    input.accountMap = { ...map, mappings: [...map.mappings, { providerAccountId: '987654', atlasRole: 'household-external' }] };
    read1(D + 1, p => { p.transactions.push(row(p, outside), row(p, outside)); });
    assert.deepEqual(good(await same('a row that is counted', [4, 2])).counts, [{ 'posted-duplicate': 1 }], 'the count is told, once');
    input.accountMap = map;

    // The replay check misses, or the record has no room.
    for (const [label, change] of [['replay miss', value => { cash(value, 'chequing-a').balance = '1.00'; return value; }],
      ['no room for the replay', () => { throw Object.assign(new Error('full'), { code: 'observation-input-too-large' }); }]]) {
      read1();
      const own = Memory.sourceInputs;
      Memory.sourceInputs = value => change(own(value));
      try {
        const got = await same(label, label === 'replay miss' ? [4, 2] : [2, 1]);
        assert.equal(got.checks[0].evidence, null, label);
      } finally { Memory.sourceInputs = own; }
    }

    // Not a coherent reading of yesterday: today's way with today's refusal, no preparation more.
    const other = [
      ['one account a day behind', D, p => move(cash(p, 'chequing-b'), D - 1)],
      ['one account from today', D + 1, p => move(cash(p, 'chequing-a'), D + 1)],
      ['mixed, one two days old', D + 1, p => move(cash(p, 'chequing-b'), D - 1)],
      ['two days old', D + 2, () => {}],
      ['one balance missing', D + 1, p => { cash(p, 'chequing-b').balance = null; }],
      ['one account missing', D + 1, p => { p.accounts = p.accounts.filter(a => a !== cash(p, 'chequing-b')); }],
      ['one account twice', D + 1, p => { p.accounts.push({ ...cash(p, 'chequing-b') }); }],
      ['one balance without a time', D + 1, p => { cash(p, 'chequing-b').balance_last_update = date(D); }],
      ['one balance from the future', D + 1, p => move(cash(p, 'chequing-a'), D + 2)],
      ['two hours between two balances', D + 1, p => { const a = cash(p, 'chequing-a');
        a.balance_last_update = new Date(Date.parse(cash(p, 'chequing-b').balance_last_update) - 7200000).toISOString(); }],
      ['a row dated today', D + 1, p => { p.transactions.push(row(p, { date: date(D + 1) })); }],
      ['a row without an id', D + 1, p => { p.transactions.push(row(p, { id: null })); }],
      ['a card already read today', D + 1, p => { const debt = input.accountMap.mappings.find(m => m.canonical?.collection === 'debts');
        move(p.accounts.find(a => String(a.id) === String(debt.providerAccountId)), D + 1); }],
      ['a window that ends yesterday', D + 1, p => { p.transactionWindow.endDate = date(D); }],
      ['a pending payment at its last open age', D + 1, p => { p.transactions.push(row(p, { is_pending: true, status: 'pending',
        date: Forecast.addDays(date(D), -Observer.BILL_PAYMENT_PENDING_DAYS) })); }, true],
      // The dated rows are prepared before the gap is known; the whole way takes them over.
      ['a row twice', D + 1, p => { p.transactions.push({ ...row(p, {}), id: p.transactions[0].id }); }],
      ['pending list incomplete', D + 1, p => { p.pendingCoverage = { ...p.pendingCoverage, complete: false, truncated: true }; }],
    ];
    for (const [label, at, change, shown] of other) {
      read1(at, change);
      const whole = await serve(before);
      const got = await same(label, [whole.prepared, whole.prepared]);
      if (at === D + 1 && !shown) assert.notEqual(got.data.liveOverlay.applied && got.checks[0]?.qualified && got.data.meta.asOf === date(D)
        && got.data.liveOverlay.currentPeriodActuals.transactionCoverage === 'complete', true, label + ' is not shown as current');
    }

    // Around a payday, where the Budget opens the new period on yesterday's balances.
    let paydays = 0;
    for (let d = D + 1; d <= D + 15; d++) {
      const payday = Forecast.spendingCycle(input.data.plan, date(d + 1))?.start === date(d + 1);
      if (!payday && d % 5) continue;
      paydays += payday ? 1 : 0;
      (await household(d))();
      const got = await same(payday ? 'yesterday, on payday' : 'yesterday, day ' + d, [4, 2]);
      assert.deepEqual([got.checks[0].qualified, got.data.meta.asOf], [true, date(d)]);
    }
    assert.ok(paydays, 'a payday was read');

    // The other callers of the one freshness rule (#1718): a period close, a plain observation, a settlement.
    const read2 = await household(D);
    for (const at of [D, D + 1, D + 2]) {
      read2(at);
      for (const closingDay of [undefined, date(D)]) {
        const run = live => { try {
          return structuredClone(live.fromObservation({ data: structuredClone(input.data), payload: structuredClone(reading),
            accountMap: input.accountMap, identity: input.identity, closingDay }, { previousDayClosing: !!closingDay, periodCapture: !!closingDay }));
        } catch (e) { return e.message; } };
        assert.deepStrictEqual(await quiet(async () => run(Live)), await quiet(async () => run(before)), 'period close and observation');
      }
      const settle = async live => { const told = [];
        const got = await live.acquireSettlementForServer(structuredClone(input.data), { ATLAS_LIVE_OVERLAY: 'live' },
          { evidence: structuredClone(night.checks[0].evidence), onObservation: value => told.push(value) });
        return { got, told }; };
      assert.deepStrictEqual(await quiet(() => settle(Live)), await quiet(() => settle(before)), 'settlement');
    }
  } finally { for (const undo of restore.reverse()) undo(); }
}

module.exports = { table, compile };
if (require.main === module) table(wholeWay()).then(() => console.log(
  '  PASS  A reading dated yesterday prepares its rows once for the answer and once for the replay, and tells exactly the same'),
error => { console.error(error); process.exitCode = 1; });
