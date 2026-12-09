'use strict';

// #1706 (Grok Bot, rule 17). The ruling, as recorded on the issue:
//   7348215375 (Slack 2026-12-02 07:02 MST): "the linked/grouped refund credit is capped at the purchase. Several partial refunds in the same
//   group or link add up only to that cap. Any excess stays unmatched, is not income, gets no category, and shows 'to confirm'."
//   7349916291 (Slack 2026-12-02 08:00 MST): "The refund must be posted, on the same account and in the same currency, and counts once.
//   The capped part reduces only that purchase. The excess stays unmatched, no category, not income, shows 'to confirm'."
//
// Invented household only. A Groceries purchase of 40 and a refund the ledger groups with it, plus (where noted) a separate
// same-category purchase of 18. Every expected figure is worked by hand from those facts, never read back from the code under test:
//   A  40 purchase, 25 refund, same account:            Groceries 40 - 25 + 18 = 33, nothing unmatched
//   B  40 purchase, 50 refund:                          the refund counts 40, so Groceries 0 + 18 = 18, and 10 is unmatched
//   C  40 purchase, two 25 refunds:                     25 + 15 counts, so 18, and 10 is unmatched
//   D  40 purchase, 25 refund on ANOTHER account:       the refund matches nothing, so 40 + 18 = 58, and 25 is unmatched
//   F  40 purchase, 50 refund, nothing else:            0, and 10 unmatched (it read -10)
//   G  40 purchase, 25 refund, nothing else:            15, nothing unmatched
//   H  40 purchase, 25 refund still PENDING:            the refund does not count yet, so 40 + 18 = 58
//   I  25 refund on an account the page cannot identify: reduces nothing; the category is held, as before (a control)
// B, C, D and F fail on the code before this change (33, 8, 8 and -10 instead). The currency-mismatch case stays its own decision.
//
// The case drives the invented provider rows through the production reader (Live.fromObservation) and Forecast, as the other
// simulator cases do. It runs before the fixed sample.
const assert = require('node:assert/strict');
const H = require('../acceptance/harness');
const Live = require('../../scripts/live-plan');
const Forecast = require('../../public/forecast');
const { loadStackPage } = require('../lib/budget-page-harness');

function read(kids, { separate, parentOnly = false, noRow = false }) {
  const w = H.baseWorld('2026-10-14');
  w.transactions = [H.lm({ id: 659999, date: '2026-10-09', amount: -1400, category: 'Payroll', account: 'chequing-a', payee: 'Invented employer' })];
  H.productionOpening(w);
  const child = ([id, amount, account = 'chequing-a', pending = false, category = 'Groceries', date = '2026-10-11']) => ({
    ...H.lm({ id, date, amount, category, account, payee: 'Invented market', pending }), group_parent_id: 7001 });
  const rows = kids.map(kid => {
    const row = child(kid);
    if (kid[2] === 'UNMAPPED') Object.assign(row, { plaid_account_id: 999999, manual_account_id: null });
    return row;
  });
  const net = rows.reduce((sum, row) => sum + Number(row.amount), 0);
  const parent = { ...H.lm({ id: 7001, date: '2026-10-11', amount: net, category: 'Groceries', account: 'chequing-a', payee: 'Invented market' }),
    is_group_parent: true, plaid_account_id: null, manual_account_id: null,
    children: rows.map(row => ({ id: row.id, plaid_account_id: row.plaid_account_id, manual_account_id: row.manual_account_id ?? null, group_parent_id: 7001 })) };
  const payload = H.rawPayload(w);
  payload.transactions.push(parent, ...(parentOnly ? [] : rows));
  if (separate) payload.transactions.push(H.lm({ id: 7100, date: '2026-10-12', amount: separate, category: 'Groceries', account: 'chequing-a', payee: 'Invented other shop' }));
  const out = Live.fromObservation({ data: H.canonicalOf(w, H.planOf(w)), payload, accountMap: H.accountMapOf(w), identity: H.identityOf(w) });
  assert.equal(out.error, undefined, 'the invented observation qualifies');
  // noRow: Groceries has an explicit zero target, so it has no budget row and its refund lands in the Other-spending residual.
  if (noRow) for (const c of out.data.plan.budget.categories) if (c.id === 'groceries') { c.plannedMonthly = 0; delete c.plannedPayday; delete c.plannedWeekly; }
  const advice = Forecast.recommend(out.data.plan, Forecast.budgetAsOf(out.data), Forecast.budgetRecommendInputs(out.data, {}));
  const view = advice.payPeriodViews.find(v => v.timelineRole === 'current');
  const row = noRow ? view.householdBudget.find(r => r.otherSpending) : view.householdBudget.find(r => r.id === 'groceries');
  return { spent: row.spent, unmatched: view.unlinkedRefunds ? view.unlinkedRefunds.total : 0, confirm: (row.groupsToConfirm || []).length, listed: row.recon.map(r => r.amount), applied: 0 - row.recon.map(r => r.amount).filter(a => a < 0).reduce((t, a) => t + a, 0), data: out.data };
}

async function proveGroupedRefundCapAccount() {
  // Each case: label, children, separate same-category purchase, options, expected. `confirm` is the number of groups on the Groceries row's existing
  // "To confirm" list: an unmatched refund keeps its group there (no new copy).
  const cases = [
    ['A: refund below its purchase, same account', [[7002, 40], [7003, -25]], 18, {}, { spent: 33, unmatched: 0, confirm: 0 }],
    ['B: refund above its purchase is capped, the excess is unmatched', [[7002, 40], [7003, -50]], 18, {}, { spent: 18, unmatched: 10, confirm: 1 }],
    ['C: two partial refunds add up only to the purchase', [[7002, 40], [7003, -25], [7004, -25]], 18, {}, { spent: 18, unmatched: 10, confirm: 1 }],
    ['D: a refund on another account matches nothing', [[7002, 40], [7003, -25, 'chequing-b']], 18, {}, { spent: 58, unmatched: 25, confirm: 1 }],
    ['F: refund above its purchase with nothing else in the category', [[7002, 40], [7003, -50]], 0, {}, { spent: 0, unmatched: 10, confirm: 1 }],
    ['G: refund below its purchase with nothing else in the category', [[7002, 40], [7003, -25]], 0, {}, { spent: 15, unmatched: 0, confirm: 0 }],
    ['H: a pending refund does not count yet', [[7002, 40], [7003, -25, 'chequing-a', true]], 18, {}, { spent: 58, unmatched: 0, confirm: 1 }],
    // A non-purchase debit on the same account and currency (a transfer, 30) never lends the refund room: the 80 refund counts 40, 40 is unmatched.
    ['J: a transfer beside the purchase lends no room', [[7002, 40], [7005, 30, 'chequing-a', false, 'Transfer'], [7003, -80]], 0, {}, { spent: 0, unmatched: 40, confirm: 1 }],
    // Open seam, not covered here: a parent-only group (no member rows) whose net is below zero. The packet carries no marker that tells it from a single
    // flagged refund row, and a v2 parent must be served exactly as a v1 one (test-lunchmoney-group-parent-account), so it is reported, not guessed.
    // A pending copy of the same purchase (same payee, date and amount) is dropped by the page and counts as nothing, so it lends no room:
    // the 50 refund still counts only the one counted 40 (Atlas review of 53aa8939).
    ['M: a dropped pending copy beside the purchase lends no room', [[7002, 40], [7006, 40, 'chequing-a', true], [7003, -50]], 18, {}, { spent: 18, unmatched: 10, confirm: 1 }],
    // Two counted purchases in one group: which of them the refund reverses cannot be proved, so none of it is applied (unmatched, To confirm).
    ['N: two counted purchases in the group, the refund cannot be placed', [[7002, 40], [7007, 10], [7003, -25]], 18, {}, { spent: 68, unmatched: 25, confirm: 1 }],
    // Two counted purchases never pool into one cap: a 45 refund (below their 50 sum, above either alone) is not applied against the pool. Both
    // purchases stay counted, the refund is unmatched, and the group stays on To confirm.
    ['O: two counted purchases do not make one pooled cap', [[7002, 40], [7007, 10], [7003, -45]], 18, {}, { spent: 68, unmatched: 45, confirm: 1 }],
    // The refund's account picks out its purchase: the second purchase is on another account, so the refund has one eligible purchase and applies to it.
    ['P: a purchase on another account leaves the refund uniquely linked', [[7002, 40], [7007, 10, 'chequing-b'], [7003, -25]], 18, {}, { spent: 43, unmatched: 0, confirm: 0 }],
    // An ineligible credit that sorts BEFORE the valid refund takes none of the purchase's cap: a transfer credit, or a credit in another category,
    // is not a refund of this purchase (Atlas review of 2e2a7758). Same result as case A.
    ['Q: a transfer credit sorted before the refund consumes no cap', [[7002, 40], [7000, -30, 'chequing-a', false, 'Transfer'], [7003, -25]], 18, {}, { spent: 33, unmatched: 0, confirm: 0 }],
    ['R: a credit in another category sorted before consumes no cap', [[7002, 40], [7000, -30, 'chequing-a', false, 'Restaurants'], [7003, -25]], 18, {}, { spent: 33, unmatched: 30, confirm: 0 }], // the other-category credit has no purchase of its own, so it is unmatched on its own row
    // A control, not a regression: a refund on an account the page cannot identify never qualifies. The category is held (unavailable), not reduced.
    ['I: a refund on an unidentified account reduces nothing', [[7002, 40], [7003, -25, 'UNMAPPED']], 18, {}, { spent: null, unmatched: 0, confirm: 1 }],
  ];
  for (const [label, kids, separate, options, expected] of cases) {
    const got = read(kids, { separate, ...options });
    assert.deepEqual({ spent: got.spent, unmatched: got.unmatched, confirm: got.confirm }, expected, label + ' ' + JSON.stringify({ ...got, data: undefined }));
  }
  // Input-order matrix (Dot, #2307 reassessment): each group is read in EVERY order of its member rows (input order only; the dates and so the
  // posting chronology never change, and ties on one date must not change a total). Spend, the amount applied against the purchase, the amount
  // left unmatched and the existing "To confirm" count are asserted for the category row and, with Groceries unbudgeted, for Other spending.
  // The different-date pending copy is the case that read 58 / 50 on fc7b752c: the page drops that unposted copy, so it lends no room.
  const permutations = list => list.length < 2 ? [list] : list.flatMap((item, i) => permutations([...list.slice(0, i), ...list.slice(i + 1)]).map(rest => [item, ...rest]));
  const P = [7002, 40], V = [7003, -25];
  const matrix = [
    ['pending copy of the purchase on another date', [P, [7006, 40, 'chequing-a', true, 'Groceries', '2026-10-13'], [7003, -50]], { spent: 18, applied: 40, unmatched: 10, confirm: 1 }],
    ['transfer and other-category credits beside one valid refund', [P, [7000, -30, 'chequing-a', false, 'Transfer'], [7010, -30, 'chequing-a', false, 'Restaurants'], V], { spent: 33, applied: 25, unmatched: 30, confirm: 0 }],
    ['two valid partial refunds above the purchase', [P, V, [7004, -20]], { spent: 18, applied: 40, unmatched: 5, confirm: 1 }],
    ['two counted purchases (ambiguity control)', [P, [7007, 10], V], { spent: 68, applied: 0, unmatched: 25, confirm: 1 }],
  ];
  for (const [label, kids, expected] of matrix) {
    for (const order of permutations(kids)) {
      const got = read(order, { separate: 18 });
      assert.deepEqual({ spent: got.spent, applied: got.applied, unmatched: got.unmatched, confirm: got.confirm }, expected, label + ' in order ' + order.map(k => k[0]).join(',') + ' ' + JSON.stringify({ ...got, data: undefined }));
    }
  }
  for (const order of permutations(matrix[0][1])) assert.deepEqual(read(order, { separate: 18, noRow: true }).listed.slice().sort((a, b) => a - b), [-40, 18, 40], 'Other spending: the different-date pending copy lends no room, in order ' + order.map(k => k[0]).join(','));
  // The excess reaches the served category sheet through its existing "To confirm" notice (no new copy); a refund within its purchase shows none.
  for (const [kids, options, shown] of [[[[7002, 40], [7003, -50]], {}, true], [[[7002, 40], [7003, -25]], {}, false]]) {
    const page = await loadStackPage({ data: read(kids, { separate: 18, ...options }).data });
    assert.equal(page.status(), 'rendered');
    const sheet = page.sandbox.StackSheet.html(page.context(), 'budget:groceries').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ');
    assert.equal(/Transaction group · Oct 11 To confirm/.test(sheet), shown, JSON.stringify({ options, shown, sheet: sheet.slice(0, 160) }));
  }
  assert.deepEqual(read([[7002, 40], [7003, -50]], { separate: 18, noRow: true }).listed, [40, -40, 18], 'the Other reconciliation lists the matched part only');
  // The capped refund lists as the part it matched, never the full row (B: 40 and -40, the excess listed apart).
  assert.deepEqual(read([[7002, 40], [7003, -50]], { separate: 0 }).listed, [40, -40], 'the category lists the matched part only');
}

module.exports = { proveGroupedRefundCapAccount };

if (require.main === module) {
  proveGroupedRefundCapAccount().then(() => console.log('PASS simulator grouped refund cap and account'), error => {
    console.error(error);
    process.exitCode = 1;
  });
}
