'use strict';
// LANE-B helper (Astra admission review, TL s22 rulings 3, 4 and 6). A port of the review's own probe harness
// (W\ASTRA-ADMISSION\base.cjs and pipeline.cjs): the unmodified refresh controller and worker run in this process
// with an invented provider, identity, clock, transport and in-memory storage. Every figure is invented.
// No network, no child process, no private file: those loads throw.
const Path = require('node:path'), fs = require('node:fs'), Module = require('node:module'), assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const root = Path.resolve(__dirname, '..', '..');
const R = file => require(Path.join(root, file));
const orig = Module._load;
const banned = /(\.codex|credential|\.env\b|private-quarantine|[\\/](?:raw|derived|snapshots)(?:[\\/]|$)|(?:data|periods|balance-history)\.json$)/i;
process.env = { RENDER: 'true', RENDER_GIT_COMMIT: 'a'.repeat(40) };
const fail = () => { throw Error('offline only'); };
global.fetch = fail;
Module._load = function (name, ...args) {
  if (/credential/i.test(name)) return { envToken: () => true, defaultCredentialPath: fail };
  if (/^(?:node:)?(?:http|https|net|tls|child_process)$/.test(name)) return new Proxy({}, { get() { return fail; } });
  if (banned.test(name) || /^(?:pg|playwright)$/.test(name)) fail();
  return orig.call(this, name, ...args);
};
for (const op of ['existsSync', 'readFileSync', 'openSync', 'statSync']) {
  const old = fs[op];
  fs[op] = function (file, ...args) {
    if (banned.test(String(file))) {
      if (op === 'existsSync') return false;
      throw Object.assign(Error('offline fixture'), { code: 'ENOENT' });
    }
    return old.call(this, file, ...args);
  };
}
// The world above is a deployed server: RENDER and RENDER_GIT_COMMIT are set and no child process may run. A deployed
// server has no .git folder, so this checkout's own .git is hidden from the one place that looks for it
// (scripts/private-period-history.js engineCommit). Without this the world is half server, half checkout: the product
// asks Git, the stub above refuses, and every capture reads history-engine-version-unavailable wherever .git exists.
const gitMarker = Path.join(root, '.git'), realLstat = fs.lstatSync;
fs.lstatSync = function (file, ...args) {
  return Path.resolve(String(file)) === gitMarker ? undefined : realLstat.call(this, file, ...args);
};
const H = R('test/acceptance/harness'), Live = R('scripts/live-plan'), F = R('public/forecast');
const Memory = R('scripts/server-observation-memory'), Store = R('scripts/retained-picture-store');
const Observer = R('scripts/provider-observe'), Capture = R('scripts/period-history-refresh-capture');
const active = a => a.payPeriodViews.find(v => v.role === 'active');
const advise = d => F.recommend(d.plan, F.budgetAsOf(d), F.budgetRecommendInputs(d));
const A = 'travelvisa', B = 'cashback', day = '2026-10-14', id = '4242';
const env = { ATLAS_LIVE_OVERLAY: 'live', ATLAS_PERIOD_HISTORY_CAPTURE: 'on' };
const clock = { at: Date.parse('2026-10-14T18:00:30.000Z') };
const at = s => { clock.at = Date.parse(s); assert(Number.isFinite(clock.at)); };
const tick = () => new Promise(resolve => setImmediate(resolve));

// Income 1,400 every second Friday from 2026-09-25, one Budget row (Groceries, planned 400 per pay period),
// no other bill, mortgage, minimum or savings spending. Card B (cashback) spends 410 on groceries.
function world({ date = day, plan = 400, cards = [A, B], bank = 2000 } = {}) {
  const w = H.baseWorld(date);
  w.budget = [{ id: 'groceries', label: 'Groceries', class: 'essential', plannedPayday: plan, confidence: 'confirmed', from: ['Groceries'] }];
  w.accounts[0].value = bank;
  w.categories.push({ id: 111, name: 'Credit Card Payment', exclude_from_totals: true });
  const sync = d => ({ plaid_last_successful_update: d + 'T12:00:00.000Z', status: 'active' });
  for (const a of w.accounts) a.raw = sync(date);
  w.debts = [];
  for (const [n, key] of cards.entries()) {
    const label = ['Travel', 'Cash Back'][n];
    w.accounts.push({ id: key, providerId: 9101 + n, role: 'revolving-credit', collection: 'debts', label, value: 800, balanceDate: date, raw: sync(date) });
    w.debts.push({ id: key, label, balance: 140, limit: 5000, minPayment: 25, apr: 19.99 });
  }
  w.planPatch = p => { p.cardPurchaseCoverage = { rule: 'aggregate-per-card-per-pay-period',
    opening: { confirmed: true, asOf: '2026-10-09', currency: 'cad', fundingAccountId: 'chequing-a', purchases: [] }, payDownOnly: [] }; };
  for (const when of ['2026-09-25', '2026-10-09', '2026-10-23'].filter(d => d <= date)) {
    tx(w, 'chequing-a', -1400, { date: when, payee: 'Invented employer', category: 'Payroll' });
  }
  return w;
}
function tx(w, key, amount, extra = {}, fields = {}) {
  const r = H.lm({ account: key, id: 95001 + w.transactions.length, providerAccountId: w.accounts.find(x => x.id === key).providerId,
    date: '2026-10-11', payee: 'Invented Market', amount, category: 'Groceries', ...extra });
  Object.assign(r, fields); w.transactions.push(r); return r;
}
function observe(w, mutate = () => {}) {
  H.productionOpening(w);
  const plan = H.planOf(w), payload = H.rawPayload(w), accountMap = H.accountMapOf(w), identity = H.identityOf(w), canonical = H.canonicalOf(w, plan);
  mutate(payload, canonical);
  const { data } = Live.fromObservation({ data: canonical, payload, accountMap, identity });
  const context = { accountMap, categoryMapping: plan.budget.categories.map(c => ({ id: c.id, from: c.from, class: c.class })) };
  return { w, data, canonical, plan, payload, accountMap, identity, context };
}
// Named invented readings (the review's own kinds, plus the linked posted replacement this lane adds).
function sample(kind, opts = {}) {
  const w = world(opts);
  tx(w, B, opts.spend ?? 410);
  const credit = () => tx(w, A, -25, { pending: true, category: null, payee: 'Invented issuer' }, { id: 95100 });
  if (kind === 'distinct') {
    tx(w, A, 45, { pending: true }, { plaidTransactionId: 'p001' });
    tx(w, A, 45, {}, { plaidTransactionId: 's001' });
  }
  if (['missing', 'known'].includes(kind)) credit();
  if (['known', 'prior'].includes(kind)) tx(w, A, 60, { payee: 'Invented bakery' }, { id: 95101 });
  // A pending 60 and, later, its posted settlement naming it through the Plaid predecessor link.
  if (kind === 'pending60') tx(w, A, 60, { payee: 'Invented bakery', pending: true }, { id: 95102, plaidTransactionId: 'p060' });
  if (kind === 'posted60') tx(w, A, 60, { payee: 'Invented bakery' }, { id: 95103, plaidTransactionId: 's060', plaidPendingTransactionId: 'p060' });
  if (kind.startsWith('peer')) {
    tx(w, A, 60, {}, { currency: 'usd' });
    if (kind === 'peer') w.transactions = w.transactions.filter(t => t.amount !== '-1400.00');
  }
  if (kind === 'yesterday') {
    const prev = F.addDays(w.asOf, -1);
    for (const a of w.accounts) { a.balanceDate = prev; a.raw.plaid_last_successful_update = prev + 'T12:00:00.000Z'; }
    w.transactions = w.transactions.filter(t => t.date <= prev);
  }
  return observe(w, p => {
    if (opts.time) p.fetchedAt = opts.time;
    if (opts.bankTime) for (const a of p.plaid_accounts) a.balance_last_update = a.plaid_last_successful_update = opts.bankTime;
  });
}
function ev(payload) {
  return { schema: Memory.SCHEMA, payload: Memory.sourceInputs({ provider: 'lunchmoney', fetchedAt: payload.fetchedAt,
    accounts: payload.plaid_accounts, categories: payload.categories, tags: payload.tags, transactions: payload.transactions,
    transactionWindow: { ...payload.transactionWindow, truncated: false }, pendingCoverage: { ...payload.pendingCoverage, truncated: false } }) };
}
function load(file, subs = {}) {
  const name = Path.join(root, 'scripts', file), req = Module.createRequire(name), src = fs.readFileSync(name, 'utf8');
  const local = Object.assign(k => Object.hasOwn(subs, k) ? subs[k] : req(k), req);
  const mod = { exports: {} };
  class Clock extends Date {
    constructor(...args) { super(...(args.length ? args : [clock.at])); }
    static now() { return clock.at; }
  }
  new Function('require', 'module', 'exports', '__filename', '__dirname', 'Date', 'console', 'process', src)(local, mod, mod.exports,
    name, Path.dirname(name), Clock, { ...console, log() {} }, { env, execArgv: [], platform: process.platform });
  return mod.exports;
}
function fakeProvider(o, identity = true) {
  const payload = ev(o.payload).payload;
  if (o.large) payload.accounts[0].institution_name = 'x'.repeat(8 * 1024 * 1024); // replay capacity miss
  return { ...Observer, DEFAULT_MAP: null, LOCAL_MAP: null, DEFAULT_IDENTITY: null, MAP_PATH_ENV: 'unused',
    loadLiveAccountMap: () => structuredClone(o.accountMap), resolveLiveCredential: async () => ({ source: 'env' }),
    fetchLunchMoneyLive: async (_k, _n, _h, options) => { if (identity) options.onHouseholdIdentity(id); return structuredClone(payload); } };
}
function fakeFS(o) {
  const virtual = f => Path.basename(String(f)) === 'transaction-identity.json';
  return { ...fs, existsSync: f => virtual(f) || fs.existsSync(f),
    readFileSync: (f, ...args) => virtual(f) ? JSON.stringify(o.identity) : fs.readFileSync(f, ...args) };
}
// The release worker thread, in process: one observation through live-plan and Forecast.
async function worker(o, identity = true) {
  const provider = fakeProvider(o, identity), live = load('live-plan.js', { fs: fakeFS(o), './provider-observe.js': provider });
  return new Promise((resolve, reject) => {
    const thread = { isMainThread: false, workerData: { canonical: structuredClone(o.canonical) }, parentPort: { on() {}, postMessage(msg) {
      if (msg.error) reject(Error(msg.error)); else if (msg.data) resolve(structuredClone(msg));
    } } };
    load('server-live-refresh.js', { 'node:worker_threads': thread, './live-plan': live });
  });
}
// The release controller (main thread) with in-memory observation memory, capture offers recorded, not run.
function controller(o) {
  const mem = Memory.create(), offers = [], queue = [];
  class LocalWorker extends EventEmitter {
    // A worker that only waits for a later question (server-live-refresh.js askLast) brings no reading, so no test hands it one.
    constructor(_file, options) { super(); if (!options?.workerData?.waits) queue.push(this); }
    postMessage() {}
    async terminate() { this.emit('exit', 0); }
  }
  const retained = { ready() { return null; }, attestRestore(_key, who, current) { if (current()) mem.confirmRestored(who); },
    offer() {}, diagnosticState() { return 'test'; } };
  const ctrl = load('server-live-refresh.js', {
    'node:worker_threads': { isMainThread: true, Worker: LocalWorker },
    './server-observation-memory': { ...Memory, create: () => mem }, './provider-observe': fakeProvider(o),
    './retained-picture-store': { ...Store, create: () => retained },
    './period-history-refresh-capture': { create: () => ({ offer: r => offers.push(r) }) } });
  function finish(result, index = 0, who = id) {
    const [w] = queue.splice(index, 1); assert(w, 'expected worker');
    if (who) w.emit('message', { type: 'household-identity', accountId: who });
    w.emit('message', structuredClone(result));
    w.emit('exit', 0);
  }
  function status(canonical = o.canonical, actor = 'one') {
    let check = {}, admission;
    const data = ctrl.servePage(canonical, env, { refreshStatusOnly: true, browserActor: actor, onCheck: c => { check = c; }, onPageAdmission: a => { admission = a; } });
    return { data, admission, qualified: check.qualified, session: !!check.displayWitness?.(), retained: !!check.retained, checked: check.checkedAt };
  }
  async function page(result, canonical = o.canonical, who = id) {
    let began = false;
    ctrl.servePage(canonical, env, { forceRefresh: true, browserActor: 'one', onBackgroundRefresh: () => { began = true; } });
    assert(began); await tick(); finish(result, 0, who); await tick();
    return status(canonical);
  }
  const start = (canonical = o.canonical) => ctrl.serve(canonical, env, { forceRefresh: true });
  return { mem, offers, queue, finish, status, page, start, ctrl };
}
// What the page reads from a served packet (the browser recalculates with Forecast).
function view(data) {
  if (!data?.liveOverlay?.applied) return { applied: false };
  const v = active(advise(JSON.parse(JSON.stringify(data))));
  return { day: data.meta.asOf, start: v.start, coverage: data.liveOverlay.currentPeriodActuals?.transactionCoverage,
    scoped: data.liveOverlay.scopedCardRefresh === true, retained: !!data.liveOverlay.retainedRefresh,
    amount: v.stackSummary.surplus.amount };
}
// The release capture worker and storage adapter over in-memory SQL replies (no database).
async function capture(req, o) {
  const rows = [];
  const client = { async query(sql, v = []) {
    if (['BEGIN', 'ROLLBACK', 'COMMIT'].includes(sql)) return { command: sql, rows: [] };
    if (sql.includes('advisory_xact_lock')) return { command: 'SELECT', rows: [{ locked: true }] };
    if (sql.startsWith('SELECT sequence')) return { command: 'SELECT', rows: structuredClone(rows) };
    if (sql.startsWith('INSERT INTO ') && sql.includes('.revisions')) { rows.push({ sequence: v[0], revision_id: v[1], record: v[2] }); return { command: 'INSERT', rowCount: 1 }; }
    throw Error('unexpected query');
  } };
  const buildStore = () => R('scripts/private-period-history-postgres').createPeriodHistoryPostgresStore({ client });
  const res = await Capture.runWorker({ canonical: req.canonical, payload: req.evidence.payload, priorPostedBillReceipts: req.evidence.postedBillReceipts,
    transferPeriods: req.transferPeriods, env, now: () => new Date(Date.parse(req.evidence.payload.fetchedAt) + 60000),
    buildInput: (data, payload) => ({ data, payload, accountMap: o.accountMap, identity: o.identity, periods: [] }), open: async () => buildStore() });
  const saved = await buildStore().read();
  return { ...res, readBack: saved.map(row => [row.kind, row.period.start, row.closingState]) };
}
// Red-first reporting: every case prints its hand value beside the observed value; any miss exits 1.
function cases() {
  const results = [];
  const check = (name, got, hand, rule) => {
    const ok = JSON.stringify(got) === JSON.stringify(hand);
    results.push(ok);
    console.log(`${ok ? 'PASS' : 'FAIL'} ${name}: got ${JSON.stringify(got)}, hand ${JSON.stringify(hand)}${rule ? ' (' + rule + ')' : ''}`);
  };
  const done = () => {
    const failed = results.filter(ok => !ok).length;
    console.log(`${results.length - failed}/${results.length} passed`);
    if (failed) process.exitCode = 1;
  };
  return { check, done };
}
module.exports = { root, R, F, Memory, A, B, id, day, env, at, clock, world, tx, observe, sample, worker, controller, view, capture, cases, advise, active };
if (require.main === module) console.log('helper module for test-admission-b-*.js; runs nothing by itself');
