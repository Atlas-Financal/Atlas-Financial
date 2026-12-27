'use strict';
const path = require('path');
const R = require('module').createRequire(path.resolve(__dirname, '../server.js'));

const { world, tx, worker, controller, at, id, env, active, F, A, B } = R('./test/lib/test-admission-b-world');
const Auto = R('./scripts/period-history-auto-capture');
const Cap = R('./scripts/period-history-refresh-capture');
const Pg = R('./scripts/private-period-history-postgres');
const H = R('./test/acceptance/harness');
const { loadStackPage } = R('./test/lib/budget-page-harness');

const D = k => new Date(Date.UTC(2026, 11, k)).toISOString().slice(0, 10);
const stamp = (k, h = 8) => new Date(Date.UTC(2026, 11, k, 7) + Math.round(h * 3600000)).toISOString();
function archive() {
  const rows = [];
  const client = {
    async query(sql, v = []) {
      if (['BEGIN', 'ROLLBACK', 'COMMIT'].includes(sql)) return { command: sql, rows: [] };
      if (sql.includes('advisory_xact_lock')) return { command: 'SELECT', rows: [{ locked: true }] };
      if (sql.startsWith('SELECT sequence')) return { command: 'SELECT', rows: structuredClone(rows) };
      if (sql.startsWith('INSERT INTO ') && sql.includes('.revisions')) {
        rows.push({ sequence: v[0], revision_id: v[1], record: v[2] });
        return { command: 'INSERT', rowCount: 1 };
      }
      throw Error('unexpected query: ' + sql);
    },
  };
  return {
    rows,
    open: async () => ({
      ...Pg.createPeriodHistoryPostgresStore({ client }),
      claimWindow: async () => true,
      onLoss: () => () => {},
    }),
    saved: () => rows.map(row => typeof row.record === 'string' ? JSON.parse(row.record) : row.record)
      .map(row => row.content).filter(c => c.kind === 'closing')
      .map(c => [c.period.start, c.publication.closeStackSurplus.amount]),
  };
}

async function runScenario(name, setup, {
  days = [30, 31, 32, 35],
  hour = 8,
  pay = 1000,
  planBudget = 400,
  bank = 5000,
  cards = [A, B],
  noDefaultPay = false,

} = {}) {
  let c, ar = archive(), au = archive(), steps = [], shared;
  const periodStarts = [D(18), D(32), D(46)];
  for (const k of days) {
    const t = stamp(k, hour), date = D(k);
    const w = world({ date, plan: planBudget, bank, cards });
    w.transactions = [];
    w.income[0].amount = pay;
    w.identityRules[0].earlyPayrollNote = true;
    const patch = w.planPatch;
    w.planPatch = p => {
      patch(p);
      p.cardPurchaseCoverage.opening.asOf = D(18);
    };
    const cash = 'chequing-a';
    if (!noDefaultPay) {
      for (let n = -52; n <= k; n += 14) {
        tx(w, cash, -pay, { date: D(n), payee: 'Invented employer', category: 'Payroll' });
      }
    }
    for (const a of w.accounts) {
      a.balanceDate = date;
      a.raw.balance_last_update = a.raw.plaid_last_successful_update = t;
    }
    const post = setup ? setup(w, k, cash, { D, stamp, tx, H }) : null;
    H.productionOpening(w);
    const plan = H.planOf(w), payload = H.rawPayload(w);
    payload.fetchedAt = t;
    const o = { canonical: H.canonicalOf(w, plan), payload, identity: H.identityOf(w), accountMap: H.accountMapOf(w) };
    if (typeof post === 'function') post(o, k);
    at(t);
    c ??= controller(o);
    const r = await worker(o);
    const period = Auto.closedPeriod(o.canonical, date);
    const base = {
      canonical: o.canonical, env,
      now: () => new Date(Date.parse(t) + 30000),
      buildInput: (data, pl) => ({ data, payload: pl, accountMap: o.accountMap, identity: o.identity, periods: [] }),
      readShared: async () => shared || null,
    };
    const auto = k > 31 && Auto.slotAt(Date.parse(t))
      ? await Auto.runOnce({ ...base, period, known: c.ctrl.closeKnown(o.canonical, env, period.end), windowStart: t, observe: async () => ({ ...r.check, data: r.data }), openStore: au.open })
      : null;
    const p = (await c.page(r, o.canonical)).data;
    const req = c.offers.splice(0).at(-1);
    const rr = req
      ? await Cap.runWorker({ ...base, payload: req.evidence.payload, priorPostedBillReceipts: req.evidence.postedBillReceipts, transferPeriods: req.transferPeriods, closeWaits: req.closeWaits, open: ar.open })
      : null;
    shared = c.mem.exportClear();
    const page = await loadStackPage({ data: structuredClone(p) });
    const views = page.context().recommendation.payPeriodViews;
    steps.push(views.filter(v => periodStarts.includes(v.start)).map(v => [v.start, v.stackSummary.surplus.amount]));
  }
  return { name, steps, timer: au.saved(), refresh: ar.saved() };
}
function setupVisa(w, min = 60, closeDay = 5) {
  const d = w.debts.find(x => x.id === A);
  if (d) Object.assign(d, { label: 'Travel Visa', structure: 'Revolving', secured: false, balance: 500, minPayment: min, statementCloseDay: closeDay });
  const a = w.accounts.find(x => x.id === A);
  if (a) a.label = 'Travel Visa';
  (w.obligations ||= []).push({
    id: 'visa-min', label: 'Travel Visa Minimum', debtId: A, effect: 'payment', amount: min, day: 28, frequency: 'monthly',
    accountId: 'chequing-a', payingAccount: 'chequing-a', confidence: 'confirmed',
  });
}

function setupMbna(w, min = 60, closeDay = 5) {
  const d = w.debts.find(x => x.id === 'mbna');
  if (d) Object.assign(d, { label: 'MBNA', structure: 'Revolving', secured: false, balance: 500, minPayment: min, statementCloseDay: closeDay });
  const a = w.accounts.find(x => x.id === 'mbna');
  if (a) a.label = 'MBNA';
  (w.obligations ||= []).push({
    id: 'mbna-min', label: 'MBNA Minimum', debtId: 'mbna', effect: 'payment', amount: min, day: 28, frequency: 'monthly',
    accountId: 'chequing-a', payingAccount: 'chequing-a', confidence: 'confirmed',
  });
  const orig = w.planPatch;
  w.planPatch = p => {
    orig(p);
    p.cardPurchaseCoverage.payDownOnly = ['mbna'];
  };
}

async function main() {
  const cases = [];

  // Hand Dec 18-31: 1000 - 150 = 850 (60 repays prior purchase and satisfies min).
  cases.push(await runScenario('2525-visa-prior80buy-60min', (w, k, cash) => {
    setupVisa(w, 60, 5);
    const orig = w.planPatch;
    w.planPatch = p => { orig(p); p.cardPurchaseCoverage.opening.asOf = D(4); };
    tx(w, A, 80, { date: D(10), payee: 'Invented Prior Shop', category: 'Groceries' });
    tx(w, cash, 150, { date: D(20), payee: 'Invented Grocer', category: 'Groceries' });
    if (k >= 22) {
      tx(w, cash, 60, { date: D(22), payee: 'TD VISA PAYMENT', category: 111, notes: 'Travel Visa' });
      tx(w, A, -60, { date: D(22), payee: 'PAYMENT THANK YOU', category: 111 });
    }
  }, { days: [22, 32, 35], pay: 1000, planBudget: 150, cards: [A] }));

  // 6. Pay-down card (MBNA): 100 purchase on card + 50 on chequing (=150 Budget), min 60 due Dec 28, Bills pays 60 Dec 22 (with receipt).
  // Hand: 1000 - 150 = 850.
  cases.push(await runScenario('2525-mbna-100buy-60min', (w, k, cash) => {
    setupMbna(w, 60, 5);
    tx(w, cash, 50, { date: D(20), payee: 'Invented Grocer', category: 'Groceries' });
    tx(w, 'mbna', 100, { date: D(20), payee: 'Invented Market', category: 'Groceries' });
    if (k >= 22) {
      tx(w, cash, 60, { date: D(22), payee: 'MBNA PAYMENT', category: 111, notes: 'MBNA' });
      tx(w, 'mbna', -60, { date: D(22), payee: 'PAYMENT THANK YOU', category: 111 });
    }
  }, { days: [22, 32, 35], pay: 1000, planBudget: 150, cards: ['mbna'] }));
  // Both purchases are already budgeted. The 60 pays for purchases and meets the minimum.
  const right = 1000 - 150;
  const amounts = cases.map(c => [...c.steps, c.refresh, c.timer].map(rows => rows.find(([start]) => start === D(18))?.[1]));
  console.log(amounts);
  require('node:assert/strict').deepEqual(amounts, cases.map(() => Array(5).fill(right)));
}
if (require.main === module) main().catch(error => { console.error(error); process.exitCode = 1; });
module.exports = { runScenario, setupVisa, setupMbna, A, B, D, tx };
