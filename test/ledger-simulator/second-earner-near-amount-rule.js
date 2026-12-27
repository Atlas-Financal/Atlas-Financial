'use strict';

// What may be read as the second pay, one deposit or a pair at a time. A small part of a grid of 105,432 rows that was run
// through the matcher before and after this branch; the full comparison found no difference outside rule 2 below.
// 1. The owner's rule (#821 6967081727): within 5 dollars and 3 business days of the plan, whoever paid. Two such deposits, or
//    one that fits two paydays, settle nothing. Refunds, reversals, reimbursements, coaching, business and pending never qualify.
//    Changed expectation (#2509, owner, 2026-12-24, #821 8046269845, no. 4 and 2): from an unknown sender only while the three business days run,
//    and never beside the payer's own deposit. The grid is therefore read on the last day of the wait, Fri Oct 23, and once more after it.
//    It was read on Oct 28, with the stranger's deposit still the pay.
// 2. Added 2026-12-21: a deposit proven to be from the payer counts at the amount deposited, however far from the plan.
//
// Every expected value is read off those two rules by hand. Planned pay 1,300.00 on Tue 2026-10-20 and Sat 2026-10-31. Three
// business days from Oct 20 are Thu Oct 15 to Fri Oct 23; Fri Oct 16 is two, across a weekend; Mon Oct 26 is four.
const assert = require('node:assert/strict');
const Observer = require('../../scripts/provider-observe');
const { accountMap, data, rules } = require('../fixtures/budget-income-receipts');

let AS_OF = '2026-10-23';
const PAYER = 'INVENTED STUDIO PAYROLL';
let nextId = 0;
const row = (account, day, amount, payee, categoryLabel, extra = {}) => ({ providerTransactionId: 'row-' + ++nextId, providerAccountId: account,
  date: '2026-10-' + day, amount, payee, categoryLabel, currency: 'cad', pending: false, savingsPostingEvidence: 'posted',
  isIncome: categoryLabel === 'Payroll' || categoryLabel === 'Income' || categoryLabel === 'Other income', ...extra });
const bills = (day, amount, payee = 'INVENTED STRANGER', category = 'Payroll', extra) => [row('fixture-hub', day, -amount, payee, category, extra)];
const source = (day, amount, payee = PAYER) => [row('fixture-salary', day, -amount, payee, 'Payroll')];
const move = (day, amount, reference) => [
  row('fixture-salary', day, amount, reference ? reference + ' TFR-TO' : 'INVENTED MOVE', 'Transfer', { kind: 'transfer' }),
  row('fixture-hub', day, -amount, reference ? reference + ' TFR-FR' : 'INVENTED MOVE', 'Transfer', { kind: 'transfer' })];

function settled(transactions, second = 31, first = 20) {
  const { plan } = data();
  plan.opening = { asOf: AS_OF, priorAsOf: '2026-10-01', representedEvents: [] };
  plan.income[1].day = first;
  plan.income[2].day = second;
  plan.income[1].amount = plan.income[2].amount = 1300;
  const near = { settlesWhen: 'near-scheduled-amount-and-payday', amountToleranceDollars: 5, postingBusinessDays: 3, salaryReceiptPayeePatterns: [PAYER] };
  return Observer.representedEventCandidates({ plan, accountMap, asOf: AS_OF, transactions,
    identityRules: [rules[0], ...rules.slice(1).map(rule => ({ ...rule, ...near }))],
    transactionWindow: { startDate: '2026-10-01', endDate: AS_OF, complete: true, hasMore: false, truncated: false } })
    .map(hit => hit.date.slice(8) + ':' + Math.abs(hit.observedAmount));
}

async function proveSecondEarnerNearAmountRule() {
  const is = (rows, expected, why, ...days) => assert.deepEqual(settled(rows, ...days), expected, why);
  // Rule 1, the amount and the day. The payer's name makes no difference here.
  for (const payee of ['INVENTED STRANGER', '', PAYER]) {
    for (const amount of [1300, 1304.99, 1295.01, 1305, 1295]) is(bills('20', amount, payee), ['20:' + amount], amount + ' from ' + payee);
    for (const day of ['16', '19', '21', '23']) is(bills(day, 1300, payee), ['20:1300'], 'Oct ' + day + ' from ' + payee);
    is(bills('26', 1300, payee), [], 'four business days after, from ' + payee);
    is([...bills('19', 1300, payee), ...bills('20', 1304)], payee === PAYER ? ['20:1300'] : [], 'two that qualify, the first from ' + payee);
    is(bills('21', 1300, payee), [], 'one that fits Oct 20 and Oct 22, from ' + payee, 22);
    // A pay period starts on Oct 16, between the two paydays it fits.
    is(bills('16', 1300, payee), [], 'one that fits Oct 15 and Oct 20, from ' + payee, 20, 15);
  }
  AS_OF = '2026-10-26';
  for (const payee of ['INVENTED STRANGER', '', PAYER]) is(bills('20', 1300, payee), payee === PAYER ? ['20:1300'] : [], 'after the wait, from ' + payee);
  AS_OF = '2026-10-23';
  is(move('20', 1300), ['20:1300'], 'the planned amount moved in from the salary source');
  // Rule 1, what never qualifies, not even from the payer.
  for (const notes of ['refund', 'reversal', 'reimbursement', 'coaching', 'business']) {
    for (const amount of [1300, 1337.40]) is(bills('20', amount, PAYER, 'Payroll', { notes }), [], notes + ' ' + amount);
  }
  for (const amount of [1300, 1337.40]) {
    is(bills('20', amount, PAYER, 'Payroll', { pending: true, savingsPostingEvidence: 'pending' }), [], 'pending ' + amount);
    is(bills('20', amount, PAYER, 'Other income'), [], 'filed as other income ' + amount);
  }
  // Rule 2, more than 5 dollars off: only from the proven payer.
  for (const amount of [1305.01, 1294.99, 1337.40, 1262.60]) {
    is(bills('20', amount), [], amount + ' from a stranger');
    is(bills('20', amount, ''), [], amount + ' with no payer');
    is(bills('20', amount, PAYER), ['20:' + amount], amount + ' from the payer');
    is(source('19', amount), [], amount + ' only in the other account');
    is([...source('19', amount), ...move('20', amount, 'QX731')], ['20:' + amount], amount + ' moved with a shared reference');
    is([...source('19', amount), ...move('20', amount)], [], amount + ' moved without one');
    is(move('20', amount, 'QX731'), [], amount + ' moved with a reference, no payer');
    is([...source('19', amount, 'INVENTED STRANGER'), ...move('20', amount, 'QX731')], [], amount + ' from a stranger, moved');
    is([...source('19', amount), ...source('19', amount, 'INVENTED STRANGER'), ...move('20', amount, 'QX731')], [],
      amount + ' moved, but an equal deposit from a stranger may be the one');
    is(bills('26', amount, PAYER), [], amount + ' four business days after');
    is(bills('21', amount, PAYER), [], amount + ' fits Oct 20 and Oct 22', 22);
    is(bills('16', amount, PAYER), [], amount + ' fits Oct 15 and Oct 20', 20, 15);
  }
}

module.exports = { proveSecondEarnerNearAmountRule };
