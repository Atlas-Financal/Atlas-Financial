'use strict';
// Plays a second pay day by day through the real refresh, page and both savers, on an invented household (#2509).
// It computes no expected figure. No network, no file is written.
// Main pay 1,000 every second Friday into Bills; second pay planned at `plan` on `payday`; Budget: groceries 400.
const path = require('node:path');
const ROOT = path.resolve(process.env.TIMELINE_ROOT || path.join(__dirname, '..', '..'));
const R = require('node:module').createRequire(path.join(ROOT, 'server.js'));
const lib = R('./test/lib/test-admission-b-world');
const Auto = R('./scripts/period-history-auto-capture'), Cap = R('./scripts/period-history-refresh-capture');
const Pg = R('./scripts/private-period-history-postgres'), H = R('./test/acceptance/harness');
const { loadStackPage } = R('./test/lib/budget-page-harness');

const SRC = 9010, WHO = 'Invented studio payroll', STREAM = 'amandaSalary15';
const addDays = (day, n) => new Date(Date.parse(day + 'T00:00:00Z') + n * 86400000).toISOString().slice(0, 10);
const round = v => (typeof v === 'number' && Number.isFinite(v) ? Math.round(v * 100) / 100 : null);

function archive() {
  const rows = [];
  const client = { async query(sql, v = []) {
    if (['BEGIN', 'ROLLBACK', 'COMMIT'].includes(sql)) return { command: sql, rows: [] };
    if (sql.includes('advisory_xact_lock')) return { command: 'SELECT', rows: [{ locked: true }] };
    if (sql.startsWith('SELECT sequence')) return { command: 'SELECT', rows: structuredClone(rows) };
    if (sql.startsWith('INSERT INTO ') && sql.includes('.revisions')) {
      rows.push({ sequence: v[0], revision_id: v[1], record: v[2] });
      return { command: 'INSERT', rowCount: 1 };
    }
    throw Error('unexpected query: ' + sql);
  } };
  return {
    open: async () => ({ ...Pg.createPeriodHistoryPostgresStore({ client }), claimWindow: async () => true, onLoss: () => () => {} }),
    closing: start => rows.map(r => (typeof r.record === 'string' ? JSON.parse(r.record) : r.record).content)
      .find(c => c.kind === 'closing' && c.period.start === start) || null,
  };
}

let next = 800000;
// One row of the ledger. `seen`: the first day it is on the list; `gone`: the first day it is not.
const row = (account, date, amount, payee, category, extra = {}) => ({ id: ++next, account, date, amount, payee, category, ...extra });
const pay = (date, amount, extra) => row('bills', date, -amount, WHO, 'Payroll', extra);             // the payer, straight into Bills
const atSource = (date, amount, extra) => row('source', date, -amount, WHO, 'Payroll', extra);       // the payer, into the pay account
const stranger = (date, amount, extra) => row('bills', date, -amount, 'Invented stranger', 'Payroll', extra);
const moved = (date, amount, ref = 'QX731') => [row('source', date, amount, ref ? ref + ' TFR-TO' : 'Invented move', 'Transfer'),
  row('bills', date, -amount, ref ? ref + ' TFR-FR' : 'Invented move', 'Transfer')];
const shop = (date, amount) => row('weekly', date, amount, 'Invented grocer', 'Groceries');

function household(c, day, stamp) {
  const w = H.baseWorld(day);
  w.income[0].amount = 1000; w.income[0].anchor = c.start;
  w.budget = [{ id: 'groceries', label: 'Groceries', class: 'essential', plannedPayday: 400, confidence: 'confirmed', from: ['Groceries'] }];
  w.accounts[0].value = 5000;
  w.accounts.push({ id: 'source', providerId: SRC, role: 'household-external', collection: 'cash', label: 'Invented pay account', value: 0, held: true, externalId: 'pay-source' });
  for (const [i, payday] of [c.payday, ...(c.otherPaydays || [])].entries()) {
    const id = [STREAM, 'amandaSalaryMonthEnd'][i];
    w.income.push({ id, label: 'Invented second pay', frequency: 'monthly', day: +payday.slice(8), firstDue: payday, amount: c.plan, confidence: 'confirmed' });
    w.identityRules.push({ eventId: id, direction: 'credit', atlasAccountId: 'chequing-a', transactionKind: 'transfer',
      settlesWhen: 'near-scheduled-amount-and-payday', amountToleranceDollars: 5, postingBusinessDays: 3, counterpartExternalId: 'pay-source',
      salaryReceiptPayeePatterns: [WHO] });
  }
  if (c.reserve) w.savingsPool = {}; // Savings as a reserve account, as in the live map
  w.categories.push(...(c.categories || []));
  if (c.windowStart) w.windowStart = c.windowStart(day);
  const main = [-3, -2, -1, 0, 1, 2, 3].map(n => addDays(c.start, 14 * n)).filter(d => !(c.mainLate || {})[d]).map((date, i) => ({ id: 690000 + i, account: 'bills', date, amount: -1000, payee: 'Invented employer', category: 'Payroll' }));
  w.transactions = [...main, ...c.rows.flat()].filter(r => day >= (r.seen || r.date) && !(r.gone && day >= r.gone)
    && (!w.windowStart || r.date >= w.windowStart)).map(({ seen, gone, account, ...r }) => H.lm({ ...r, originalName: r.originalName ?? r.payee,
    ...(account === 'source' ? { account: 'source', providerAccountId: SRC } : { account: { bills: 'chequing-a', weekly: 'chequing-b', savings: 'savings' }[account] }) }));
  for (const a of w.accounts) { a.balanceDate = day; a.raw = { status: 'active', balance_last_update: stamp, plaid_last_successful_update: stamp }; }
  H.productionOpening(w);
  const plan = H.planOf(w), payload = H.rawPayload(w), map = H.accountMapOf(w);
  payload.fetchedAt = stamp;
  // The pay account is known by its name for the income rule only; it is no account of the plan.
  const accountMap = { ...map, mappings: map.mappings.map(({ canonical, ...m }) => (m.externalId ? m : { canonical, ...m })) };
  return { canonical: H.canonicalOf(w, plan), payload, identity: H.identityOf(w), accountMap };
}

const incomeRows = view => (view?.income || []).filter(r => String(r.id).startsWith('amandaSalary'))
  .map(r => (r.actual == null ? 'plan ' + round(r.amount) : String(round(-r.actual)))).join(' + ') || 'none';
const shown = view => view && ({ surplus: round(view.stackSummary?.surplus?.amount), income: round(view.incomeTotal), second: incomeRows(view),
  other: round(view.otherIncome?.amount) || 0 });
const saved = (store, start) => { const p = store.closing(start)?.publication;
  return p ? { surplus: round(p.closeStackSurplus?.amount), income: round(p.incomeTotal), second: incomeRows(p) } : null; };

// c: { start (a main payday), payday, plan, rows, days }. Answers, for each day read, every period on the page and what each saver holds.
async function play(c) {
  const refresh = archive(), timer = archive(), out = [], starts = [-1, 0, 1, 2].map(n => addDays(c.start, 14 * n));
  let control, shared;
  for (const day of [...new Set(c.days)].sort()) {
    const stamp = day + 'T17:00:00.000Z', o = household(c, day, stamp), why = {};
    lib.at(stamp);
    control ??= lib.controller(o);
    const result = await lib.worker(o), period = Auto.closedPeriod(o.canonical, day);
    const base = { canonical: o.canonical, env: lib.env, now: () => new Date(Date.parse(stamp) + 30000),
      buildInput: (data, payload) => ({ data, payload, accountMap: o.accountMap, identity: o.identity, periods: [] }), readShared: async () => shared || null };
    if (period && period.start >= c.start) {
      const known = control.ctrl.closeKnown ? control.ctrl.closeKnown(o.canonical, lib.env, period.end) : undefined;
      why.timer = (await Auto.runOnce({ ...base, period, known, windowStart: stamp, observe: async () => ({ ...result.check, data: result.data }), openStore: timer.open })).closing;
    }
    const page = (await control.page(result, o.canonical)).data, offer = control.offers.splice(0).at(-1);
    if (offer) why.refresh = (await Cap.runWorker({ ...base, payload: offer.evidence.payload, priorPostedBillReceipts: offer.evidence.postedBillReceipts,
      transferPeriods: offer.transferPeriods, closeWaits: offer.closeWaits, olderCheck: offer.olderCheck, open: refresh.open })).closing;
    shared = control.mem.exportClear();
    const screen = await loadStackPage({ data: structuredClone(page) });
    const advice = screen.status() === 'rendered' ? screen.context().recommendation : null, views = advice?.payPeriodViews || [];
    const now = views.find(v => v.start <= day && v.end >= day);
    // What Bills is expected to hold at the end of the running period, by its own walk and by the plan.
    const bills = [round(advice?.defaultView?.billsAccountPeriodBalance?.amount), round(now?.plannedPeriodClose)];
    out.push({ day, asOf: page.meta?.asOf, why, bills, ...(c.full ? { page, advice, records: starts.map(s => [refresh.closing(s), timer.closing(s)]) } : {}), pages: Object.fromEntries(starts.map(s => [s, shown(views.find(v => v.start === s))])),
      refresh: Object.fromEntries(starts.map(s => [s, saved(refresh, s)])), timer: Object.fromEntries(starts.map(s => [s, saved(timer, s)])) });
  }
  return out;
}
module.exports = { play, household, row, pay, atSource, stranger, moved, shop, addDays, WHO, STREAM };
