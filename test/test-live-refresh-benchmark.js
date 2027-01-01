'use strict';
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const { CASE_NAMES, runCase } = require('../scripts/live-refresh-benchmark');
const MAIN_MONEY = require('./fixtures/benchmark-money-fields-38dc949bb.json');

// SHA-256 of each entire JSON document produced by the offline provider run, including field order. Keeping only digests
// here avoids checking in megabytes of generated output. The notes of every earlier re-pin (#1624 to #2307) are in this
// file's git history; each said that stripping exactly its added fields reproduced the pin before it.
//
// Re-pinned on 2026-12-22 for the locked build, over main 38dc949bb (the last head these pins were checked against).
// Every output of the locked build was diffed field by field against 38dc949bb's. The causes, by rule:
//  1. D24 (the first payment of a bill with only a name, no earlier own payment, note or link, does not settle it): the
//     invented 1,400 mortgage in the budget case stays due. Bills, remaining bills, paid bills, the glance list and the
//     representedActuals entry follow, and the debit counts as unmatched household cash (refreshTrust). Its cash is
//     already out of the observed balance (bill-payment-in-opening), so Surplus does not take it off again.
//  2. KNOWN RED (D310, real fault, reads too low): the Bills period balance takes that 1,400 off a second time
//     (1,647.01 -> 270; the right figure is 1,670). test-bills-period-balance-first-mortgage-known-red.js states it.
//     This pin records 270 as what the build prints today, not as right.
//  3. Amendment 3.7 (one pot): a category over its plan draws on another's unused room, so the household hold falls by the
//     22.99 shopping overspend (752.99 -> 730) and Surplus, the period close and what follows rise by 22.99.
//  4. D4 (a card minimum already held in the bill load is not extra-debt room again): extra-debt room 2,000 -> 1,940 and
//     the 60 goes to the later period's big-purchase allocation.
//  5. Amendment 3.6 ($0 only for a side with no known activity; an account that was not observed is unknown, so blank): Paid back, Paid toward and Still to pay back are blank where
//     the paying account was not observed (they were an estimated 0); the essentials weeklyCap and spendPermission are
//     blank where the cash input is unknown (the payday allocation's own `available` is null; the top-level pair already was).
//  6. Amendment 3.1-1 (keep uncertainty local): the cards and history cases publish an estimated Surplus of -14,457.47
//     where main published none. Worked by hand from the invented input: income 5,993.04 (4,199.82 + 1,292.84 + 500.38)
//     - bills 6,154.95 (5,350.17 of bills + 804.78 of card minimums) - Budget 14,295.56 (the larger of 5,844.03 budgeted
//     and 14,295.56 spent, one pot) - credit 0 (Bills pays no card in this input). No term reads high; the minimums sit
//     beside the purchases of the same cards (3.8), so if anything it reads low.
//  7. History case only: the settled-bills figure in the past and pay-period budget progress is 0 where main had none, with
//     each unpaid bill listed (reads low or equal, never high).
//  8. #2743 (2026-12-29, over main 45a261e29), cards and history: the five later periods publish their Surplus, where Bills' cash is
//     the only doubt. Diffed field by field: only that amount, its trust (estimated) and its reason moved, and each amount is the
//     sum of the income and deduction terms main already published for it.
//  9. #2806 (2026-12-30), budget: two rows of the Bills account list say that their label is Forecast's own word (`unnamed`). No figure:
//     `unmarked` is the digest from before, and the recommendation without the two display marks must still give it.
// 10. #2822 (2026-12-30), every case: Credit publishes what is left on its rows (totals.rowsLeft). One new figure; none before it moves:
//     the recommendation without it gives the digest from before (`unmarked`).
// 11. Amendment 3.31 (2027-01-01), every case: the periods after the next one publish their Savings card. Nothing else moves: the
//     recommendation without those cards (`unmarked`, as rule 10) gives the digest from before.
// 12. The owner, 2027-01-01, every case: the list of later yearly bills (upcomingAnnualBills, #2093) is gone. It was empty here. Nothing else
//     moves: with that one field put back after payPeriodViews, `forecast` and `unmarked` both gave the digests from before.
// Non-money additions (no figure): displayedPayee on each ledger row (cards and history data: stripping it reproduces
// main's data digest exactly), the payroll payee as the Bills transaction label, income item names, Savings totals
// fields (null), cashAssessment, creditRow, creditDisplay and the other Credit reasons, holdAffectedCards, eventsToPay.
const snapshots = {
  budget: {
    data: 'ab30361210938fc7fd200bc1533d4cc5e67548e2c2094fb649680cfdfc7070da',
    forecast: 'cc7080f38cc996bff3d10059774a558c96724eddff6d6a8aa9c8cdcc148c31e9',
    unmarked: 'b8c38a560849514183a7a21c1b6cae4b71f7e4402cc300a49db014312674d6b5',
  },
  cards: {
    data: '73ec9b7e6e4123154c79167ac7899446f958b063c4f922543b543061b9f5ae6c',
    priorData: '84d4da00e29679bfcd4779c5a9357d323871052787d73febb211cbc838bfc5ab',
    forecast: '4993ea83dfa4c95cb010c39a41541d0f8fc4ce2a4c0a2e8c59fcfeebc5060001',
    unmarked: '5fa77c1659a09c23e97fd8b806cc674ce42fb2ac3605cd61fbffbd11c49227b8',
  },
  history: {
    data: '7b1d62a6afd961506226b565dfb533403dfc79133c496d70f2748281b951424e',
    priorData: '00a5099f6c978e17ac0cf91b399f0d730b555cfee0f81674fe166d6d23792e67',
    forecast: '1d5d10e6f69ca80672220ed2a4e0c3dd58783b9e2769750b493e271850149b58',
    unmarked: '9830b50819f83163a5bb43ec6f9ee5040ddec08d3c671dab71675ccf7e879de5',
  },
};
const digest = value => crypto.createHash('sha256').update(JSON.stringify(value)).digest('hex');

// The named money fields. MAIN_MONEY holds, for every group of them (one path with its array indices blanked), the count
// and digest of main 38dc949bb's values; `moved` holds what the locked build prints for each group that differs.
const MONEY_KEYS = new Set(['afterHouseholdBudget', 'balanceAfterDeductions', 'predictedEndingBalance', 'budgetHold',
  'plannedPeriodClose', 'remainingBills', 'paidBills', 'afterDebtRepayment', 'allocation', 'setAsideThisPayday', 'allocated',
  'absorbable', 'hold', 'remaining', 'leftover', 'amount', 'actual', 'planned', 'spent', 'target', 'availableNow', 'capacity',
  'cashCapacity', 'requiredOperatingCash', 'remainingHousehold', 'weeklyCap', 'spendPermission', 'householdBudgetHold',
  'assignedBills', 'periodIncome', 'income', 'bills', 'household', 'mortgage', 'credit']);
function moneyLeaves(node, at, out) {
  if (Array.isArray(node)) node.forEach((item, i) => moneyLeaves(item, at + '/' + i, out));
  else if (node && typeof node === 'object') for (const key of Object.keys(node)) moneyLeaves(node[key], at + '/' + key, out);
  else if ((typeof node === 'number' || node === null) && MONEY_KEYS.has(at.slice(at.lastIndexOf('/') + 1))) out.push([at, node]);
  return out;
}
function moneyGroups(document) {
  const groups = new Map();
  for (const [at, value] of moneyLeaves(document, '', [])) {
    const key = at.replace(/\/\d+/g, '/[]');
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push([at, value]);
  }
  return new Map([...groups].map(([key, rows]) => [key, { n: rows.length, sha: digest(rows) }]));
}
// Each group that moved must match one rule here; a rule that matches nothing is stale. `only` limits it to the cases named.
const VIEW = /^\/(?:defaultView\/calendarPeriods\/\[\]|defaultView|payPeriodViews\/\[\]|pastPeriodViews\/\[\]|currentPeriodAction)/;
const RULES = [
  { rule: 'D24: a first, name-only payment leaves the bill due', re: /^(?:\/bills\/\[\]\/(?:actual|remaining)|\/billSections\/\[\]\/rows\/\[\]\/(?:actual|remaining)|\/paidBills|\/remainingBills|\/thisPeriodGlance\/\[\]\/(?:actual|allocated|amount|planned|remaining)|\/budgetProgress\/bills\/actual\/(?:amount|evidence\/\[\]\/actual)|\/billsAccountPeriodBalance\/remainingBills)$|^\/(?:plan|sim)Options\/currentPeriodActuals\/representedActuals\/\[\]\/actual$|^\/liveOverlay\/currentPeriodActuals\/representedActuals\/\[\]\/actual$/, only: ['budget'] },
  { rule: 'KNOWN RED (D310): the Bills period balance takes the bill off twice, reads too low (right figure 1,670)', re: /^\/billsAccountPeriodBalance\/(?:amount|evidence\/\[\]\/amount)$/, only: ['budget'] },
  { rule: 'Amendment 3.7: one pot, the shopping overspend draws on unused room', re: /^(?:\/balanceAfterDeductions|\/afterHouseholdBudget|\/predictedEndingBalance|\/budgetHold|\/plannedPeriodClose|\/leftover\/afterHouseholdBudget|\/operatingCashExplanation\/leftover|\/householdBudget\/\[\]\/(?:hold|remaining)|\/fromTodayFunding\/.*|\/paydaySchedule\/paydays\/\[\]\/cashCapacity|\/predictedEndingBalanceTerms\/.*|\/plannedPeriodCloseTerms\/budgetHold|\/stackSummary\/surplus\/terms\/household|\/billsAccountPeriodBalance\/household\/(?:remaining|target))$/, only: ['budget'] },
  { rule: 'Amendment 3.7 (the active period) and D4 (the later periods): extra-debt room', re: /^\/extraDebt\/allocated$/, only: ['budget'] },
  { rule: 'D4: a held card minimum is not extra-debt room again', re: /^(?:\/afterDebtRepayment|\/leftover\/afterDebtRepayment|\/bigPurchases\/\[\]\/(?:allocation|setAsideThisPayday))$|^\/paydayAllocation\/extraDebt\/absorbable$/, only: ['budget'] },
  { rule: 'Amendment 3.6: $0 only for a side with no known activity (blank where the paying account was not observed)', re: /^\/stackSummary\/credit\/(?:lines\/\[\]\/(?:paidBack|paidToward|stillToPayBack)|totals\/paidBack)\/amount$/ },
  { rule: 'Amendment 3.6: weekly cap and spend permission blank where the cash input is unknown', re: /^\/paydayAllocation\/essentials\/(?:weeklyCap|spendPermission)$/, only: ['cards', 'history'] },
  { rule: 'Amendment 3.7 (budget case) and 3.1-1 (cards, history): the Surplus amount', re: /^\/stackSummary\/surplus\/amount$/ },
  { rule: 'History case: settled bills 0 with each unpaid bill listed (was blank)', re: /^\/budgetProgress\/bills\/actual\/amount$/, only: ['history'] },
];
const ruleFor = (name, key) => {
  const rest = key.replace(VIEW, '') || key;
  return RULES.find(row => (!row.only || row.only.includes(name)) && (row.re.test(rest) || row.re.test(key)));
};
function compareToMain(name, type, document) {
  const label = name + '.' + type, recorded = MAIN_MONEY.main[label], moved = MAIN_MONEY.moved[label] || {};
  const now = moneyGroups(document), used = new Set(), unexplained = [];
  for (const [key, was] of Object.entries(recorded)) {
    const has = now.get(key);
    if (has && has.sha === was.sha) { assert.equal(moved[key], undefined, label + ' ' + key + ' is recorded as moved but did not'); continue; }
    const row = ruleFor(name, key);
    if (!row) { unexplained.push(key); continue; }
    used.add(row.rule);
    assert.equal(has ? has.sha : null, moved[key], label + ' ' + key + ': moved, but not to the recorded values (' + row.rule + ')');
  }
  assert.deepEqual(unexplained, [], label + ' money fields moved from main 38dc949bb with no rule');
  return used;
}

async function main() {
  assert.deepStrictEqual(CASE_NAMES.slice().sort(), Object.keys(snapshots).sort());
  const used = new Set();
  const stripPayee = value => JSON.parse(JSON.stringify(value, (key, item) => (key === 'displayedPayee' ? undefined : item)));
  for (const name of CASE_NAMES) {
    const { data, forecast } = await runCase(name);
    assert.equal(digest(data), snapshots[name].data, name + ' full refresh publication changed');
    assert.equal(digest(forecast), snapshots[name].forecast, name + ' full Forecast recommendation changed');
    let later = 0;
    const unmarked = JSON.parse(JSON.stringify(forecast, (key, item) => {
      if (item?.timelineRole === 'future' && item.stackSummary?.savings) {
        later++;
        return { ...item, stackSummary: { ...item.stackSummary, savings: null } };
      }
      return ['unnamed', 'cardId', 'rowsLeft'].includes(key) ? undefined : item;
    }));
    assert.ok(later > 0, name + ': the later periods publish their Savings card');
    assert.equal(digest(unmarked), snapshots[name].unmarked || snapshots[name].forecast, name + ': the display marks and the new figure move nothing else');
    // Cards and history: the only change to the publication since main is the displayed payee on each ledger row.
    if (snapshots[name].priorData) assert.equal(digest(stripPayee(data)), snapshots[name].priorData,
      name + ' publication differs from main by more than displayedPayee');
    for (const rule of compareToMain(name, 'data', data)) used.add(rule);
    for (const rule of compareToMain(name, 'forecast', forecast)) used.add(rule);
  }
  const stale = RULES.filter(row => !used.has(row.rule)).map(row => row.rule);
  assert.deepEqual(stale, [], 'a rule here matches no moved money field any more: remove or re-check it');
}

main().catch(error => { console.error(error); process.exitCode = 1; });
