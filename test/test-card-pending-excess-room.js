'use strict';
/* CARD-01 (D139): a pending card charge larger than its linked posted row was counted whole on top of that row in card room.
 * The card's balance already holds the posted part, so only the excess is still pending.
 * Invented card, limit 1,000, balance 300 with the posted 90 inside. By hand: room = 1,000 - 300 - what is still pending.
 * `node test/test-card-pending-excess-room.js` */
const test = require('node:test');
const assert = require('node:assert/strict');
const H = require('./acceptance/harness');
const Live = require('../scripts/live-plan');
const Forecast = require('../public/forecast');

const DAY = '2026-10-19';
const charge = (amount, pending, id, settles, account = 9004) => ({ date: '2026-10-17', amount, category: 'Groceries', account: 'none',
  providerAccountId: account, payee: 'Invented grocer', pending,
  raw: { plaid_metadata: { transaction_id: id, ...(settles ? { pending_transaction_id: settles } : {}) } } });
const authorization = amount => charge(amount, true, 'invented-auth');
const settlement = charge(90, false, 'invented-post', 'invented-auth');

// [pending on the card, room, spending counted for the purchases]
function read(rows) {
  const w = H.baseWorld(DAY);
  for (const [id, providerId] of [['card-a', 9004], ['card-b', 9006]]) {
    w.accounts.push({ id, providerId, role: 'revolving-credit', collection: 'debts', label: 'Invented ' + id, value: 300, raw: { limit: 1000 } });
    (w.debts = w.debts || []).push({ id, label: 'Invented ' + id, structure: 'Revolving', secured: false, balance: 300, pending: 0, rate: 0, limit: 1000, statementCloseDay: 25 });
  }
  w.transactions = [{ account: 'chequing-a', amount: -1400, date: '2026-10-09', category: 'Payroll', payee: 'Invented employer' }, ...rows]
    .map((row, i) => H.lm({ id: 600000 + i, ...row }));
  H.productionOpening(w);
  const payload = H.rawPayload(w), at = DAY + 'T18:00:00Z';
  payload.fetchedAt = at;
  for (const account of payload.plaid_accounts) Object.assign(account, { status: 'active', balance_last_update: at, last_fetch: at, plaid_last_successful_update: at });
  const { data } = Live.fromObservation({ payload, data: H.canonicalOf(w, H.planOf(w)), accountMap: H.accountMapOf(w), identity: H.identityOf(w), periods: [] });
  const debt = data.debts.find(row => row.id === 'card-a');
  const room = Forecast.utilisation(data.debts, [], data.plan).rows.find(row => row.id === 'card-a').available;
  const spent = data.liveOverlay.currentPeriodActuals.transactions.filter(row => row.accountRole === 'revolving-credit')
    .reduce((sum, row) => sum + Math.round(row.amount * 100), 0) / 100;
  return [debt.pendingUnknown ? 'unknown' : debt.pending, room, spent];
}

for (const [name, rows, expected] of [
  ['pending 100, its posted row 90: 10 still pending', [authorization(100), settlement], [10, 690, 100]],
  ['cents: pending 100.10, its posted row 90: 10.10 still pending', [authorization(100.1), settlement], [10.1, 689.9, 100.1]],
  ['and another pending 40 counts whole', [authorization(100), settlement, charge(40, true, 'invented-other')], [50, 650, 140]],
  ['pending 90, its posted row 90: nothing pending', [authorization(90), settlement], [0, 700, 90]],
  ['pending 80, its posted row 90: nothing pending', [authorization(80), settlement], [0, 700, 90]],
  ['pending 100 with no link to the posted 90 counts whole', [authorization(100), { ...charge(90, false, 'invented-post'), payee: 'Invented bakery' }], [100, 600, 190]],
  ['two posted rows name one pending: unknown, as before', [authorization(100), settlement, charge(60, false, 'invented-post-2', 'invented-auth')], ['unknown', null, 250]],
]) test(name, () => assert.deepEqual(read(rows), expected));
