'use strict';
// One invented household, read with every card feed working or with one card silent today, with the same known rows. Used by
// test-silent-card-reads-as-working.js. Pay 1,000; cash 500; groceries 150 in the Budget; Travel Visa minimum 25 due.
const F = require('../../public/forecast');
const Live = require('../../scripts/live-plan');
const { world } = require('../fixtures/card-coverage-aggregate-world');
const { withSimulatorCardEvidence } = require('./invented-card-evidence');

const DAY = '2026-09-19';
// feed: 'working', 'missing' (no sync evidence today) or 'failed'. balance null: nobody ever read what the card owes.
function figures({ rows = [], id = 'cashback', balance = 380, minimum = 0, limit = 9000 }, feed) {
  const x = world(rows, { edit(w) {
    w.data.debts.push({ id, label: 'Invented ' + id, structure: 'Revolving', secured: false, balance: balance ?? 380, pending: 0, rate: 0,
      limit, statementCloseDay: 17, evidenceDate: DAY });
    if (minimum) w.data.plan.obligations.push({ ...structuredClone(w.data.plan.obligations[0]), id: id + '-minimum', debtId: id,
      amount: minimum, label: 'Invented minimum' });
    w.accountMap.mappings.push({ providerAccountId: '3005', canonical: { collection: 'debts', id }, atlasRole: 'revolving-credit' });
    w.payload.accounts.push({ ...w.payload.accounts[3], id: 3005, name: 'Invented ' + id, balance: balance ?? 380 });
  } });
  const data = Live.fromObservation(x).data;
  withSimulatorCardEvidence(data, F);
  if (feed !== 'working') {
    const live = data.liveOverlay, packet = live.currentPeriodActuals;
    Object.assign(data.debts.find(debt => debt.id === id), { balance, evidenceDate: balance == null ? null : DAY });
    if (feed === 'failed') packet.syncEvidence.find(row => row.id === id).syncEvidence = 'failed';
    else packet.syncEvidence = packet.syncEvidence.filter(row => row.id !== id);
    live.cardPeriodBalanceEvidence.cards = live.cardPeriodBalanceEvidence.cards.filter(card => card.id !== id);
    live.overlays = live.overlays.filter(row => row.locator !== 'debts:' + id);
  }
  const advice = F.recommend(data.plan, x.asOf, F.budgetRecommendInputs(data, { periods: [], settlementEvidence: null }));
  const view = advice.payPeriodViews.find(period => period.role === 'active'), stack = view.stackSummary;
  const line = stack.credit.lines.find(row => row.id === id);
  return { surplus: stack.surplus.amount, balance: view.balanceAfterDeductions, credit: stack.credit.totals.deduction.amount,
    hold: line.deduction.amount, trust: line.deduction.trust, now: view.fromTodayFunding?.availableNow ?? null, close: view.plannedPeriodClose,
    next: advice.payPeriodViews.find(period => period.timelineRole === 'next')?.balanceAfterDeductions ?? null,
    weeklyCap: advice.paydayAllocation?.weeklyCap ?? null, sweep: view.paydaySweep ?? null };
}
module.exports = { figures };
