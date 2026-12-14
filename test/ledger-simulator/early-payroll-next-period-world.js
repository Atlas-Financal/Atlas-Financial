'use strict';

// #2479 (pre-ready proofs, Dot #2307 7661243635 items 1 and 2): the NEXT period's opening, carry and sweep for an invented household whose
// Bills account receives the next paycheque early, read through the real observer (Live.fromObservation) and Forecast.recommend. The world
// is the invented one of test/test-early-payroll-leg-counted-once.js (biweekly 1000 payroll anchored 2026-09-18, opening 2026-09-17 with
// Bills 500, Savings 500, viewed 2026-10-15; the next occurrence is 2026-10-16). Hand arithmetic: Bills holds 2500 on the read day
// (500 plus two paycheques) and Savings 500; the next period opens at 1500 after the 1000 boundary sweep and adds one paycheque.
const F = require('../../public/forecast');
const Live = require('../../scripts/live-plan');

function run(pay2Date, { bills = 2500, pending = false, account = 3001, amount = 1000, asOf = '2026-10-15', budget = false, nextAmount = null,
  openingDay = '2026-09-17', openingBills = 500, alter } = {}) {
  const pay1 = { id: 9101, account_id: 3001, date: '2026-09-18', amount: -1000, payee: 'INVENTED PAYROLL CO', category_name: 'Income', is_income: true, is_pending: false, status: 'reviewed', currency: 'cad', notes: null };
  const pay3 = pay2Date && { id: 9103, account_id: account, date: pay2Date, amount: -amount, payee: 'INVENTED PAYROLL CO', category_name: 'Income', is_income: true, is_pending: pending, status: 'reviewed', currency: 'cad', notes: null };
  const obs = Live.fromObservation({
    asOf,
    data: {
      meta: { asOf: openingDay },
      debts: [],
      plan: {
        opening: { asOf: openingDay },
        startingCash: {
          asOf: openingDay,
          breakdown: [
            { id: 'chequing-a', label: 'Bills', value: openingBills },
            { id: 'chequing-b', label: 'Weekly', value: 0 },
            { id: 'savings', label: 'Savings', value: 500 },
          ],
          heldElsewhere: [{ id: 'savings-dont-touch', value: 0, class: 'purpose-reserve' }],
        },
        savingsEarmarks: {
          version: 1, currency: 'CAD',
          history: [{ revision: 1, confirmedAt: '2026-09-01', source: 'Invented', pools: [{ poolId: 'pool', allocations: [] }, { poolId: 'res', allocations: [] }] }],
          allocationPolicy: { order: 'due-date-first-combined-pool', effectiveFrom: '2026-09-01', source: 'Invented' },
          pools: [
            { id: 'pool', accountId: 'savings', label: 'Pool', role: 'purpose-reserve', purpose: 'Goals', goalRefs: [] },
            { id: 'res', accountId: 'savings-dont-touch', label: 'Res', role: 'purpose-reserve', purpose: 'Res', reconciledOn: asOf, goalRefs: [] },
          ],
        },
        savingsPoolObservation: {
          asOf,
          accounts: [
            { accountId: 'savings', value: 500, currency: 'CAD', source: 'provider-observe:lunchmoney', evidenceDate: asOf, pendingState: 'clear' },
            { accountId: 'savings-dont-touch', value: 0, currency: 'CAD', source: 'provider-observe:lunchmoney', evidenceDate: asOf, pendingState: 'clear' },
          ],
        },
        income: [{ id: 'payroll', label: 'Invented payroll', frequency: 'biweekly', anchor: '2026-09-18', amount: 1000, confidence: 'confirmed', depositAccount: 'chequing-a' }],
        obligations: [], bills: [], commitments: [], budget: { categories: [] },
      },
    },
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
      rules: [{ eventId: 'payroll', atlasAccountId: 'chequing-a', direction: 'credit', requiredCurrency: 'cad', requiredPostingEvidence: 'posted', payeePatterns: ['INVENTED PAYROLL'], postingDateRule: 'covers-early-or-due-on-or-before-posting', earlyPayLookaheadDays: 3 }],
    },
    payload: {
      provider: 'lunchmoney', fetchedAt: asOf + 'T18:00:00Z',
      pendingCoverage: { complete: true, basis: 'is_pending-unbounded', hasMore: false, startDate: null, endDate: null },
      transactionWindow: { startDate: '2026-09-17', endDate: asOf, complete: true, hasMore: false, truncated: false },
      accounts: [
        { id: 3001, name: 'Bills', type: 'cash', subtype: 'checking', currency: 'cad', balance: bills, updated_at: asOf + 'T17:00:00Z', balance_last_update: asOf + 'T17:00:00Z' },
        { id: 3002, name: 'Weekly', type: 'cash', subtype: 'checking', currency: 'cad', balance: 0, updated_at: asOf + 'T17:00:00Z', balance_last_update: asOf + 'T17:00:00Z' },
        { id: 3003, name: 'Savings', type: 'cash', subtype: 'savings', currency: 'cad', balance: 500, updated_at: asOf + 'T17:00:00Z', balance_last_update: asOf + 'T17:00:00Z' },
        { id: 3006, name: 'Reserve', type: 'cash', subtype: 'savings', currency: 'cad', balance: 0, updated_at: asOf + 'T17:00:00Z', balance_last_update: asOf + 'T17:00:00Z' },
      ],
      transactions: [pay1, { ...pay1, id: 9102, date: '2026-10-02' }, ...(pay3 ? [pay3] : []),
        ...(nextAmount == null ? [] : [{ ...pay1, id: 9104, date: '2026-10-28', amount: -nextAmount }])],
    },
  });
  require('node:assert/strict').equal(obs.data.liveOverlay.applied, true);
  const packet = obs.data.liveOverlay.currentPeriodActuals;
  if (alter) alter(packet, packet.transactions.find(t => t.date === pay2Date));
  const a = F.recommend(obs.data.plan, asOf, budget ? F.budgetRecommendInputs(obs.data) : { debts: [], currentPeriodActuals: obs.data.liveOverlay.currentPeriodActuals, weeklyVariable: 0 });
  const p2 = a.payPeriodViews.find(v => v.start === '2026-10-02');
  const p3 = a.payPeriodViews.find(v => v.start === '2026-10-16');
  const closing = s => { try { return closingOf(s) || {}; } catch (e) { return {}; } };
  const closingOf = s => F.savingsFundingPublication(a.savingsFunding, { asOf, advice: a, periodId: a.savingsFunding.periodViews.find(v => v.start === s).id }).forecastClosing;
  const c3 = closing('2026-10-16'), c4 = closing('2026-10-30');
  const active = a.payPeriodViews.find(v => v.start === '2026-10-16'), next = a.payPeriodViews.find(v => v.start === '2026-10-30');
  return { ...(budget ? { data: obs.data, fundingStatus: a.savingsFunding.status,
    stock: a.savingsFunding.stock.amount, backing: a.savingsFunding.backing.status,
    currentFunding: ['entitlement', 'availableNow', 'proposal'].map(key => a.savingsFunding.period[key]),
    moneyMovementPermission: a.savingsFunding.moneyMovementPermission } : {}),
    savingsInclusionUnreconciled: /Current income and receipt inclusion do not reconcile/.test(JSON.stringify(a.savingsFunding || {})), active: { opening: active.opening, close: active.plannedPeriodClose, legs: (active.income || []).map(r => r.earlyReceiptLegs || null), row: (active.income || []).map(r => r.settlement) }, next: { opening: next.opening, sweep: next.paydaySweep, close: next.plannedPeriodClose }, p3Reason: String(p3.plannedPeriodCloseReason || ''), p3Close: p3.plannedPeriodClose, p3Legs: (p3.income || []).map(r => r.earlyReceiptLegs || null), p2Surplus: p2.stackSummary.surplus, p3Opening: p3.opening, p3Sweep: p3.paydaySweep, c3Stock: c3.stock, c3OpCash: c3.operatingCash, c4Stock: c4.stock, c4Total: c4.stock + c4.operatingCash };
}


module.exports = { run };
