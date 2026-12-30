'use strict';
// Invented cases. Every expected figure is worked out by hand in test-refresh-and-closes.js.
// Oct 2 period: 2400 pay - 155 bills - 1300 mortgage - larger of 790 budget and spending - 60 line-of-credit minimum.
const { day, dstr, iso, ACCT, START } = require('./house');
const due = (id, date) => e => e.econ && e.econ.id === id && e.econ.due === day(date);
const big = at => ({ acct: 'chequing-b', date: '2026-10-10', cents: 100000, from: at('2026-10-11', 8) });
const phone = (date, at, more) => ({ acct: 'chequing-a', date, cents: 7000, cat: 'Phone', payee: 'Invented Phone Co', from: at(date, 8), ...more });
const groceries = (cents, date, at) => ({ acct: 'chequing-b', date, cents, from: at(date, 8) });
// The day a row missed first on Oct 2 is let go, and the day before (scripts/period-open-rows.js).
const LIMIT = require('../../../scripts/period-open-rows').LIMIT_DAYS, letGo = n => require('../../../public/forecast').addDays('2026-10-02', LIMIT + n);
const hold50 = (at, posts) => [
  { id: 9101, acct: 'chequing-b', date: '2026-10-01', cents: 5000, pending: true, plaid: 'P1', from: at('2026-10-01', 8), until: at('2026-10-02', 5) },
  { id: 9102, acct: 'chequing-b', date: '2026-10-01', cents: 5000, plaid: 'S1', pplaid: 'P1', from: at(...posts) }];
const NOTE = { notes: 'bill paid: Invented Phone Co' };
// A phone payment of Oct 1 that may be October's, paid early, or September's, paid late (no trace of a September one): whether
// October's bill is paid cannot be known, so the Oct 2 period cannot be saved as closed. A bill that is merely unpaid could be.
const unsure = { drop: e => due('phone', '2026-10-15')(e) || (e.kind === 'hist' && e.rows[0].cat === 'Phone') };
const either = at => [big(at), phone('2026-10-01', at, NOTE)];
// 40 sent to a card on Sep 20; its note is another one from Oct 4 on. `seen`: the card shows it arrive.
const marked = (first, then, seen) => ({ drop: e => e.kind === 'cardpay' && e.econ.card === 'triangle' && e.econ.due < day('2026-10-01'),
  rows: at => { const sent = { id: 9101, acct: 'chequing-a', date: '2026-09-20', cents: 4000, cat: 'Transfer', payee: 'TR123 TFR-TO C/C' };
    return [groceries(82000, '2026-09-25', at), { ...sent, notes: first, from: at('2026-09-20', 8), until: at('2026-10-04', 8) }, { ...sent, notes: then, from: at('2026-10-04', 8) },
      ...(seen ? [{ id: 9102, acct: 'triangle', date: '2026-09-20', cents: -4000, cat: 'Transfer', payee: 'PAYMENT - THANK YOU', from: at('2026-09-20', 8) }] : [])]; },
  reads: [['2026-10-01', 21], ['2026-10-02', 7.5], ['2026-10-03', 12], ['2026-10-04', 12], ['2026-10-05', 12, 'ok', 'restart'], ['2026-10-16', 12]] });
module.exports = {
  // Finding 1: the phone bill is proved only by its earlier payments.
  provedByHistory: { drop: due('phone', '2026-10-15'), rows: at => [big(at), phone('2026-10-15', at)],
    reads: [['2026-10-02', 12], ['2026-10-15', 21], ['2026-10-16', 9], ['2026-10-19', 12], ['2026-10-31', 12]] },
  // The same bill, and the read of the past payments fails (test-past-payments-must-be-read.js).
  pastPayments: { drop: due('phone', '2026-10-15'), rows: at => [big(at), phone('2026-10-15', at)],
    reads: [['2026-10-15', 12], ['2026-10-15', 21, 'nohistory'], ['2026-10-15', 22, 'nohistory'], ['2026-10-15', 23]] },
  provedByHistoryRestart: { drop: due('phone', '2026-10-15'), rows: at => [big(at), phone('2026-10-15', at)],
    reads: [['2026-10-15', 12], ['2026-10-20', 12], ['2026-11-28', 12]] },
  // Finding 9: the phone bill due Oct 15 is paid on Oct 1, in the period before, and the note names it.
  paidEarly: { drop: due('phone', '2026-10-15'), rows: at => [groceries(82000, '2026-09-25', at), phone('2026-10-01', at, NOTE)],
    reads: [['2026-10-01', 12], ['2026-10-02', 12], ['2026-10-05', 12], ['2026-10-16', 9]] },
  // The same payment with no trace of a September phone payment: it may be September's, paid late.
  paidEarlyOrLate: { ...unsure,
    rows: at => [groceries(82000, '2026-09-25', at), phone('2026-10-01', at, NOTE)], reads: [['2026-10-02', 12]] },
  // Finding 6: a card purchase of Oct 1 reaches the ledger on Oct 3, after the Sep 18 period closed.
  lateCard: { rows: at => [groceries(82000, '2026-09-25', at),
    { acct: 'travelvisa', date: '2026-10-01', cents: 8000, from: at('2026-10-03', 8) }],
    reads: [['2026-10-02', 7.5], ['2026-10-03', 12], ['2026-10-05', 12]] },
  // The same purchase was already counted while pending; its posted copy has a new id and no link. Never twice.
  lateCardCopy: { rows: at => [groceries(82000, '2026-09-25', at),
    { id: 9101, acct: 'travelvisa', date: '2026-10-01', cents: 8000, pending: true, plaid: 'P1', from: at('2026-10-01', 12), until: at('2026-10-03', 8) },
    { id: 9102, acct: 'travelvisa', date: '2026-10-01', cents: 8000, plaid: 'S1', from: at('2026-10-03', 8) }],
    reads: [['2026-10-02', 7.5], ['2026-10-03', 12]] },
  // Finding 6: the late card purchase shows up as a hold first (Oct 3) and posts under a new, linked id on Oct 5.
  lateCardHold: { rows: at => [groceries(82000, '2026-09-25', at),
    { id: 9101, acct: 'travelvisa', date: '2026-10-01', cents: 8000, pending: true, plaid: 'P1', from: at('2026-10-03', 8), until: at('2026-10-05', 8) },
    { id: 9102, acct: 'travelvisa', date: '2026-10-01', cents: 8000, plaid: 'S1', pplaid: 'P1', from: at('2026-10-05', 8) }],
    reads: [['2026-10-02', 7.5], ['2026-10-03', 12], ['2026-10-05', 12], ['2026-10-06', 12]] },
  // Finding 2: the Oct 2 period cannot be saved as closed (unsure, above).
  noClose: { ...unsure, rows: either,
    reads: [['2026-10-02', 12], ['2026-10-15', 21], ['2026-10-16', 9], ['2026-10-19', 12], ['2026-10-31', 12]] },
  // On payday morning the bank has not synced since the evening before: the page rolls, its evidence is still Oct 15.
  noCloseLateSync: { ...unsure, rows: either,
    reads: [['2026-10-15', 21], ['2026-10-16', 9, 'ok', null, ['2026-10-15', 22]], ['2026-10-19', 12]] },
  // As noClose; a 30 purchase of Oct 15 reaches the ledger on Oct 18, so the last-day reading allowed too little.
  noCloseMoreSpent: { ...unsure, rows: at => [...either(at),
    { acct: 'chequing-b', date: '2026-10-15', cents: 3000, from: at('2026-10-18', 8) }],
    reads: [['2026-10-15', 21], ['2026-10-16', 9], ['2026-10-19', 12]] },
  // A pending 50 of Oct 1 is missing from the ledger on payday morning; it posts at noon, or only the next day.
  goneAtClose: { rows: at => [groceries(82000, '2026-09-25', at), ...hold50(at, ['2026-10-02', 12])],
    reads: [['2026-10-01', 12], ['2026-10-01', 21], ['2026-10-02', 7.5], ['2026-10-02', 9, 'ok', 'restart'], ['2026-10-02', 13], ['2026-10-03', 12]] },
  goneAllPayday: { rows: at => [groceries(82000, '2026-09-25', at), ...hold50(at, ['2026-10-03', 5])],
    reads: [['2026-10-01', 12], ['2026-10-01', 21], ['2026-10-02', 7.5], ['2026-10-02', 13], ['2026-10-03', 12]] },
  // The 50 was a hold the shop cancelled: it never comes back.
  goneForGood: { rows: at => [groceries(82000, '2026-09-25', at), hold50(at, ['2026-10-02', 12])[0]],
    reads: [['2026-10-01', 12], ['2026-10-01', 21], ['2026-10-02', 7.5], ...Array.from({ length: LIMIT }, (_, n) => [letGo(n + 1 - LIMIT), 12])] }, // a day counts when it was read
  // A payment of the period that ended gets another name in the ledger on Oct 4: for a later statement, for the line of credit, or its first one.
  markedForLater: marked('card payment: Triangle Mastercard', 'minimum: Triangle Mastercard, 2026-10-20 statement', true),
  markedForCredit: marked('card payment: Triangle Mastercard', 'card payment: HELOC', false),
  markedAtLast: marked(null, 'card payment: Triangle Mastercard', true),
  // The phone bill is still pending on the period's last day and posts under a new, linked id in the next one.
  pendingAcross: { drop: due('phone', '2026-10-15'), rows: at => [big(at),
    phone('2026-10-15', at, { ...NOTE, id: 9201, pending: true, plaid: 'P2', until: at('2026-10-17', 8) }),
    phone('2026-10-16', at, { ...NOTE, id: 9202, plaid: 'S2', pplaid: 'P2', from: at('2026-10-17', 8) })],
    reads: [['2026-10-02', 12], ['2026-10-15', 21], ['2026-10-16', 9], ['2026-10-17', 12], ['2026-10-30', 12]] },
  noLastDay: { ...unsure, rows: either,
    reads: [['2026-10-02', 12], ['2026-10-14', 21], ['2026-10-16', 9]] },
  noCloseRestart: { ...unsure, rows: either,
    reads: [['2026-10-02', 12], ['2026-10-15', 21], ['2026-10-16', 9, 'ok', 'restart']] },
  // Finding 3: a chequing purchase of Oct 1 arrives on Oct 3 and corrects the saved Sep 18 close.
  corrected: { rows: at => [groceries(82000, '2026-09-25', at),
    { acct: 'chequing-b', date: '2026-10-01', cents: 8000, from: at('2026-10-03', 8) }],
    reads: [['2026-10-02', 7.5], ['2026-10-03', 12], ['2026-10-04', 12, 'down'], ['2026-10-16', 12], ['2026-11-01', 12]] },
  // The late row is changed the next day: its own proof no longer stands, so the correction is withdrawn.
  withdrawn: { rows: at => [groceries(82000, '2026-09-25', at),
    { id: 9101, acct: 'chequing-b', date: '2026-10-01', cents: 8000, from: at('2026-10-03', 8), until: at('2026-10-04', 8) },
    { id: 9101, acct: 'chequing-b', date: '2026-10-01', cents: 3000, from: at('2026-10-04', 8) }],
    reads: [['2026-10-02', 7.5], ['2026-10-03', 12], ['2026-10-04', 12]] },
  // #2793: a card bill of 120 on the 20th that Atlas knows only from Lunch Money's list of planned bills. `state` adds that list and the tag.
  plannedList: { rows: at => [{ id: 9101, acct: 'travelvisa', date: '2026-10-20', cents: 12000, cat: 'Misc', payee: 'Invented Club', tag: 803, raw: { recurring_id: 7002 }, from: at('2026-10-20', 8) }],
    state(state, t) {
      const last = dstr(day(iso(t).slice(0, 10)) + 31), due = ['2026-10-20', '2026-11-20', '2026-12-20'].filter(date => date <= last), paid = state.vis.some(row => row.id === 9101);
      return { ...state, tags: [...state.tags, { id: 803, name: 'bill verified' }], recurring: [{ id: 7002, description: 'Invented club', status: 'reviewed', overrides: {}, created_by: 1,
        created_at: '2026-01-01T00:00:00Z', updated_at: '2026-01-01T00:00:00Z', source: 'manual',
        transaction_criteria: { start_date: '2026-10-20', end_date: null, granularity: 'month', quantity: 1, anchor_date: '2026-10-20', payee: 'Invented Club', amount: '120.0000', to_base: 120,
          currency: 'cad', plaid_account_id: ACCT.travelvisa, manual_account_id: null },
        matches: { request_start_date: START, request_end_date: last, expected_occurrence_dates: due, found_transactions: paid ? [{ date: '2026-10-20', transaction_id: 9101 }] : [],
          missing_transaction_dates: paid ? due.slice(1) : due } }] };
    },
    reads: [['2026-10-20', 10], ['2026-10-20', 12, 'nolist'], ['2026-10-20', 13, 'nolist'], ['2026-10-20', 14, 'nolist'], ['2026-10-20', 16]] },
  // #2793, the read beside it: groceries have 1,304.46 a month in the ledger, which is 600 for 14 days, and 500 in the plan. 450 is spent.
  // `state` sets that budget (or `month`, null for none); `plan` names the ledger's group in the plan.
  ledgerBudgets: { rows: at => [{ acct: 'chequing-b', date: '2026-10-18', cents: 45000, from: at('2026-10-18', 8) }],
    plan(canonical) { Object.assign(canonical.plan.budget.categories.find(row => row.id === 'groceries'), { lunchMoneyCategoryGroupId: 9100, plannedPayday: 500 }); return canonical; },
    state(state, t, month = 1304.46) {
      const occurrences = [['2026-09-01', '2026-09-30'], ['2026-10-01', '2026-10-31'], ['2026-11-01', '2026-11-30']].map(([from, to]) => ({ in_range: true, start_date: from, end_date: to,
        budgeted: month, budgeted_amount: String(month), budgeted_currency: 'cad' }));
      return { ...state, categories: [{ id: 9100, name: 'Invented food', is_group: true, children: [{ id: 501, name: 'Groceries' }] },
        ...state.categories.map(row => (row.id === 501 ? { ...row, group_id: 9100 } : row))], budgets: month === null ? [] : [{ category_id: 9100, totals: {}, occurrences }] };
    },
    reads: [['2026-10-20', 10], ['2026-10-20', 12, 'nobudgets'], ['2026-10-20', 13, 'nobudgets'], ['2026-10-20', 14, 'nobudgets'], ['2026-10-20', 16]] },
  // Finding 4: one check answers with an empty list. 200 of groceries is already spent.
  emptied: { rows: at => [groceries(20000, '2026-10-20', at)],
    reads: [['2026-10-20', 12], ['2026-10-21', 13, 'empty'], ['2026-10-21', 17]] },
  // The same on the first check of a new period: nothing may be saved from it either.
  emptiedAtClose: { rows: at => [groceries(82000, '2026-09-25', at)],
    reads: [['2026-10-01', 21], ['2026-10-02', 9, 'empty'], ['2026-10-02', 13]] },
};
