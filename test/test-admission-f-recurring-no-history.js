'use strict';
// LANE-F item F7 (TL ruling, INBOX 2026-12-20 ~03:45 BCDT): a RECURRING bill with no payment history must not settle on the payee name
// alone. Same evidence rule as lane F: a name alone never settles a bill; it needs the item name, a note or a ledger link, or qualifying
// payment history, plus account, window and amount band. Invented data only; raw production observer and the production identity rules.
//  (a) a recurring bill whose identity rule carries settlesWhen amount-at-least / exact-scheduled-amount (shipped: amazon-prime and
//      phoenix-digital-health, both exact-scheduled-amount; the shipped rules are read from docs/connectivity/transaction-identity.json with only
//      the paying account changed to the invented cash account), plus the hydro bill with each kind patched in;
//  (b) a recurring plain-rule bill whose payee-only PENDING leg is replaced by a POSTED row (the inherited pending-replacement hit).
//
// HAND VALUES come from the rule text, never from the function under test:
//  - provider-observe.js:3837-3841: a merchant (payee/original-name) match identifies an ordinary
//    recurring bill only with supporting payment history, a reasonable amount and timing; a specific link (recurring link, item note) needs no
//    history. Owner rule 2: "a name alone never settles a bill". Rule 17 (:4006-4010): a ledger note or link is the identity and wins.
//  - AMENDMENTS-EXPORT.md:76 "Unsorted everyday items sit in Other spending."; :75 "the figure can be low, never high."
// With no earlier payment of this bill, the bill stays due (remaining = plan) and the debit stays in Other spending, counted once.
// With one earlier payment of the same payee at the plan amount, or an item note or recurring link on the row, it settles as before.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const O = require('../scripts/provider-observe');
const F = require('../public/forecast');
const identity = JSON.parse(fs.readFileSync(path.join(__dirname, '../docs/connectivity/transaction-identity.json'), 'utf8'));
const cents = x => Math.round(Number(x) * 100);
const OPENING = 93417;

function build({ id, due, asOf, frequency, planned, day, firstDue, windowStart, rows }) {
  const bm = new Date(due.slice(0, 7) + '-01T00:00:00Z'); bm.setUTCDate(bm.getUTCDate() - 1);
  const start = bm.toISOString().slice(0, 10);
  const data = { meta: { asOf: start }, accounts: [], debts: [], revolvingExtra: [], plan: {
    opening: { asOf: start, representedEvents: [] }, windowDays: 31,
    startingCash: { breakdown: [{ id: 'chequing-a', value: OPENING / 100 }, { id: 'chequing-b', value: 0 }] },
    defaults: { targetBuffer: 0, extraDebtMonthly: 0 }, income: [], obligations: [], commitments: [], budget: { categories: [] },
    bills: [{ id, label: 'Invented utility', amount: planned / 100, confidence: 'estimated', payingAccount: 'chequing-a', frequency,
      ...(frequency === 'once' ? { date: due } : { day, firstDue }) }] } };
  const accountMap = { schema: 'atlas-provider-account-map/v1', scope: 'fixture', provider: 'lunchmoney', mappings: [
    { providerAccountId: '9101', canonical: { collection: 'cash', id: 'chequing-a' }, atlasRole: 'household-cash' },
    { providerAccountId: '9102', canonical: { collection: 'cash', id: 'chequing-b' }, atlasRole: 'household-cash' }] };
  return { data, accountMap, payload: { provider: 'lunchmoney', fetchedAt: asOf + 'T18:00:00Z',
    transactionWindow: { startDate: windowStart || start, endDate: asOf, complete: true, hasMore: false, truncated: false },
    pendingCoverage: { complete: true, basis: 'is_pending-unbounded', hasMore: false, truncated: false },
    accounts: [{ id: 9101, name: 'Invented Bills', type: 'cash', currency: 'cad', balance: OPENING / 100, updated_at: asOf + 'T17:55:00Z', balance_last_update: asOf + 'T17:55:00Z' },
      { id: 9102, name: 'Invented Weekly', type: 'cash', currency: 'cad', balance: 0, updated_at: asOf + 'T17:55:00Z', balance_last_update: asOf + 'T17:55:00Z' }],
    categories: [{ id: 19, name: 'Invented utility expense', is_income: false, exclude_from_totals: false }], transactions: rows } };
}
const row = (date, amount, extra = {}) => ({ id: 8101, account_id: 9101, date, amount, currency: 'cad', is_pending: false,
  payee: 'BC Hydro', category_id: 19, ...extra });
// A provider-native replacement: the pending row and the posted row share one Lunch Money id (the incumbent same-id link).
function pair(pendingDate, postedDate, amount, extra = {}, postedExtra = {}) {
  return [row(pendingDate, amount, { id: 777, is_pending: true, status: 'pending', ...extra }),
    row(postedDate, amount, { id: 777, is_pending: false, status: 'cleared', ...extra, ...postedExtra })];
}
// The directed-plaid version of the same replacement (different ids, posted row names the pending one).
function plaidPair(pendingDate, postedDate, amount, extra = {}) {
  return [row(pendingDate, amount, { id: 52001, is_pending: true, status: 'pending', plaid_metadata: { transaction_id: 'plaid-p1' }, ...extra }),
    row(postedDate, amount, { id: 52002, is_pending: false, status: 'cleared', ...extra,
      plaid_metadata: { transaction_id: 'plaid-s1', pending_transaction_id: 'plaid-p1' } })];
}
function identityWith(eventId, patch) {
  return { ...identity, rules: identity.rules.map(rule => rule.eventId === eventId ? { ...rule, ...patch } : rule) };
}
function run(s, rows, id = identity) {
  const lastDate = rows.reduce((m, r) => r.date > m ? r.date : m, s.due);
  const asOf = lastDate > s.due.slice(0, 8) + '05' ? lastDate : s.due.slice(0, 8) + '05';
  const input = build({ ...s, asOf, rows });
  const report = O.observe({ provider: 'lunchmoney', identity: id, ...input });
  const hits = (report.representedEventCandidates || []).filter(x => x.id === s.id);
  const plan = JSON.parse(JSON.stringify(input.data.plan));
  plan.opening.priorAsOf = plan.opening.asOf; plan.opening.asOf = asOf;
  const action = F.recommend(plan, asOf, { debts: [], currentPeriodActuals: report.currentPeriodActuals,
    representedEvents: hits.map(({ id, date }) => ({ id, date })) }).currentPeriodAction;
  const bill = action.bills.find(x => x.id === s.id && x.date === s.due);
  return { hits, bill, action };
}
function assertUnsettled(label, s, rows, amount, id) {
  const r = run(s, rows, id);
  assert.equal(r.hits.length, 0, label + ': no settlement hit (hand: a name alone never settles)');
  assert.ok(r.bill, label + ': the bill occurrence is still on the page');
  // 'upcoming' before the due date (the early shaw case), 'unverified' once due: either way not settled.
  assert.ok(['unverified', 'upcoming'].includes(r.bill.settlement), label + ': bill not settled, got ' + r.bill.settlement);
  assert.ok(!r.bill.actual, label + ': no bill actual (null, or 0 before the due date)');
  assert.equal(cents(r.bill.remaining), s.planned, label + ': hand remaining = the whole plan, still owed');
  assert.equal(cents(r.action.excluded.bills), 0, label + ': nothing counted as a settled bill');
  assert.equal(cents(r.action.unclassified.posted), cents(amount), label + ': the posted debit sits in Other spending, once (3.3 item 3)');
}
function assertSettled(label, s, rows, amount, id) {
  const r = run(s, rows, id);
  assert.equal(r.hits.length, 1, label + ': settles exactly as before');
  assert.equal(r.bill.settlement, 'represented', label);
  assert.equal(r.bill.remaining, 0, label + ': remaining 0');
  assert.equal(cents(r.bill.actual), cents(amount), label + ': settled at the posted amount');
  assert.equal(cents(r.action.excluded.bills), cents(amount), label + ': counted once as the bill, outside Other spending');
  assert.equal(cents(r.action.unclassified.posted), 0, label + ': nothing left in Other spending');
}

// The four recurring bills under test. hydro-equal-payment is the plain recurring bill (no settlesWhen) used for part (b) and, with each
// settlesWhen kind patched in, for part (a). amazon-prime and phoenix-digital-health carry their SHIPPED rules (exact-scheduled-amount); only the
// paying account is moved onto the invented cash account so the debit can be a cash row. Each variant also gets the link names a rule needs
// for the note and recurring-link controls (the link is on the ROW, not the rule: a link-capable rule with an unlinked row is a name alone).
const LINKS = { lunchMoneyItemNames: ['invented recurring bill'], lunchMoneyRecurringIds: ['4102'] };
const bill = (id, planned) => ({ id, due: '2026-10-01', frequency: 'monthly', day: 1, firstDue: '2026-08-01', planned, windowStart: '2026-08-15' });
const BILLS = [
  { name: 'hydro, plain rule', s: bill('hydro-equal-payment', 5900), payee: 'BC Hydro', patch: {}, plain: true },
  { name: 'hydro, amount-at-least', s: bill('hydro-equal-payment', 5900), payee: 'BC Hydro', patch: { settlesWhen: 'amount-at-least' } },
  { name: 'hydro, exact-scheduled-amount', s: bill('hydro-equal-payment', 5900), payee: 'BC Hydro', patch: { settlesWhen: 'exact-scheduled-amount' } },
  { name: 'amazon-prime (shipped rule)', s: bill('amazon-prime', 1119), payee: 'Amazon Prime', patch: { atlasAccountId: 'chequing-a' } },
  { name: 'phoenix-digital-health (shipped rule)', s: bill('phoenix-digital-health', 17499), payee: 'Phoenix Digital Health', patch: { atlasAccountId: 'chequing-a' } },
];
for (const b of BILLS) {
  const amount = b.s.planned / 100, p = { payee: b.payee };
  const plainId = identityWith(b.s.id, b.patch), linkedId = identityWith(b.s.id, { ...b.patch, ...LINKS });
  const history = [row('2026-09-01', amount, { id: 7001, ...p })];
  const debit = (date = '2026-10-01', extra = {}) => row(date, amount, { ...p, ...extra });
  const L = text => b.name + ': ' + text;
  // --- (a) Fault, red before F7 for the settlesWhen variants: no payment history, name alone, on the due day.
  assertUnsettled(L('no history, payee only, due day'), b.s, [debit()], amount, plainId);
  assertUnsettled(L('no history, payee only, due day +1'), b.s, [debit('2026-10-02')], amount, plainId);
  assertUnsettled(L('no history, link-capable rule, no note or link on the row'), b.s, [debit()], amount, linkedId);
  // --- Controls that settle exactly as before.
  assertSettled(L('one earlier payment of this bill (history), due day'), b.s, history.concat(debit()), amount, plainId);
  assertSettled(L('item note, no history'), b.s, [debit('2026-10-01', { notes: 'item: Invented Recurring Bill' })], amount, linkedId);
  assertSettled(L('recurring link, no history'), b.s, [debit('2026-10-01', { recurring_id: 4102 })], amount, linkedId);
  // --- Controls that stay unsettled for their own reasons.
  assertUnsettled(L('history but the wrong account'), b.s, history.concat(debit('2026-10-01', { account_id: 9102 })), amount, plainId);
  assertUnsettled(L('history but the debit is half the plan'), b.s, history.concat(row('2026-10-01', amount / 2, p)), amount / 2, plainId);
  // --- (b) Fault, red before F7 for every variant: payee-only PENDING leg replaced by a POSTED row, no history.
  assertUnsettled(L('pending due day -> posted +1, no history'), b.s, pair('2026-10-01', '2026-10-02', amount, p), amount, plainId);
  assertUnsettled(L('pending due day -> posted due day (same-day replacement), no history'), b.s, pair('2026-10-01', '2026-10-01', amount, p), amount, plainId);
  assertUnsettled(L('directed plaid link, pending due day -> posted +1, no history'), b.s, plaidPair('2026-10-01', '2026-10-02', amount, p), amount, plainId);
  assertUnsettled(L('pending, link-capable rule, no note or link on either leg'), b.s, pair('2026-10-01', '2026-10-02', amount, p), amount, linkedId);
  // --- (b) controls.
  assertSettled(L('pending -> posted with one earlier payment (history)'), b.s, history.concat(pair('2026-10-01', '2026-10-02', amount, p)), amount, plainId);
  assertSettled(L('pending -> posted with an item note on both legs, no history'), b.s,
    pair('2026-10-01', '2026-10-02', amount, { ...p, notes: 'item: Invented Recurring Bill' }), amount, linkedId);
  assertSettled(L('pending -> posted with a recurring link on both legs, no history'), b.s,
    pair('2026-10-01', '2026-10-02', amount, { ...p, recurring_id: 4102 }), amount, linkedId);
  // The posted row of a replacement can lose the note or link the pending row carried: the pending leg's own note or link still identifies it.
  assertSettled(L('pending leg carries the item note, posted leg has none, no history'), b.s,
    pair('2026-10-01', '2026-10-02', amount, { ...p, notes: 'item: Invented Recurring Bill' }, { notes: '' }), amount, linkedId);
  assertSettled(L('pending leg carries the recurring link, posted leg has none, no history'), b.s,
    pair('2026-10-01', '2026-10-02', amount, { ...p, recurring_id: 4102 }, { recurring_id: null }), amount, linkedId);
}
// A once bill is unchanged by F7 (lane F): still unsettled outside two days and settled inside, with or without history.
const ONCE = { id: 'hydro-due-sep1', due: '2026-09-01', frequency: 'once', planned: 5900 };
assertUnsettled('once bill (lane F control): payee only, +3', ONCE, [row('2026-09-04', 59)], 59);
assertSettled('once bill (lane F control): payee only, due day', ONCE, [row('2026-09-01', 59)], 59);
console.log('PASS admission F7: a recurring bill with no payment history never settles on the payee name alone (settlesWhen rules and pending replacements); history, item notes and recurring links settle as before');
