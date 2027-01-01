'use strict';
// LANE-G3 (TL ruling G3, Dec 20): the capture-on-refresh writer must not append a
// payday-transfer `actual-correction` built from a reading whose own source
// completeness is not complete. G2 refused the incomplete CLOSE on the refresh path
// (scripts/period-history-refresh-capture.js captureOnce), but the correction loop
// after it still ran: the read side (scripts/period-history-read.js) merges every
// correction into the saved close, so a saved period's served Surplus moved from a
// reading that was refused as a close (DeepSeek G2CHECK HIGH-1). Same principle,
// same predicate (`sourceCompleteness.status === 'complete'`) and the same
// refusal style as the G2 guard. Invented data only; same stubs as
// test-fix-g2-refresh-capture-incomplete.js (provider transport and PostgreSQL
// client are in-process; every product module runs unmodified, runWorker uses its
// DEFAULT buildInput Capture.inputFor, the read side is the real Read.create).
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


function sourcePayload(o) {
  return Memory.sourceInputs({
    provider: 'lunchmoney', fetchedAt: o.payload.fetchedAt,
    accounts: o.payload.plaid_accounts, categories: o.payload.categories, tags: o.payload.tags,
    transactions: o.payload.transactions,
    transactionWindow: { ...o.payload.transactionWindow, truncated: false },
    pendingCoverage: { ...o.payload.pendingCoverage, truncated: false },
  });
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

const { EventEmitter } = require('node:events');
const Read = R('scripts/period-history-read.js');
const Forecast = R('public/forecast.js');
const Operating = R('scripts/operating-answer.js');

// Invented household (the payday-sweep world of test-payday-transfer-window.js):
// biweekly $1,400 payroll on 2026-10-09 and 2026-10-23. The closed period is
// 2026-10-09..2026-10-22; the observation is read on 2026-10-27. A paired, posted
// Bills-to-savings move dated on payday (2026-10-23) is that period's closing
// Surplus (the payday+0..3 window).
const CLOSED = { start: '2026-10-09', end: '2026-10-22' };
const INCOME = 1400, PAYDAY = '2026-10-23', ASOF = '2026-10-27';
function payWorld({ payroll = true, sweep = 0, sweepDate = PAYDAY } = {}) {
  const w = H.baseWorld(ASOF);
  w.budget[0].plannedPayday = 300;
  w.transactions = [];
  if (payroll) for (const date of [CLOSED.start, PAYDAY])
    w.transactions.push(H.lm({ date, amount: -INCOME, account: 'chequing-a', category: 'Payroll', payee: 'Invented employer' }));
  if (sweep) {
    w.transactions.push(H.lm({ date: sweepDate, amount: sweep, account: 'chequing-a', category: 'Transfer', payee: 'AB987 TFR-TO ACCT' }));
    w.transactions.push(H.lm({ date: sweepDate, amount: -sweep, account: 'savings', category: 'Transfer', payee: 'AB987 TFR-FR ACCT' }));
  }
  w.accounts.find(a => a.id === 'chequing-a').value += (payroll ? INCOME : 0) - (sweep || 0);
  if (sweep) w.accounts.find(a => a.id === 'savings').value += sweep;
  H.productionOpening(w);
  const plan = H.planOf(w), payload = H.rawPayload(w), accountMap = H.accountMapOf(w), identity = H.identityOf(w), canonical = H.canonicalOf(w, plan);
  return { w, plan, payload, accountMap, identity, canonical };
}
const timed = (o, hhmm) => ({ ...o, payload: { ...o.payload, fetchedAt: ASOF + 'T' + hhmm + ':00.000Z' } });
const nowOf = o => () => new Date(Date.parse(o.payload.fetchedAt) + 60000);
async function evidenceOf(o) {
  activate(o);
  let check = null;
  await Live.applyForServer(structuredClone(o.canonical), envLive, { onObservation: v => { check = v; }, onHouseholdIdentity: () => {} });
  ok(check && check.qualified === true && check.evidence && check.evidence.payload, 'a qualified reading with replayable evidence');
  return check.evidence.payload;
}
// The refresh offer for a reading (the real worker body, default Capture.inputFor).
async function offer(o, archive, transferPeriods = []) {
  const payload = await evidenceOf(o);
  return Capture.runWorker({ canonical: o.canonical, payload, priorPostedBillReceipts: undefined, transferPeriods,
    env: envAuto, now: nowOf(o), open: async () => archive.store });
}
const rowsOf = (archive, kind) => archive.stored().filter(r => r.content.kind === kind);
const corrections = archive => rowsOf(archive, 'actual-correction');
// What the household reads for the saved period: the real read side merges the
// archive into the served history; Forecast reprints that period from it.
async function served(archive) {
  const logs = [];
  const reader = Read.create({ env: envAuto, openStore: async () => archive.store, log: l => logs.push(JSON.parse(l)), clock: () => 0, gate: { tryAcquire: () => () => {} } });
  reader.withHistory({});
  for (let i = 0; i < 400 && !logs.length; i++) await new Promise(r => setTimeout(r, 10));
  const history = reader.withHistory({}).periodHistory;
  const view = payWorld({ payroll: false });
  const live = Live.fromObservation({ data: view.canonical, payload: view.payload, accountMap: view.accountMap, identity: view.identity, periods: [] });
  const advice = Forecast.recommend(live.data.plan, Operating.asOfFrom(live.data, {}),
    { ...Operating.recommendOpts(live.data, {}), periods: [], periodHistory: history });
  const v = advice.payPeriodViews.find(x => x.start === CLOSED.start && x.end === CLOSED.end);
  ok(v, 'the served Forecast has the saved period');
  const s = v.stackSummary && v.stackSummary.surplus;
  return { amount: s ? s.amount : null, basis: s ? s.basis : null, afterBills: v.balanceAfterDeductions ?? null };
}

(async () => {
  // Hand values (rule text, not the function under test): the closed period holds one
  // $1,400 payroll and no purchase, so the formula close reads Surplus 1,400 - 0 =
  // 1,400. A paired posted sweep dated payday..payday+3 is the period's Surplus
  // instead: the first reading proves 55.50, the second reading 87.65. A reading
  // with no payroll observed has no income actual for the period: source-incomplete.
  const FORMULA = 1400, SWEEP_A = 55.5, SWEEP_B = 87.65;
  const clean = (sweep = 0, hhmm = '18:00') => timed(payWorld({ sweep }), hhmm);
  const incomplete = (sweep, hhmm = '20:00') => timed(payWorld({ payroll: false, sweep }), hhmm);

  // ---- controls: the world behaves as the hand values say ------------------
  {
    const a = newArchive();
    const first = await offer(clean(0), a);
    eq(first, { closing: 'appended', opening: 'appended' }, 'control: a clean reading saves its close and the opening');
    eq(rowsOf(a, 'closing')[0].content.sourceCompleteness.status, 'complete', 'control: the saved close is source-complete');
    eq((await served(a)).amount, FORMULA, 'control: the saved close serves the formula Surplus 1,400');
    const b = newArchive();
    await offer(clean(SWEEP_A), b);
    eq((await served(b)).amount, SWEEP_A, 'control: a saved close with a proved sweep serves 55.50');
    // the incomplete sweep reading really is source-incomplete
    const o = incomplete(SWEEP_B);
    const payload = await evidenceOf(o);
    const input = Capture.inputFor(o.canonical, payload, envAuto);
    const cand = History.captureClosing(input, { now: nowOf(o) });
    eq(cand.content.sourceCompleteness.status, 'incomplete', 'control: the no-payroll sweep reading is source-incomplete');
    const corr = History.capture({ ...input, kind: 'actual-correction', periodStart: CLOSED.start, reason: History.PAYDAY_TRANSFER_CORRECTION }, { now: nowOf(o) });
    eq([History.paydayCorrection(corr.content), History.paydayTransferAmount(corr.content), corr.content.sourceCompleteness.status],
      [true, SWEEP_B, 'incomplete'], 'control: it would build a payday correction of 87.65, itself incomplete');
  }

  // ---- A: formula close (1,400), then an incomplete reading with a sweep ---
  {
    const a = newArchive();
    await offer(clean(0, '18:00'), a);
    const before = a.revisions.length;
    eq((await served(a)).amount, FORMULA, 'A: before: 1,400');
    const res = await offer(incomplete(SWEEP_B), a);
    eq(corrections(a).length, 0, 'A: no actual-correction row was appended from the incomplete reading');
    eq(a.revisions.length, before, 'A: nothing at all was appended');
    eq((await served(a)).amount, FORMULA, 'A: the served Surplus stays 1,400');
    eq(res.closing, 'history-closing-incomplete', 'A: the refresh offer reports a refusal, not a save (retryable)');
    // a refused correction does not block a later clean one: a complete sweep reading saves its correction
    const later = await offer(clean(SWEEP_B, '21:00'), a);
    eq(later.closing, 'appended', 'A: a later complete reading with the sweep appends its correction');
    eq(corrections(a).length, 1, 'A: exactly one correction row');
    eq(corrections(a)[0].content.sourceCompleteness.status, 'complete', 'A: and it is source-complete');
    eq((await served(a)).amount, SWEEP_B, 'A: the served Surplus moves to 87.65 only from the complete reading');
  }

  // ---- B: sweep close (55.50), then an incomplete larger sweep -------------
  {
    const b = newArchive();
    await offer(clean(SWEEP_A, '18:00'), b);
    const before = b.revisions.length;
    eq((await served(b)).amount, SWEEP_A, 'B: before: 55.50');
    const res = await offer(incomplete(SWEEP_B), b);
    eq(corrections(b).length, 0, 'B: no actual-correction row from the incomplete reading');
    eq(b.revisions.length, before, 'B: nothing at all was appended');
    eq((await served(b)).amount, SWEEP_A, 'B: the served Surplus stays 55.50');
    eq(res.closing, 'history-closing-incomplete', 'B: the refresh offer reports a refusal');
    eq((await offer(clean(SWEEP_B, '21:00'), b)).closing, 'appended', 'B: a later complete larger sweep appends its correction');
    eq((await served(b)).amount, SWEEP_B, 'B: and only then the Surplus moves to 87.65');
  }

  // ---- a complete reading with a sweep still appends its correction --------
  {
    const c = newArchive();
    await offer(clean(0, '18:00'), c);
    const res = await offer(clean(SWEEP_B, '20:00'), c);
    eq(res.closing, 'appended', 'complete: the correction is appended');
    eq(corrections(c).map(r => [r.content.reason, r.content.sourceCompleteness.status, r.content.closingState]),
      [[History.PAYDAY_TRANSFER_CORRECTION, 'complete', 'complete-at-capture']], 'complete: one complete correction');
    eq((await served(c)).amount, SWEEP_B, 'complete: the served Surplus is the proved sweep');
    // same-proof duplicate rule unchanged: the same date and amount again appends nothing
    const n = c.revisions.length;
    const again = await offer(clean(SWEEP_B, '22:00'), c);
    eq(again.closing, 'already-captured', 'duplicate: the same proof again is a no-op');
    eq(c.revisions.length, n, 'duplicate: nothing appended');
    // and an incomplete reading repeating the same sweep appends nothing either
    await offer(incomplete(SWEEP_B, '23:00'), c);
    eq(c.revisions.length, n, 'duplicate: an incomplete repeat appends nothing');
    // a complete reading with a different sweep amount revises it, as before
    eq((await offer(clean(SWEEP_A, '23:30'), c)).closing, 'appended', 'revision: a complete reading with a new amount still appends');
    eq((await served(c)).amount, SWEEP_A, 'revision: and it is served');
  }

  // ---- the guard reads the CORRECTION's own completeness, not the close's ----
  // A complete reading closes 2026-10-09..2026-10-22 and holds a sweep dated 2026-10-09,
  // the payday that closed the older period 2026-09-25..2026-10-08, which the archive
  // already holds a close for. That reading has no payroll for the older period, so the
  // older period's correction is incomplete even though this reading's close is complete.
  {
    const a = newArchive();
    const olderClose = { kind: 'closing', period: { start: '2026-09-25', end: '2026-10-08', timezone: 'America/Vancouver' }, revisionId: 'older' };
    const store = Object.freeze({ ...a.store, read: async (...args) => {
      if (args[0]?.revisionId === 'older') return { content: { ...olderClose, publication: {} } };
      const list = await a.store.read(...args);
      return args.length ? list : [...list, olderClose];
    } });
    const o = timed(payWorld({ sweep: SWEEP_B, sweepDate: '2026-10-09' }), '18:00');
    const payload = await evidenceOf(o);
    const input = Capture.inputFor(o.canonical, payload, envAuto);
    const probe = History.capture({ ...input, kind: 'actual-correction', periodStart: '2026-09-25', reason: History.PAYDAY_TRANSFER_CORRECTION }, { now: nowOf(o) });
    eq([History.paydayCorrection(probe.content), probe.content.sourceCompleteness.status], [true, 'incomplete'],
      'older: the older period would get a payday correction, itself incomplete');
    const res = await Capture.runWorker({ canonical: o.canonical, payload, priorPostedBillReceipts: undefined,
      transferPeriods: [{ start: '2026-09-25', amount: SWEEP_B }], env: envAuto, now: nowOf(o), open: async () => store });
    eq(rowsOf(a, 'closing').map(r => [r.content.period.start, r.content.sourceCompleteness.status]), [[CLOSED.start, 'complete']],
      'older: this reading closes its own period, complete');
    eq(corrections(a).length, 0, 'older: the older period gets no correction from a reading incomplete for it');
    eq(res.closing, 'appended', 'older: the complete close of the current period is still reported appended');
  }

  // ---- the offer owner retries a refused correction ------------------------
  {
    const spawned = [];
    let clockMs = 1_000_000;
    const logs = [];
    const spawn = () => { const w = new EventEmitter(); w.terminate = async () => {}; w.unref = () => {}; spawned.push(w); return w; };
    const owner = Capture.create({ log: l => logs.push(l), clock: () => clockMs, spawn, gate: R('scripts/period-history-session-gate').create() });
    const request = { canonical: { plan: {} }, evidence: { payload: { x: 1 } }, env: envAuto, day: ASOF };
    eq(owner.offer(request), 'started', 'owner: first offer starts a worker');
    await new Promise(r => setImmediate(r));
    spawned[0].emit('message', { closing: 'history-closing-incomplete', opening: 'already-captured' });
    spawned[0].emit('exit', 0);
    clockMs += Capture.RETRY_MS + 1;
    eq(owner.offer(request), 'started', 'owner: the refused-correction result is not terminal; the day is offered again');
  }

  console.log('PASS fix-g3 refresh capture appends no correction from an incomplete reading (' + checks + ' checks)');
  process.exit(0);
})().catch(error => { console.error(error); process.exit(1); });
