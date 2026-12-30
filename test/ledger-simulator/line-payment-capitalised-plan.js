'use strict';
// A line of credit planned as added interest: the interest comes on the last day of the month, and a cash minimum on the 23rd is
// only estimated. The payments come from an own account outside the household cash, for more than the plan. All figures invented.
//
// Hand arithmetic for June 18 - July 1: pay 1,400; Budget 400, fully spent; the line's planned minimum 655.25, due June 23.
//   nothing paid:             1,400 - 400 - 655.25 = 344.75
//   all of it from outside:   1,400 - 400          = 1,000 (690.65 covers 655.25; the 35.40 above it left no household cash)
//   from Bills:               1,400 - 400 - what left Bills, or the part of the minimum that is still open if that is more
const L = require('./switch-guard-lib');
const { assert, H, world } = L;
const { captureInput, saveThrough, checkRetained: checkRetainedReadings } = require('./line-payment-without-a-note');

const PERIOD = { start: '2027-06-18', end: '2027-07-01' }, LINE = 'heloc', PLAN = 655.25, SENT = 690.65;
const NOTE = { notes: 'card payment: HELOC' };
const PAYMENT_CATEGORY = 112;
const row = (date, amount, account, name, extra = {}) => H.lm({ date, amount, category: PAYMENT_CATEGORY, payee: name, originalName: name,
  ...({ [LINE]: { account: 'none', providerAccountId: 9006 }, outside: { account: 'none', providerAccountId: 9010 } }[account] || { account }), ...extra });
const outside = (extra, date = '2027-06-28', amount = SENT) => row(date, amount, 'outside', 'TO:00000001234', extra);
const landed = (amount = SENT, date = '2027-06-28', ref = 'AB987') => row(date, -amount, LINE, ref + ' TFR-FR 1234567');
const fromBills = (amount, date, ref, extra = NOTE) => [row(date, amount, 'chequing-a', ref + ' TFR-TO 7000009', extra), landed(amount, date, ref)];

function household(txs, asOf) {
  const spent = date => [H.lm({ date, amount: 300, category: 'Groceries', account: 'chequing-a', payee: 'Invented market' }),
    H.lm({ date, amount: 100, category: 'Restaurants', account: 'chequing-a', payee: 'Invented diner' })];
  const w = world({ asOf, withPayroll: false, txs: [...['2027-05-21', '2027-06-04', '2027-06-18', '2027-07-02'].map(date => L.payroll(date)),
    ...spent('2027-05-22'), ...spent('2027-06-07'), ...spent('2027-06-20'), ...fromBills(PLAN, '2027-05-21', 'AB120'),
    ...['2027-04-30', '2027-05-31', '2027-06-30'].map(date => row(date, 28.35, LINE, 'INTEREST')), ...txs].filter(tx => tx.date <= asOf) });
  w.categories.push({ id: PAYMENT_CATEGORY, name: 'Payment, Transfer', exclude_from_totals: true });
  w.obligations = [{ id: LINE, label: 'Invented line', debtId: LINE, effect: 'capitalise', nonCash: true, frequency: 'monthly', day: 31,
    amount: PLAN, cashPayment: PLAN, cashDay: 23, cashFirstDue: '2027-03-23', cashConfidence: 'estimated', payingAccount: 'chequing-a' }];
  w.accounts.push({ id: LINE, providerId: 9006, collection: 'debts', role: 'heloc', label: 'Invented line', value: 5000, held: true, raw: { type: 'loan' } });
  w.accounts.push({ providerId: 9010, role: 'household-external', label: 'Invented outside account', value: 500, held: true });
  for (const account of w.accounts) {
    account.value = w.transactions.filter(tx => tx.plaid_account_id === account.providerId && !tx.is_pending)
      .reduce((sum, tx) => sum + (account.id === LINE ? 1 : -1) * Number(tx.amount), account.id === LINE ? 150000 : 3000);
    account.raw = { ...account.raw, status: 'active', plaid_last_successful_update: asOf + 'T12:00:00.000Z' };
  }
  w.debts.push({ id: LINE, label: 'Invented line', structure: 'Revolving', secured: true, balance: w.accounts.find(a => a.id === LINE).value,
    rate: 0.06, limit: 200000, evidenceDate: asOf, pending: 0 });
  return w;
}

const bothOutside = [outside({ id: 590101 }), outside({ id: 590102 })];
// name, rows, Surplus of June 18 - July 1, what the line shows paid, what is still open of the minimum, Surplus of June 4 - 17,
// and the part of the minimum that comes off as Credit (everything else the household paid the line is printed in Budget spent)
const CASES = [
  ['1 noted, more than the plan, all from outside', [outside(NOTE), landed()], 1000, 690.65, 0, 1000, 0],
  ['1 noted, the receipt not in the reading', [outside(NOTE)], 1000, 690.65, 0, 1000, 0],
  ['2 no note, the receipt under a reference of its own', [outside(), landed()], 1000, 690.65, 0, 1000, 0],
  // 1,400 - 400 - 655.25 that left Bills = 344.75; the outside 690.65 took nothing.
  ['3 outside, and the planned payment from Bills too', [outside(NOTE), landed(), ...fromBills(PLAN, '2027-07-01', 'AB124')], 344.75, 1345.90, 0, 1000, 655.25],
  ['3 the same without a note on the outside payment', [outside(), landed(), ...fromBills(PLAN, '2027-07-01', 'AB124')], 344.75, 1345.90, 0, 1000, 655.25],
  ['4 the planned payment from Bills alone', fromBills(PLAN, '2027-07-01', 'AB124'), 344.75, 655.25, 0, 1000, 655.25],
  // The 15 left Bills in the period before: 1,400 - 400 - 15 = 985 there, nothing here.
  ['5 fifteen from Bills on June 7, the rest from outside', [...fromBills(15, '2027-06-07', 'AB121'), outside(NOTE), landed()], 1000, 690.65, 0, 985, 0],
  // The 15 left Bills on June 2, two periods before this one: nothing here, nothing in June 4 - 17.
  ['5 fifteen from Bills on June 2, the rest from outside', [...fromBills(15, '2027-06-02', 'AB121'), outside(NOTE), landed()], 1000, 690.65, 0, 1000, 0],
  // Partly from each in one period. What left Bills meets the minimum first, 100 or 900 comes off once: 1,400 - 400 - 100 = 900; 100.
  ['100 from Bills, the rest from outside', [...fromBills(100, '2027-06-22', 'AB122'), outside(NOTE), landed()], 900, 790.65, 0, 1000, 100],
  ['900 from Bills beside the outside payment', [...fromBills(900, '2027-06-22', 'AB122'), outside(NOTE), landed()], 100, 1590.65, 0, 1000, 655.25],
  // No proof, or proof taken back: the minimum stays held.
  ['two equal outside debits, one receipt', [...bothOutside, landed()], 344.75, 0, 655.25, 1000, 655.25],
  ['one outside debit, two receipts', [outside(), landed(), landed(SENT, '2027-06-28', 'AB988')], 344.75, 0, 655.25, 1000, 655.25],
  ['an outside debit without note or receipt', [outside()], 344.75, 0, 655.25, 1000, 655.25],
  ['only the receipt', [landed()], 344.75, 0, 655.25, 1000, 655.25],
  ['the receipt four days later', [outside(null, '2027-06-22'), landed(SENT, '2027-06-28')], 344.75, 0, 655.25, 1000, 655.25],
  ['the outside debit still pending', [outside({ pending: true }), landed()], 344.75, 0, 655.25, 1000, 655.25],
  ['returned the next day', [outside(), landed(), row('2027-06-30', SENT, LINE, 'AB126 TFR-TO 1234567')], 344.75, 0, 655.25, 1000, 655.25],
  ['nothing paid', [], 344.75, 0, 655.25, 1000, 655.25],
  // The entry is monthly: a payment after payday lies between the minimums of June 23 and July 23 and settles neither, noted or not.
  // This period keeps its minimum open and is not saved (the readings of July 6 and 15 see the payment).
  ['paid only after payday, noted', [outside(NOTE, '2027-07-05'), landed(SENT, '2027-07-05')], 344.75, 0, 655.25, 1000, 655.25],
  ['paid only after payday, by its receipt', [outside(null, '2027-07-05'), landed(SENT, '2027-07-05')], 344.75, 0, 655.25, 1000, 655.25],
];

// The page shows whole dollars (the household's decision of December 29); the exact figure is asserted beside it.
const shown = Math.round;
const viewOf = (page, start) => page.context().recommendation.payPeriodViews.find(view => view.start === start);
function figures(page) {
  const view = viewOf(page, PERIOD.start), bill = view.bills.find(item => item.id === LINE);
  return { surplus: view.stackSummary.surplus.amount, printed: L.money(L.waterfallRows(page, PERIOD.start).surplus),
    paid: view.stackSummary.credit.lines.find(line => line.id === LINE)?.paidBack.amount ?? null, open: bill?.remaining,
    before: viewOf(page, '2027-06-04')?.stackSummary.surplus.amount, credit: view.stackSummary.surplus.terms?.credit };
}

async function each(cases, run) {
  const failures = [];
  for (const entry of cases) {
    try { await run(entry); } catch (error) { failures.push(entry[0] + ': ' + error.message + '\n' + JSON.stringify({ actual: error.actual, expected: error.expected })); }
  }
  if (failures.length) assert.fail(failures.join('\n'));
}

const checkRunning = () => each(CASES, async ([name, txs, surplus, paid, open, before, credit]) => {
  const { page } = await L.serve(household(txs, '2027-07-01'));
  assert.deepEqual(figures(page), { surplus, printed: shown(surplus), paid, open, before, credit }, name + ' running');
});

const checkFinished = () => each(CASES, async ([name, txs, surplus, paid, open, , credit]) => {
  if (open) return; // an open minimum keeps the finished period to confirm, as before
  const Live = require('../../scripts/live-plan');
  const page = await L.loadStackPage({ data: Live.fromObservation(captureInput(household(txs, '2027-07-02'))).data });
  const { before, ...seen } = figures(page);
  assert.deepEqual(seen, { surplus, printed: shown(surplus), paid, open, credit }, name + ' finished');
});

const checkSaves = day => each(CASES, async ([name, txs, surplus, , open]) => {
  const { archive } = require('../fixtures/saved-history-household');
  const Live = require('../../scripts/live-plan');
  const input = captureInput(household(txs, day));
  for (const trigger of ['refresh', 'timer']) {
    const book = archive(), save = await saveThrough(trigger, input, book, PERIOD);
    const saved = book.closes(PERIOD.start).map(record => record.content.publication.closeStackSurplus?.amount);
    assert.deepEqual([save.closing, saved], open ? ['history-closing-incomplete', []] : ['appended', [surplus]], `${name} ${day} ${trigger}`);
    if (open) continue;
    const restarted = Live.fromObservation(input).data;
    restarted.periodHistory = book.rows();
    const page = await L.loadStackPage({ data: restarted });
    assert.deepEqual([figures(page).surplus, L.money(L.waterfallRows(page, PERIOD.start).surplus)], [surplus, shown(surplus)],
      `${name} ${day} ${trigger} after restart`);
  }
});

// The periods the 15 left in: June 4 - 17 is 1,400 - 400 - 15 = 985; May 21 - June 3, whose own 655.25 came
// from Bills, is 1,400 - 400 - 655.25 - 15 = 329.75. Both are saved on the first day after them.
async function checkEarlierPeriods() {
  const { archive } = require('../fixtures/saved-history-household');
  for (const [date, period, day, surplus] of [['2027-06-07', { start: '2027-06-04', end: '2027-06-17' }, '2027-06-18', 985],
    ['2027-06-02', { start: '2027-05-21', end: '2027-06-03' }, '2027-06-04', 329.75]]) {
    for (const trigger of ['refresh', 'timer']) {
      const book = archive();
      await saveThrough(trigger, captureInput(household(fromBills(15, date, 'AB121'), day)), book, period);
      assert.deepEqual(book.closes(period.start).map(record => record.content.publication.closeStackSurplus?.amount), [surplus], date + ' ' + trigger);
    }
  }
}

const checkRetained = context => checkRetainedReadings(context, CASES.map(([name, txs]) => [name, captureInput(household(txs, '2027-07-01'))]));

module.exports = { checkEarlierPeriods, checkRetained, household, CASES, figures, checkRunning, checkFinished, checkSaves, outside, landed, fromBills, NOTE, PERIOD };
