'use strict';

// The second earner's pay varies every time. A deposit more than $5 off the plan was not read as the pay: the plan was held
// (the page stayed on the day before) or the row kept the planned amount for the rest of the period.
// Rule (coordinator, job D, 2026-12-21): "the deposit is recognised by who paid it and when it is due, at whatever it
// really was, once, in the period it lands. An unknown deposit must still NOT be taken for pay."
//
// Hand arithmetic, invented world (seed 73), pay period Fri 2026-10-09 to Thu 2026-10-22, payday Thu 2026-10-15:
//   first earner 2,314.42 received; second earner planned 1,300.00; planned income 3,614.42.
//   deductions: bills 78.90 + budget 481.39 + credit 122.07 = 682.36, so the planned Surplus is 3,614.42 - 682.36 = 2,932.06.
//   received 1,337.40: income 3,651.82, Surplus 2,969.46 (up 37.40). Received 1,262.60: income 3,577.02, Surplus 2,894.66.
//   Window: 3 business days, so Mon Oct 12 to Tue Oct 20; Thu Oct 22 is 5 business days after.
const assert = require('node:assert/strict');
const { observation } = require('./replay');
const { date } = require('./household');
const { loadStackPage } = require('../lib/budget-page-harness');

const SEED = 73, PLANNED = 1300;
const salaryId = require('../fixtures/budget-income-receipts').rules[1].eventId;
const employer = 'Invented studio payroll';
const PERIOD = '2026-10-09', NEXT = '2026-10-23';
let nextId = 925000;

function posting(key, amount, label, payee, when, extra = {}) {
  return { id: ++nextId, key, cents: Math.round(amount * 100), label, payee, when, sync: when, ...extra };
}
const pay = (when, amount, extra) => posting('bills', -amount, 'Payroll', employer, when, extra);
const stranger = (when, amount) => posting('bills', -amount, 'Payroll', 'Invented stranger', when);
const atSource = (when, amount, payee = employer) => posting('studio', -amount, 'Payroll', payee, when);
// A move between two household accounts: the bank prints one reference on both sides. null is a side that shows none.
const moved = (when, amount, sent = 'QX731', received = sent) => [
  posting('studio', amount, 'Transfer', sent ? sent + ' TFR-TO' : 'Invented move', when),
  posting('bills', -amount, 'Transfer', received ? received + ' TFR-FR' : 'Invented move', when)];

async function read(day, rows, payday = 15, adjust) {
  const event = { start: 0, rows, entries: rows.filter(row => !row.pending).map(row => ({ ...row, day: row.when })),
    configure(w) {
      w.income.push({ id: salaryId, label: 'Invented salary', day: payday, frequency: 'monthly', amount: PLANNED, confidence: 'confirmed' });
      w.identityRules.push({ eventId: salaryId, direction: 'credit', atlasAccountId: 'chequing-a', transactionKind: 'transfer',
        settlesWhen: 'near-scheduled-amount-and-payday', amountToleranceDollars: 5, postingBusinessDays: 3,
        counterpartExternalId: 'sim-studio', salaryReceiptPayeePatterns: [employer] });
      adjust?.(w);
    } };
  const { data } = await observation(SEED, day, [event]);
  const page = await loadStackPage({ data });
  assert.equal(page.status(), 'rendered');
  const recommendation = page.context().recommendation, views = recommendation.payPeriodViews;
  const period = start => {
    const view = views.find(v => v.start === start);
    return { income: view.incomeTotal, other: view.otherIncome?.amount, surplus: view.stackSummary?.surplus?.amount,
      close: view.plannedPeriodClose, pay: [...view.income].filter(row => row.incomeClass === 'amanda'),
      row: view.income.find(row => row.id === salaryId) };
  };
  const linked = data.liveOverlay.currentPeriodActuals.representedActuals || [];
  return { data, recommendation, asOf: data.meta.asOf, plan: data.liveOverlay.operatingPlan, period, html: page.blockHtml('waterfall'),
    pays: linked.filter(row => row.id === salaryId).map(row => row.date + ':' + -row.actual),
    first: linked.filter(row => row.id === 'payroll').map(row => row.date + ':' + -row.actual) };
}

const printed = (reading, text) => assert.match(reading.html,
  new RegExp('data-source="stackSummary\\.income\\.\\w+\\.amount">\\' + text.replace('.', '\\.') + '</span>'));

function received(reading, day, amount, income, surplus, text, why) {
  assert.equal(reading.asOf, date(day), why + ': the page is on today');
  assert.equal(reading.plan, 'live', why + ': the plan is live');
  assert.deepEqual(reading.pays, ['2026-10-15:' + amount], why + ': one payday, once, at the real amount');
  const view = reading.period(PERIOD);
  assert.equal(view.row.status, 'received', why);
  assert.equal(view.row.actual, -amount, why);
  assert.equal(view.income, income, why + ': period income');
  assert.equal(view.other, 0, why + ': never also Other income');
  assert.equal(view.surplus, surplus, why + ': Surplus');
  printed(reading, text);
  assert.deepEqual(reading.first, ['2026-10-09:2314.42'], why + ': the first earner is unchanged');
}

function notPay(reading, why) {
  assert.deepEqual(reading.pays, [], why);
  assert.notEqual(reading.period(PERIOD).row?.status, 'received', why);
}

async function proveSecondEarnerPayByPayer() {
  const planned = (await read(6, [])).period(PERIOD);
  assert.deepEqual([planned.income, planned.surplus], [3614.42, 2932.06], 'hand arithmetic: the plan before any deposit');

  // The reported defect: her employer's deposit, then the move into Bills a day before payday. The page was held.
  const packet = [atSource(4, 1337.40), ...moved(5, 1337.40)];
  received(await read(5, packet), 5, 1337.4, 3651.82, 2969.46, '$1,337.40', 'moved into Bills the day before payday');
  received(await read(7, packet), 7, 1337.4, 3651.82, 2969.46, '$1,337.40', 'the same pay read after payday');
  received(await read(6, [pay(6, 1337.40)]), 6, 1337.4, 3651.82, 2969.46, '$1,337.40', 'paid straight into Bills, over plan');
  received(await read(7, [pay(6, 1262.60)]), 7, 1262.6, 3577.02, 2894.66, '$1,262.60', 'under plan: Surplus goes down');
  received(await read(5, [pay(5, 1337.40)]), 5, 1337.4, 3651.82, 2969.46, '$1,337.40', 'paid into Bills a day early');

  // At the source, before the move. Changed expectation (2026-12-22). It was: the plan, 3,614.42 and 2,932.06, until the pay reaches
  // Bills. The rule now: a posted deposit whose bank text says pay counts at the amount deposited while it waits there.
  // 2,314.42 + 1,337.40 = 3,651.82, less 682.36 = 2,969.46.
  const source = await read(6, [atSource(6, 1337.40)]);
  assert.deepEqual([source.pays, source.period(PERIOD).income, source.period(PERIOD).surplus], [[], 3651.82, 2969.46]);
  assert.equal(source.period(PERIOD).row.alreadyInCash, false, 'not in Bills yet');

  // Not pay: no payer, whatever the amount or date says.
  notPay(await read(7, [stranger(6, 1310)]), 'an unknown payer on payday with a similar amount');
  notPay(await read(7, [atSource(6, 1337.40, 'Invented stranger'), ...moved(7, 1337.40)]), 'an unknown payer moved from the source account');
  received(await read(7, [stranger(6, 1298), pay(6, 1337.40)]), 7, 1337.4, 3651.82, 2969.46, '$1,337.40',
    'the payer wins over an unknown deposit that only looks like the planned amount');

  // The right payer, but not this payday.
  notPay(await read(13, [pay(13, 1337.40)]), 'the right payer 5 business days after payday');
  notPay(await read(5, [atSource(0, 1337.40), ...moved(5, 1337.40)]), 'an old pay moved near payday');

  // Half the plan or less, twice or more, is not linked as that payday's pay (second-earner-every-deposit-once counts it).
  for (const amount of [650, 2600]) assert.deepEqual((await read(7, [pay(6, amount)])).pays, [], amount + ' is not one pay');

  // Two deposits from the right payer: neither is chosen as the payday's pay. Changed expectation (job D follow-up, ruling 2). It
  // was: Surplus is never raised. "Two deposits each PROVEN to be from the payer are both real money: count each once".
  for (const rows of [[pay(6, 1337.40), pay(7, 1290)], [pay(6, 1337.40), pay(7, 400)]]) {
    const two = await read(7, rows), sum = rows.reduce((total, row) => total - row.cents, 0) / 100;
    assert.deepEqual(two.pays, [], 'two payer deposits');
    assert.equal(two.period(PERIOD).income, Math.round((2314.42 + sum) * 100) / 100, 'each payer deposit once, no plan beside them');
  }

  // Pending counts nothing; the posted row that replaces it counts once.
  const pending = pay(6, 1337.40, { pending: true, until: 7 });
  notPay(await read(6, [pending]), 'pending');
  assert.equal((await read(6, [pending])).period(PERIOD).income, 3614.42, 'pending adds nothing');
  received(await read(7, [pending, pay(7, 1337.40)]), 7, 1337.4, 3651.82, 2969.46, '$1,337.40', 'pending then posted');

  // The neighbouring period. Changed expectations (#2509, tech lead, 2026-12-23, 8019363974: "the planned payday decides the period, also when the pay
  // lands the evening before"; inside three business days it replaces the plan there). They were: counted in the period it lands.
  // Payday Fri Oct 23, landed Thu Oct 22: the next period has it. This one has the first earner, 2,314.42 - 682.36 = 1,632.06.
  const early = await read(13, [pay(13, 1337.40)], 23);
  assert.deepEqual([early.period(PERIOD).income, early.period(PERIOD).surplus], [2314.42, 1632.06], 'not counted in the period it lands');
  assert.equal(early.period(NEXT).income, 3651.82, 'counted with its planned payday');
  // Payday Thu Oct 22, landed Fri Oct 23: the older period has it.
  const late = await read(14, [pay(14, 1337.40)], 22);
  assert.deepEqual([late.period(PERIOD).income, late.period(NEXT).income], [3651.82, 2314.42], 'late pay counted with its planned payday');
  // Received at the source Oct 22 and moved into Bills on the Oct 23 payday.
  const across = await read(14, [atSource(13, 1337.40), ...moved(14, 1337.40)], 23);
  assert.deepEqual([across.pays, across.period(NEXT).income], [['2026-10-23:1337.4'], 3651.82], 'moved on payday');
  // Moved into Bills on Oct 22, the day before that payday. Forecast never counts a transfer by itself, so the page was held.
  // Changed expectation (job D follow-up, ruling 3). It was: counted with its payday, in the next period. "The second pay belongs
  // to the period in which it lands in BILLS. One carried in from the source account counts in the period the transfer reaches Bills."
  // Changed back (#2509, tech lead, 2026-12-23): the planned payday decides the period. It was 3,651.82, 2,969.46 and 2,314.42.
  const before = await read(13, [atSource(12, 1337.40), ...moved(13, 1337.40)], 23);
  assert.deepEqual([before.asOf, before.plan, before.pays], [date(13), 'live', []], 'the page is on today');
  assert.deepEqual([before.period(PERIOD).income, before.period(PERIOD).surplus, before.period(NEXT).income],
    [2314.42, 1632.06, 3651.82], 'once across the two periods');
  // The same deposit at the source on Oct 22, not moved yet: its payday's period has it. Changed expectation (2026-12-22), the rule
  // above. It was the plan there, 3,614.42: 2,314.42 + 1,337.40 = 3,651.82.
  const waiting = await read(13, [atSource(13, 1337.40)], 23);
  assert.deepEqual([waiting.pays, waiting.period(PERIOD).income, waiting.period(NEXT).income], [[], 2314.42, 3651.82],
    'at the source the day before a payday in the next period');
}

module.exports = { proveSecondEarnerPayByPayer, read, atSource, moved, pay, stranger };
