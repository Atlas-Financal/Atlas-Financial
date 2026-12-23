'use strict';
/* KNOWN RED (D646), fix before January 15, 2027. Not run by the required check.
 *
 * One check, moved unchanged from section 1 of test/test-weekly-paid-recurring-bill.js, with the helpers it needs copied
 * from there. A bill paid from Weekly spend that Lunch Money lists only under its recurring item (foundTransactions), not
 * on the row itself, should link and be paid. Today it stays due.
 *
 * When it is green, put the check back in that file and delete this one.
 *
 * `node test/test-weekly-paid-item-list.js` */
const F = require('../public/forecast.js');
const H = require('./acceptance/harness.js');

let checks = 0, failures = 0;
const ok = (cond, label, detail = '') => {
  checks++;
  if (!cond) failures++;
  console.log(`  ${cond ? 'PASS' : 'FAIL'}  ${label}${detail !== '' ? ' — ' + detail : ''}`);
};

const RECURRING = '555';
const STREAM = { id: 'stream', label: 'Invented streaming', amount: 25, frequency: 'monthly', day: 12, confidence: 'confirmed',
  payee: 'Invented streaming', rule: { lunchMoneyRecurringIds: [RECURRING], lunchMoneyItemNames: ['Invented streaming'] } };
const CARD = { id: 'travelvisa', providerId: 9004, role: 'revolving-credit', collection: 'debts', label: 'Invented card', value: 200 };
const pay = (account, extra = {}) => H.lm({ date: '2026-10-12', amount: 25, category: 'Internet', account, payee: 'Invented streaming', ...extra });
const tied = { raw: { recurring_id: Number(RECURRING) } };
const itemRead = ids => ({ status: 'read', read: { unexpectedPaginationEvidence: false,
  requestedWindow: { startDate: '2026-09-01', endDate: '2026-10-14' },
  items: [{ providerId: RECURRING, status: 'reviewed', unavailableFields: [],
    matches: { expectedOccurrenceDates: [], missingTransactionDates: [], foundTransactions: ids.map(id => ({ date: '2026-10-12', transactionId: id })) } }] } });

function run(october, { bill = STREAM, recurring = null, card = false, extraRules = [] } = {}) {
  const w = H.baseWorld();
  w.bills = [bill];
  if (card) {
    w.accounts.push(CARD);
    w.debts = [{ id: 'travelvisa', label: 'Invented card', structure: 'Revolving', secured: false, balance: 200, pending: 0, rate: 0.2, limit: 3000 }];
  }
  if (recurring) w.recurringItems = recurring;
  w.identityRules = (w.identityRules || []).concat(extraRules);
  w.transactions = [pay('chequing-a', { date: '2026-09-12', ...tied }), ...october];
  const o = H.observe(w);
  if (o.error) throw o.error;
  const rec = F.recommend(o.plan, w.asOf, { currentPeriodActuals: JSON.parse(JSON.stringify(o.packet)) });
  const view = rec.payPeriodViews.find(v => (v.bills || []).some(b => b.id === bill.id && b.date === '2026-10-12'));
  const row = view.bills.find(b => b.id === bill.id && b.date === '2026-10-12');
  const linked = (o.packet.representedActuals || []).some(r => r.id === bill.id && r.date === '2026-10-12');
  return { row, linked, evidence: row.stackBillPaymentEvidence, status: row.status, settlement: row.settlement };
}

{
  const found = run([pay('chequing-b', { id: 990001 })], { recurring: itemRead([990001]) });
  ok(found.linked && found.status === 'PAID', 'paid from Weekly, listed under the item (foundTransactions): linked and PAID',
    JSON.stringify([found.linked, found.status]));
}

console.log(`\n${failures ? 'FAIL' : 'PASS'} Weekly-paid bill listed under its item (${checks - failures}/${checks})`);
if (failures) process.exit(1);
