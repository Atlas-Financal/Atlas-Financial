'use strict';
// LANE-G2 (TL ruling G2, Dec 20): the capture-on-refresh writer must not save a
// close built from a reading whose own source completeness is not complete,
// the same rule LANE-G put in the scheduled writer (scripts/period-history-auto-capture.js
// runOnce): what was not good enough to display is not good enough to save, and
// a provisional incomplete close does not count as saved history.
//
// CAPTURE-Q showed the refresh path (period-history-refresh-capture.js
// captureOnce) appends a provisional close from a qualified but
// transaction-incomplete observation; LANE-G left it as a residual. Invented
// data only; same stubs as test-fix-g-capture-incomplete.js (provider
// transport and PostgreSQL client are in-process; every product module runs
// unmodified, runWorker uses its DEFAULT buildInput Capture.inputFor).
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
  if (kind === 'peer' || kind === 'noPayroll') w.transactions = w.transactions.filter(t => t.amount !== '-1400.00');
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


const { EventEmitter } = require('node:events');
const T1 = '2026-10-14T18:01:00.000Z';
const PERIOD = { start: '2026-09-25', end: '2026-10-08' };
const OPENINGS = ['original', 'first-observed', 'reconstructed'];
const openingsOf = archive => archive.stored().filter(r => OPENINGS.includes(r.content.kind));

// The reading the refresh path would be offered: the same applyForServer read
// the served refresh keeps as its replayable evidence.
async function evidenceOf(o) {
  activate(o);
  let check = null;
  await Live.applyForServer(structuredClone(o.canonical), envLive, { onObservation: v => { check = v; }, onHouseholdIdentity: () => {} });
  ok(check && check.qualified === true && check.evidence && check.evidence.payload, o.kind + ': a qualified reading with replayable evidence');
  return check.evidence.payload;
}
const nowOf = o => () => new Date(Date.parse(o.payload.fetchedAt) + 60000);
async function refreshOffer(o, archive) {
  const payload = await evidenceOf(o);
  return Capture.runWorker({ canonical: o.canonical, payload, priorPostedBillReceipts: undefined, transferPeriods: [],
    env: envAuto, now: nowOf(o), open: async () => archive.store });
}
const sourceOf = row => [row.content.closingState, row.content.sourceCompleteness.status];

(async () => {
  // Hand values (rule text, not the function under test), as in LANE-G: the closed
  // period 2026-09-25..2026-10-08 holds one $1,400 payroll and no purchase, so a
  // complete close reads Surplus 1,400 - 0 = 1,400. The foreign $60 USD purchase on
  // card A cannot be proved in CAD: transaction coverage is incomplete, the page
  // rejects the reading before display, and no close may be saved from it.
  const HAND_CLOSE_SURPLUS = 1400;

  // ---- RED on BASE+LANE-G: an incomplete offer must not save a close ------
  for (const kind of ['peerNumeric', 'peer']) {
    const o = sample(kind, { time: T1 });
    activate(o);
    const data = await Live.applyForServer(structuredClone(o.canonical), envLive, { onObservation: () => {}, onHouseholdIdentity: () => {} });
    eq(data.liveOverlay.currentPeriodActuals.transactionCoverage, 'incomplete', kind + ': incomplete transaction coverage (page rejects it)');
    const archive = newArchive();
    const res = await refreshOffer(o, archive);
    eq(res.closing, 'history-closing-incomplete', kind + ': the refresh path refuses to save the close');
    eq(closingsOf(archive).length, 0, kind + ': no closing row at all (the period has no saved close: MISSING, not provisional)');
    eq(res.opening, 'appended', kind + ': the opening baseline behaves as before');
    eq(openingsOf(archive).length, 1, kind + ': exactly one opening row');
    eq(archive.revisions.length, 1, kind + ': nothing else was appended');
    // The same reading offered again (the 10-minute retry): same refusal, opening already there.
    const again = await refreshOffer(o, archive);
    eq([again.closing, again.opening], ['history-closing-incomplete', 'already-captured'], kind + ': a repeat offer refuses again; the opening is a no-op');
  }
  // A reading that is source-incomplete for a reason other than transaction
  // coverage (no payroll observed: the period has no income actual) is refused
  // too. This separates "source completeness" from the page's coverage test.
  {
    const o = sample('noPayroll', { time: T1 });
    activate(o);
    const data = await Live.applyForServer(structuredClone(o.canonical), envLive, { onObservation: () => {}, onHouseholdIdentity: () => {} });
    eq(data.liveOverlay.currentPeriodActuals.transactionCoverage, 'complete', 'noPayroll: transaction coverage is COMPLETE, so the page would display it');
    const archive = newArchive();
    const res = await refreshOffer(o, archive);
    eq([res.closing, closingsOf(archive).length], ['history-closing-incomplete', 0], 'noPayroll: refused although coverage is complete, because the close itself would be incomplete');
  }
  // captureOnce directly, with a store handle (no worker wrapper).
  {
    const o = sample('peerNumeric', { time: T1 });
    const payload = await evidenceOf(o);
    const archive = newArchive();
    const input = Capture.inputFor(o.canonical, payload, envAuto);
    eq(await Capture.captureOnce({ input, store: archive.store, now: nowOf(o) }), { closing: 'history-closing-incomplete', opening: 'appended' }, 'captureOnce: fixed result codes');
  }

  // ---- controls: a complete reading saves exactly as before ----------------
  {
    const o = sample('clear', { time: T1 });
    const archive = newArchive();
    const res = await refreshOffer(o, archive);
    eq(res, { closing: 'appended', opening: 'appended' }, 'clear: complete offer saves the close and the opening');
    const rows = closingsOf(archive);
    eq(rows.map(sourceOf), [['complete-at-capture', 'complete']], 'clear: one complete-at-capture close');
    eq([rows[0].content.period.start, rows[0].content.period.end], [PERIOD.start, PERIOD.end], 'clear: the right period');
    eq(rows[0].content.publication.closeStackSurplus.amount, HAND_CLOSE_SURPLUS, 'clear: close Surplus equals the hand value 1,400');
    eq(await refreshOffer(o, archive), { closing: 'already-captured', opening: 'already-captured' }, 'clear: repeat offer is a no-op');
    // An INCOMPLETE offer after a complete close exists: the close wins, the answer stays already-captured (not a refusal).
    const bad = sample('peerNumeric', { time: '2026-10-14T19:30:00.000Z' });
    const after = await refreshOffer(bad, archive);
    eq(after.closing, 'already-captured', 'clear then incomplete: the existing close is reported already-captured');
    eq(archive.revisions.length, 2, 'clear then incomplete: nothing added');
    eq(closingsOf(archive).map(sourceOf), [['complete-at-capture', 'complete']], 'clear then incomplete: the saved close is untouched');
  }

  // ---- DeepSeek finding: a refresh-path incomplete offer must not block the scheduled guard ----
  {
    const bad = sample('peerNumeric', { time: T1 });
    const archive = newArchive();
    const res = await refreshOffer(bad, archive);
    eq(res.closing, 'history-closing-incomplete', 'order A: refresh offer refused');
    const clean = sample('clear', { time: '2026-10-14T23:01:00.000Z' });
    const t = await scheduledTick(clean, archive, ['2026-10-14T22:59:00.000Z', '2026-10-14T23:05:00.000Z']);
    eq(t.result, 'appended', 'order A: the scheduled capture with a clean reading then SAVES the close (not blocked by the refresh offer)');
    eq(closingsOf(archive).map(sourceOf), [['complete-at-capture', 'complete']], 'order A: one complete close');
  }
  {
    const bad = sample('peerNumeric', { time: T1 });
    const archive = newArchive();
    const t1 = await scheduledTick(bad, archive, WINDOW_0800);
    eq(t1.result, 'history-closing-incomplete', 'order B: scheduled attempt refused');
    const res = await refreshOffer(bad, archive);
    eq(res.closing, 'history-closing-incomplete', 'order B: refresh offer refused too');
    const clean = sample('clear', { time: '2026-10-14T23:01:00.000Z' });
    const t2 = await scheduledTick(clean, archive, ['2026-10-14T22:59:00.000Z', '2026-10-14T23:05:00.000Z']);
    eq(t2.result, 'appended', 'order B: a later clean scheduled reading saves the close');
    eq(closingsOf(archive).length, 1, 'order B: exactly one close');
    eq((await refreshOffer(clean, archive)).closing, 'already-captured', 'order B: a later clean refresh offer finds it');
  }
  {
    // order C: a clean REFRESH offer after an incomplete scheduled attempt saves it (same-window case, no claim involved).
    const bad = sample('peer', { time: T1 });
    const archive = newArchive();
    eq((await scheduledTick(bad, archive, WINDOW_0800)).result, 'history-closing-incomplete', 'order C: scheduled refused');
    const clean = sample('clear', { time: '2026-10-14T15:10:00.000Z' });
    eq((await refreshOffer(clean, archive)).closing, 'appended', 'order C: the clean refresh offer saves the close');
  }

  // ---- the refusal is retryable (not terminal) in the offer owner ----------
  {
    const spawned = [];
    let clockMs = 1_000_000;
    const logs = [];
    const spawn = () => { const w = new EventEmitter(); w.terminate = async () => {}; w.unref = () => {}; spawned.push(w); return w; };
    const owner = Capture.create({ log: l => logs.push(l), clock: () => clockMs, spawn, gate: R('scripts/period-history-session-gate').create() });
    const request = { canonical: { plan: {} }, evidence: { payload: { x: 1 } }, env: envAuto, day: '2026-10-14' };
    eq(owner.offer(request), 'started', 'owner: first offer starts a worker');
    await new Promise(r => setImmediate(r));
    spawned[0].emit('message', { closing: 'history-closing-incomplete', opening: 'appended' });
    spawned[0].emit('exit', 0);
    eq(logs.map(l => JSON.parse(l)).map(l => [l.closing, l.opening]), [['history-closing-incomplete', 'appended']], 'owner: the refusal is logged as a fixed code pair');
    eq(owner.offer(request), 'throttled', 'owner: not retried inside the 10-minute window');
    clockMs += Capture.RETRY_MS + 1;
    eq(owner.offer(request), 'started', 'owner: after the retry window the same day is offered again (a refusal never marks the day done)');
    await new Promise(r => setImmediate(r));
    spawned[1].emit('message', { closing: 'appended', opening: 'already-captured' });
    spawned[1].emit('exit', 0);
    clockMs += Capture.RETRY_MS + 1;
    eq(owner.offer(request), 'done', 'owner: once the close is saved the day is done');
  }

  console.log('PASS fix-g2 refresh capture refuses a close from an incomplete reading (' + checks + ' checks)');
  process.exit(0);
})().catch(error => { console.error(error); process.exit(1); });
