'use strict';
// One invented published pay period for the chat's questions about cards: the page's real Stack scripts draw it. By hand: Harbour
// card, 53.40 spent, 19.00 paid back, so 34.40 still owing, last balance 412.75; the line of credit, a 30.00 minimum, paid; Meadow
// card, spending not known, so nothing of it is known.
const START = '2026-10-02', DAY = '2026-10-05', END = '2026-10-15';
const figure = (amount, trust = 'calculated', reasons = []) => ({ amount, trust, reasons });
const card = (id, label, spent, paid, over = {}) => ({ id, label, spent: figure(spent), paidBack: figure(paid), currentPurchaseRepayment: figure(paid), target: figure(spent), minimum: figure(10),
  minimumCovered: { value: true, trust: 'calculated' }, stillToPayBack: figure(Math.round((spent - paid) * 100) / 100), status: 'to-go', transactions: [], activity: { asOf: DAY, charges: [], payments: [] },
  creditRow: { paid, total: spent }, ...over });
const unknown = figure(null, 'unknown', ['new-charges-unavailable']);
module.exports = () => ({ payPeriodViews: [{
  start: START, end: END, role: 'active', timelineRole: 'current', evidenceState: 'actual', bills: [], householdBudget: [], budgetProgress: { household: {} },
  stackSummary: { surplus: { amount: -71.5, trust: 'calculated', terms: {} }, bills: { other: 0, paid: 0, trust: 'calculated' }, income: {},
    credit: { lines: [card('harbour', 'Harbour card', 53.4, 19, { balance: figure(412.75) }),
      card('meadow', 'Meadow card', null, null, { spent: unknown, paidBack: unknown, currentPurchaseRepayment: unknown, target: unknown, stillToPayBack: unknown, creditRow: { paid: null, total: null } }),
      { ...card('heloc', 'HELOC', null, 30), spent: figure(null, 'unavailable'), minimum: figure(30), minimumPaid: figure(30), minimumRemainder: figure(0), creditRow: { paid: 30, total: 30 } }],
    totals: { paidBack: figure(49), target: figure(83.4), rowTotals: { paid: 49, total: 83.4 }, targetCovered: { value: false, trust: 'calculated' } } } } }], billHistory: {} });
