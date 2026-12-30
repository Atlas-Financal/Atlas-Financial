'use strict';

// #1706 (Grok Bot, rule 17). The ruling, as recorded on the issue:
//   7348215375 (Slack 2026-12-02 07:02 MST): "the linked/grouped refund credit is capped at the purchase. Several partial refunds in the same
//   group or link add up only to that cap. Any excess stays unmatched, is not income, gets no category, and shows 'to confirm'."
//   7349916291 (Slack 2026-12-02 08:00 MST): "The refund must be posted, on the same account and in the same currency, and counts once.
//   The capped part reduces only that purchase. The excess stays unmatched, no category, not income, shows 'to confirm'."
// Dot's FINISH (#2307 7563370367) on Grok Bot's answer and the lead's B5 decision (7563077455): a grouped posted refund reduces ONE POSTED
// original of its own provider group, once, up to its amount. The original is a posted, positive exact-cents row of that group on the refund's
// proved account and currency, dated on or before the observation, that the page counts as spend in the refund's category. A pending row of
// any date never lends cap and never competes with a posted original; nothing is matched across the group boundary. Zero or two or more
// posted originals, or a refund with no usable date, apply none of it.
//
// Invented household only. A Groceries original of 40, a separate same-category purchase of 18, observation 2026-10-14. Every expected figure
// is worked by hand: spent = what the category counts, applied = the part of the refunds matched to the original, unmatched = the excess.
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

async function proveGroupedRefundPostedOriginal() {
  const permutations = list => list.length < 2 ? [list] : list.flatMap((item, i) => permutations([...list.slice(0, i), ...list.slice(i + 1)]).map(rest => [item, ...rest]));
  const P = [7002, 40], V = [7003, -25];
  const A = 'chequing-a';
  // [label, kids, expected]. Every input order of each group is read; posting chronology (the dates) never changes, and same-date tie order
  // may change which refund holds which part but never a total.
  // [label, kids, expected, separate same-category purchase outside the group (default 18)].
  const cases = [
    ['P1 refund below the posted original', [P, V], { spent: 33, applied: 25, unmatched: 0, confirm: 0 }],
    ['P2 refund above the posted original', [P, [7003, -50]], { spent: 18, applied: 40, unmatched: 10, confirm: 1 }],
    ['P3 two partial refunds add up only to the original', [P, V, [7004, -25]], { spent: 18, applied: 40, unmatched: 10, confirm: 1 }],
    ['P4 two valid partials above the original, same date', [P, V, [7004, -20]], { spent: 18, applied: 40, unmatched: 5, confirm: 1 }],
    // RE-POINT (#1706), P5, P7 and P9: the ledger's group says what the credit gives back. Another account, another line of the budget or a second
    // purchase in the group doesn't take that away: 18 + 40 - 25 = 33; 18 + 40 - 40, no more than was bought = 18; 18 + 40 + 10 - 25 = 43.
    ['P5 a refund on another account counts', [P, [7003, -25, 'chequing-b']], { spent: 33, applied: 25, unmatched: 0, confirm: 0 }],
    ['P6 a pending refund does not count yet', [P, [7003, -25, A, true]], { spent: 58, applied: 0, unmatched: 0, confirm: 1 }],
    ['P7 transfer credit and other-category credit beside one valid refund', [P, [7000, -30, A, false, 'Transfer'], [7010, -30, A, false, 'Restaurants'], V], { spent: 18, applied: 40, unmatched: 15, confirm: 0 }],
    ['P8 a transfer debit beside the original lends no room', [P, [7005, 30, A, false, 'Transfer'], [7003, -80]], { spent: 18, applied: 40, unmatched: 40, confirm: 1 }],
    ['P9 two posted originals', [P, [7007, 10], V], { spent: 43, applied: 25, unmatched: 0, confirm: 0 }],
    ['P10 an original on another account leaves the refund uniquely linked', [P, [7007, 10, 'chequing-b'], V], { spent: 43, applied: 25, unmatched: 0, confirm: 0 }],
    ['P11 a posted original dated after the observation is no original', [[7002, 40, A, false, 'Groceries', '2026-10-16'], V], { spent: 18, applied: 0, unmatched: 25, confirm: 1 }],
    ['P12 a refund on an unidentified account reduces nothing', [P, [7003, -25, 'UNMAPPED']], { spent: null, applied: 0, unmatched: 0, confirm: 1 }],
    ['P13 a refund dated after the observation is outside the reading altogether', [P, [7003, -25, A, false, 'Groceries', '2026-10-16']], { spent: 58, applied: 0, unmatched: 0, confirm: 0 }],
    // An older proved original qualifies: the refund reduces the category on its OWN date and never rewrites the earlier period.
    ['P14 an original from the previous pay period, refund below it', [[7002, 40, A, false, 'Groceries', '2026-09-20'], V], { spent: -7, applied: 25, unmatched: 0, confirm: 0 }],
    ['P15 an original from the previous pay period, refund above it', [[7002, 40, A, false, 'Groceries', '2026-09-20'], [7003, -50]], { spent: -22, applied: 40, unmatched: 10, confirm: 1 }],
    // Existing identity proof: a provider row served twice holds the category (To confirm); the refund neither applies nor shows unmatched twice.
    ['P16 the same provider refund served twice', [P, V, V], { spent: null, applied: 0, unmatched: 0, confirm: 1 }],
    // Rejected shapes: a pending purchase never lends cap (lead's B5 decision on Grok Bot's answer).
    ['R1 a cross-date pending twin in the group, its posted original outside the group', [[7006, 40, A, true, 'Groceries', '2026-10-10'], V], { spent: 40, applied: 0, unmatched: 25, confirm: 1 }, 40],
    ['R2 a pending debit dated after the observation', [[7006, 40, A, true, 'Groceries', '2026-10-16'], V], { spent: 18, applied: 0, unmatched: 25, confirm: 1 }],
    ['R3 an unposted-only group (a pending purchase on another date)', [[7006, 40, A, true, 'Groceries', '2026-10-12'], V], { spent: 18, applied: 0, unmatched: 25, confirm: 1 }],
    ['R4 a pending copy beside a posted original is ignored; the posted one qualifies', [P, [7006, 40, A, true, 'Groceries', '2026-10-12'], [7003, -50]], { spent: 18, applied: 40, unmatched: 10, confirm: 1 }],
    // R5: the protected legacy control CHANGES by the lead's decision: while the purchase is pending the refund is unmatched; R5b: once it posts it applies.
    ['R5 legacy control, pending phase: one pending purchase, posted refund', [[7002, 40, A, true], V], { spent: 18, applied: 0, unmatched: 25, confirm: 1 }],
    ['R5b legacy control, posted phase: the same purchase posted', [P, V], { spent: 33, applied: 25, unmatched: 0, confirm: 0 }],
  ];
  for (const [label, kids, expected, separate = 18] of cases) {
    for (const order of permutations(kids)) {
      const got = read(order, { separate });
      assert.deepEqual({ spent: got.spent, applied: got.applied, unmatched: got.unmatched, confirm: got.confirm }, expected,
        label + ' in order ' + order.map(k => k[0]).join(',') + ' ' + JSON.stringify({ ...got, data: undefined }));
    }
  }
  // One cap for three readers: the same group read with its category unbudgeted lands in Other spending with the same matched part.
  for (const order of permutations([P, [7003, -50]])) {
    assert.deepEqual(read(order, { separate: 18, noRow: true }).listed.slice().sort((a, b) => a - b), [-40, 18, 40], 'Other spending lists the matched part only');
  }
  // RP-BUDGET re-point, rule 3.3 (no confirmation wording on the page). Was: the excess reached the served category sheet through a
  // "To confirm" notice. Now neither sheet carries confirmation wording; the excess stays out of the category (the engine figures
  // above still pin spent 18 / applied 40 / unmatched 10 / one group held for review), so the sheet reads the hand value
  // Groceries $18 / $300 in the excess case (18 + 40 - 40) and $33 / $300 in the within-original case (18 + 40 - 25).
  for (const [kids, printed] of [[[P, [7003, -50]], 'Groceries $18 / $300'], [[P, V], 'Groceries $33 / $300']]) {
    const page = await loadStackPage({ data: read(kids, { separate: 18 }).data });
    assert.equal(page.status(), 'rendered');
    const sheet = page.sandbox.StackSheet.html(page.context(), 'budget:groceries').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ');
    assert.equal(/[Tt]o confirm/.test(sheet), false, 'no confirmation wording on the sheet (3.3) ' + JSON.stringify(sheet.slice(0, 160)));
    assert.ok(sheet.includes(printed), 'the sheet prints ' + printed + ' ' + JSON.stringify(sheet.slice(0, 160)));
  }
}

module.exports = { proveGroupedRefundPostedOriginal };

if (require.main === module) {
  proveGroupedRefundPostedOriginal().then(() => console.log('PASS simulator grouped refund posted original'), error => {
    console.error(error);
    process.exitCode = 1;
  });
}
