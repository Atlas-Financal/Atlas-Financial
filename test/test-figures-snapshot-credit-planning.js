'use strict';
/* B100 — figures-snapshot covers Planning published figures, and no longer
 * covers Credit, Bills or Subscriptions (their pages are switched off and
 * are being removed under #822).
 * `node test/test-figures-snapshot-credit-planning.js`
 *
 * The snapshot copies the same Forecast.recommend
 * majorPlans / paydayAllocation / knowledge the pages render. It does not
 * recompute headroom, minimums, verdicts, or range midpoints. Plan-page keys
 * that already existed on main stay present and unchanged.
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');
const F = require('../public/forecast.js');
const { buildFiguresSnapshot } = require('../scripts/figures-snapshot.js');
const { sourceText } = require('./test-source-text');

const ROOT = path.join(__dirname, '..');
const MAIN = 'origin/main';
// PR #264's before/after absence proof needs its immutable pre-change source;
// current main contains the new keys as soon as that PR is merged.
const BEFORE_HOUSEHOLD_BUDGET_TOTAL = '6626b39fd5ce8416659ee93f2ead9a85084de7ba';
const read = file => sourceText(fs.readFileSync(path.join(ROOT, file), 'utf8'));
const live = JSON.parse(fs.readFileSync(path.join(ROOT, 'data.json'), 'utf8'));
const periods = JSON.parse(fs.readFileSync(path.join(ROOT, 'public/periods.json'), 'utf8'));

let failures = 0;
const ok = (cond, label, detail = '') => {
  if (!cond) failures++;
  console.log(`  ${cond ? 'PASS' : 'FAIL'}  ${label}${detail ? '  — ' + detail : ''}`);
};
const round = n => n == null ? null : Math.round(Number(n) * 100) / 100;
const same = (a, b) => {
  if (typeof a === 'number' && typeof b === 'number') return Math.abs(a - b) <= 0.005;
  return a === b;
};

const PLAN_PREFIX = /^(meta|cash|plan|payday|operating|totals|budget|scoreboard|debt|balance|heloc|action|policy)\./;
const PLAN_KEYS_ON_MAIN = [
  'meta.asOf', 'meta.windowDays', 'meta.targetBuffer', 'meta.scenario',
  'cash.spendableToday', 'cash.elsewhere.operational', 'cash.elsewhere.purpose-reserve',
  'cash.elsewhere.other-liquid', 'plan.mode', 'plan.weeklyCap', 'plan.weeklyCapMonthly',
  'plan.effectiveFrom', 'plan.bindingDate', 'plan.bindingBalance', 'plan.endingCash',
  'plan.lowestCash', 'plan.lowestCashDate', 'payday.available', 'payday.obligations',
  'payday.essentials', 'payday.liquidity', 'payday.futureCosts', 'payday.extraDebt',
  'payday.unallocated', 'payday.riskShortfall', 'operating.this.start',
  'operating.this.end', 'operating.this.opening', 'operating.this.available',
  'operating.this.incomeAdded',
  'operating.this.otherIncome',
  'operating.this.incomeTotal',
  'operating.this.projectedEnding',
  'operating.this.householdBudgetTotal', 'operating.liveCurrentBalance',
  'operating.next.start', 'operating.next.end',
  'operating.next.available', 'operating.next.incomeAdded',
  'operating.next.otherIncome', 'operating.next.incomeTotal',
  'operating.next.projectedEnding',
  'operating.next.householdBudgetTotal', 'totals.confirmedIncome', 'totals.estimatedIncome',
  'totals.obligations', 'totals.bills', 'totals.commitments', 'totals.nonCashInterest',
  'budget.basis', 'budget.essentialPerMonth', 'budget.requiredPerMonth',
  'budget.requiredPerWeek', 'budget.discretionaryPerMonth', 'budget.reservePerMonth',
  'budget.datedPerMonth', 'budget.foodAndFuelPerMonth', 'budget.foodAndFuelPerWeek',
  'scoreboard.today.cash', 'scoreboard.today.consumerDebt', 'scoreboard.today.heloc',
  'scoreboard.today.creditHeadroom', 'scoreboard.today.facilitiesOverLimit',
  'scoreboard.day30.cash', 'scoreboard.day30.consumerDebt', 'scoreboard.day30.heloc',
  'scoreboard.day30.creditHeadroom', 'scoreboard.day30.facilitiesOverLimit',
  'scoreboard.day60.cash', 'scoreboard.day60.consumerDebt', 'scoreboard.day60.heloc',
  'scoreboard.day60.creditHeadroom', 'scoreboard.day60.facilitiesOverLimit',
  'scoreboard.day90.cash', 'scoreboard.day90.consumerDebt', 'scoreboard.day90.heloc',
  'scoreboard.day90.creditHeadroom', 'scoreboard.day90.facilitiesOverLimit',
  'debt.interestOverWindow',   'debt.overLimit.triangle', 'debt.overLimit.travelvisa', 'balance.assets', 'balance.debts',
  'balance.consumerDebtPosted', 'balance.consumerDebtPending',
  'balance.consumerDebtEffective', 'balance.securedDebt', 'heloc.vsLastMonth',
  'heloc.vsLastMonthVerdict', 'action.next',
  'action.nextAmount', 'action.nextDue', 'action.openCount', 'policy.nextDollarTarget',
];

/* ---------------------------------------------------------------- fixtures */
const CREDIT_AS_OF = '2026-03-10';
function creditFixture() {
  return {
    meta: { asOf: CREDIT_AS_OF },
    revolvingExtra: [],
    debts: [
      { id: 'card-a', label: 'Card A', secured: false, balance: 4200.10, pending: 300.55, pendingUnknown: false,
        limit: 5000, rate: 21.99, payment: 120, frequency: 'Monthly minimum', confidence: 'verified' },
      { id: 'card-b', label: 'Card B', secured: false, balance: 500, pendingUnknown: true,
        limit: 2000, rate: 19.99, payment: 25, frequency: 'Monthly minimum', confidence: 'verified' },
      { id: 'card-over', label: 'Card Over', secured: false, balance: 1050, pending: 0, pendingUnknown: false,
        limit: 1000, rate: 24.99, payment: 10, frequency: 'Monthly minimum', confidence: 'verified' },
      { id: 'heloc', label: 'HELOC', secured: true, balance: 90000, pending: 0, limit: 100000, rate: 4.9,
        payment: 400, interestTreatment: 'capitalised', cashPayment: 0, monthlyInterest: 400,
        confidence: 'verified' },
      { id: 'mortgage', label: 'Mortgage', secured: true, balance: 500000, pending: 0, limit: null, rate: 3.64,
        payment: 1600, frequency: 'Bi-weekly', confidence: 'verified' },
    ],
    plan: {
      windowDays: 91,
      defaults: { scenario: 'expected', targetBuffer: 0, extraDebtMonthly: 0 },
      opening: { asOf: CREDIT_AS_OF },
      startingCash: { breakdown: [{ id: 'chequing-a', label: 'Chequing A', value: 5000 }, { id: 'chequing-b', value: 0 }] },
      income: [{ id: 'pay', label: 'Pay', frequency: 'biweekly', anchor: '2026-03-06', amount: 2000, confidence: 'confirmed' }],
      obligations: [
        { id: 'mortgage', debtId: 'mortgage', effect: 'payment', label: 'Mortgage', frequency: 'biweekly',
          anchor: '2026-03-06', amount: 1600, confidence: 'confirmed', payingAccount: 'chequing-a' },
        { id: 'heloc', debtId: 'heloc', effect: 'capitalise', label: 'HELOC interest', frequency: 'monthly', day: 31,
          amount: 400, confidence: 'confirmed', nonCash: true, payingAccount: 'chequing-a',
          cashPayment: 400, cashDay: 21, cashFirstDue: '2026-03-21', cashLabel: 'HELOC minimum', cashConfidence: 'estimated' },
        { id: 'card-a', debtId: 'card-a', effect: 'payment', label: 'Card A minimum', frequency: 'monthly', day: 15,
          amount: 120, confidence: 'estimated', payingAccount: 'chequing-a' },
        { id: 'card-b-mar', debtId: 'card-b', effect: 'payment', label: 'Card B — March statement minimum', frequency: 'once',
          date: '2026-03-20', amount: 25, confidence: 'confirmed', payingAccount: 'chequing-a' },
        { id: 'card-over', debtId: 'card-over', effect: 'payment', label: 'Card Over minimum', frequency: 'monthly', day: 5,
          amount: 10, confidence: 'estimated', payingAccount: 'chequing-a' },
      ],
      bills: [],
      commitments: [],
    },
  };
}

const PLANNING_AS_OF = '2026-03-10';
function planningFixture() {
  return {
    meta: { asOf: PLANNING_AS_OF },
    revolvingExtra: [],
    debts: [],
    plan: {
      windowDays: 91,
      defaults: { scenario: 'expected', targetBuffer: 0, extraDebtMonthly: 0 },
      opening: { asOf: PLANNING_AS_OF },
      startingCash: { breakdown: [{ id: 'chequing-a', label: 'Chequing A', value: 50000 }, { id: 'chequing-b', value: 0 }] },
      income: [{ id: 'pay', label: 'Pay', frequency: 'biweekly', anchor: '2026-03-06', amount: 2000, confidence: 'confirmed' }],
      obligations: [],
      bills: [],
      commitments: [
        { id: 'dated-point', date: '2026-04-10', label: 'Dated point cost', amount: 800, confidence: 'estimated', adjustable: true },
        { id: 'point', label: 'Point estimate', amount: 2000, when: 'late Sep 2026', confidence: 'estimated' },
        { id: 'range', label: 'Range cost', amount: null, amountMin: 700, amountMax: 1200, when: 'Fall 2026', confidence: 'estimated', adjustable: true },
        { id: 'tbd', label: 'Timing TBD cost', amount: 1000, when: 'timing TBD', confidence: 'estimated' },
      ],
    },
  };
}

function snapshotRecommend(data) {
  return F.recommend(data.plan, data.meta.asOf, {
    scenario: data.plan.defaults.scenario, incomeOverrides: {}, disabled: [],
    extraDebtMonthly: data.plan.defaults.extraDebtMonthly || 0,
    targetBuffer: data.plan.defaults.targetBuffer,
    fundingSources: (data.plan.funding || {}).options,
    extraFacilities: data.revolvingExtra,
  });
}

function runCli(args = []) {
  return JSON.parse(execFileSync(process.execPath, [
    path.join(ROOT, 'scripts/figures-snapshot.js'), ...args,
  ], { encoding: 'utf8', cwd: ROOT, maxBuffer: 64 * 1024 * 1024 }));
}

// The reference revision's own script on today's data.json. `--household-only`
// selects the household map from a G1-or-later script; an older script
// ignores its arguments and emits that same household map.
function runReferenceSnapshot(ref) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'figures-snapshot-main-'));
  try {
    // The reference revision's whole scripts/ tree, so its snapshot script
    // runs against its own sibling modules, never the working tree's copies.
    const archive = execFileSync('git', ['archive', '--format=tar', ref, 'scripts'], {
      cwd: ROOT, maxBuffer: 256 * 1024 * 1024,
    });
    execFileSync('tar', ['-x', '-C', tmp], { input: archive });
    fs.symlinkSync(path.join(ROOT, 'public'), path.join(tmp, 'public'),
      process.platform === 'win32' ? 'junction' : 'dir');
    fs.copyFileSync(path.join(ROOT, 'data.json'), path.join(tmp, 'data.json'));
    return JSON.parse(execFileSync(process.execPath, [
      path.join(tmp, 'scripts/figures-snapshot.js'), '--household-only',
    ], { encoding: 'utf8', cwd: tmp, maxBuffer: 64 * 1024 * 1024 }));
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

const snapSrc = sourceText(read('scripts/figures-snapshot.js'));
const stripComments = src => String(src).replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');

console.log('=== 1. Credit, Bills and Subscriptions are no longer snapshotted ===');
{
  // The Credit, Bills and Subscriptions pages are switched off and are being
  // removed under #822. Their snapshot sections are gone, so the figures
  // check no longer compares fields no page publishes. The credit fixture and the live
  // household input must both produce no key in those three families.
  const gone = snap => Object.keys(snap).filter(k => /^(credit|bills|subscriptions)\./.test(k));
  const fixtureKeys = gone(buildFiguresSnapshot(creditFixture(), null));
  ok(fixtureKeys.length === 0, 'the credit fixture snapshot carries no credit.*, bills.* or subscriptions.* key',
    fixtureKeys.slice(0, 3).join(', '));
  const liveKeys = gone(buildFiguresSnapshot(live, periods));
  ok(liveKeys.length === 0, 'the live household snapshot carries no credit.*, bills.* or subscriptions.* key',
    liveKeys.slice(0, 3).join(', '));
  ok(!/F\.creditAccounts\(|F\.householdBills\(|F\.householdSubscriptions\(/.test(
    String(snapSrc).replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '')),
    'figures-snapshot.js no longer calls the three removed pages\' Forecast composers');
}

console.log('\n=== 2. Planning / majorPlans published figures have stable snapshot keys ===');
{
  const fx = planningFixture();
  const snap = buildFiguresSnapshot(fx, null);
  const advice = snapshotRecommend(fx);
  ok(Array.isArray(advice.majorPlans) && advice.majorPlans.length >= 4,
    'fixture recommend returns majorPlans');
  ok(snap['planning.horizonEnd'] === advice.knowledge.end,
    'planning.horizonEnd is Forecast.knowledge.end');
  ok(same(snap['planning.encumbered'], round(advice.knowledge.encumbered)),
    'planning.encumbered is Forecast.knowledge.encumbered');
  const alloc = advice.paydayAllocation || {};
  const paydayRows = [...(alloc.futureCosts || []), ...(alloc.optional || [])];
  const unresolved = new Set((alloc.unresolved || []).map(r => r.id));
  for (const row of advice.majorPlans) {
    const p = `planning.${row.id}`;
    ok(snap[`${p}.verdict`] === row.verdict, `${row.id} verdict is Forecast.majorPlans.verdict`);
    ok(same(snap[`${p}.remaining`], round(row.remaining)),
      `${row.id} remaining is Forecast.majorPlans.remaining`);
    if (row.need != null) {
      ok(same(snap[`${p}.need`], round(row.need)), `${row.id} need is the point amount`);
      ok(snap[`${p}.amountMin`] === undefined && snap[`${p}.amountMax`] === undefined,
        `${row.id} does not invent range bounds`);
    }
    if (row.amountMin != null) ok(same(snap[`${p}.amountMin`], round(row.amountMin)), `${row.id} amountMin copied`);
    if (row.amountMax != null) ok(same(snap[`${p}.amountMax`], round(row.amountMax)), `${row.id} amountMax copied`);
    if (row.when) ok(snap[`${p}.when`] === row.when, `${row.id} when is copied verbatim`);
    if (row.date) ok(snap[`${p}.date`] === row.date, `${row.id} date is the Forecast date`);
    const payday = paydayRows.find(item => item.id === row.id);
    if (payday) {
      ok(same(snap[`${p}.allocated`], round(payday.allocated || 0)),
        `${row.id} allocated is paydayAllocation`);
      if (payday.projectedByDeadline != null) {
        ok(same(snap[`${p}.projectedByDeadline`], round(payday.projectedByDeadline)),
          `${row.id} projectedByDeadline is paydayAllocation`);
      }
    } else if (unresolved.has(row.id)) {
      ok(snap[`${p}.allocated`] === 'not-assigned',
        `${row.id} unresolved set-aside is not-assigned, not $0`);
    }
  }
  const range = advice.majorPlans.find(r => r.id === 'range');
  ok(range && range.amountMin === 700 && range.amountMax === 1200, 'range row is a range');
  ok(snap['planning.range.amountMin'] === 700 && snap['planning.range.amountMax'] === 1200,
    'range stays min/max; no midpoint key');
  ok(!Object.keys(snap).some(k => /midpoint|midRange|rangeMid/i.test(k)),
    'snapshot invents no midpoint key');
  const midpoint = (700 + 1200) / 2;
  ok(!Object.values(snap).includes(midpoint),
    'snapshot does not store the range midpoint as a value');
}

console.log('\n=== 2b. Planning trajectory published figures have stable snapshot keys ===');
{
  const snap = buildFiguresSnapshot(live, periods);
  // The published Road Ahead: the Budget adapter at the recommended weekly figure (#1978).
  const liveAdviceForRoad = snapshotRecommend(live);
  const traj = F.baselineTrajectory(live.plan, live.debts, F.budgetAsOf(live),
    F.budgetTrajectoryInputs(live, liveAdviceForRoad, {
      periods, weekly: liveAdviceForRoad.weekly, weeklyOverride: null, settlementEvidence: null,
    }));
  ok(traj.status === 'ready', 'live baselineTrajectory is ready for snapshot');
  ok(snap['planning.trajectory.status'] === 'ready',
    'planning.trajectory.status is Forecast.baselineTrajectory.status');
  ok(snap['planning.trajectory.horizonEnd'] === traj.horizon.end,
    'planning.trajectory.horizonEnd is trajectory horizon end');
  ok(same(snap['planning.trajectory.weeklyVariable'], round(traj.weeklyVariable.amount)),
    'planning.trajectory.weeklyVariable is trajectory weeklyVariable.amount');
  for (const month of traj.months || []) {
    const p = `planning.trajectory.${month.month}`;
    ok(snap[`${p}.income.status`] === month.income.status,
      `${month.month} income.status copied`);
    ok(snap[`${p}.cash.status`] === month.cash.status,
      `${month.month} cash.status copied`);
    if (month.income.amount != null) {
      ok(same(snap[`${p}.income.amount`], round(month.income.amount)),
        `${month.month} income.amount copied when Forecast publishes one`);
    }
    if (month.cash.amount != null) {
      ok(same(snap[`${p}.cash.amount`], round(month.cash.amount)),
        `${month.month} cash.amount copied when Forecast publishes one`);
    }
    if (month.cash.asOf) {
      ok(snap[`${p}.cash.asOf`] === month.cash.asOf,
        `${month.month} cash.asOf copied for visible period-end date`);
    }
    if (month.start) ok(snap[`${p}.periodStart`] === month.start, `${month.month} periodStart copied`);
    if (month.end) ok(snap[`${p}.periodEnd`] === month.end, `${month.month} periodEnd copied`);
    if (month.income.reason) {
      ok(snap[`${p}.income.reason`] === month.income.reason,
        `${month.month} income.reason copied verbatim`);
    }
    if (month.cash.reason) {
      ok(snap[`${p}.cash.reason`] === month.cash.reason,
        `${month.month} cash.reason copied verbatim`);
    }
    if (month.debt && month.debt.status === 'calculated') {
      ok(same(snap[`${p}.debt.consumer`], round(month.debt.consumer)),
        `${month.month} debt.consumer copied`);
      if (month.debt.asOf) {
        ok(snap[`${p}.debt.asOf`] === month.debt.asOf,
          `${month.month} debt.asOf copied for visible as-of date`);
      }
    }
  }
  const jan = traj.months.find(m => m.month === '2027-01');
  ok(jan && snap['planning.trajectory.2027-01.income.status'] === 'estimated'
    && snap['planning.trajectory.2027-01.cash.status'] === 'estimated',
    '2027-01 estimated months are snapshotted, not omitted');
  ok(jan && jan.income.amount != null
    && same(snap['planning.trajectory.2027-01.income.amount'], round(jan.income.amount)),
    'estimated 2027-01 income copies Forecast amount rather than omitting it');
}

console.log('\n=== 3. Snapshot copies incumbent outputs; no second arithmetic ===');
{
  const planningBlock = snapSrc.split('Planning: Forecast.majorPlans')[1] || '';
  const trajectoryBlock = snapSrc.split('Planning trajectory: Forecast.baselineTrajectory')[1]
    || snapSrc.split('Planning trajectory:')[1] || '';
  const planningCode = stripComments((planningBlock.split('Planning trajectory:')[0] || planningBlock));
  const trajectoryCode = stripComments(trajectoryBlock.split('return out;')[0] || '');
  ok(/advice\.majorPlans/.test(planningCode),
    'Planning keys come from the same recommend result as Plan');
  ok(!/F\.majorPlans\(|Forecast\.majorPlans\(/.test(planningCode),
    'Planning block does not call majorPlans itself');
  ok(!/amountMin\s*[-+*/]|amountMax\s*[-+*/]|\/\s*2/.test(planningCode),
    'Planning block does not average a range');
  ok(!/plan\.commitments/.test(planningCode),
    'Planning block does not read plan.commitments');
  ok(trajectoryCode.includes('F.baselineTrajectory(plan, data.debts, F.budgetAsOf(data)'),
    'trajectory keys come from Forecast.baselineTrajectory');
  ok(!/simulate\(|projectDebts\(|expandEvents\(/.test(trajectoryCode),
    'trajectory snapshot block does not re-walk Forecast');

  const liveSnap = buildFiguresSnapshot(live, periods);
  const liveAdvice = snapshotRecommend(live);
  for (const row of liveAdvice.majorPlans || []) {
    ok(liveSnap[`planning.${row.id}.verdict`] === row.verdict,
      `live ${row.id} verdict equals advice.majorPlans`);
    ok(same(liveSnap[`planning.${row.id}.remaining`], round(row.remaining)),
      `live ${row.id} remaining equals advice.majorPlans`);
  }
}

console.log('\n=== 4. Existing Plan snapshot coverage remains intact ===');
{
  const liveSnap = buildFiguresSnapshot(live, periods);
  const mainSnap = runReferenceSnapshot(MAIN);
  // The owner-authorized canonical cutover renames exactly one held-cash
  // classification. Its dated value must be conserved, never duplicated or
  // inferred as a fresh pool balance. Every other Plan key retains its guard.
  const priorReserve = Object.prototype.hasOwnProperty.call(mainSnap, 'cash.elsewhere.staging')
    ? mainSnap['cash.elsewhere.staging'] : mainSnap['cash.elsewhere.purpose-reserve'];
  ok(same(liveSnap['cash.elsewhere.purpose-reserve'], priorReserve),
    'purpose class preserves the identical dated staging cash amount');
  ok(!Object.prototype.hasOwnProperty.call(liveSnap, 'cash.elsewhere.staging'),
    'the same dated cash is not also published as staging');
  const missing = PLAN_KEYS_ON_MAIN.filter(k => !Object.prototype.hasOwnProperty.call(liveSnap, k));
  ok(missing.length === 0, 'every current Plan contract key is present after the explicit class cutover',
    missing.join(', '));
  // G1 re-derives exactly one incumbent key. payday.riskShortfall now reads
  // the risk rows of the page's own recommend() call, which passes `periods`
  // (public/plan.js:8144-8157); the pre-G1 script called recommend() without
  // it and published a figure the page does not show. Its value is pinned
  // independently below, never by main's copy.
  const REDERIVED = ['operating.this.projectedEnding', 'payday.riskShortfall'];
  const incumbentKeys = PLAN_KEYS_ON_MAIN.filter(k =>
    Object.prototype.hasOwnProperty.call(mainSnap, k)
    && !REDERIVED.includes(k));
  const moved = incumbentKeys.filter(k => !same(liveSnap[k], mainSnap[k]));
  ok(moved.length === 0, 'Plan-key values that existed on main still match main\'s snapshot script',
    moved.map(k => `${k}:${mainSnap[k]}→${liveSnap[k]}`).join(', '));
  {
    // Independent of the snapshot's option assembly: the Budget page's default
    // call written out here from plan.js (simOpts, wireControls, renderPlan).
    const priority = F.debtPriority(live.plan, live.debts);
    const pageAdvice = F.recommend(live.plan, live.meta.asOf, {
      scenario: live.plan.defaults.scenario, targetBuffer: live.plan.defaults.targetBuffer,
      extraDebtMonthly: live.plan.defaults.extraDebtMonthly, incomeOverrides: {}, disabled: [],
      debts: live.debts, extraDebtTarget: priority.target && priority.target.id,
      extraFacilities: live.revolvingExtra, fundingSources: live.plan.funding && live.plan.funding.options,
      periods, currentPeriodActuals: null,
    });
    const risks = (pageAdvice.paydayAllocation && pageAdvice.paydayAllocation.risks) || [];
    const pageRisk = round(risks.reduce((sum, row) => sum + (row.shortfall || 0), 0));
    ok(Object.prototype.hasOwnProperty.call(liveSnap, 'payday.riskShortfall')
        && same(liveSnap['payday.riskShortfall'], pageRisk),
      'payday.riskShortfall equals the shortfalls of the page-equivalent recommend() risk rows');
  }
  ok(Object.prototype.hasOwnProperty.call(liveSnap, 'operating.this.projectedEnding'),
    'operating.this.projectedEnding remains the stable remainder key');
  const extraPlan = Object.keys(liveSnap).filter(k => PLAN_PREFIX.test(k) && !PLAN_KEYS_ON_MAIN.includes(k));
  ok(extraPlan.length === 0, 'no extra Plan-prefix keys were introduced', extraPlan.join(', '));
}

console.log('\n=== 4b. Household Budget Total is snapshotted from Forecast budgetHold ===');
{
  const liveSnap = buildFiguresSnapshot(live, periods);
  const liveAdvice = snapshotRecommend(live);
  const periodsView = (liveAdvice.defaultView && liveAdvice.defaultView.calendarPeriods) || [];
  const thisPeriod = periodsView.find(p => p && p.id === 'this-pay-period')
    || periodsView.find(p => p && p.role === 'active');
  const nextPeriod = periodsView.find(p => p && p.id === 'next-pay-period')
    || periodsView.find(p => p && p.role === 'future');
  // The pre-change script is read as source, not executed: it calls Forecast
  // composers that no longer exist, and the claim is only about its keys.
  const beforeSrc = execFileSync('git', ['show', BEFORE_HOUSEHOLD_BUDGET_TOTAL + ':scripts/figures-snapshot.js'], {
    cwd: ROOT, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024,
  });
  ok(thisPeriod && thisPeriod.budgetHold != null,
    'live this-pay-period publishes Forecast budgetHold');
  ok(same(liveSnap['operating.this.householdBudgetTotal'], round(thisPeriod.budgetHold)),
    'operating.this.householdBudgetTotal is Forecast calendarPeriods[].budgetHold',
    String(liveSnap['operating.this.householdBudgetTotal']));
  ok(nextPeriod && Object.prototype.hasOwnProperty.call(liveSnap, 'operating.next.householdBudgetTotal')
      && same(liveSnap['operating.next.householdBudgetTotal'],
        nextPeriod.budgetHold == null ? null : round(nextPeriod.budgetHold)),
    'operating.next.householdBudgetTotal is Forecast next-period budgetHold');
  if (thisPeriod.afterBills != null && thisPeriod.afterHouseholdBudget != null) {
    ok(same(round(thisPeriod.afterBills - liveSnap['operating.this.householdBudgetTotal']),
        round(thisPeriod.afterHouseholdBudget)),
      'snapshotted Household Budget Total reconciles afterBills − total = afterHouseholdBudget');
  } else {
    ok(thisPeriod.afterBills == null && thisPeriod.afterHouseholdBudget == null
        && thisPeriod.budgetHold != null,
      'snapshotted leftover withholds PEB when payday-boundary opening is unproven; hold is still Forecast budgetHold');
  }
  ok(!/householdBudgetTotal/.test(beforeSrc),
    'pre-PR #264 snapshot script does not key Household Budget Total — the historical absence proof stays fixed');
  const operatingSrc = snapSrc.split('const operating =')[1]
    && snapSrc.split('const operating =')[1].split('const T =')[0];
  ok(operatingSrc && /thisPeriod\.budgetHold/.test(operatingSrc)
      && /nextPeriod\.budgetHold/.test(operatingSrc)
      && /householdBudgetTotal/.test(operatingSrc)
      && !/\.reduce\s*\(/.test(operatingSrc)
      && !/Math\.max/.test(operatingSrc)
      && !/row\.hold/.test(operatingSrc),
    'snapshot copies period.budgetHold and does not recompute the Household Budget deduction');
}

console.log('\n=== 4c. Other Income and Total income are snapshotted from Forecast ===');
{
  const liveSnap = buildFiguresSnapshot(live, periods);
  const liveAdvice = snapshotRecommend(live);
  const periodsView = (liveAdvice.defaultView && liveAdvice.defaultView.calendarPeriods) || [];
  const thisPeriod = periodsView.find(p => p && p.id === 'this-pay-period')
    || periodsView.find(p => p && p.role === 'active');
  const nextPeriod = periodsView.find(p => p && p.id === 'next-pay-period')
    || periodsView.find(p => p && p.role === 'future');
  const thisOther = thisPeriod && thisPeriod.otherIncome
    ? round(thisPeriod.otherIncome.amount) : null;
  const nextOther = nextPeriod && nextPeriod.otherIncome
    ? round(nextPeriod.otherIncome.amount) : null;
  ok(thisPeriod && Object.prototype.hasOwnProperty.call(thisPeriod, 'incomeTotal'),
    'live this-pay-period publishes Forecast incomeTotal');
  ok(same(liveSnap['operating.this.otherIncome'], thisOther),
    'operating.this.otherIncome is Forecast calendarPeriods[].otherIncome.amount',
    String(liveSnap['operating.this.otherIncome']));
  ok(same(liveSnap['operating.this.incomeTotal'],
    thisPeriod.incomeTotal == null ? null : round(thisPeriod.incomeTotal)),
    'operating.this.incomeTotal is Forecast calendarPeriods[].incomeTotal');
  ok(same(liveSnap['operating.next.otherIncome'], nextOther)
      && same(liveSnap['operating.next.incomeTotal'],
        nextPeriod && nextPeriod.incomeTotal == null ? null : round(nextPeriod.incomeTotal)),
    'next-period Other Income and Total income are Forecast fields');
  const operatingSrc = snapSrc.split('const operating =')[1]
    && snapSrc.split('const operating =')[1].split('const T =')[0];
  ok(operatingSrc && /thisPeriod\.otherIncome/.test(operatingSrc)
      && /thisPeriod\.incomeTotal/.test(operatingSrc)
      && /nextPeriod\.otherIncome/.test(operatingSrc)
      && /nextPeriod\.incomeTotal/.test(operatingSrc)
      && !/\.reduce\s*\(/.test(operatingSrc),
    'snapshot copies Forecast otherIncome.amount / incomeTotal; it does not sum the rows');
}

console.log('\n=== 4d. This-period remainder key is Balance After Deductions, not after-purchase leftover ===');
{
  const INCOME = 6652.30;
  const BILLS = 3413.07;
  const HOLD = 2287.17;
  const independentBad = round(INCOME - BILLS - HOLD);
  const fx = {
    meta: { asOf: '2026-09-18' },
    revolvingExtra: [],
    debts: [],
    plan: {
      defaults: { scenario: 'expected', targetBuffer: 500, extraDebtMonthly: 0 },
      windowDays: 14,
      startingCash: {
        breakdown: [{ id: 'chequing-a', label: 'BILLS ACCOUNT', value: 593.29 }, { id: 'chequing-b', value: 0 }],
      },
      opening: {
        asOf: '2026-09-18',
        priorAsOf: '2026-09-11',
        paydaySnapshot: { periodStart: '2026-09-11', asOf: '2026-09-11', opening: 310.47 },
      },
      income: [
        {
          id: 'payroll', label: 'Dale income', frequency: 'biweekly',
          anchor: '2026-08-14', amount: 4274.98, confidence: 'confirmed',
        },
        {
          id: 'amandaPayday', label: 'Amanda income', frequency: 'once',
          date: '2026-09-11', amount: 2168.85, confidence: 'confirmed',
        },
        {
          id: 'childBenefit', label: 'Canada Child Benefit', frequency: 'once',
          date: '2026-09-20', amount: 208.47, confidence: 'confirmed',
        },
      ],
      bills: [{
        id: 'synthetic-bills', label: 'Assigned period bills',
        frequency: 'once', date: '2026-09-12', amount: BILLS, confidence: 'confirmed',
      }],
      obligations: [],
      commitments: [{
        id: 'road-ahead', label: 'Road Ahead purchase',
        amount: 8000, when: 'later', confidence: 'estimated',
      }],
      budget: {
        categories: [{
          id: 'groceries', label: 'Groceries', class: 'essential',
          from: ['Groceries'], plannedPayday: HOLD, ownerLine: 'Groceries',
        }],
      },
    },
  };
  const snap = buildFiguresSnapshot(fx, null);
  const advice = snapshotRecommend(fx);
  const thisPeriod = ((advice.defaultView && advice.defaultView.calendarPeriods) || [])
    .find(p => p && p.id === 'this-pay-period')
    || ((advice.defaultView && advice.defaultView.calendarPeriods) || [])
      .find(p => p && p.role === 'active');
  ok(thisPeriod && same(thisPeriod.incomeTotal, INCOME)
      && same(thisPeriod.periodBillLoad, BILLS)
      && same(thisPeriod.budgetHold, HOLD),
    'synthetic period terms are the independent income / bills / hold amounts');
  ok(same(independentBad, 952.06),
    'independent reconstruction is Income − Bills − Household Budget');
  ok(thisPeriod && same(thisPeriod.afterHouseholdBudget, independentBad)
      && same(thisPeriod.predictedEndingBalance, independentBad),
    'Forecast Balance After Deductions equals the independent reconstruction');
  ok(thisPeriod && same(thisPeriod.projectedEnding, 500)
      && same(thisPeriod.afterBigPurchases, 500)
      && !same(thisPeriod.projectedEnding, independentBad),
    'Forecast projectedEnding is the $500 after-purchase buffer leftover, not BAD');
  ok(same(snap['operating.this.projectedEnding'], independentBad)
      && !same(snap['operating.this.projectedEnding'], thisPeriod.projectedEnding),
    'snapshot this-period remainder publishes independent BAD, not afterBigPurchases');
  const operatingSrc = snapSrc.split('const operating =')[1]
    && snapSrc.split('const operating =')[1].split('const T =')[0];
  ok(operatingSrc && /predictedEndingBalance/.test(operatingSrc)
      && /afterHouseholdBudget/.test(operatingSrc)
      && !/put\('operating\.this\.projectedEnding',\s*thisPeriod\.projectedEnding\)/.test(operatingSrc),
    'snapshot copies this-period BAD fields; it does not copy projectedEnding');
}

console.log('\n=== 5. Output is deterministic ===');
{
  const a = buildFiguresSnapshot(live, periods);
  const b = buildFiguresSnapshot(live, periods);
  ok(JSON.stringify(a) === JSON.stringify(b),
    'buildFiguresSnapshot is byte-identical across two calls');
  const cli = runCli(['--household-only']);
  ok(JSON.stringify(cli) === JSON.stringify(a),
    'CLI --household-only stdout is exactly buildFiguresSnapshot of canonical data.json');
  const checkCli = runCli();
  // The household's page-capture evidence (G1 v3) is unprefixed beside the
  // household map; it is not part of buildFiguresSnapshot.
  const householdPart = Object.fromEntries(Object.entries(checkCli)
    .filter(([k]) => !/^(check|coverage|fixture)\./.test(k) && !k.startsWith('savings.capture.') && !k.startsWith('stack.capture.')));
  ok(JSON.stringify(householdPart) === JSON.stringify(a),
    'the default check snapshot carries exactly that household map, unprefixed');
  ok(typeof checkCli['savings.capture.version'] === 'string' && Number.isSafeInteger(checkCli['savings.capture.count']),
    'and the household page-capture evidence beside it');
  ok(typeof checkCli['stack.capture.version'] === 'string' && Number.isSafeInteger(checkCli['stack.capture.count'])
    && typeof checkCli['stack.capture.status'] === 'string', 'and the Stack page-capture evidence beside that');
  const keys = Object.keys(a);
  const sorted = [...keys].sort();
  ok(JSON.stringify(Object.keys(cli)) === JSON.stringify(keys),
    'CLI key order matches the builder');
  ok(keys.filter(k => k.startsWith('planning.')).length > 0,
    'canonical snapshot includes planning.* keys');
  void sorted;
}

console.log('\n=== live household surfaces are covered ===');
{
  const snap = buildFiguresSnapshot(live, periods);
  const advice = snapshotRecommend(live);
  const planIds = (advice.majorPlans || []).map(r => r.id);
  ok(planIds.length >= 1 && planIds.every(id => snap[`planning.${id}.verdict`]),
    `live majorPlans (${planIds.join(', ')}) each have a verdict key`);
  ok(planIds.every(id => Object.prototype.hasOwnProperty.call(snap, `planning.${id}.remaining`)),
    'live majorPlans each have a remaining key');
  const ranges = (advice.majorPlans || []).filter(r => r.need == null && r.amountMin != null && r.amountMax != null);
  ok(ranges.length === 0, 'live majorPlans has no range after the 2026-09-23 retirements');
  ok(ranges.every(r =>
    same(snap[`planning.${r.id}.amountMin`], round(r.amountMin))
    && same(snap[`planning.${r.id}.amountMax`], round(r.amountMax))),
    `live ranges (${ranges.map(r => r.id).join(', ') || 'none'}) keep min/max`);
}

console.log('\n=== 6. The snapshot no longer reads Forecast.deepDive (#822 slice 10 precondition) ===');
{
  // The removed Deep Dive page was the only publisher of heloc.currentOpening.
  // The HELOC's posted opening stays observed through Forecast.utilisation
  // (revolving.heloc.posted) and the scoreboard (scoreboard.today.heloc).
  const src = fs.readFileSync(path.join(ROOT, 'scripts/figures-snapshot.js'), 'utf8');
  ok(!/\bdeepDive\s*\(/.test(src.replace(/\/\/.*$/gm, '')), 'figures-snapshot.js never calls deepDive');
  // #822 slice 10 retired Forecast.deepDive; nothing may reach for it again.
  ok(F.deepDive === undefined, 'Forecast no longer exports deepDive');
  let calls = 0;
  F.deepDive = () => { calls++; throw new Error('deepDive was retired'); };
  let creditSnap, liveSnap;
  try {
    creditSnap = buildFiguresSnapshot(creditFixture(), null);
    liveSnap = buildFiguresSnapshot(live, periods);
  } finally {
    delete F.deepDive;
  }
  ok(calls === 0, 'building the credit fixture and household snapshots calls Forecast.deepDive 0 times', String(calls));
  ok(!Object.prototype.hasOwnProperty.call(creditSnap, 'heloc.currentOpening')
    && !Object.prototype.hasOwnProperty.call(liveSnap, 'heloc.currentOpening'),
    'heloc.currentOpening is no longer a snapshot key');
  // Invented fixture: the HELOC is posted at 90000 with 0 pending, limit 100000.
  ok(creditSnap['revolving.heloc.posted'] === 90000 && creditSnap['scoreboard.today.heloc'] === 90000,
    'the HELOC posted opening (90000) is still observed by revolving.heloc.posted and scoreboard.today.heloc',
    `${creditSnap['revolving.heloc.posted']} / ${creditSnap['scoreboard.today.heloc']}`);
}

console.log(`\n${failures === 0 ? 'ALL CHECKS PASSED' : failures + ' CHECK(S) FAILED'}`);
process.exit(failures === 0 ? 0 : 1);
