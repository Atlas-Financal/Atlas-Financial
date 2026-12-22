'use strict';
// LANE-G (TL ruling D15, Dec 19): the scheduled period-close capture must not
// save a close built from a reading the page rejected for incomplete coverage.
// "A provisional incomplete close does not count as saved history": with no
// clean reading the close is MISSING, never provisional-and-wrong.
//
// This is the CAPTURE-Q probe reversed. CAPTURE-Q showed, on the release
// build, that scripts/period-history-auto-capture.js runOnce appended a
// provisional close (closingState provisional, sourceCompleteness incomplete,
// closeStackSurplus null) from an observation whose transaction coverage was
// incomplete; a restarted tick then answered already-captured and a later
// clean offer left the provisional close alone.
//
// Invented data only. No network, no data.json, no real database, no real
// provider token. The provider transport and the PostgreSQL client are
// in-process stubs; every product module runs unmodified, and runOnce uses
// its DEFAULT observe (live-plan applyForServer) and DEFAULT buildInput
// (Capture.inputFor), exactly as the scheduled worker does.
const Path = require('node:path'), fs = require('node:fs'), Module = require('node:module');
const assert = require('node:assert/strict');
const ROOT = Path.resolve(__dirname, '..');
let checks = 0;
const eq = (a, b, m) => { assert.deepEqual(a, b, m); checks++; };
const ok = (v, m) => { assert.ok(v, m); checks++; };

process.env.RENDER = 'true';
process.env.RENDER_GIT_COMMIT = 'a'.repeat(40);
for (const name of ['ATLAS_PERIOD_HISTORY_DATABASE_URL', 'ATLAS_PERIOD_HISTORY_CAPTURE', 'ATLAS_PERIOD_HISTORY_AUTO_CAPTURE', 'ATLAS_LIVE_OVERLAY']) delete process.env[name];
const failOffline = () => { throw new Error('offline guard: network/process call refused'); };
global.fetch = failOffline;
const FIXTURE_DIR = Path.join(require('node:os').tmpdir(), 'atlas-fix-g-fixtures');
fs.mkdirSync(FIXTURE_DIR, { recursive: true });

const state = { accountMap: null, payload: null, identity: { rules: [], billPaymentPayees: [] } };
let providerFetches = 0;
const INVENTED_PERIODS_JSON = '[]';
const bannedRe = /(?:[\\\/](?:raw|derived|snapshots|PRIVATE-QUARANTINE)(?:[\\\/]|$)|(?:^|[\\\/])data\.json$|positions\.csv$)/i;
const isIdentity = file => Path.basename(String(file)) === 'transaction-identity.json';
const isPeriods = file => Path.basename(String(file)) === 'periods.json';
const realFs = { existsSync: fs.existsSync, readFileSync: fs.readFileSync };
fs.existsSync = function (file, ...rest) {
  if (isIdentity(file) || isPeriods(file)) return true;
  if (bannedRe.test(String(file))) return false;
  return realFs.existsSync.call(fs, file, ...rest);
};
fs.readFileSync = function (file, ...rest) {
  if (isIdentity(file)) return JSON.stringify(state.identity);
  if (isPeriods(file)) return INVENTED_PERIODS_JSON;
  if (bannedRe.test(String(file))) throw Object.assign(new Error('offline fixture'), { code: 'ENOENT' });
  return realFs.readFileSync.call(fs, file, ...rest);
};
for (const op of ['openSync', 'statSync', 'lstatSync']) {
  const old = fs[op];
  fs[op] = function (file, ...args) {
    if (bannedRe.test(String(file))) throw Object.assign(new Error('offline fixture'), { code: 'ENOENT' });
    return old.call(fs, file, ...args);
  };
}
// This world is a deployed server (RENDER and RENDER_GIT_COMMIT above, no child process), and a deployed server has no
// .git folder. Hide this checkout's .git from scripts/private-period-history.js engineCommit; otherwise the product asks
// Git, the stub below refuses, and every capture reads history-engine-version-unavailable wherever .git exists.
const gitMarker = Path.join(ROOT, '.git'), realLstat = fs.lstatSync;
fs.lstatSync = function (file, ...args) {
  return Path.resolve(String(file)) === gitMarker ? undefined : realLstat.call(fs, file, ...args);
};
const origLoad = Module._load;
const observerPath = require.resolve(Path.join(ROOT, 'scripts', 'provider-observe.js'));
let providerStub = null;
Module._load = function (name, parent, isMain) {
  if (/credential/i.test(name)) return { envToken: () => true, defaultCredentialPath: failOffline, resolveLunchMoneyAccessToken: async () => ({ source: 'env', token: 'invented' }) };
  if (/^(?:node:)?(?:http|https|net|tls|child_process)$/.test(name)) return new Proxy({}, { get() { return failOffline; } });
  if (/^(?:pg|playwright)$/.test(name)) failOffline();
  if (bannedRe.test(name)) failOffline();
  let resolved = null;
  try { resolved = Module._resolveFilename(name, parent, isMain); } catch (_) { /* builtin/absent */ }
  if (resolved && resolved === observerPath && providerStub) return providerStub;
  return origLoad.call(this, name, parent, isMain);
};
const realObserver = origLoad.call(Module, observerPath, module, false);
const INVENTED_HOUSEHOLD = '4242';
providerStub = Object.freeze({
  ...realObserver,
  DEFAULT_MAP: null, LOCAL_MAP: null, MAP_PATH_ENV: 'unused',
  DEFAULT_IDENTITY: Path.join(FIXTURE_DIR, 'transaction-identity.json'),
  loadLiveAccountMap: () => structuredClone(state.accountMap),
  resolveLiveCredential: async () => ({ source: 'env', token: 'invented-token' }),
  fetchLunchMoneyLive: async (_token, _now, _days, options) => {
    providerFetches += 1;
    if (options && typeof options.onHouseholdIdentity === 'function') options.onHouseholdIdentity(INVENTED_HOUSEHOLD);
    return structuredClone(state.payload);
  },
});

const R = f => require(Path.join(ROOT, f));
const H = R('test/acceptance/harness.js');
{ // the harness hermetic-blocks public/periods.json at load; the invented file wins
  const baseExists = fs.existsSync, baseRead = fs.readFileSync;
  fs.existsSync = function (file, ...rest) { if (isPeriods(file)) return true; return baseExists.call(fs, file, ...rest); };
  fs.readFileSync = function (file, ...rest) { if (isPeriods(file)) return INVENTED_PERIODS_JSON; return baseRead.call(fs, file, ...rest); };
}
const Memory = R('scripts/server-observation-memory.js');
const Live = R('scripts/live-plan.js');
const Capture = R('scripts/period-history-refresh-capture.js');
const History = R('scripts/private-period-history.js');
const Pg = R('scripts/private-period-history-postgres.js');
const Auto = R('scripts/period-history-auto-capture.js');
const envLive = { ATLAS_LIVE_OVERLAY: 'live', ATLAS_PERIOD_HISTORY_CAPTURE: 'on' };
const envAuto = { ...envLive, ATLAS_PERIOD_HISTORY_AUTO_CAPTURE: 'on' };

// Invented world (the CAPTURE-Q world). Household: payroll $1,400 on each of
// 2026-09-25, 2026-10-09 (and 10-23 not yet), one $400 Budget, card B a $410
// purchase on 2026-10-11, and on card A a $60 purchase in USD (the coverage
// gap). Today is 2026-10-14; the closed period is 2026-09-25..2026-10-08.
const A = 'travelvisa', B = 'cashback', DAY = '2026-10-14';
function world({ date = DAY, plan = 400, cards = [A, B] } = {}) {
  const w = H.baseWorld(date);
  w.budget = [{ id: 'groceries', label: 'Groceries', class: 'essential', plannedPayday: plan, confidence: 'confirmed', from: ['Groceries'] }];
  w.accounts[0].value = 2000;
  w.categories.push({ id: 111, name: 'Credit Card Payment', exclude_from_totals: true });
  const sync = d => ({ plaid_last_successful_update: d + 'T12:00:00.000Z', status: 'active' });
  for (const a of w.accounts) a.raw = sync(date);
  w.debts = [];
  for (const [n, key] of cards.entries()) {
    const label = ['Travel', 'Cash Back', 'Emerald', 'Triangle', 'MBNA'][n];
    w.accounts.push({ id: key, providerId: 9101 + n, role: 'revolving-credit', collection: 'debts', label, value: 800, balanceDate: date, raw: sync(date) });
    w.debts.push({ id: key, label, balance: 140, limit: 5000, minPayment: 25, apr: 19.99 });
  }
  w.planPatch = p => { p.cardPurchaseCoverage = { rule: 'aggregate-per-card-per-pay-period', opening: { confirmed: true, asOf: '2026-10-09', currency: 'cad', fundingAccountId: 'chequing-a', purchases: [] }, payDownOnly: [] }; };
  for (const when of ['2026-09-25', '2026-10-09', '2026-10-23'].filter(d => d <= date))
    tx(w, 'chequing-a', -1400, { date: when, payee: 'Invented employer', category: 'Payroll' });
  return w;
}
function tx(w, key, amount, extra = {}, fields = {}) {
  const r = H.lm({ account: key, id: 95001 + w.transactions.length, providerAccountId: w.accounts.find(x => x.id === key).providerId,
    date: '2026-10-11', payee: 'Invented Market', amount, category: 'Groceries', ...extra });
  Object.assign(r, fields);
  w.transactions.push(r);
  return r;
}
function sourcePayload(o) {
  return Memory.sourceInputs({
    provider: 'lunchmoney', fetchedAt: o.payload.fetchedAt,
    accounts: o.payload.plaid_accounts, categories: o.payload.categories, tags: o.payload.tags,
    transactions: o.payload.transactions,
    transactionWindow: { ...o.payload.transactionWindow, truncated: false },
    pendingCoverage: { ...o.payload.pendingCoverage, truncated: false },
  });
}
function sample(kind, opts = {}) {
  const w = world(opts);
  tx(w, B, 410);
  if (kind === 'peerNumeric' || kind === 'peer') tx(w, A, 60, {}, { currency: 'usd' });
  if (kind === 'peer') w.transactions = w.transactions.filter(t => t.amount !== '-1400.00');
  H.productionOpening(w);
  const plan = H.planOf(w), payload = H.rawPayload(w), accountMap = H.accountMapOf(w), identity = H.identityOf(w), canonical = H.canonicalOf(w, plan);
  if (opts.time) payload.fetchedAt = opts.time;
  return { kind, w, plan, payload, accountMap, identity, canonical };
}
function activate(o) { state.accountMap = o.accountMap; state.identity = o.identity; state.payload = sourcePayload(o); }

// In-memory PostgreSQL transport behind the real store (same SQL replies as
// the CAPTURE-Q probe and ASTRA-ADMISSION pipeline.cjs).
function makeClient(revisions, claims) {
  return {
    async query(sql, v = []) {
      if (['BEGIN', 'ROLLBACK', 'COMMIT'].includes(sql)) return { command: sql, rows: [] };
      if (sql.includes('advisory_xact_lock')) return { command: 'SELECT', rows: [{ locked: true }] };
      if (sql.includes('.capture_window_claims')) {
        const key = JSON.stringify(v);
        if (claims.has(key)) return { command: 'INSERT', rowCount: 0 };
        claims.set(key, { period_start: v[0], period_end: v[1], window_start: v[2] });
        return { command: 'INSERT', rowCount: 1 };
      }
      if (sql.startsWith('SELECT sequence')) return { command: 'SELECT', rows: structuredClone(revisions) };
      if (sql.startsWith('INSERT INTO ')) { revisions.push({ sequence: v[0], revision_id: v[1], record: v[2] }); return { command: 'INSERT', rowCount: 1 }; }
      throw new Error('unexpected SQL: ' + sql.slice(0, 60));
    },
  };
}
function newArchive() {
  const claims = new Map(), revisions = [];
  const raw = Pg.createPeriodHistoryPostgresStore({ client: makeClient(revisions, claims), claims: true });
  const loss = new Set();
  const store = Object.freeze({ append: raw.append, read: raw.read, claimWindow: raw.claimWindow, retire: async () => {},
    status: () => ({ state: 'ready' }), onLoss(fn) { loss.add(fn); return () => loss.delete(fn); } });
  return { store, claims, revisions, stored: () => revisions.map(r => JSON.parse(r.record)) };
}
const closingsOf = archive => archive.stored().filter(r => r.content.kind === 'closing');

// One tick of the scheduled owner on its default observe/buildInput. `bootUtc`
// and `tickUtc` are UTC instants; 08:00 America/Vancouver (PDT) = 15:00Z.
const WINDOW_0800 = ['2026-10-14T14:59:00.000Z', '2026-10-14T15:05:00.000Z'];
const WINDOW_1200 = ['2026-10-14T18:59:00.000Z', '2026-10-14T19:05:00.000Z'];
async function scheduledTick(o, archive, [bootUtc, tickUtc]) {
  activate(o);
  const logs = [];
  let nowMs = Date.parse(bootUtc);
  const nowFn = () => new Date(Date.parse(o.payload.fetchedAt) + 60000);
  const owner = Auto.create({ env: envAuto, loadCanonical: () => o.canonical, clock: () => nowMs, log: l => logs.push(l),
    run: data => Auto.runOnce({ canonical: data.canonical, env: envAuto, period: data.period, windowStart: data.windowStart,
      openStore: async () => archive.store, now: nowFn }) });
  nowMs = Date.parse(tickUtc);
  const before = providerFetches;
  const result = await owner.tick();
  const again = await owner.tick(); // same window, same process
  return { result, again, logs, fetches: providerFetches - before, owner, setNow: ms => { nowMs = ms; } };
}
async function cleanOffer(archive, time) {
  const clean = sample('clear', { time });
  activate(clean);
  let check = null;
  await Live.applyForServer(structuredClone(clean.canonical), envLive, { onObservation: v => { check = v; }, onHouseholdIdentity: () => {} });
  ok(check && check.qualified && check.evidence && check.evidence.payload, 'the clean reading is qualified with replayable evidence');
  return Capture.runWorker({ canonical: clean.canonical, payload: check.evidence.payload, priorPostedBillReceipts: undefined, transferPeriods: [],
    env: envAuto, now: () => new Date(Date.parse(clean.payload.fetchedAt) + 60000), open: async () => archive.store });
}

const T1 = '2026-10-14T18:01:00.000Z';
const PERIOD = { start: '2026-09-25', end: '2026-10-08' };
const LOG_REFUSED = JSON.stringify({ type: 'period-history-auto-capture', closing: 'history-closing-incomplete', provider: true });
const LOG_APPENDED = JSON.stringify({ type: 'period-history-auto-capture', closing: 'appended', provider: true });

(async () => {
  // Hand values (rule text, never the function under test). The closed period
  // 2026-09-25..2026-10-08 holds one $1,400 payroll deposit (09-25; the next
  // one is 10-09, the first day of the NEXT period) and no purchase (the $410
  // and $60 purchases are dated 10-11). Surplus of the closed period by the
  // owner's period formula = 1,400 income - 0 spending = 1,400. The foreign
  // $60 purchase on card A cannot be proven in CAD, so transaction coverage is
  // incomplete and the page rejects the reading before display.
  const HAND_CLOSE_SURPLUS = 1400;

  // ---- RED on BASE: incomplete reading must not become a saved close ------
  for (const kind of ['peerNumeric', 'peer']) {
    const o = sample(kind, { time: T1 });
    eq(Auto.closedPeriod(o.canonical, DAY), PERIOD, kind + ': the scheduled period is 2026-09-25..2026-10-08');
    // What the display rule says about this very reading (same data, same
    // module the page admission uses): transaction coverage is incomplete.
    activate(o);
    let chk = null;
    const data = await Live.applyForServer(structuredClone(o.canonical), envLive, { onObservation: v => { chk = v; }, onHouseholdIdentity: () => {} });
    eq(data.liveOverlay.currentPeriodActuals.transactionCoverage, 'incomplete', kind + ': the page-side reading has incomplete transaction coverage');
    eq(Memory.completeTransactionCohort(data), false, kind + ': not a complete cohort, so the page would reject it');
    ok(chk && chk.qualified === true && chk.evidence && chk.evidence.payload, kind + ': yet it is a qualified replayable observation (the gate that let it through on BASE)');

    const archive = newArchive();
    const t = await scheduledTick(o, archive, WINDOW_0800);
    eq(t.result, 'history-closing-incomplete', kind + ': the scheduled capture refuses to save the close');
    eq(archive.revisions.length, 0, kind + ': nothing at all was appended (no provisional close)');
    eq(closingsOf(archive).length, 0, kind + ': the period has no saved close: it is MISSING, not provisional');
    eq(t.fetches, 1, kind + ': exactly one provider read for the attempt');
    eq(t.logs, [LOG_REFUSED], kind + ': the log is one fixed code line');
    eq(t.again, 'window-used', kind + ': the refused attempt spends its window (at most one attempt per window)');
    eq([...archive.claims.values()].length, 1, kind + ': one window claim');
  }

  // ---- control: a complete reading appends exactly as before -------------
  {
    const o = sample('clear', { time: T1 });
    const archive = newArchive();
    const t = await scheduledTick(o, archive, WINDOW_0800);
    eq(t.result, 'appended', 'clear: a complete reading still appends');
    eq(t.logs[0], LOG_APPENDED, 'clear: log line unchanged');
    eq(t.again, 'saved', 'clear: later ticks in the window report saved');
    const rows = closingsOf(archive);
    eq(rows.length, 1, 'clear: exactly one close');
    eq([rows[0].content.period.start, rows[0].content.period.end], [PERIOD.start, PERIOD.end], 'clear: the right period');
    eq(rows[0].content.closingState, 'complete-at-capture', 'clear: complete-at-capture');
    eq(rows[0].content.sourceCompleteness, { status: 'complete', reasons: [] }, 'clear: complete, no reasons');
    eq(rows[0].content.publication.closeStackSurplus.amount, HAND_CLOSE_SURPLUS, 'clear: close Surplus equals the hand value 1,400');
    eq(rows[0].content.publication.closeStackSurplus.trust, 'calculated', 'clear: trust calculated');
    // Once saved, a restarted process in a later window reads nothing.
    const t2 = await scheduledTick(o, archive, WINDOW_1200);
    eq([t2.result, t2.fetches], ['already-captured', 0], 'clear: restart finds the close, makes no provider read');
    eq(archive.revisions.length, 1, 'clear: still one revision');
  }

  // ---- restart after a refused attempt: the close is still missing --------
  {
    const bad = sample('peerNumeric', { time: T1 });
    const archive = newArchive();
    const t1 = await scheduledTick(bad, archive, WINDOW_0800);
    eq(t1.result, 'history-closing-incomplete', 'restart case: first attempt refused');
    // A restarted owner in the 12:00 window with the same incomplete world:
    // on BASE this answered already-captured with no provider read, because the
    // provisional close it had saved counted as history.
    const t2 = await scheduledTick(bad, archive, WINDOW_1200);
    eq(t2.result, 'history-closing-incomplete', 'restart case: still no saved close, so the next window tries again');
    eq(t2.fetches, 1, 'restart case: that is one more provider read (inside the six-a-day bound)');
    eq(archive.revisions.length, 0, 'restart case: still nothing saved');
    eq([...archive.claims.values()].map(c => c.window_start), ['2026-10-14T15:00:00.000Z', '2026-10-14T19:00:00.000Z'], 'restart case: one claim per window');
    // A later CLEAN reading in the next window DOES capture the close.
    const clean = sample('clear', { time: '2026-10-14T23:01:00.000Z' });
    const t3 = await scheduledTick(clean, archive, ['2026-10-14T22:59:00.000Z', '2026-10-14T23:05:00.000Z']);
    eq(t3.result, 'appended', 'after refusals, a later clean scheduled reading saves the close');
    eq(closingsOf(archive).map(r => [r.content.closingState, r.content.sourceCompleteness.status]), [['complete-at-capture', 'complete']], 'the saved close is the complete one');
  }

  // ---- a later CLEAN offer in the SAME window captures after a refusal ----
  {
    const bad = sample('peerNumeric', { time: T1 });
    const archive = newArchive();
    const t = await scheduledTick(bad, archive, WINDOW_0800);
    eq(t.result, 'history-closing-incomplete', 'same-window case: scheduled attempt refused');
    const offer = await cleanOffer(archive, '2026-10-14T15:10:00.000Z');
    eq(offer.closing, 'appended', 'same-window case: the clean offer saves the close (it is no longer shadowed by a provisional one)');
    eq(offer.opening, 'appended', 'same-window case: and the opening baseline as before');
    const rows = closingsOf(archive);
    eq(rows.map(r => [r.content.period.start, r.content.closingState, r.content.sourceCompleteness.status]), [[PERIOD.start, 'complete-at-capture', 'complete']], 'same-window case: the one close is complete');
    // A second scheduled run in the same window is still barred by the window claim.
    const r2 = await Auto.runOnce({ canonical: bad.canonical, env: envAuto, period: PERIOD, windowStart: '2026-10-14T15:00:00.000Z', openStore: async () => archive.store });
    eq(r2.closing, 'already-captured', 'same-window case: the scheduled path now finds the saved close');
  }

  // ---- already-captured paths unchanged ------------------------------------
  {
    // (a) a close saved before this change (provisional, from the old path) is
    // an existing row: the scheduled path still answers already-captured with
    // no provider read. This lane does not rewrite or retire old rows.
    const bad = sample('peerNumeric', { time: T1 });
    activate(bad);
    const archive = newArchive();
    const legacy = History.captureClosing(Capture.inputFor(bad.canonical, state.payload, envAuto), { now: () => new Date(Date.parse(T1) + 60000) });
    eq(legacy.content.closingState, 'provisional', 'legacy row: the product can still build a provisional candidate');
    eq((await archive.store.append({ enabled: true, candidate: legacy })).status, 'appended', 'legacy row: seeded directly through the store');
    const t = await scheduledTick(bad, archive, WINDOW_1200);
    eq([t.result, t.fetches], ['already-captured', 0], 'legacy row: already-captured, zero provider reads');
    eq(archive.revisions.length, 1, 'legacy row: not rewritten');
    // (b) the guard sits after the existing period check: a wrong period is still not-due.
    const other = await Auto.runOnce({ canonical: bad.canonical, env: envAuto, period: { start: '2026-09-11', end: '2026-09-24' },
      windowStart: '2026-10-14T23:00:00.000Z', openStore: async () => newArchive().store });
    ok(['not-due', 'history-closing-incomplete'].includes(other.closing), 'wrong period: refused either way, never appended');
    eq(other.closing === 'appended', false, 'wrong period: not appended');
  }

  // ---- refresh-capture opening behaviour is untouched ----------------------
  {
    const bad = sample('peerNumeric', { time: T1 });
    activate(bad);
    let check = null;
    await Live.applyForServer(structuredClone(bad.canonical), envLive, { onObservation: v => { check = v; }, onHouseholdIdentity: () => {} });
    const archive = newArchive();
    const res = await Capture.runWorker({ canonical: bad.canonical, payload: check.evidence.payload, priorPostedBillReceipts: undefined, transferPeriods: [],
      env: envAuto, now: () => new Date(Date.parse(T1) + 60000), open: async () => archive.store });
    eq(res.opening, 'appended', 'refresh-capture still writes the opening row from an incomplete reading (that file is not changed by this lane)');
    eq(archive.stored().filter(r => ['original', 'first-observed', 'reconstructed'].includes(r.content.kind)).length, 1, 'one opening row');
    // INFORMATION ONLY (not asserted): refresh-capture captureOnce also tries a
    // closing from this evidence; that path is outside this lane's reservation.
    console.log('INFO residual: refresh-capture closing result for the incomplete offer = ' + res.closing);
  }

  console.log('PASS fix-g capture refuses a close from an incomplete reading (' + checks + ' checks)');
  process.exit(0);
})().catch(error => { console.error(error); process.exit(1); });
