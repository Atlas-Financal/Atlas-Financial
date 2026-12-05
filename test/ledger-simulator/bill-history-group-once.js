'use strict';

// #1838: the six-month bill payment history counts a Lunch Money v2 transaction group once. One invented $90 utility
// payment arrives as a group parent that lists two children ($30 and $60), and each child also arrives as its own row
// (group_parent_id). The read publishes one $90 payment for September, never $180 across three rows. Levels that
// disagree withhold the bill's history. Hand-written ledger; the expected figures are worked out from it by hand: the
// two debits that left the account sum to 90, the parent says 90, so September is 90.
// Atlas reads the provider's group identity only; it matches nothing (rule 17). Invented household only.
const assert = require('node:assert/strict');
const H = require('../acceptance/harness.js');
const Detail = require('../../public/bill-detail.js');
const { billPaymentHistory: cleanHistory } = require('../../scripts/server-observation-memory.js');

const DATE = '2026-09-15';
const row = (id, amount, extra) => ({ ...H.lm({ id, date: DATE, amount, account: 'chequing-a', payee: 'Invented utility',
  category: 'Utilities' }), ...extra });
const ACCOUNT = row(1, 1);
const child = (id, amount) => row(id, amount, { group_parent_id: 8101 });
const parent = (amount, kids) => row(8101, amount, { is_group_parent: true, plaid_account_id: null, manual_account_id: null,
  children: kids.map(k => ({ id: k.id, plaid_account_id: ACCOUNT.plaid_account_id, manual_account_id: ACCOUNT.manual_account_id ?? null,
    group_parent_id: 8101 })) });

function history(rows) {
  const w = H.baseWorld();
  w.bills = [{ id: 'utility', label: 'Invented utility', amount: 90, frequency: 'monthly', day: 15, confidence: 'confirmed',
    payee: 'Invented utility' },
  { id: 'phone', label: 'Invented phone', amount: 60, frequency: 'monthly', day: 15, confidence: 'confirmed',
    payee: 'Invented phone co' }];
  w.transactions = [];
  w.amountHistory = { transactions: rows };
  const r = H.dataOf(w);
  if (r.error) throw r.error;
  const series = r.data.liveOverlay.billPaymentHistory;
  const entry = series.bills.find(b => b.billId === 'utility');
  const otherEntry = series.bills.find(b => b.billId === 'phone');
  const html = Detail.historyHtml({ id: 'utility' }, r.data);
  const target = (html.match(/<li data-bill-history-month="2026-09"[^>]*>[\s\S]*?<\/li>/) || [''])[0];
  const sep = (target.match(/<span class="bill-history-amount">([^<]*)<\/span>/) || [])[1];
  return { series, entry, otherEntry, september: sep, septemberHtml: target };
}

function proveBillHistoryGroupOnce() {
  const kids = [child(8102, 30), child(8103, 60)];
  const both = history([parent(90, kids), ...kids]);
  assert.deepEqual([both.entry.status, both.entry.payments.map(p => p.amount)], ['complete', [90]],
    'the group is one $90 payment, counted once');
  assert.equal(both.september, '$90.00', 'the bill sheet shows September as $90.00, never $180.00');
  assert.deepEqual(history(kids).entry.payments.map(p => p.amount), [30, 60], 'the children alone stay their own rows');
  assert.deepEqual(history([parent(90, kids)]).entry.payments.map(p => p.amount), [90], 'the parent alone is one payment');
  const off = [child(8102, 30), child(8103, 55)];
  const disagree = history([parent(90, off), ...off]).entry;
  assert.deepEqual([disagree.status, disagree.reason, disagree.payments], ['unavailable', 'duplicate-record', []],
    'levels that disagree withhold the history');
  // Review of 38093610, blocker 2: an unreadable child amount never reconciles as zero.
  const unreadable = { ...child(8103, 60), amount: 'invented-unreadable' };
  const blind = history([parent(90, [child(8102, 90), unreadable]), child(8102, 90), unreadable]).entry;
  assert.deepEqual([blind.status, blind.reason], ['unavailable', 'duplicate-record'], 'an unreadable child withholds the history');
  // Grok Reviewer on 3fd29ce1: a child whose payee names no bill does not take the parent's payment away. The parent and
  // one child name the utility, the other child names nothing, so the group is the utility's one 90 payment, never 30.
  const other = { ...child(8103, 60), payee: 'Invented bank descriptor' };
  const half = history([parent(90, [child(8102, 30), other]), child(8102, 30), other]).entry;
  assert.deepEqual([half.status, half.payments.map(p => p.amount)], ['complete', [90]], 'one 90 payment, never a partial 30');
  // The newer Rule 17 decision starts with a provider true group whose parent names no bill. Neither matching amounts
  // nor the group's own descriptor identifies a bill. Both posted members identify it; count the parent's $90 once.
  const unnamed = (amount, members, extra) => ({
    ...parent(amount, members), payee: 'Invented statement group', original_name: 'Invented statement group', ...extra,
  });
  const agreed = history([unnamed(90, kids), ...kids]);
  assert.deepEqual(agreed.entry.payments, [{ date: DATE, amount: 90 }], 'posted members prove one payment at the unnamed parent');
  assert.deepEqual(history([...kids].reverse().concat(unnamed(90, kids))).entry.payments, agreed.entry.payments,
    'provider row order does not change the grouped payment');
  assert.equal(agreed.september, '$90.00', 'the bill sheet prints the parent amount');
  assert.match(agreed.septemberHtml, /2026-09-15<\/span>/, 'the sheet lists one parent date, not two individual payments');
  assert.equal(agreed.entry.unconfirmedGroupMonths, undefined);

  const earlier = { ...row(8199, 85), date: '2026-08-15' };
  const differentBill = { ...row(8198, 60), payee: 'Invented phone co', original_name: 'Invented phone co' };
  const unproved = [
    ['unidentified child', unnamed(90, kids), [kids[0], { ...other, original_name: 'Invented bank descriptor' }]],
    ['pending child', unnamed(90, kids), [kids[0], { ...kids[1], is_pending: true, status: 'pending' }]],
    ['unreported posting state', unnamed(90, kids), [kids[0], { ...kids[1], is_pending: undefined }]],
    ['contradictory child', unnamed(90, kids), [kids[0], { ...kids[1], contradictoryEvidence: true }]],
    ['missing child', unnamed(90, kids), [kids[0]]],
    ['repeated child', unnamed(90, kids), [...kids, kids[0]]],
    ['non-conserving total', unnamed(85, kids), kids],
    ['unreadable amount', unnamed(90, kids), [kids[0], unreadable]],
    ['unposted parent', unnamed(90, kids, { is_pending: true, status: 'pending' }), kids],
    ['nested member group', unnamed(90, kids), [kids[0], { ...kids[1], is_group_parent: true }]],
  ];
  for (const [label, group, members] of unproved) {
    const v = history([group, ...members, earlier, differentBill]);
    assert.deepEqual([v.series.status, v.entry.status, v.entry.payments, v.entry.unconfirmedGroupMonths],
      ['complete', 'complete', [{ date: '2026-08-15', amount: 85 }], ['2026-09']],
      label + ' leaves no payment for the group, not the whole history blank');
    assert.deepEqual([v.otherEntry.payments, v.otherEntry.unconfirmedGroupMonths],
      [[{ date: DATE, amount: 60 }], undefined], 'another bill stays separate');
    assert.equal(v.september, '—');
    assert.match(v.septemberHtml, /Group payment to confirm/);
    assert.doesNotMatch(v.septemberHtml, /No payment identified/);
  }

  const conflicting = { ...kids[1], payee: 'Invented phone co', original_name: 'Invented phone co' };
  const conflict = history([unnamed(90, kids), kids[0], conflicting]);
  assert.deepEqual([conflict.entry.payments, conflict.otherEntry.payments], [[], []],
    'a different bill in the true group cannot confirm either member');
  assert.deepEqual([conflict.entry.unconfirmedGroupMonths, conflict.otherEntry.unconfirmedGroupMonths],
    [['2026-09'], ['2026-09']]);

  const distinct = history([row(8207, 90), row(8208, 90), unnamed(90, kids), ...kids]);
  assert.deepEqual(distinct.entry.payments.map(p => p.amount), [90, 90, 90],
    'unrelated same-date payments are individually preserved');
  const parts = [row(8210, 30, { split_parent_id: 8209 }), row(8211, 60, { split_parent_id: 8209 })];
  const split = row(8209, 90, { is_split_parent: true, payee: 'Invented split', original_name: 'Invented split' });
  assert.deepEqual(history([split, ...parts]).entry.payments.map(p => p.amount), [30, 60],
    'true split pieces remain individual ledger rows');

  const { series } = conflict;
  const arbitrary = { ...series, bills: series.bills.map(bill => ({ ...bill, rawProviderIds: [8101] })) };
  assert.deepEqual(cleanHistory(arbitrary), series, 'served/replayed month marker keeps no provider ids or rows');
  for (const invalid of [['2026-09', '2026-09'], ['2027-01'], [8101], []]) {
    assert.equal(cleanHistory({ ...series, bills: series.bills.map(bill => ({ ...bill, unconfirmedGroupMonths: invalid })) }).status,
      'unavailable', 'replay fails closed on fabricated month keys');
  }
  return { september: both.september };
}

module.exports = { proveBillHistoryGroupOnce };
