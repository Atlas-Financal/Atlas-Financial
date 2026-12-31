'use strict';
/* #2622: money moved between the household's own accounts is no spending when the bank's five-character reference stands on both sides
 * for exactly opposite amounts. The bank posts nothing on a weekend or on its holidays, so the second side can carry the next business
 * day: sent Thursday December 24, received Monday 28; sent Thursday December 31, received Saturday January 2 or Monday 4.
 * Invented household: pay 2,000 on December 18 and January 1, one Budget of 300, no bills, minimums or goals. By hand:
 *   the move alone:           running 2,000 - 300 = 1,700, finished and saved 2,000
 *   with 100 spent as well:   running 2,000 - 300 = 1,700, finished and saved 2,000 - 100 = 1,900
 *   500 that nothing proves:  running, finished and saved 2,000 - 500 = 1,500
 * Finished is read on the page, in the save by the refresh and in the save by the timer.
 * `node test/test-own-transfer-across-holiday.js` */
const assert = require('node:assert/strict');
const { R, F, world, tx, observe, worker, controller, at, env, cases } = require('./lib/test-admission-b-world');
const Auto = R('scripts/period-history-auto-capture'), Refresh = R('scripts/period-history-refresh-capture');
const Postgres = R('scripts/private-period-history-postgres');
const { loadStackPage } = require('./lib/budget-page-harness');

const DEC = '2026-12-18', JAN = '2027-01-01', PAYDAYS = ['2026-10-09', '2026-10-23', '2026-11-06', '2026-11-20', '2026-12-04', DEC, JAN, '2027-01-15'];

// The ledger as it stands on one day: every row dated up to it.
function reading(day, rows) {
  const w = world({ date: day, cards: [], plan: 300, bank: 6900 }), stamp = day + 'T16:00:00.000Z', patch = w.planPatch;
  w.savingsPool = {}; w.transactions = []; w.income[0].amount = 2000;
  w.planPatch = plan => { patch(plan); plan.cardPurchaseCoverage.opening.asOf = DEC; };
  for (const date of PAYDAYS.filter(d => d <= day)) tx(w, 'chequing-a', -2000, { date, category: 'Payroll', payee: 'Invented employer' });
  // A bank row keeps its id from one reading to the next.
  rows.forEach(([date, account, amount, payee, category = null], i) => { if (date <= day) tx(w, account, amount, { date, category, payee }, { id: 96001 + i }); });
  return observe(w, payload => { payload.fetchedAt = stamp; });
}
function archive() {
  const rows = [], client = { async query(sql, values = []) {
    if (['BEGIN', 'ROLLBACK', 'COMMIT'].includes(sql)) return { command: sql, rows: [] };
    if (sql.includes('advisory_xact_lock')) return { command: 'SELECT', rows: [{ locked: true }] };
    if (sql.startsWith('SELECT sequence')) return { command: 'SELECT', rows: structuredClone(rows) };
    if (sql.startsWith('INSERT INTO ') && sql.includes('.revisions')) {
      rows.push({ sequence: values[0], revision_id: values[1], record: values[2] });
      return { command: 'INSERT', rowCount: 1 };
    }
    throw Error('unexpected query');
  } }, store = Postgres.createPeriodHistoryPostgresStore({ client });
  return { open: async () => ({ ...store, claimWindow: async () => true, onLoss: () => () => {} }),
    saved: async start => (await store.read({ withRecords: true })).filter(row => row.kind === 'closing' && row.period.start === start)
      .map(row => row.record.content.publication.closeStackSurplus.amount) };
}
// [running page, finished page, saved by the refresh, saved by the timer] of one period.
async function places(start, running, finished, rows) {
  const refresh = archive(), timer = archive(), shown = [];
  let browser;
  for (const day of [running, finished]) {
    const o = reading(day, rows), stamp = o.payload.fetchedAt;
    at(stamp);
    browser ??= controller(o);
    const observed = await worker(o), base = { canonical: o.canonical, env, now: () => new Date(Date.parse(stamp) + 30000),
      buildInput: (data, payload) => ({ data, payload, accountMap: o.accountMap, identity: o.identity, periods: [] }),
      readShared: async () => browser.mem.exportClear() || null };
    if (day === finished) {
      const period = Auto.closedPeriod(o.canonical, day);
      assert.equal(period.start, start);
      await Auto.runOnce({ ...base, period, known: browser.ctrl.closeKnown(o.canonical, env, period.end), windowStart: stamp,
        observe: async () => ({ ...observed.check, data: observed.data }), openStore: timer.open });
    }
    const page = await loadStackPage({ data: (await browser.page(observed, o.canonical)).data });
    assert.equal(page.status(), 'rendered');
    shown.push(page.context().recommendation.payPeriodViews.find(view => view.start === start).stackSummary.surplus.amount);
    const offer = browser.offers.splice(0).at(-1);
    if (offer) await Refresh.runWorker({ ...base, payload: offer.evidence.payload, priorPostedBillReceipts: offer.evidence.postedBillReceipts,
      closeWaits: offer.closeWaits, transferPeriods: offer.transferPeriods, open: refresh.open });
  }
  return [...shown, ...await refresh.saved(start), ...await timer.saved(start)];
}

const BILLS = 'chequing-a', WEEKLY = 'chequing-b', SAVINGS = 'savings';
const sent = (date, amount = 500, ref = 'AB123', from = BILLS) => [date, from, amount, ref + ' TFR-TO 7000004'];
const got = (date, amount = 500, ref = 'AB123', to = SAVINGS) => [date, to, -amount, ref + ' TFR-FR 7000001'];
const food = ['2026-12-22', WEEKLY, 100, 'Invented grocer', 'Groceries'];
// Read on its last day too, so that nothing can have gone unseen (scripts/period-open-rows.js).
const december = (rows, running = '2026-12-31') => places(DEC, running, '2027-01-04', rows);
const january = rows => places(JAN, '2027-01-14', '2027-01-18', rows);
const all = (running, finished) => [running, finished, finished, finished];

(async () => {
  const { check, done } = cases();
  check('sent December 24, received Monday 28', await december([sent('2026-12-24'), got('2026-12-28')]), all(1700, 2000));
  check('received December 24, sent Monday 28', await december([got('2026-12-24'), sent('2026-12-28')]), all(1700, 2000));
  check('sent December 24, received Tuesday 29 (Boxing Day is kept on Monday 28)', await december([sent('2026-12-24'), got('2026-12-29')]), all(1700, 2000));
  check('Savings to Bills, the receipt filed as income', await december([sent('2026-12-24', 500, 'AB123', SAVINGS),
    [...got('2026-12-28', 500, 'AB123', BILLS), 'Income']]), all(1700, 2000));
  // Across the payday: neither period carries the 500. On December 31 itself only one side exists and proves nothing yet: 2,000 - 100 - 500 = 1,400.
  for (const [name, day] of [['Saturday January 2', '2027-01-02'], ['Monday January 4', '2027-01-04']]) {
    const rows = [food, sent('2026-12-31'), got(day)];
    check(`sent December 31, received ${name}: December`, await december(rows), all(1400, 1900));
    check(`sent December 31, received ${name}: January`, await january(rows), all(1700, 2000));
  }
  check('two moves of the same amount, each with its reference', await december([sent('2026-12-24'), got('2026-12-28'),
    sent('2026-12-24', 500, 'CD456'), got('2026-12-28', 500, 'CD456')]), all(1700, 2000));
  check('sent December 24, returned December 30 under the same reference', await december([sent('2026-12-24'), got('2026-12-28'),
    sent('2026-12-30', 500, 'AB123', SAVINGS), got('2026-12-30', 500, 'AB123', BILLS)]), all(1700, 2000));
  check('a pair a day apart is not undone by its reference on another row after the holiday', await december([sent('2026-12-23'), got('2026-12-24'),
    got('2026-12-28', 40)]), all(1700, 2000));
  // A real expense never disappears.
  const shop = ['2026-12-24', BILLS, 500, 'Invented shop'];
  check('a purchase of the same amount beside the move', await december([sent('2026-12-24'), got('2026-12-28'), shop]), all(1500, 1500));
  check('a purchase, and money of another reference received', await december([shop, got('2026-12-28')]), all(1500, 1500));
  check('sent under another reference than the receipt', await december([sent('2026-12-24', 500, 'CD456'), got('2026-12-28')]), all(1500, 1500));
  check('an e-transfer to a person', await december([['2026-12-24', BILLS, 500, 'SEND E-TFR ***A1b', 'Transfer'], got('2026-12-28')]), all(1500, 1500));
  check('the receipt has another amount', await december([sent('2026-12-24'), got('2026-12-28', 499)]), all(1500, 1500));
  check('two receipts could each be the other side', await december([sent('2026-12-24'), got('2026-12-28'), got('2026-12-28', 500, 'AB123', WEEKLY)]), all(1500, 1500));
  check('a business day lies between', await december([sent('2026-12-21'), got('2026-12-23')]), all(1500, 1500));
  done();
})().catch(error => { console.error(error); process.exitCode = 1; });
