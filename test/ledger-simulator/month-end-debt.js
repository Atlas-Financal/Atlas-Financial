'use strict';

const assert = require('node:assert/strict');
const H = require('../acceptance/harness');
const F = require('../../public/forecast');
const Live = require('../../scripts/live-plan');
const { buildPacket } = require('../../scripts/assistant-packet');
const { buildFiguresSnapshot } = require('../../scripts/figures-snapshot');

function proveMonthEndDebt() {
  const periods = { periods: { ytd: { label: 'Invented', months: 6, spending: [{ label: 'Groceries', total: 1800 }] } } };
  for (const [balance, share, schedule, expected, paid, interest] of [
    [500, 0.5, undefined, 487.50, 25, 12.50],
    [25, 1, undefined, 0, 25, 0],
    [500, 0.5, [], null, null, null],
  ]) {
    const w = H.baseWorld('2026-10-14');
    w.debts = [{ id: 'loan', label: 'Invented loan', secured: true, balance, rate: 5,
      interestByEvent: true, principalShare: share, principalShareSchedule: schedule }];
    w.obligations = [{ id: 'installment', label: 'Invented installment', debtId: 'loan', effect: 'payment', frequency: 'once',
      date: '2026-10-15', amount: 25, payingAccount: 'chequing-a', confidence: 'confirmed' }];
    H.productionOpening(w);
    const { data } = Live.fromObservation({ data: H.canonicalOf(w, H.planOf(w)), payload: H.rawPayload(w),
      identity: H.identityOf(w), accountMap: H.accountMapOf(w) });
    assert.equal(data.liveOverlay.applied, true);
    const advice = F.recommend(data.plan, w.asOf, F.budgetRecommendInputs(data, { periods }));
    const opts = F.budgetTrajectoryInputs(data, advice, { periods, weekly: advice.weekly, weeklyOverride: null });
    const mark = F.projectDebts(data.plan, data.debts, w.asOf, { ...opts, debtHorizonDays: 18 }).marks.at(-1);
    const close = F.baselineTrajectory(data.plan, data.debts, w.asOf, opts).months[0].debt;
    const packet = buildPacket({ data, periods, questionsMarkdown: '', env: {} }).planning.trajectory.months[0].debt;
    const snapshot = buildFiguresSnapshot(data, periods);
    assert.equal(mark.date, '2026-10-31');
    assert.equal(close.asOf, mark.date);
    assert.equal(packet.asOf, mark.date);
    assert.deepEqual([mark.secured, close.secured], [expected, expected]);
    assert.deepEqual([close.debts[0].paid, close.debts[0].interest, close.interestToDate], [paid, interest, interest]);
    // These two readers omit an unpublished figure but must carry a published zero.
    const key = 'planning.trajectory.2026-10.debt.secured';
    assert.equal(packet.secured, expected === null ? undefined : expected);
    assert.equal(snapshot[key], expected === null ? undefined : expected);
  }
}

module.exports = { proveMonthEndDebt };
