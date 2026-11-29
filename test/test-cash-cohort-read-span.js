'use strict';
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
const root = path.join(__dirname, '..');
const Fixture = require('./fixtures/budget-surface-data');

const IDENTITY = path.join(root, 'docs', 'connectivity', 'transaction-identity.json');
const realRead = fs.readFileSync;
const identity = { schema: 'atlas-provider-transaction-identity/v1', billPaymentPayees: [], rules: [
  { eventId: 'payroll', payeePattern: 'Synthetic payroll', atlasAccountId: 'chequing-a', direction: 'credit' },
  { eventId: 'mortgage', payeePattern: 'Synthetic mortgage', atlasAccountId: 'chequing-a', direction: 'debit' },
] };
fs.readFileSync = function (file, ...args) {
  if (typeof file === 'string' && path.resolve(file) === IDENTITY) return JSON.stringify(identity);
  if (typeof file === 'string' && path.resolve(file) === path.join(root, 'data.json')) throw new Error('invented observations only');
  return realRead.call(this, file, ...args);
};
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
async function evaluate(p) {
  let check = null;
  const served = await quiet(() => Live.applyForServer(canonical(), env, {
    evidence: { schema: Memory.SCHEMA, payload: Memory.sourceInputs(p) }, onObservation: v => { check = v; } }));
  const cash = served.plan.startingCash.breakdown.filter(row => row.id === 'chequing-a' || row.id === 'chequing-b')
    .reduce((sum, row) => sum + row.value, 0);
  return { observed: !!check, qualified: !!check && check.qualified === true, cohort: Memory.completeTransactionCohort(served),
    asOf: served.meta.asOf, reason: served.liveOverlay.retainedRefresh?.attempt?.reason || served.liveOverlay.reason || null, cash };
}
const pacific = (day, hm) => { // Aug is UTC-7 for the household
  const [h, m] = hm.split(':').map(Number);
  return new Date(Date.parse(day + 'T00:00:00.000Z') + ((h + 7) * 60 + m) * 60000).toISOString();
};

(async () => {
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

  fs.readFileSync = realRead;
  console.log('PASS required cash balances read together (#1716): ' + checks + ' checks');
})().catch(error => { fs.readFileSync = realRead; console.error(error); process.exitCode = 1; });
