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
    payee: 'Invented utility' }];
  w.transactions = [];
  w.amountHistory = { transactions: rows };
  const r = H.dataOf(w);
  if (r.error) throw r.error;
  const entry = r.data.liveOverlay.billPaymentHistory.bills.find(b => b.billId === 'utility');
  const html = Detail.historyHtml({ id: 'utility' }, r.data);
  const sep = (html.match(/<li data-bill-history-month="2026-09"[^>]*>[\s\S]*?<span class="bill-history-amount">([^<]*)<\/span>/) || [])[1];
  return { entry, september: sep };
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
  return { september: both.september };
}

module.exports = { proveBillHistoryGroupOnce };
