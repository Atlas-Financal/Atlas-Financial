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

console.log('4. A reconciled group whose levels do not name the same one bill keeps each child\'s own evidence (review blocker 1)');
{
  // Two bills, each identified by its own payee on chequing-a.
  const BILLS = [
    { id: 'utility', label: 'Invented utility', amount: 90, frequency: 'monthly', day: 15, confidence: 'confirmed', payee: 'Invented utility' },
    { id: 'phone', label: 'Invented phone', amount: 60, frequency: 'monthly', day: 15, confidence: 'confirmed', payee: 'Invented phone co' },
  ];
  const two = rows => {
    const w = H.baseWorld();
    w.bills = BILLS; w.transactions = []; w.amountHistory = { transactions: rows };
    const r = H.dataOf(w);
    if (r.error) throw r.error;
    const of = id => {
      const e = r.data.liveOverlay.billPaymentHistory.bills.find(b => b.billId === id);
      return [e.status, e.payments.map(p => p.amount), ...(e.unconfirmedGroupMonths ? [e.unconfirmedGroupMonths] : [])];
    };
    return { utility: of('utility'), phone: of('phone') };
  };
  const kidOf = (id, amount, payee, account = 'chequing-a') => ({ ...H.lm({ id, date: DATE, amount, account, payee, category: 'Utilities' }),
    group_parent_id: 8301 });
  const groupOf = (amount, payee, kids, sameAccount) => ({ ...H.lm({ id: 8301, date: DATE, amount, account: 'chequing-a', payee, category: 'Utilities' }),
    is_group_parent: true, plaid_account_id: null, manual_account_id: null,
    children: kids.map(k => ({ id: k.id, plaid_account_id: sameAccount ? ACCOUNT.plaid_account_id : k.plaid_account_id ?? null,
      manual_account_id: sameAccount ? ACCOUNT.manual_account_id ?? null : k.manual_account_id ?? null, group_parent_id: 8301 })) });
  // Same account: the parent carries the utility's name, its children pay the utility (30) and the phone (60).
  const mixed = [kidOf(8302, 30, 'Invented utility'), kidOf(8303, 60, 'Invented phone co')];
  eq(two([groupOf(90, 'Invented utility', mixed, true), ...mixed]), { utility: ['complete', [30]], phone: ['complete', [60]] },
    'children paying two bills: the utility keeps its 30 and the phone its 60; the parent\'s 90 is not handed to one bill');
  // Grok Reviewer on 3fd29ce1: children that name nothing never take the parent's payment away.
  const generic = [kidOf(8302, 30, 'Invented bank descriptor'), kidOf(8303, 60, 'Invented bank descriptor')];
  eq(two([groupOf(90, 'Invented utility', generic, true), ...generic]).utility, ['complete', [90]],
    'the parent alone names the utility, its children name nothing: one 90 payment, never an empty "complete"');
  const half = [kidOf(8302, 30, 'Invented utility'), kidOf(8303, 60, 'Invented bank descriptor')];
  eq(two([groupOf(90, 'Invented utility', half, true), ...half]).utility, ['complete', [90]],
    'the parent and one child name the utility, the other child nothing: one 90 payment, never a partial 30');
  // Cross-account: one child on chequing-a pays the utility, the other is on savings; the parent has no account of its own.
  const cross = [kidOf(8302, 30, 'Invented utility'), kidOf(8303, 60, 'Invented transfer', 'savings')];
  eq(two([groupOf(90, 'Invented utility', cross, false), ...cross]).utility, ['complete', [], ['2026-09']],
    'an unidentified cross-account parent with only one identified child stays to confirm, not a partial payment');
}

console.log('5. An unreadable child amount never passes the reconciliation as zero (review blocker 2)');
{
  const unreadable = { ...child(8103, 60), amount: 'invented-unreadable' };
  const r = sheet([parentOf(8101, 90, [child(8102, 90), unreadable]), child(8102, 90), unreadable]);
  eq([r.status, r.reason, r.payments], ['unavailable', 'duplicate-record', []], 'the history is withheld, not a complete $90');
}

console.log('6. Another month\'s plain payment beside the group still counts');
const beside = sheet([PARENT, ...KIDS, { ...row(8201, 90), date: '2026-08-15' }]);
eq(beside.payments, [90, 90], 'Aug $90 and the Sep group once');

console.log(`\n${checks} checks passed`);
