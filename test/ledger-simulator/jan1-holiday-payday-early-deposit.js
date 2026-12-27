'use strict';

// #2253 (picker item 4): a Jan 1 holiday payday (2027-01-01) whose early deposit
// is dated in the old year (2026-12-31):
//   1. 2027 pay uses CRA's published 2027 contribution table (CPP 5.75% up to
//      YMPE 76,700 / max 4,209.00; CPP2 4% up to YAMPE 87,400 / max 428.00;
//      EI 1.64% up to MIE 70,800 / max 1,161.12), not the 2026 table and not
//      the stored 2026 stream amount.
//   2. Under OD-092, an early deposit dated 2026-12-31 holds the refresh on
//      Dec 31 without rolling early; once the calendar crosses midnight into
//      2027-01-01 while the refresh stays withheld, the Stack Budget page rolls
//      to 2027-01-01 and gives the page of an ordinary payday morning with the
//      same bank reading: 2026-12-18 is finished, the old cash is in no term of
//      Surplus and releases nothing, and 2027-01-01 pay comes from the 2027
//      contribution table.
//   3. An unmarked early deposit dated 2026-12-31 counts once — never as extra
//      2026 income and never doubled across the 2027-01-01 close, 2027-01-15
//      opening/sweep, or savings closing chain (identical to an on-time
//      2027-01-01 deposit with the same posted cash). For an explicitly marked
//      early deposit (case 5), this proof checks only the 2026-12-18 income
//      total, 2027-01-01 payroll status, 2027-01-01 income row, and 2027-01-15
//      payroll amount (with live operating plan); the marked path's period
//      close and savings schedule are a known production defect routed as an
//      adjacent finding (PR #2262 Additional finding 1) and are not asserted
//      here.
//
// Invented data only; no household figures, payees, or accounts.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const Module = require('node:module');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { isMainThread } = require('node:worker_threads');

const ROOT = path.resolve(__dirname, '..', '..');
const MUTATION = (process.argv[2] || '').startsWith('--mutated=') ? process.argv[2].slice('--mutated='.length) : null;

const MUTATION_PATCHES = {
  '2027-table': {
    file: path.join(ROOT, 'public', 'forecast.js'),
    find: 'const contributions2027 = year === 2027;',
    replace: 'const contributions2027 = false;',
  },
  '2027-federal-table': {
    file: path.join(ROOT, 'public', 'forecast.js'),
    find: 'federalTaxParams: year === 2027 ? CRA_2027_FEDERAL : CRA_2026_STATUTORY,',
    replace: 'federalTaxParams: CRA_2026_STATUTORY,',
  },
  'counts-once': {
    file: path.join(ROOT, 'public', 'forecast.js'),
    find: 'return { inside: roundCent(inside), unproven };',
    replace: 'return { inside: 0, unproven: false };',
  },
  'calendar-roll': {
    file: path.join(ROOT, 'public', 'stack-shell.js'),
    find: 'function heldPayday(data, list) {',
    replace: 'function heldPayday(data, list) { return null;',
  },
};

// Child-only mutation hook: patches one target before anything loads it.
if (MUTATION && require.main === module) {
  const patch = MUTATION_PATCHES[MUTATION];
  if (!patch) { console.log('UNKNOWN MUTATION: ' + MUTATION); process.exit(2); }
  const origRead = fs.readFileSync;
  if (patch.file.endsWith('forecast.js')) {
    const origExt = Module._extensions['.js'];
    Module._extensions['.js'] = (mod, filename) => {
      if (path.resolve(filename) !== patch.file) return origExt(mod, filename);
      const source = origRead.call(fs, filename, 'utf8');
      if (!source.includes(patch.find)) { console.log('GUARD NOT FOUND'); process.exit(2); }
      return mod._compile(source.replace(patch.find, patch.replace), filename);
    };
  }
  fs.readFileSync = function (file, ...args) {
    const raw = origRead.call(this, file, ...args);
    if (typeof file === 'string' && path.resolve(file) === patch.file) {
      const text = Buffer.isBuffer(raw) ? raw.toString('utf8') : raw;
      if (!text.includes(patch.find)) { console.log('GUARD NOT FOUND'); process.exit(2); }
      const patched = text.replace(patch.find, patch.replace);
      return Buffer.isBuffer(raw) ? Buffer.from(patched) : patched;
    }
    return raw;
  };
}

const Fixture = require('../fixtures/budget-surface-data');
const cardCoverageOpening = require('../fixtures/card-coverage-opening');

// Worker-thread isolation for server-live-refresh: serve invented identity and
// refuse any read of household data.json.
if (!isMainThread && process.env.ATLAS_INVENTED_JAN1_HOLIDAY_PAYDAY === '1') {
  const identity = {
    ...Fixture.identity,
    rules: Fixture.identity.rules.map(rule => rule.eventId === 'payroll' ? { ...rule, earlyPayrollNote: true } : rule),
  };
  const mockFiles = new Map([
    [path.join(ROOT, 'docs', 'connectivity', 'transaction-identity.json'), JSON.stringify(identity)],
    [path.join(ROOT, 'public', 'periods.json'), 'null'],
  ]);
  const realRead = fs.readFileSync;
  fs.readFileSync = (file, ...options) => {
    const resolved = typeof file === 'string' ? path.resolve(file) : null;
    if (resolved === path.join(ROOT, 'data.json')) throw new Error('invented Budget input required');
    if (!mockFiles.has(resolved)) return realRead(file, ...options);
    const body = mockFiles.get(resolved);
    return options[0] ? body : Buffer.from(body);
  };
}

const Forecast = require('../../public/forecast');
const Live = require('../../scripts/live-plan');
const { provider, environment } = require('../test-server-observation-memory');
const { loadStackPage } = require('../lib/budget-page-harness');

const OLD_PAYDAY = '2026-12-18';
const OLD_YEAR_END = '2026-12-31';
const JAN1_PAYDAY = '2027-01-01';
const JAN15_PAYDAY = '2027-01-15';
const JAN29_PAYDAY = '2027-01-29';
const AS_OF_JAN5 = '2027-01-05';
// Household timezone (America/Vancouver, UTC-7 here): 06:59:58Z is 2026-12-31,
// 07:00:00Z is 2027-01-01 midnight.
const BEFORE_MIDNIGHT = '2027-01-01T06:59:58Z';
const ONE_SEC_BEFORE_MIDNIGHT = '2027-01-01T06:59:59Z';
const JAN1_MIDNIGHT = '2027-01-01T07:00:00Z';

const ASSUMPTIONS_2027 = {
  salaryRaiseFactor: 1.03,
  bonusRate: 0.1,
  authorizedThroughYear: 2027,
  trust: 'estimated',
  provenance: 'invented',
};

const CRA_2027 = {
  ympe: 76700,
  ybe: 3500,
  cppRate: 0.0575,
  yampe: 87400,
  cpp2Rate: 0.04,
  eiMie: 70800,
  eiRate: 0.0164,
  payPeriods: 26,
  source: 'cra-2027-published-contributions;tax-cra-2027-published',
};
const CRA_2026_RATES = { cppRate: 0.0595, eiRate: 0.0163 };

const roundCent = n => Math.round(Number(n) * 100) / 100;
const cents = n => Math.round(Number(n) * 100);

function chip(page, key) {
  const rows = [...page.blockHtml('timeline').matchAll(/<button\b([^>]*? data-stack-period="([\d-]+)"[^>]*)>([\s\S]*?)<\/button>/g)];
  const row = rows.find(entry => entry[2] === key);
  assert.ok(row, `period ${key} is rendered`);
  return {
    current: row[1].includes(' aria-current="date"'),
    pressed: row[1].includes(' aria-pressed="true"'),
    amount: row[3].match(/\bdata-stack-chip-amount[^>]*>([^<]*)<\/span>/)?.[1],
  };
}

// Part 1: hand-reconcile CRA 2027 contribution limits and first-2027 paycheques.
function prove2027ContributionTable() {
  const expectedMax = {
    cpp: cents((CRA_2027.ympe - CRA_2027.ybe) * CRA_2027.cppRate),
    cpp2: cents((CRA_2027.yampe - CRA_2027.ympe) * CRA_2027.cpp2Rate),
    ei: cents(CRA_2027.eiMie * CRA_2027.eiRate),
  };
  assert.deepEqual(expectedMax, { cpp: 420900, cpp2: 42800, ei: 116112 },
    'CRA 2027 maxima recompute to 4,209.00 / 428.00 / 1,161.12');

  const schedulePlan = {
    income: [{
      id: 'payroll', label: 'Payroll — Seaspan', frequency: 'biweekly',
      anchor: OLD_PAYDAY, amount: 1000, confidence: 'confirmed', depositAccount: 'chequing-a',
    }],
    payrollPlanningAssumptions: ASSUMPTIONS_2027,
  };
  const regime = Forecast.daleEstimatedPayrollDeposits(schedulePlan, '2027-01-01', '2027-12-31');
  assert.equal(regime.status, 'ready', '2027 payroll regime is ready');
  const year2027 = (regime.allDeposits || regime.deposits).filter(d => d.date.slice(0, 4) === '2027');
  assert.ok(year2027.length > 20, 'full year of 2027 deposits');

  const jan1 = year2027.find(d => d.kind === 'regular' && d.date === JAN1_PAYDAY);
  const jan15 = year2027.find(d => d.kind === 'regular' && d.date === JAN15_PAYDAY);
  const jan29 = year2027.find(d => d.kind === 'regular' && d.date === JAN29_PAYDAY);
  assert.ok(jan1 && jan15 && jan29, 'Jan 1, Jan 15, and Jan 29 2027 paydays exist on the biweekly calendar');

  for (const dep of [jan1, jan15]) {
    const cpp2027 = roundCent((dep.gross - CRA_2027.ybe / CRA_2027.payPeriods) * CRA_2027.cppRate);
    const ei2027 = roundCent(dep.gross * CRA_2027.eiRate);
    const cpp2026 = roundCent((dep.gross - CRA_2027.ybe / CRA_2027.payPeriods) * CRA_2026_RATES.cppRate);
    const ei2026 = roundCent(dep.gross * CRA_2026_RATES.eiRate);
    const net2027 = roundCent(dep.gross - dep.pension - dep.tax - cpp2027 - dep.cpp2 - ei2027);
    const net2026 = roundCent(dep.gross - dep.pension - dep.tax - cpp2026 - dep.cpp2 - ei2026);
    assert.equal(dep.statutorySource, CRA_2027.source, dep.date + ' names the 2027 CRA contribution table');
    assert.equal(dep.cpp, cpp2027, dep.date + ' CPP matches hand-computed 2027 rate (5.75%)');
    assert.notEqual(dep.cpp, cpp2026, dep.date + ' CPP distinguishes 2027 from 2026 (5.95%)');
    assert.equal(dep.ei, ei2027, dep.date + ' EI matches hand-computed 2027 rate (1.64%)');
    assert.notEqual(dep.ei, ei2026, dep.date + ' EI distinguishes 2027 from 2026 (1.63%)');
    assert.equal(dep.net, net2027, dep.date + ' net equals gross minus pension, tax, and 2027 contributions');
    assert.notEqual(dep.net, net2026, dep.date + ' net distinguishes 2027 contributions from 2026');
  }

  for (const field of ['cpp', 'cpp2', 'ei']) {
    const total = year2027.reduce((sum, d) => sum + cents(d[field]), 0);
    assert.equal(total, expectedMax[field], `2027 ${field} sums exactly to CRA 2027 maximum`);
  }

  // Invented 2026 stream amount: higher than Jan 1 post-reset net (mirrors
  // late-year post-CPP/EI-max pay) so carrying 2026 pay into 2027 is caught.
  const priorPay = roundCent(jan1.net + 300);
  return { jan1, jan15, jan29, priorPay };
}

// Part 2: OD-092 calendar roll on 2027-01-01 when an early holiday deposit is
// dated in the old year (2026-12-31), showing 2027 pay from the 2027 table.
async function proveOd092CalendarRollAcrossNewYear({ jan1, jan15, priorPay }) {
  assert.equal(Forecast.financialDate(BEFORE_MIDNIGHT), OLD_YEAR_END, '06:59:58Z is still Dec 31');
  assert.equal(Forecast.financialDate(JAN1_MIDNIGHT), JAN1_PAYDAY, '07:00:00Z is Jan 1');

  const budgetHold = 450 + 160 + 120; // Groceries 450 + Fuel 160 + Eating out 120 = 730
  const expectedPriorSurplus = roundCent(priorPay - budgetHold);

  const canonical = Fixture.canonical();
  canonical.meta.asOf = OLD_PAYDAY;
  canonical.plan.opening = { asOf: OLD_PAYDAY, representedEvents: [{ id: 'payroll', date: OLD_PAYDAY }] };
  canonical.plan.cardPurchaseCoverage = cardCoverageOpening(OLD_PAYDAY);
  canonical.plan.startingCash.asOf = OLD_PAYDAY;
  for (const row of canonical.plan.startingCash.breakdown) row.evidenceDate = OLD_PAYDAY;
  canonical.plan.income = [{
    id: 'payroll', label: 'Payroll — Seaspan', frequency: 'biweekly',
    anchor: OLD_PAYDAY, amount: priorPay, confidence: 'confirmed', depositAccount: 'chequing-a',
  }];
  canonical.plan.payrollPlanningAssumptions = ASSUMPTIONS_2027;
  canonical.plan.bills = [];
  canonical.plan.obligations = [];
  canonical.plan.commitments = [];
  canonical.debts.find(d => d.id === 'travelvisa').evidenceDate = OLD_PAYDAY;

  function reading(instant, { depositDate = null, depositAmount = 0, endDate = OLD_YEAR_END, spent = 0 } = {}) {
    const payload = Fixture.payload();
    payload.tags = [];
    payload.transactionWindow = { startDate: OLD_PAYDAY, endDate, complete: true, hasMore: false, truncated: false };
    payload.transactions = [{
      id: 881001, account_id: 1001, date: OLD_PAYDAY, amount: -priorPay,
      payee: 'Synthetic payroll', original_name: 'Synthetic payroll',
      category_name: 'Income', is_income: true, is_pending: false, status: 'reviewed', currency: 'cad',
    }];
    for (const row of payload.accounts) row.updated_at = row.balance_last_update = instant;
    payload.accounts[0].balance = roundCent(500 + priorPay);
    if (spent) {
      payload.transactions.push({
        id: 881003, account_id: 1002, date: '2026-12-20', amount: spent, payee: 'Synthetic grocer', category_id: 11,
        is_pending: false, status: 'reviewed', currency: 'cad',
      });
      payload.accounts[1].balance = roundCent(payload.accounts[1].balance - spent);
    }
    if (depositDate) {
      payload.transactions.push({
        ...payload.transactions[0], id: 881002, date: depositDate, amount: -depositAmount,
      });
      payload.accounts[0].balance = roundCent(payload.accounts[0].balance + depositAmount);
    }
    return payload;
  }

  const refreshPath = require.resolve('../../scripts/server-live-refresh');
  const savedRefresh = require.cache[refreshPath];
  delete require.cache[refreshPath];
  const refresh = require(refreshPath);
  const mock = await provider({ accountId: 731001 });
  const realNow = Date.now;
  let now = BEFORE_MIDNIGHT;
  Date.now = () => Date.parse(now);
  const env = () => ({
    ...environment(mock.base),
    ATLAS_LIVE_OVERLAY_NOW: now,
    ATLAS_INVENTED_JAN1_HOLIDAY_PAYDAY: '1',
    NODE_OPTIONS: '--require "' + __filename.split(path.sep).join('/') + '"',
  });
  const render = async data => {
    const page = await loadStackPage({ data });
    assert.equal(page.status(), 'rendered');
    return page;
  };
  try {
    // 1. Clean qualified observation on Dec 31 before midnight.
    mock.payload(reading(now));
    const prior = await refresh.serve(canonical, env(), { forceRefresh: true });
    assert.equal(prior.meta.asOf, OLD_YEAR_END);
    assert.equal(prior.liveOverlay.operatingPlan, 'live');
    assert.equal(prior.liveOverlay.retainedRefresh, undefined);
    const priorPage = await render(prior);
    assert.equal(priorPage.selectedKey(), OLD_PAYDAY);
    const priorOldChip = chip(priorPage, OLD_PAYDAY);
    assert.equal(priorOldChip.current, true);
    const priorActive = priorPage.context().recommendation.payPeriodViews.find(v => v.start === OLD_PAYDAY);
    assert.equal(priorActive.stackSummary.income.total.amount, priorPay);
    assert.equal(priorActive.stackSummary.surplus.amount, expectedPriorSurplus);

    // 2. Early holiday deposit dated 2026-12-31 arrives before midnight: held,
    //    stays on 2026-12-18, never advances the calendar early or adds to 2026 pay.
    now = ONE_SEC_BEFORE_MIDNIGHT;
    mock.payload(reading(now, { depositDate: OLD_YEAR_END, depositAmount: jan1.net }));
    const beforeHold = await refresh.serve(canonical, env(), { forceRefresh: true });
    assert.equal(beforeHold.meta.asOf, OLD_YEAR_END);
    assert.equal(beforeHold.liveOverlay.retainedRefresh?.attempt?.qualified, false);
    assert.equal(beforeHold.liveOverlay.retainedRefresh?.attempt?.reason, 'current-plan-withheld');
    assert.deepEqual(beforeHold.plan, prior.plan);
    const beforePage = await render(beforeHold);
    assert.equal(beforePage.selectedKey(), OLD_PAYDAY, 'before midnight, early Dec 31 deposit cannot roll the calendar');
    assert.equal(chip(beforePage, OLD_PAYDAY).amount, priorOldChip.amount);
    assert.doesNotMatch(beforePage.blockHtml('waterfall'), /to confirm/i, 'amendment 3.3 item 3: the page carries no confirmation wording');

    // 3. Calendar crosses midnight into 2027-01-01 while the Dec 31 bank reading
    //    with the early Dec 31 deposit stays held (current-plan-withheld).
    now = JAN1_MIDNIGHT;
    mock.payload(reading(ONE_SEC_BEFORE_MIDNIGHT, {
      depositDate: OLD_YEAR_END, depositAmount: jan1.net, endDate: JAN1_PAYDAY,
    }));
    const rolledData = JSON.parse(JSON.stringify(await refresh.serve(canonical, env(), { forceRefresh: true })));
    assert.equal(rolledData.meta.asOf, OLD_YEAR_END, 'retained evidence keeps its Dec 31 date');
    assert.equal(rolledData.liveOverlay.retainedRefresh?.attempt?.qualified, false);
    assert.equal(rolledData.liveOverlay.retainedRefresh?.attempt?.reason, 'current-plan-withheld');
    assert.equal(Date.parse(rolledData.liveOverlay.retainedRefresh.attempt.attemptedAt), Date.parse(JAN1_MIDNIGHT));

    const rolledPage = await render(rolledData);
    assert.equal(rolledPage.selectedKey(), JAN1_PAYDAY, 'OD-092: calendar rolls to 2027-01-01 on payday');
    // Surplus is a planning figure: a number when income, bills and budget are known (amendment 3.3 item 1). By hand: the 2027 pay of 3,873.43,
    // no bills, less the Budget of 450 + 160 + 120 = 730: 3,143.43. The old year's cash is in none of its terms (checked below).
    assert.equal(roundCent(jan1.net - budgetHold), 3143.43);
    assert.deepEqual(chip(rolledPage, JAN1_PAYDAY), { current: true, pressed: true, amount: '+$3,143.43' });
    // The reading is of the period's last day: what is bought after it is not in it, so its Budget of 730 stays set aside until a reading from
    // after that day (tech lead, Dec 27, 2026, #2488 comment 8124784625; the ruling of Dec 23 gave 4,173.43 here). By hand: the pay of 4,173.43,
    // no bill: 4,173.43 - 730 = 3,443.43.
    assert.equal(priorPay, 4173.43);
    assert.equal(priorOldChip.amount, '+$3,443.43');
    assert.deepEqual(chip(rolledPage, OLD_PAYDAY), { current: false, pressed: false, amount: '+$3,443.43' });
    // The yardstick for the new period is the ordinary payday morning: the same reading of Dec 31 served normally on Jan 1. The cash button shows.
    assert.equal(rolledPage.document.__root.querySelector('[data-stack-cash-info]').hidden, false);

    const views = rolledPage.context().recommendation.payPeriodViews;
    const jan1View = views.find(v => v.start === JAN1_PAYDAY);
    const jan15View = views.find(v => v.start === JAN15_PAYDAY);
    const dec18View = views.find(v => v.start === OLD_PAYDAY);

    assert.equal(jan1View.role, 'active');
    // Values recorded from commit 02257a169 on that ordinary morning (Dec 23, 2026), written down here, not taken from the page under test.
    // By hand: 4,673.43 = 500 + the old pay of 4,173.43, the Bills account's own balance of Dec 31; 3,873.43 = the new pay, no bill; 730 = the Budget.
    const plain = value => JSON.parse(JSON.stringify(value ?? null));
    assert.deepEqual(plain({
      openingKnown: jan1View.openingKnown, opening: jan1View.opening, openingAsOf: jan1View.openingAsOf, currentBalance: jan1View.currentBalance,
      liveCurrentBalance: jan1View.liveCurrentBalance, available: jan1View.available, balanceAfterDeductions: jan1View.balanceAfterDeductions, leftover: jan1View.leftover,
      billsAccount: { amount: jan1View.stackSummary.billsAccount.now.amount, asOf: jan1View.stackSummary.billsAccount.now.asOf },
    }), {
      openingKnown: false, opening: null, openingAsOf: null, currentBalance: null,
      liveCurrentBalance: 4673.43, available: 3873.43, balanceAfterDeductions: null,
      leftover: { currentBalance: null, afterBills: 3873.43, afterHouseholdBudget: null, afterDebtRepayment: null, afterBigPurchases: null },
      billsAccount: { amount: 4673.43, asOf: OLD_YEAR_END },
    }, 'the new period as on an ordinary payday morning');
    // The limits: no old cash in any term of Surplus, and nothing is released.
    assert.deepEqual(plain(jan1View.stackSummary.surplus.terms), { income: 3873.43, bills: 0, household: 730, mortgage: 0, credit: 0 });
    const allocation = rolledPage.context().recommendation.paydayAllocation;
    assert.deepEqual([jan1View.fromTodayFunding.status, jan1View.fromTodayFunding.contribution, jan1View.fromTodayFunding.availableNow ?? null,
      jan1View.paydaySweep, allocation.weeklyCap, allocation.spendPermission], ['unavailable', null, null, null, null, null],
    'no permission, no amount available now, no sweep, no weekly cap');
    assert.equal(jan1View.stackSummary.surplus.amount, 3143.43, 'the planned Surplus of the new period: 2027 pay less the Budget');
    assert.equal(jan1View.stackSummary.bills.paid, 0, 'as on the ordinary morning: that reading holds no paid bill of the new period');

    // 2027 pay on the rolled Jan 1 view and Jan 15 view uses the 2027 CRA table.
    const jan1Payroll = jan1View.income.filter(row => row.id === 'payroll');
    assert.equal(jan1Payroll.length, 1, 'Jan 1 period has one payroll row');
    assert.equal(jan1Payroll[0].date, JAN1_PAYDAY);
    assert.equal(jan1Payroll[0].amount, jan1.net, 'rolled Jan 1 view uses CRA 2027 net, not 2026 stream pay');
    assert.equal(jan1Payroll[0].confidence, 'estimated');
    assert.equal(jan1Payroll[0].incomeRegime, '2027-estimated');
    assert.deepEqual(
      { amount: jan1View.stackSummary.income.total.amount, trust: jan1View.stackSummary.income.total.trust },
      { amount: jan1.net, trust: 'estimated' },
      'rolled Jan 1 income total publishes the 2027 CRA estimate once',
    );
    const jan15Payroll = jan15View.income.filter(row => row.id === 'payroll');
    assert.equal(jan15Payroll.length, 1);
    assert.equal(jan15Payroll[0].amount, jan15.net, 'Jan 15 also uses the 2027 CRA contribution table');
    assert.equal(jan15Payroll[0].incomeRegime, '2027-estimated');

    // Old 2026 period stays intact as dated history.
    assert.deepEqual([dec18View.role, dec18View.timelineRole], ['lookback', 'past'], 'finished, as on the ordinary morning');
    assert.equal(dec18View.fromTodayFunding, undefined, 'a finished period owns no funding of today');
    assert.equal(dec18View.stackSummary.income.total.amount, priorPay);
    assert.equal(dec18View.stackSummary.surplus.amount, 3443.43, 'pay 4,173.43 less the Budget of 730'); // 4,173.43 before: 8124784625

    // The same with purchases in the old period: 212.40 is inside the Budget of 730, 3,443.43; 912.40 is over it and comes off exactly once,
    // 4,173.43 - 912.40 = 3,261.03. Both while the period ran and after it (3,961.03 before for the first: 8124784625).
    for (const [SPENT, shown] of [[212.40, '+$3,443.43'], [912.40, '+$3,261.03']]) {
    delete require.cache[refreshPath];
    const spending = require(refreshPath);
    now = BEFORE_MIDNIGHT;
    mock.payload(reading(now, { spent: SPENT }));
    const spentPage = await render(await spending.serve(canonical, env(), { forceRefresh: true }));
    assert.equal(chip(spentPage, OLD_PAYDAY).amount, shown, 'while it ran');
    now = JAN1_MIDNIGHT;
    mock.payload(reading(ONE_SEC_BEFORE_MIDNIGHT, { depositDate: OLD_YEAR_END, depositAmount: jan1.net, endDate: JAN1_PAYDAY, spent: SPENT }));
    const spentHeld = JSON.parse(JSON.stringify(await spending.serve(canonical, env(), { forceRefresh: true })));
    assert.equal(spentHeld.liveOverlay.retainedRefresh?.attempt?.reason, 'current-plan-withheld');
    const spentRolled = await render(spentHeld);
    assert.equal(chip(spentRolled, OLD_PAYDAY).amount, shown, 'the purchase comes off once');
    assert.equal(chip(spentRolled, JAN1_PAYDAY).amount, '+$3,143.43', 'and not off the new period');
    }

    // Controls: an attempt before midnight or without attemptedAt cannot roll.
    const staleAttempt = structuredClone(rolledData);
    staleAttempt.liveOverlay.retainedRefresh.attempt.attemptedAt = BEFORE_MIDNIGHT;
    assert.equal((await render(staleAttempt)).selectedKey(), OLD_PAYDAY, 'Dec 31 attempt cannot roll into 2027');
    const missingAttempt = structuredClone(rolledData);
    delete missingAttempt.liveOverlay.retainedRefresh.attempt.attemptedAt;
    assert.equal((await render(missingAttempt)).selectedKey(), OLD_PAYDAY, 'missing attempt cannot roll into 2027');
  } finally {
    Date.now = realNow;
    if (savedRefresh) require.cache[refreshPath] = savedRefresh;
    else delete require.cache[refreshPath];
    await mock.close();
  }
}

// Part 3: an unmarked early deposit dated 2026-12-31 counts once across the
// year boundary (never added to 2026 income and never doubled in 2027
// closes/sweeps or savings schedule), while 2027 pay uses the 2027 CRA
// contribution table. Case 5 checks only the explicitly marked early deposit's
// live plan, Dec 18 income total, Jan 1 payroll status, Jan 1 income row, and
// Jan 15 payroll amount; its close and savings schedule are a known production
// defect (PR #2262 Additional finding 1) and are not asserted here.
async function proveEarlyOldYearDepositCountsOnce({ jan1, jan15, jan29, priorPay }) {
  const OPEN_BILLS = 500;
  const OPEN_SAVINGS = 500;
  const BILLS_AFTER_PRIOR = roundCent(OPEN_BILLS + priorPay);
  const BILLS_AFTER_BOTH = roundCent(OPEN_BILLS + priorPay + jan1.net);

  // Hand-derived cash chain (no bills, budget, annual savings or cash floor in this isolated world, so nothing is held back):
  //   Jan 1 close  = Bills cash after both paycheques (counted once) = BILLS_AFTER_BOTH
  //   Jan 15 morning: the payday sweep moves everything left in Bills to Savings (the whole Jan 1 close, not only the Jan 1 pay;
  //     the older leftover was never swept, so it goes too), so the Jan 15 opening is 0
  //   Jan 15 sweep (moved on Jan 29) = Jan 15 open 0 + Jan 15 pay
  //   Jan 15 savings closing: stock = OPEN_SAVINGS + BILLS_AFTER_BOTH, operatingCash = Jan 15 sweep
  //   Jan 29 savings closing: stock = that stock + Jan 15 sweep, operatingCash = jan29.net
  //   Total household cash at Jan 29 close = OPEN_SAVINGS + OPEN_BILLS + priorPay + jan1 + jan15 + jan29 (unchanged: cash only moves between accounts).
  const expectedJan15Opening = 0;
  const expectedJan15Sweep = roundCent(expectedJan15Opening + jan15.net);
  const expectedC15Stock = roundCent(OPEN_SAVINGS + BILLS_AFTER_BOTH);
  const expectedC15Op = expectedJan15Sweep;
  const expectedC29Stock = roundCent(expectedC15Stock + expectedJan15Sweep);
  const expectedC29Total = roundCent(OPEN_SAVINGS + BILLS_AFTER_BOTH + jan15.net + jan29.net);
  assert.equal(roundCent(expectedC29Stock + jan29.net), expectedC29Total, 'hand arithmetic identity');

  function runWorld(pay2Date, {
    asOf = AS_OF_JAN5,
    bills = BILLS_AFTER_BOTH,
    pay2Amount = jan1.net,
    priorPosted = true,
    pending = false,
    notes = null,
  } = {}) {
    const plan = {
      opening: { asOf: '2026-12-17' },
      startingCash: {
        asOf: '2026-12-17',
        breakdown: [
          { id: 'chequing-a', label: 'Bills', value: OPEN_BILLS },
          { id: 'chequing-b', label: 'Weekly', value: 0 },
          { id: 'savings', label: 'Savings', value: OPEN_SAVINGS },
        ],
        heldElsewhere: [{ id: 'savings-dont-touch', value: 0, class: 'purpose-reserve' }],
      },
      savingsEarmarks: {
        version: 1, currency: 'CAD',
        history: [{
          revision: 1, confirmedAt: '2026-09-01', source: 'Invented',
          pools: [{ poolId: 'pool', allocations: [] }, { poolId: 'res', allocations: [] }],
        }],
        allocationPolicy: { order: 'due-date-first-combined-pool', effectiveFrom: '2026-09-01', source: 'Invented' },
        pools: [
          { id: 'pool', accountId: 'savings', label: 'Pool', role: 'purpose-reserve', purpose: 'Goals', goalRefs: [] },
          { id: 'res', accountId: 'savings-dont-touch', label: 'Res', role: 'purpose-reserve', purpose: 'Res', reconciledOn: asOf, goalRefs: [] },
        ],
      },
      savingsPoolObservation: {
        asOf,
        accounts: [
          { accountId: 'savings', value: OPEN_SAVINGS, currency: 'CAD', source: 'provider-observe:lunchmoney', evidenceDate: asOf, pendingState: 'clear' },
          { accountId: 'savings-dont-touch', value: 0, currency: 'CAD', source: 'provider-observe:lunchmoney', evidenceDate: asOf, pendingState: 'clear' },
        ],
      },
      payrollPlanningAssumptions: ASSUMPTIONS_2027,
      income: [{
        id: 'payroll', label: 'Payroll — Seaspan', frequency: 'biweekly',
        anchor: OLD_PAYDAY, amount: priorPay, confidence: 'confirmed', depositAccount: 'chequing-a',
      }],
      obligations: [], bills: [], commitments: [], budget: { categories: [] },
    };
    const pay1 = {
      id: 94101, account_id: 3001, date: OLD_PAYDAY, amount: -priorPay,
      payee: 'INVENTED PAYROLL CO', category_name: 'Income',
      is_income: true, is_pending: false, status: 'reviewed', currency: 'cad', notes: null,
    };
    const pay2 = pay2Date && {
      id: 94102, account_id: 3001, date: pay2Date, amount: -pay2Amount,
      payee: 'INVENTED PAYROLL CO', category_name: 'Income',
      is_income: true, is_pending: pending, status: 'reviewed', currency: 'cad', notes,
    };
    const obs = Live.fromObservation({
      asOf,
      data: { meta: { asOf: '2026-12-17' }, debts: [], plan },
      accountMap: {
        version: 1, provider: 'lunchmoney',
        mappings: [
          { providerAccountId: '3001', canonical: { collection: 'cash', id: 'chequing-a' }, atlasRole: 'household-cash' },
          { providerAccountId: '3002', canonical: { collection: 'cash', id: 'chequing-b' }, atlasRole: 'household-cash' },
          { providerAccountId: '3003', canonical: { collection: 'cash', id: 'savings' }, atlasRole: 'household-reserve' },
          { providerAccountId: '3006', canonical: { collection: 'cash', id: 'savings-dont-touch' }, atlasRole: 'household-reserve' },
        ],
      },
      identity: {
        version: 1,
        rules: [{
          eventId: 'payroll', atlasAccountId: 'chequing-a', direction: 'credit',
          requiredCurrency: 'cad', requiredPostingEvidence: 'posted',
          payeePatterns: ['INVENTED PAYROLL'], earlyPayrollNote: true,
        }],
      },
      payload: {
        provider: 'lunchmoney', fetchedAt: asOf + 'T18:00:00Z',
        pendingCoverage: { complete: true, basis: 'is_pending-unbounded', hasMore: false, startDate: null, endDate: null },
        transactionWindow: { startDate: '2026-12-17', endDate: asOf, complete: true, hasMore: false, truncated: false },
        accounts: [
          { id: 3001, name: 'Bills', type: 'cash', subtype: 'checking', currency: 'cad', balance: bills, updated_at: asOf + 'T17:00:00Z', balance_last_update: asOf + 'T17:00:00Z' },
          { id: 3002, name: 'Weekly', type: 'cash', subtype: 'checking', currency: 'cad', balance: 0, updated_at: asOf + 'T17:00:00Z', balance_last_update: asOf + 'T17:00:00Z' },
          { id: 3003, name: 'Savings', type: 'cash', subtype: 'savings', currency: 'cad', balance: OPEN_SAVINGS, updated_at: asOf + 'T17:00:00Z', balance_last_update: asOf + 'T17:00:00Z' },
          { id: 3006, name: 'Reserve', type: 'cash', subtype: 'savings', currency: 'cad', balance: 0, updated_at: asOf + 'T17:00:00Z', balance_last_update: asOf + 'T17:00:00Z' },
        ],
        transactions: [...(priorPosted ? [pay1] : []), ...(pay2 ? [pay2] : [])],
      },
    });
    assert.ifError(obs.error);
    const advice = Forecast.recommend(obs.data.plan, asOf, Forecast.budgetRecommendInputs(obs.data, { periods: null }));
    const pDec18 = advice.payPeriodViews.find(v => v.start === OLD_PAYDAY);
    const pJan1 = advice.payPeriodViews.find(v => v.start === JAN1_PAYDAY);
    const pJan15 = advice.payPeriodViews.find(v => v.start === JAN15_PAYDAY);
    const closing = start => {
      const pv = advice.savingsFunding.periodViews.find(v => v.start === start);
      return pv ? Forecast.savingsFundingPublication(advice.savingsFunding, { asOf, advice, periodId: pv.id }).forecastClosing : null;
    };
    const c15 = closing(JAN15_PAYDAY);
    const c29 = closing(JAN29_PAYDAY);
    return {
      data: obs.data,
      opPlan: obs.data.liveOverlay.operatingPlan,
      dec18IncomeTotal: pDec18.incomeTotal,
      dec18Income: pDec18.income,
      jan1IncomeTotal: pJan1.incomeTotal,
      jan1StackIncome: pJan1.stackSummary.income.total.amount,
      jan1Payroll: pJan1.income.find(row => row.id === 'payroll'),
      jan1Close: pJan1.plannedPeriodClose,
      jan15Payroll: pJan15.income.find(row => row.id === 'payroll'),
      jan15Opening: pJan15.opening,
      jan15Sweep: pJan15.paydaySweep,
      c15Stock: c15?.stock ?? null,
      c15Op: c15?.operatingCash ?? null,
      c29Stock: c29?.stock ?? null,
      c29Total: c29 && Number.isFinite(c29.stock) && Number.isFinite(c29.operatingCash)
        ? roundCent(c29.stock + c29.operatingCash) : null,
    };
  }

  const chainOf = r => [r.jan1Close, r.jan15Opening, r.jan15Sweep, r.c15Stock, r.c15Op, r.c29Stock, r.c29Total];
  const expectedChain = [
    BILLS_AFTER_BOTH, expectedJan15Opening, expectedJan15Sweep,
    expectedC15Stock, expectedC15Op, expectedC29Stock, expectedC29Total,
  ];

  // 1. On-time 2027-01-01 control matches hand arithmetic.
  const onTime = runWorld(JAN1_PAYDAY);
  assert.equal(onTime.dec18IncomeTotal, priorPay, 'on-time: Dec 18 period holds only Dec 18 pay');
  assert.equal(onTime.jan1IncomeTotal, jan1.net, 'on-time: Jan 1 pay matches 2027 CRA net');
  assert.equal(onTime.jan1Payroll.status, 'received');
  assert.equal(onTime.jan15Payroll.amount, jan15.net, 'on-time: Jan 15 pay uses 2027 CRA table');
  assert.deepEqual(chainOf(onTime), expectedChain, 'on-time: cash and savings chain matches hand arithmetic');

  // 2. Early unmarked deposit dated 2026-12-31 with identical bank cash counts ONCE.
  const earlyUnmarked = runWorld(OLD_YEAR_END);
  assert.equal(earlyUnmarked.dec18IncomeTotal, priorPay,
    'early 2026-12-31 deposit is NOT counted as extra 2026 income');
  const heldOther = earlyUnmarked.dec18Income.find(row => row.date === OLD_YEAR_END);
  assert.equal(heldOther?.notReliedUpon, true);
  assert.equal(heldOther?.notReliedUponReason, 'possible-scheduled-income-receipt');
  assert.equal(earlyUnmarked.jan1IncomeTotal, jan1.net,
    'early 2026-12-31 deposit counts once in Jan 1 at the 2027 CRA net');
  assert.equal(earlyUnmarked.jan1Payroll.depositStatus, 'to-confirm',
    'unmarked early deposit remains held To confirm');
  assert.deepEqual(earlyUnmarked.jan1Payroll.earlyReceiptLegs, [{
    date: OLD_YEAR_END, amount: jan1.net, pending: false, account: 'chequing-a',
  }], 'the Dec 31 credit is attached as the Jan 1 early-receipt leg');
  assert.deepEqual(chainOf(earlyUnmarked), chainOf(onTime),
    'early 2026-12-31 deposit yields the exact same close, opening, sweep, and savings schedule as on-time 2027-01-01');
  assert.equal(earlyUnmarked.jan15Payroll.amount, jan15.net,
    'Jan 15 pay still uses the 2027 CRA contribution table');

  // 3. Control: when Jan 1 pay genuinely has not arrived yet, it IS added once.
  const notYetReceived = runWorld(null, { bills: BILLS_AFTER_PRIOR });
  assert.equal(notYetReceived.jan15Opening, expectedJan15Opening);
  assert.equal(notYetReceived.c29Total, expectedC29Total,
    'unreceived Jan 1 pay is still expected once in the full cash chain');

  async function overdueStack(reading, start) {
    assert.equal(reading.opPlan, 'live');
    const page = await loadStackPage({ data: reading.data });
    assert.equal(page.status(), 'rendered');
    assert.equal(page.selectedKey(), start);
    const view = page.context().recommendation.payPeriodViews.find(v => v.start === start);
    const payroll = view.income.find(row => row.id === 'payroll');
    assert.equal(payroll.actual, null);
    assert.equal(payroll.depositStatus, 'to-confirm');
    assert.equal(payroll.businessDaysLate, 2);
    // Late pay shows the figure (D122): income counts what the bank has really received. By hand: 0 received, no bills, no Budget: Surplus 0.
    assert.deepEqual([view.stackSummary.income.total.amount, view.stackSummary.surplus.amount], [null, 0],
      'an overdue payroll without a receipt supplies no Stack Income, and Surplus counts nothing for it, in either year');
    assert.equal(chip(page, start).amount, '$0');
  }
  // December control and the January rollover of the same business-day rule.
  const decemberLate = runWorld(null, { asOf: '2026-12-22', bills: OPEN_BILLS, priorPosted: false });
  await overdueStack(decemberLate, OLD_PAYDAY);
  await overdueStack(notYetReceived, JAN1_PAYDAY);
  const grace = runWorld(null, { asOf: '2027-01-04', bills: BILLS_AFTER_PRIOR });
  assert.equal(grace.jan1Payroll.depositStatus, undefined);
  assert.ok(grace.jan1StackIncome === jan1.net, 'the estimate remains visible inside the existing grace window');
  assert.ok(onTime.jan1StackIncome === jan1.net, 'a posted receipt remains counted once');

  // 4. Control: a pending Dec 31 early credit is not inside posted Bills, so
  //    the chain fails closed rather than doubling or accepting pending cash.
  const pendingEarly = runWorld(OLD_YEAR_END, { bills: BILLS_AFTER_PRIOR, pending: true });
  assert.equal(pendingEarly.jan1Payroll.depositStatus, 'to-confirm');
  assert.equal(pendingEarly.jan15Opening, null, 'pending early credit withholds next opening');
  assert.equal(pendingEarly.c29Total, null, 'pending early credit withholds savings schedule');

  // 5. Explicitly marked early deposit via exact dated note (early pay for
  //    scheduled payday 2027-01-01) with an off-schedule actual amount: checks
  //    only the live operating plan, Dec 18 income total, Jan 1 payroll status,
  //    Jan 1 Stack income row (actual once, never actual + scheduled), and
  //    Jan 15 payroll amount (2027 CRA table) on both Dec 31 and Jan 1.
  //    The marked path's Jan 1 period close and savings schedule are a known
  //    production defect routed as PR #2262 Additional finding 1 and are not
  //    asserted here.
  const actualEarly = roundCent(jan1.net - 25.5);
  const note = 'early pay for scheduled payday ' + JAN1_PAYDAY;
  for (const asOf of [OLD_YEAR_END, JAN1_PAYDAY]) {
    const marked = runWorld(OLD_YEAR_END, {
      asOf,
      bills: roundCent(OPEN_BILLS + priorPay + actualEarly),
      pay2Amount: actualEarly,
      notes: note,
    });
    assert.equal(marked.opPlan, 'live', asOf + ': marked early deposit keeps live operating plan');
    assert.equal(marked.dec18IncomeTotal, priorPay, asOf + ': marked Dec 31 deposit is never added to 2026 income');
    assert.equal(marked.jan1Payroll.status, 'received', asOf + ': Jan 1 payroll is settled as received');
    assert.equal(marked.jan1StackIncome, actualEarly,
      asOf + ': Jan 1 shows actual pay once, never actual plus scheduled');
    assert.equal(marked.jan15Payroll.amount, jan15.net,
      asOf + ': Jan 15 pay uses the 2027 CRA contribution table');
  }
}

async function proveJan1HolidayPaydayEarlyDeposit() {
  require('../proofs/federal-payroll-2027').proveFederalPayroll2027();
  const schedule = prove2027ContributionTable();
  await proveOd092CalendarRollAcrossNewYear(schedule);
  await proveEarlyOldYearDepositCountsOnce(schedule);
}

module.exports = { proveJan1HolidayPaydayEarlyDeposit };

// Self-check mutations when invoked directly: each named failure class must fail the proof.
async function proveMutationsCaught() {
  for (const name of Object.keys(MUTATION_PATCHES)) {
    const child = spawnSync(process.execPath, [__filename, '--mutated=' + name], {
      encoding: 'utf8',
      timeout: 120000,
    });
    assert.equal(child.status, 0, `mutant ${name} must be caught: ${child.stdout}${child.stderr}`);
    assert.match(child.stdout, /MUTANT CAUGHT/, `mutant ${name} must print MUTANT CAUGHT`);
  }
}

if (MUTATION && require.main === module) {
  proveJan1HolidayPaydayEarlyDeposit().then(
    () => { console.log('MUTANT SURVIVED: ' + MUTATION); process.exit(1); },
    error => { console.log(`MUTANT CAUGHT (${MUTATION}): ` + String(error.message).split('\n')[0]); process.exit(0); },
  );
} else if (require.main === module) {
  proveJan1HolidayPaydayEarlyDeposit()
    .then(() => proveMutationsCaught())
    .then(
      () => console.log('PASS #2253 Jan 1 holiday payday early deposit in old year (OD-092 roll, counted once, 2027 CRA tables + 4/4 mutants caught)'),
      error => { console.error(error); process.exit(1); },
    );
}
