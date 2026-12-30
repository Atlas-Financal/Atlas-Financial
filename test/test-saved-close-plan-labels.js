'use strict';
// A saved (closed) pay period never says its plan is "Unavailable" beside plan
// amounts it shows. Invented data only
// (test/fixtures/private-period-history-input.js; cycle Feb 1-14 2030:
// groceries 40, fuel 15, income 200, plus an invented $30 bill). Every
// expectation below is written by hand from those authored numbers.
//
// Original regression: the saved close keeps each row's planned amount and its
// period totals, but not the comparison of actual against plan. The page read
// that missing comparison as the whole plan and printed "Historical original plan unavailable", "Original plan:
// Unavailable" and "Actual and plan unknown" on the same screen that prints
// the saved planned amounts.
//
//   L1 the saved close holds the planned amounts and its period totals, and
//      no actual-against-plan comparison
//   L2 the Stack category sheets print the saved spend and original plan
//   L3 only the saved estimate prints the estimate mark. Missing and unrecognised
//      confidence never become confirmed.
//   L4 a missing saved plan omits that category’s denominator. A saved zero prints.
//   L5 Income, Bills and Household name the missing comparison, never the
//      plan and never a total the close saved and prints, on the compact page
//      the Stack page draws a saved close with (stack-saved-close.js)
//   L6 no dollar amount changes: every amount on the saved-close drawing is a
//      number the close saved, and today's different groceries target (80)
//      appears nowhere on it
//   L7 control: an uncaptured completed period keeps its wording
const assert = require('node:assert/strict');
const test = require('node:test');
const { loadStackPage, loadHeldStackPage, stripMarkup } = require('./lib/budget-page-harness');
const { whole } = require('./lib/whole-dollars');
const F = require('../public/forecast');
const History = require('../scripts/private-period-history');
const Pg = require('../scripts/private-period-history-postgres');
const { START, END, NEXT, input } = require('./fixtures/private-period-history-input');

let checks = 0;
const ok = (value, label) => { assert.ok(value, label); checks++; };
const bill = () => [{ id: 'invented-bill', label: 'Invented bill', frequency: 'monthly', day: 10, amount: 30,
  confidence: 'confirmed', payingAccount: 'chequing-a' }];
const at = raw => { const clean = JSON.parse(JSON.stringify(raw)); const time = clean.capturedAt; delete clean.capturedAt; return [clean, () => new Date(time)]; };

// The close is saved on Feb 16 under groceries 40. Today is Feb 20 and the
// groceries target has since been raised to 80, so a saved amount and today's
// can be told apart.
const closeRaw = input({ day: '2030-02-16', kind: 'closing', periodStart: START, bills: bill() });
delete closeRaw.kind; delete closeRaw.periodStart;
const [late, lateNow] = at(closeRaw);
const record = Pg.project(History.captureClosing(late, { now: lateNow }));
const saved = record.content.publication;
const todayData = input({ day: '2030-02-20', kind: 'first-observed', periodStart: NEXT, bills: bill() }).data;
const today = todayData.plan;
today.budget.categories.find(row => row.id === 'groceries').plannedPayday = 80;
const advise = history => F.recommend(today, '2030-02-20', { debts: [], periods: [], ...(history ? { periodHistory: history } : {}) });
const viewOf = advice => advice.payPeriodViews.find(row => row.start === START && row.end === END);
const savedAdvice = advise([record]), past = viewOf(savedAdvice);
const plainAdvice = advise(null), plain = viewOf(plainAdvice);

// L1 what the close holds.
const savedRow = id => saved.householdBudget.find(row => row.id === id);
ok(past.capturedClose && past.capturedClose.source === 'period-history' && past.lookback === true, 'L1 the period is a saved close');
ok(savedRow('groceries').planned === 40 && savedRow('fuel').planned === 15, 'L1 the close saved the category plans (groceries 40, fuel 15)');
ok(saved.income[0].planned === 200 && saved.bills[0].planned === 30, 'L1 the close saved the income plan (200) and the bill plan (30)');
ok(past.budgetProgress === null, 'L1 the close saved no actual-against-plan comparison (no progress publication)');
ok(saved.incomeTotal === 200 && saved.totalBillsThisPeriod === 30 && saved.budgetHold === 12.34,
  'L1 the close saved its period totals (income 200, bills 30, spending deduction 12.34)');
ok(plain.householdBudget.find(row => row.id === 'groceries').planned === 80, "L1 control: today's groceries target is 80, not the saved 40");
// The store keeps each category row's trust tag for saved-period trends
// (untagged at the close, so 'calculated'); the reprint does not carry it, so
// the page below reads exactly as before.
ok(saved.householdBudget.every(row => row.trust === 'calculated' && !['plannedTrust', 'confidence'].some(key => Object.hasOwn(row, key))),
  'L1 the close saved each untagged household category row as calculated, and no other trust word');
ok(past.householdBudget.every(row => !['plannedTrust', 'confidence', 'trust'].some(key => Object.hasOwn(row, key))),
  'L1 the reprinted saved period carries no trust word on a household category row');
ok(!plain.capturedClose, 'L1 control: without the archive the period is an uncaptured completed period');

// L2–L4. Boot the Stack with a real projected archive record and select the
// saved period. The current document deliberately has a different plan.
async function savedStack(close) {
  const page = await loadStackPage({ data: { ...todayData, periodHistory: [close] }, periods: [] });
  assert.equal(page.status(), 'rendered', 'Stack rendered');
  assert.equal(page.selectPeriod(START), START, 'the saved period chip selects the intended period');
  assert.deepEqual(page.errors, [], 'Stack boot and selection have no errors');
  const view = viewOf(page.context().recommendation);
  assert.equal(view?.capturedClose?.source, 'period-history', 'the selected period is the saved close');
  return function categoryFigures(id) {
    const row = view.householdBudget.find(item => item.id === id);
    assert.ok(row, 'the saved period publishes ' + id);
    const key = 'budget:' + id;
    assert.ok(page.blockHtml('cards').includes('data-stack-sheet="' + key + '"'), 'the Budget card opens ' + id);
    const html = page.sandbox.StackSheet.html(page.context(), key);
    const nums = /<div class="stack-sheet-big stack-n"><span[^>]*>([^<]*)<\/span>(?:<i([^>]*)> \/ ([^<]*)<\/i>)?<\/div>/.exec(html);
    assert.ok(nums, 'the sheet has a spent headline for ' + id);
    assert.doesNotMatch(html, /invented-word/, 'an unrecognised archived trust tag stays off the page');
    return {
      spent: row.spent, planned: row.planned, printedSpent: nums[1], printedPlan: nums[3] ?? null,
      savedConfidence: ['estimated', 'confirmed'].includes(row.confidence) ? row.confidence : null,
      estimatedPlan: /\bstack-est\b/.test(nums[2] || ''),
    };
  };
}

test('Stack sheets retain each saved category amount, its own trust and missing values', async () => {
  const figures = await savedStack(record);
  const groceries = { spent: 12.34, planned: 40, printedSpent: '$12', printedPlan: '$40', savedConfidence: null, estimatedPlan: false };
  assert.deepEqual(figures('groceries'), groceries, 'saved grocery spend and original target');
  const others = [['fuel', 15, '$15'], ['restaurants', 10, '$10'], ['pets', 5, '$5']];
  for (const [id, planned, printedPlan] of others) {
    assert.deepEqual(figures(id), { spent: 0, planned, printedSpent: '$0', printedPlan, savedConfidence: null, estimatedPlan: false },
      'the saved figures belong to ' + id);
  }

  for (const confidence of ['estimated', 'confirmed', 'invented-word']) {
    const close = structuredClone(record);
    close.content.publication.householdBudget.find(row => row.id === 'groceries').confidence = confidence;
    const changed = await savedStack(close);
    assert.deepEqual(changed('groceries'), { ...groceries,
      savedConfidence: confidence === 'invented-word' ? null : confidence, estimatedPlan: false },
      'the saved plan keeps its own ' + confidence + ' trust and draws plain (owner decision, Dale, 2026-11-23: no estimate styling)');
    assert.deepEqual(changed('fuel'), figures('fuel'), 'the neighbouring row keeps its own trust');
  }
  for (const [planned, printedPlan] of [[null, null], [0, '$0']]) {
    const close = structuredClone(record);
    close.content.publication.householdBudget.find(row => row.id === 'groceries').planned = planned;
    const changed = await savedStack(close);
    assert.deepEqual(changed('groceries'), { ...groceries, planned, printedPlan },
      'missing and zero plans preserve the independently known spend');
    assert.deepEqual(changed('fuel'), figures('fuel'), 'a changed saved plan applies to its category alone');
  }
});

test('the held page prints its saved figures beside the archived category plans', async () => {
  const close = structuredClone(record);
  close.content.closingState = 'complete-at-capture';
  const page = await loadHeldStackPage(todayData, [close]);
  assert.equal(page.status(), 'rendered');
  assert.equal(page.selectedKey(), START);
  const html = page.blockHtml('waterfall');
  const text = stripMarkup(html);
  assert.match(text, /Income \$200\b/);
  assert.match(text, /Total bills this period \$30\b/);
  assert.match(text, /Paid bills this period \$0\b/);
  assert.match(text, /Household budget \$12\b/);
  assert.match(text, /Groceries Planned \$40 Spent \$12\b/);
  assert.doesNotMatch(text, /\$80\b|Historical original plan unavailable|Actual and plan unknown/);
  assert.doesNotMatch(html, /data-budget-(?:actual|planned)-amount=/);
  const savedNumbers = new Set();
  function collect(value) {
    // The view prints whole dollars, a bill of its list keeps its cents (Dale, 2026-12-29).
    if (typeof value === 'number') savedNumbers.add(Math.abs(value).toFixed(2)).add(String(whole(Math.abs(value))));
    else if (value && typeof value === 'object') Object.values(value).forEach(collect);
  }
  collect(saved);
  const printed = text.match(/\$[\d,]+(?:\.\d\d)?/g) || [];
  assert.ok(printed.length > 5, 'positive control: the view prints amounts');
  for (const token of printed) {
    assert.ok(savedNumbers.has(token.replace(/[$,]/g, '')), 'the printed amount comes from the close');
  }
});

console.log('Saved-close archive and saved-close drawing assertions: ' + checks);
