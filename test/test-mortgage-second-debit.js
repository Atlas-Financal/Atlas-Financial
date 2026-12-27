'use strict';
/* #2582: a second debit filed under Mortgage beside the planned instalment comes off once; the instalment itself, a part of it and the next one paid
 * early never do. Invented household, by hand: pay 1,000, groceries 150 (the whole plan), instalment 300 every two weeks: 550 a period, 1,100 over two.
 * Each case is read over two pay periods on the running page, the finished page, and as saved by a refresh and by the timer. A save that waits is right too.
 * `node test/test-mortgage-second-debit.js [case...]` */
const lib = require('./lib/test-admission-b-world');
const Auto = require('../scripts/period-history-auto-capture');
const Cap = require('../scripts/period-history-refresh-capture');
const Pg = require('../scripts/private-period-history-postgres');
const H = require('./acceptance/harness');
const { loadStackPage } = require('./lib/budget-page-harness');
const LENDER = 'Invented lender', LINK = 7100, STARTS = ['2026-12-18', '2027-01-01'];
const row = (date, amount, payee, category, more) => ({ account: 'chequing-a', date, amount, payee, category, ...more });
const paid = (date, amount = 300) => row(date, amount, LENDER, 'Mortgage', { recurring_id: LINK });
const bare = (date, amount = 300, payee = LENDER) => row(date, amount, payee, 'Mortgage');
const fee = (date, amount = 85, more) => row(date, amount, 'Invented fee', 'Mortgage', more);
const FIRST = paid('2026-12-22'), SECOND = paid('2027-01-05'), BOTH = [FIRST, SECOND];
const CASES = { // rows, by hand for each period (a pair: running, then finished and saved), groceries plan and spent
  // The shapes that broke the earlier rounds.
  nextearly: [[FIRST, paid('2026-12-30')], [550, 550]],
  nextearlybare: [[FIRST, bare('2026-12-30')], [550, 550]],
  split: [[paid('2026-12-22', 180), paid('2026-12-22', 120), SECOND], [550, 550]],
  splitbare: [[bare('2026-12-22', 180), bare('2026-12-23', 120), SECOND], [550, 550]],
  tenearly: [[FIRST, bare('2026-12-26')], [550, 550]],
  elevenearly: [[FIRST, paid('2026-12-25')], [550, 550]],
  returned: [[...BOTH, fee('2026-12-24'), fee('2026-12-28', -85)], [550, 550]],
  // LIMIT, as before #2582 and as in a period without an instalment: a pending debit filed under Mortgage lowers the running figure only once it
  // posts (by hand 465 on the running page too). The finished page and both saves have it.
  pending: [[...BOTH, fee('2026-12-29', 85, { until: '2027-01-02' })], [[550, 465], 550]],
  twoextras: [[...BOTH, fee('2026-12-24'), fee('2026-12-26', 35)], [430, 550]],
  plain: [[...BOTH, fee('2026-12-24')], [465, 550]],
  // An ordinary month, and what cannot be told apart from an instalment: as before.
  ordinary: [BOTH, [550, 550]],
  newlender: [[FIRST, bare('2026-12-30', 300, 'Invented bank')], [550, 550]],
  partacross: [[FIRST, bare('2026-12-30', 180), bare('2027-01-02', 120)], [550, 550]],
  nextintwo: [[FIRST, bare('2026-12-30', 180, 'Invented bank'), bare('2026-12-30', 120, 'Invented bank')], [550, 550]],
  returnedelsewhere: [[...BOTH, fee('2026-12-24'), row('2026-12-28', -85, 'Invented fee', 'Other')], [550, 550]],
  // One pot: plan 300, groceries 100 then 250. Running 1,000 - 300 - 300; finished 1,000 - 100 - 85 - 300.
  onepot: [[...BOTH, fee('2026-12-24')], [[400, 515], [400, 450]], 300, [100, 250]],
};
const add = (day, n) => new Date(Date.parse(day + 'T00:00:00Z') + n * 86400000).toISOString().slice(0, 10);
const CATS = { Groceries: 101, Payroll: 108, Mortgage: 112, Other: 117 };
function household([rows, , plan = 150, spent = [150, 150]], day, stamp) {
  const w = H.baseWorld(day);
  Object.assign(w.income[0], { amount: 1000, anchor: STARTS[0] });
  w.budget = [{ id: 'groceries', label: 'Groceries', class: 'essential', plannedPayday: plan, confidence: 'confirmed', from: ['Groceries'] }];
  w.categories = w.categories.concat([{ id: 112, name: 'Mortgage' }, { id: 117, name: 'Other' }]);
  w.accounts[0].value = 5000; w.accounts[1].value = 3000; w.accounts[2].value = 9000;
  w.bills = [];
  w.debts = [{ id: 'mortgage', label: 'Invented mortgage', structure: 'Amortizing', secured: true, balance: 50000, pending: 0, rate: 0.05, limit: null,
    interestTreatment: 'paid-in-payment', evidenceDate: day }];
  w.obligations = [{ id: 'instalment', label: 'Invented mortgage', debtId: 'mortgage', effect: 'payment', frequency: 'biweekly', anchor: FIRST.date, amount: 300,
    confidence: 'confirmed', payingAccount: 'chequing-a' }];
  w.identityRules.push({ eventId: 'instalment', payeePattern: LENDER, atlasAccountId: 'chequing-a', direction: 'debit', lunchMoneyRecurringIds: [String(LINK)] });
  const pay = [-5, -4, -3, -2, -1, 0, 1].map(n => row(add(STARTS[0], 14 * n), -1000, 'Invented employer', 'Payroll'));
  const food = STARTS.map((start, i) => row(add(start, 2), spent[i], 'Invented grocer', 'Groceries', { account: 'chequing-b' }));
  w.transactions = [...pay, ...food, ...rows].map((r, i) => ({ ...r, i })).filter(r => r.date <= day).map(({ i, until, recurring_id, category, ...r }) => {
    const pending = !!until && day < until, id = 700000 + i * 10 + (until && !pending ? 1 : 0);
    return Object.assign(H.lm({ ...r, id, pending, category: CATS[category] }), { plaidTransactionId: 'invented-' + id,
      ...(until && !pending ? { plaidPendingTransactionId: 'invented-' + (id - 1) } : {}), ...(recurring_id ? { recurring_id } : {}) });
  });
  for (const a of w.accounts) { a.balanceDate = day; a.raw = { status: 'active', balance_last_update: stamp, plaid_last_successful_update: stamp }; }
  H.productionOpening(w);
  const plan2 = H.planOf(w), payload = { ...H.rawPayload(w), fetchedAt: stamp };
  return { canonical: H.canonicalOf(w, plan2), payload, identity: H.identityOf(w), accountMap: H.accountMapOf(w) };
}
function archive() {
  const rows = [], client = { async query(sql, v = []) {
    if (['BEGIN', 'ROLLBACK', 'COMMIT'].includes(sql)) return { command: sql, rows: [] };
    if (sql.includes('advisory_xact_lock')) return { command: 'SELECT', rows: [{ locked: true }] };
    if (sql.startsWith('SELECT sequence')) return { command: 'SELECT', rows: structuredClone(rows) };
    rows.push({ sequence: v[0], revision_id: v[1], record: v[2] });
    return { command: 'INSERT', rowCount: 1 };
  } };
  return { open: async () => ({ ...Pg.createPeriodHistoryPostgresStore({ client }), claimWindow: async () => true, onLoss: () => () => {} }),
    saved(start) {
      const found = rows.map(r => (typeof r.record === 'string' ? JSON.parse(r.record) : r.record).content).find(c => c.kind === 'closing' && c.period.start === start);
      return found ? found.publication.closeStackSurplus?.amount ?? 'no figure' : 'waits';
    } };
}
async function play(c) {
  const refresh = archive(), timer = archive(), got = [];
  let control, shared;
  for (const start of STARTS) for (const [day, over] of [[add(start, 12), false], [add(start, 17), true]]) {
    const stamp = day + 'T16:00:00.000Z', o = household(c, day, stamp);
    lib.at(stamp);
    control ??= lib.controller(o);
    const result = await lib.worker(o), period = Auto.closedPeriod(o.canonical, day);
    const base = { canonical: o.canonical, env: lib.env, now: () => new Date(Date.parse(stamp) + 30000), readShared: async () => shared || null,
      buildInput: (data, payload) => ({ data, payload, accountMap: o.accountMap, identity: o.identity, periods: [] }) };
    if (over) await Auto.runOnce({ ...base, period, known: control.ctrl.closeKnown?.(o.canonical, lib.env, period.end), windowStart: stamp,
      observe: async () => ({ ...result.check, data: result.data }), openStore: timer.open });
    const page = (await control.page(result, o.canonical)).data, offer = control.offers.splice(0).at(-1);
    if (offer) await Cap.runWorker({ ...base, payload: offer.evidence.payload, priorPostedBillReceipts: offer.evidence.postedBillReceipts,
      transferPeriods: offer.transferPeriods, closeWaits: offer.closeWaits, olderCheck: offer.olderCheck, open: refresh.open });
    shared = control.mem.exportClear();
    const shown = await loadStackPage({ data: structuredClone(page) });
    got.push(shown.context().recommendation.payPeriodViews.find(v => v.start === start)?.stackSummary.surplus.amount ?? 'a dash');
    if (over) got.push(refresh.saved(start), timer.saved(start));
  }
  return got;
}
(async () => {
  const names = process.argv.length > 2 ? process.argv.slice(2) : Object.keys(CASES); let failed = 0;
  for (const name of names) {
    const want = CASES[name][1].flatMap(h => [].concat(h).length === 2 ? [h[0], h[1], h[1], h[1]] : [h, h, h, h]);
    const got = await play(CASES[name]), ok = got.every((x, i) => x === want[i] || x === 'waits');
    if (!ok) failed++;
    console.log(`  ${ok ? 'PASS' : 'FAIL'}  ${name}: running, finished, saved by a refresh, by the timer, for two periods: ${got.join(', ')}; by hand ${want.join(', ')}`);
  }
  process.exit(failed ? 1 : 0);
})().catch(e => { console.error(e.stack); process.exit(1); });
