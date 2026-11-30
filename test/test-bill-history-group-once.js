'use strict';
// #1838 (Auditor A): the six-month bill payment history counted a Lunch Money v2 transaction group twice. The parent
// lists its children, and each child also arrives as its own row (group_parent_id). The history reader checked each
// row's identity on its own and counted the parent and its children: one invented $90 utility payment (children $30 and
// $60) read as three payments and a September total of $180, with an average of $60 and a range of $30 to $90.
//
// The group is one payment, counted once:
//   * parent + children that reconcile (exactly the listed children, each once, adding up to the parent): the parent,
//     one $90 payment; the children are left out;
//   * the parent alone: one $90 payment (unchanged);
//   * the children alone (no parent in the read): two rows, as before;
//   * parent + children that disagree (a different total, or a listed child missing): no single record, so the bill's
//     history is withheld as `duplicate-record`, never a partial or doubled total.
// Atlas reads the provider's group identity only; it matches nothing (rule 17).
//
// Path: invented raw Lunch Money payloads (the live window plus the history read) -> the real observer ->
// scripts/live-plan.js (acceptance harness, as server.js serves /data.json) -> liveOverlay.billPaymentHistory ->
// BillDetail.historyHtml (the bill sheet's "Last 6 months" box). Invented household only.
// `node test/test-bill-history-group-once.js`
const assert = require('node:assert/strict');
const H = require('./acceptance/harness.js');
const Detail = require('../public/bill-detail.js');

let checks = 0;
const eq = (actual, expected, label) => { assert.deepStrictEqual(actual, expected, label); checks++; console.log('  PASS  ' + label); };
const text = h => (h || '').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();

const DATE = '2026-09-15';
const row = (id, amount, extra) => ({ ...H.lm({ id, date: DATE, amount, account: 'chequing-a', payee: 'Invented utility',
  category: 'Utilities' }), ...extra });
const ACCOUNT = row(1, 1);
const child = (id, amount, parent = 8101) => row(id, amount, { group_parent_id: parent });
const parentOf = (id, amount, kids) => row(id, amount, { is_group_parent: true, plaid_account_id: null, manual_account_id: null,
  children: kids.map(k => ({ id: k.id, plaid_account_id: ACCOUNT.plaid_account_id, manual_account_id: ACCOUNT.manual_account_id ?? null,
    group_parent_id: id })) });
const KIDS = [child(8102, 30), child(8103, 60)];
const PARENT = parentOf(8101, 90, KIDS);

function sheet(rows) {
  const w = H.baseWorld();
  w.bills = [{ id: 'utility', label: 'Invented utility', amount: 90, frequency: 'monthly', day: 15, confidence: 'confirmed',
    payee: 'Invented utility' }];
  w.transactions = [];
  w.amountHistory = { transactions: rows };
  const r = H.dataOf(w);
  if (r.error) throw r.error;
  const entry = r.data.liveOverlay.billPaymentHistory.bills.find(b => b.billId === 'utility');
  const html = Detail.historyHtml({ id: 'utility' }, r.data);
  const sep = (html.match(/<li data-bill-history-month="2026-09"[^>]*>[\s\S]*?<\/li>/) || [''])[0];
  return { status: entry.status, reason: entry.reason || null, payments: entry.payments.map(p => p.amount),
    september: text(sep), stats: text((html.match(/<p data-bill-history-stats>([\s\S]*?)<\/p>/) || [])[1] || '') };
}

console.log('1. The parent and its children both in the read: one $90 payment');
const both = sheet([PARENT, ...KIDS]);
eq([both.status, both.payments], ['complete', [90]], 'counted once, as the parent');
eq(both.september, 'Sep 2026 $90.00 ' + DATE, 'the rendered September total is $90.00, one payment');
eq(/\$180|\$30\.00|\$60\.00/.test(both.september + ' ' + both.stats), false, 'no $180, and no child amounts in the box or its stats');

console.log('2. Controls: each level alone');
eq(sheet([PARENT]).payments, [90], 'the parent alone is one $90 payment');
eq(sheet(KIDS).payments, [30, 60], 'the children alone (no parent in the read) stay their own rows');

console.log('3. Levels that disagree withhold the history, never a partial or doubled total');
const short = sheet([parentOf(8101, 90, [child(8102, 30), child(8103, 55)]), child(8102, 30), child(8103, 55)]);
eq([short.status, short.reason, short.payments], ['unavailable', 'duplicate-record', []], 'children that add up to 85 against a 90 parent');
const missing = sheet([parentOf(8101, 90, [...KIDS, child(8104, 0.01)]), ...KIDS]);
eq([missing.status, missing.reason, missing.payments], ['unavailable', 'duplicate-record', []], 'a child the parent lists is not in the read');
const extra = sheet([PARENT, ...KIDS, child(8105, 10)]);
eq([extra.status, extra.reason], ['unavailable', 'duplicate-record'], 'a child the parent does not list');

console.log('4. Another month\'s plain payment beside the group still counts');
const beside = sheet([PARENT, ...KIDS, { ...row(8201, 90), date: '2026-08-15' }]);
eq(beside.payments, [90, 90], 'Aug $90 and the Sep group once');

console.log(`\n${checks} checks passed`);
