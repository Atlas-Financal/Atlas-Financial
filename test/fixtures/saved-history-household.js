'use strict';
// One invented household for the saved-pay-period suites: $1,400 biweekly payroll from 2026-10-09, one $300
// Groceries budget, two chequing accounts and savings. Amounts, names and dates are synthetic.
const path = require('node:path');
process.env.RENDER = process.env.RENDER || 'true';
const H = require('../acceptance/harness.js');
const Memory = require('../../scripts/server-observation-memory');
const Capture = require('../../scripts/period-history-refresh-capture');
const Pg = require('../../scripts/private-period-history-postgres');

const PAYDAYS = ['2026-10-09', '2026-10-23', '2026-11-06', '2026-11-20', '2026-12-04'];
// day: household day of the reading; balanceAt: the bank's own last update; pay: which paydays have a posted
// deposit; spend: [date, amount]; sweep: [date, amount] a paired, posted Bills-to-savings transfer;
// categories: extra ledger category names; tweak: last edit of the invented world before it is read.
function household({ day, fetchedAt = day + 'T20:00:00.000Z', balanceAt = null, lagging = null, pay = PAYDAYS, spend = [],
  sweep = null, tweak = null, editPayload = null } = {}) {
  const w = H.baseWorld(day);
  w.budget[0].plannedPayday = 300;
  w.transactions = [];
  for (const date of pay.filter(d => d <= day)) w.transactions.push(H.lm({ date, amount: -1400, account: 'chequing-a', category: 'Payroll', payee: 'Invented employer' }));
  for (const [date, amount] of spend) w.transactions.push(H.lm({ date, amount, account: 'chequing-b', category: 'Groceries', payee: 'Invented grocer' }));
  if (sweep) {
    w.transactions.push(H.lm({ date: sweep[0], amount: sweep[1], account: 'chequing-a', category: 'Transfer', payee: 'AB987 TFR-TO ACCT' }));
    w.transactions.push(H.lm({ date: sweep[0], amount: -sweep[1], account: 'savings', category: 'Transfer', payee: 'AB987 TFR-FR ACCT' }));
  }
  if (tweak) tweak(w);
  H.productionOpening(w);
  const plan = H.planOf(w), raw = H.rawPayload(w), accountMap = H.accountMapOf(w), identity = H.identityOf(w), data = H.canonicalOf(w, plan);
  const payload = Memory.sourceInputs({ provider: 'lunchmoney', fetchedAt, accounts: raw.plaid_accounts, categories: raw.categories,
    tags: raw.tags, transactions: raw.transactions, transactionWindow: { ...raw.transactionWindow, truncated: false },
    pendingCoverage: { ...raw.pendingCoverage, truncated: false } });
  if (balanceAt || lagging) for (const account of payload.accounts) {
    const id = accountMap.mappings.find(m => String(m.providerAccountId) === String(account.id))?.canonical?.id;
    const at = lagging && lagging[id] || balanceAt;
    if (at) for (const key of Object.keys(account)) if (/update|as_of|fetch|import/.test(key) && typeof account[key] === 'string') account[key] = at;
  }
  if (editPayload) editPayload(payload);
  return { data, payload, accountMap, identity, periods: [] };
}
const clockOf = input => () => new Date(Date.parse(input.payload.fetchedAt) + 60000);

// The real PostgreSQL store over an in-process table: same statements, same record text, append only.
function archive() {
  const table = [], claims = new Set();
  const client = { async query(sql, v = []) {
    if (['BEGIN', 'ROLLBACK', 'COMMIT'].includes(sql)) return { command: sql, rows: [] };
    if (sql.includes('advisory_xact_lock')) return { command: 'SELECT', rows: [{ locked: true }] };
    if (sql.includes('capture_window_claims')) { const k = JSON.stringify(v), fresh = !claims.has(k); claims.add(k); return { command: 'INSERT', rowCount: fresh ? 1 : 0 }; }
    if (sql.startsWith('SELECT sequence')) return { command: 'SELECT', rows: table.map(row => ({ ...row })) };
    if (sql.startsWith('INSERT INTO ')) { table.push(Object.freeze({ sequence: v[0], revision_id: v[1], record: v[2] })); return { command: 'INSERT', rowCount: 1 }; }
    throw new Error('unexpected SQL');
  } };
  const raw = Pg.createPeriodHistoryPostgresStore({ client, claims: true });
  const store = { append: raw.append, read: raw.read, claimWindow: raw.claimWindow, retire: async () => {}, onLoss: () => () => {} };
  const rows = () => table.map(row => JSON.parse(row.record));
  return { store, table, rows, closes: start => rows().filter(r => r.content.kind === 'closing' && (!start || r.content.period.start === start)),
    corrections: () => rows().filter(r => r.content.kind === 'actual-correction') };
}
const visit = (input, book, transferPeriods) => Capture.captureOnce({ input: structuredClone(input), store: book.store, transferPeriods, now: clockOf(input) });

module.exports = { ROOT: path.resolve(__dirname, '..', '..'), PAYDAYS, H, household, clockOf, archive, visit };
