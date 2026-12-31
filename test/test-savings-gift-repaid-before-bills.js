'use strict';
/* #2608: a gift bought on a card with its goal tag was never in the Budget, and Savings paid the card for it. What Bills sends afterwards can't repay it
 * once more: it repays the ordinary purchases already counted, and what goes beyond them comes off once. An everyday card always has such purchases,
 * so one stands in every case. By hand: 2,000 pay, 300 Budget with the 50 bought on the card inside it, gift 200, Savings sends 220, Bills 200:
 * 50 of the 200 repay the purchase, 150 go beyond. Running 2,000 - 300 - 150 = 1,550; finished 2,000 - 50 - 150 = 1,800.
 * The goal's own figures don't move. Invented household. `node test/test-savings-gift-repaid-before-bills.js` */

const assert = require('node:assert/strict');
const { test } = require('node:test');
const H = require('./acceptance/harness');
const Live = require('../scripts/live-plan');
const Refresh = require('../scripts/period-history-refresh-capture');
const Timer = require('../scripts/period-history-auto-capture');
const Pg = require('../scripts/private-period-history-postgres');
const { loadStackPage } = require('./lib/budget-page-harness');
const opening = require('./fixtures/card-coverage-opening');

const BILLS = 'chequing-a', WEEKLY = 'chequing-b', SAVINGS = 'savings', CARD = 'travelvisa';
const CARDS = [CARD, 'cashback', 'tdcc', 'triangle', 'mbna'];
const STARTS = ['2026-10-09', '2026-10-23', '2026-11-06', '2026-11-20'];
const ENDS = ['2026-10-22', '2026-11-05', '2026-11-19'];
const CLOSED = ['2026-10-25', '2026-11-08', '2026-11-22'];
const TAG = 72001;
const row = (date, account, amount, payee, more = {}) => ({ date, account, amount, payee, category: 'Transfer', ...more });
const gift = (date, amount, more = {}) => row(date, CARD, amount, 'Invented gift shop', { category: 'Groceries', tagIds: [TAG], ...more });
const sent = (date, amount, account, card = CARD, notes = 'card payment: Travel Visa') => [
  row(date, account, amount, 'QQ129 TFR-TO C/C', { notes }),
  row(date, card, -amount, 'PAYMENT - THANK YOU'),
];

function observation(asOf, rows, { income, budget, spent, minimum, payDownOnly = [] }) {
  const w = H.baseWorld(asOf);
  w.windowStart = '2026-09-25';
  Object.assign(w.income[0], { anchor: STARTS[0], amount: income });
  w.budget[0].plannedPayday = budget;
  w.budget[1].plannedPayday = 0;
  w.savingsPool = true;
  w.commitments = [{ id: 'gift', label: 'Invented gift goal', date: '2026-11-20', amount: 500, confidence: 'confirmed', sinkingFund: true }];
  w.tags = [{ id: TAG, name: 'Invented gift goal' }];
  w.links = [{ tagId: TAG, goalRef: { kind: 'commitment', id: 'gift' }, occurrenceDate: '2026-11-20',
    effectiveFrom: '2026-10-01', effectiveThrough: '2026-12-04' }];
  w.debts = CARDS.map((id, i) => {
    const label = id === CARD ? 'Travel Visa' : 'Invented Card ' + i;
    const balance = i === 0 || payDownOnly.includes(id) ? 1000 : 0;
    w.accounts.push({ id, label, providerId: 9101 + i, role: 'revolving-credit', collection: 'debts',
      value: balance, held: true, balanceDate: asOf, raw: { credit_limit: 5000 } });
    return { id, label, structure: 'Revolving', secured: false, balance, pending: 0, limit: 5000,
      rate: 0, evidenceDate: asOf, statementCloseDay: 9 };
  });
  w.obligations = minimum ? [{ id: 'invented-minimum', label: 'Invented minimum', debtId: minimum.card || CARD,
    effect: 'payment', frequency: 'once', date: minimum.date, amount: minimum.amount, payingAccount: BILLS, confidence: 'confirmed',
    statementOccurrences: [{ scheduledDate: minimum.date, dueDate: minimum.date, minimum: minimum.amount, currency: 'cad', confidence: 'confirmed' }] }] : [];
  const pay = date => row(date, BILLS, -income, 'Invented employer', { category: 'Payroll' });
  const buy = date => row(date, WEEKLY, spent, 'Invented grocer', { category: 'Groceries' });
  const sources = ['2026-09-25', ...STARTS].flatMap(date => spent ? [pay(date), buy(date)] : [pay(date)]);
  for (const tx of [...sources, ...rows].filter(tx => tx.date <= asOf)) {
    const account = w.accounts.find(a => a.id === tx.account);
    w.transactions.push(H.lm({ ...tx, providerAccountId: account.providerId }));
    if (!tx.pending) account.value += account.held ? tx.amount : -tx.amount;
  }
  w.planPatch = plan => {
    plan.opening = { asOf: STARTS[0], representedEvents: [] };
    plan.cardPurchaseCoverage = { rule: 'aggregate-per-card-per-pay-period', payDownOnly, ...opening(w.windowStart) };
  };
  H.productionOpening(w);
  const payload = H.rawPayload(w);
  for (const tx of payload.transactions.filter(t => /PAYMENT|TFR-TO C\/C/.test(t.payee))) {
    Object.assign(tx, { category_id: null, category_name: 'Credit Card Payment' });
  }
  for (const account of payload.plaid_accounts) {
    Object.assign(account, { status: 'active', balance_last_update: payload.fetchedAt, last_fetch: payload.fetchedAt,
      plaid_last_successful_update: payload.fetchedAt });
  }
  return { payload, data: H.canonicalOf(w, H.planOf(w)), accountMap: H.accountMapOf(w), identity: H.identityOf(w), periods: [] };
}

async function page(input, start, history = []) {
  const { data } = Live.fromObservation(structuredClone(input));
  const stack = await loadStackPage({ data: { ...data, periodHistory: history } });
  assert.equal(stack.status(), 'rendered');
  assert.equal(stack.selectPeriod(start), start);
  const text = stack.blockHtml('waterfall').match(/data-source="stackSummary\.surplus\.amount"[^>]*>([^<]*)</)?.[1];
  return text ? Number(text.replace(/\u2212/g, '-').replace(/[^\d.-]/g, '')) : null;
}

function archive(rows = []) {
  return {
    read: async () => rows, claimWindow: async () => true, retire: async () => {}, onLoss: () => () => {},
    append: async ({ candidate }) => { rows.push(Pg.project(candidate)); return { status: 'appended' }; },
    closed: start => rows.find(r => r.content.kind === 'closing' && r.content.period.start === start)
      ?.content.publication.closeStackSurplus?.amount ?? null,
  };
}

async function figures(rows, options, period = 0) {
  const start = STARTS[period], end = ENDS[period], input = observation(CLOSED[period], rows, options);
  const refresh = archive(), timer = archive(), now = () => new Date(Date.parse(input.payload.fetchedAt) + 60000);
  await Refresh.captureOnce({ input: structuredClone(input), store: refresh, now });
  await Timer.runOnce({ canonical: input.data, period: { start, end }, windowStart: input.payload.fetchedAt, now,
    openStore: async () => timer, observe: async () => ({ qualified: true, evidence: { payload: input.payload } }),
    buildInput: () => structuredClone(input) });
  return [await page(observation(end, rows, options), start), await page(input, start), refresh.closed(start), timer.closed(start)];
}

const original = [gift('2026-10-12', 200), ...sent('2026-10-13', 220, SAVINGS), ...sent('2026-10-15', 200, BILLS)];
const acrossPayday = [gift('2026-10-20', 100), ...sent('2026-10-21', 150, SAVINGS), ...sent('2026-10-24', 100, BILLS)];
const originalOptions = { income: 2000, budget: 300, spent: 0 };
const acrossOptions = { income: 1000, budget: 150, spent: 150 };

const food = (date, amount = 50) => row(date, CARD, amount, 'Invented grocer', { category: 'Groceries' });
const min = (date, amount) => ({ ...originalOptions, minimum: { date, amount } });
const CASES = [
  // what, rows, options, period, [running, finished, refresh save, timer save]
  ['one gift, a round Savings payment, then Bills', [food('2026-10-11'), ...original], originalOptions, 0, [1550, 1800, 1800, 1800]],
  ['the same without the ordinary purchase', original, originalOptions, 0, [1500, 1800, 1800, 1800]],
  ['Savings sends the exact price, as before', [food('2026-10-11'), gift('2026-10-12', 200), ...sent('2026-10-13', 200, SAVINGS), ...sent('2026-10-15', 200, BILLS)], originalOptions, 0, [1550, 1800, 1800, 1800]],
  ['three gifts, one round payment', [food('2026-10-11'), gift('2026-10-11', 45), gift('2026-10-12', 65), gift('2026-10-12', 90), ...sent('2026-10-13', 220, SAVINGS), ...sent('2026-10-15', 200, BILLS)],
    originalOptions, 0, [1550, 1800, 1800, 1800]],
  // 1,000 - 150 Budget (50 of it on the card, 100 more from Weekly in the next period) and 100 from Bills after payday, 50 of which repay October's 50.
  ['a gift repaid before payday, Bills after it', [food('2026-10-19'), ...acrossPayday], { income: 1000, budget: 150, spent: 100 }, 1, [800, 850, 850, 850]],
  // The same with 120 from Savings: 100 for the gift, and the 20 on top repay nothing of October's 50. Bills repays them whole, 50 go beyond.
  ['a gift repaid with 20 on top before payday, Bills after it', [food('2026-10-19'), gift('2026-10-20', 100), ...sent('2026-10-21', 120, SAVINGS), ...sent('2026-10-24', 100, BILLS)],
    { income: 1000, budget: 150, spent: 100 }, 1, [800, 850, 850, 850]],
  ['two gifts and two Savings payments across payday', [food('2026-10-19'), gift('2026-10-20', 110), gift('2026-10-23', 90), ...sent('2026-10-24', 120, SAVINGS), ...sent('2026-10-25', 100, SAVINGS),
    ...sent('2026-10-26', 200, BILLS)], originalOptions, 1, [1550, 1850, 1850, 1850]],
  // 30 repay part of the 50 first; Savings then finds the whole gift open; 20 of the 200 repay the rest of the 50.
  ['Bills pays 30 before Savings and 200 after', [food('2026-10-11'), gift('2026-10-12', 200), ...sent('2026-10-13', 30, BILLS), ...sent('2026-10-14', 220, SAVINGS), ...sent('2026-10-16', 200, BILLS)],
    originalOptions, 0, [1520, 1770, 1770, 1770]],
  // Savings sent less than the gift: 50 of it stay open, and Bills repays them and the ordinary 50.
  ['Savings sends less than the gift', [food('2026-10-11'), gift('2026-10-12', 200), ...sent('2026-10-13', 150, SAVINGS), ...sent('2026-10-15', 200, BILLS)], originalOptions, 0, [1600, 1850, 1850, 1850]],
  ['no payment from Bills: nothing comes off', [food('2026-10-11'), gift('2026-10-12', 200), ...sent('2026-10-13', 220, SAVINGS)], originalOptions, 0, [1700, 1950, 1950, 1950]],
];

// #2520: earlier tagged gifts were never part of the prior Budget hold. With no other prior purchases, the whole Bills transfer
// of 100 (including the named 40 minimum) comes off: 1,000 - 150 - 100 = 750, whether Savings had paid all, a part, or none.
// Direct payment from Savings to the card is not money received back in Bills. A plain internal transfer supplies no such goal proof.
// Control: the genuine earlier ordinary 50 was already counted, so only 50 of the 100 is new cost: 1,000 - 150 - 50 = 800.
const beforeGoal = gift('2026-10-20', 60);
const beforeFood = food('2026-10-19', 50);
const thisMinimum = { ...acrossOptions, minimum: { date: '2026-11-01', amount: 40 } };
const namedMinimum = 'card payment: Travel Visa minimum';
const nextBills = sent('2026-10-28', 100, BILLS, CARD, namedMinimum);
const paidOn = (date, amount) => sent(date, amount, SAVINGS);
const four = amount => [amount, amount, amount, amount];

CASES.push(
  ['prior goal, fully repaid by Savings before payday', [beforeGoal, ...paidOn('2026-10-21', 60), ...nextBills], thisMinimum, 1, four(750)],
  ['prior goal, partly repaid by Savings before payday', [beforeGoal, ...paidOn('2026-10-21', 30), ...nextBills], thisMinimum, 1, four(750)],
  ['prior goal, fully repaid by Savings in the new period', [beforeGoal, ...paidOn('2026-10-25', 60), ...nextBills], thisMinimum, 1, four(750)],
  ['prior goal, partly repaid by Savings in the new period', [beforeGoal, ...paidOn('2026-10-25', 30), ...nextBills], thisMinimum, 1, four(750)],
  ['prior goal, Savings pays after Bills but in the same period', [beforeGoal, ...nextBills, ...paidOn('2026-10-30', 60)], thisMinimum, 1, four(750)],
  ['prior goal, Bills pays it and Savings does not', [beforeGoal, ...nextBills], thisMinimum, 1, four(750)],
  ['prior goal, Bills payment explicitly names the dated statement', [beforeGoal, ...sent('2026-10-28', 100, BILLS, CARD,
    'card payment: Travel Visa\nminimum: TD Travel Visa, 2026-10-09 statement')], thisMinimum, 1, four(750)],

  ['prior goal, Savings only pays after the next payday', [beforeGoal, ...nextBills, ...paidOn('2026-11-07', 60)], thisMinimum, 1, four(750)],
  ['prior goal, only the Savings debit exists', [beforeGoal, paidOn('2026-10-25', 60)[0], ...nextBills], thisMinimum, 1, four(750)],
  ['prior goal, only the issuer credit exists', [beforeGoal, paidOn('2026-10-25', 60)[1], ...nextBills], thisMinimum, 1, four(750)],
  ['prior ordinary purchase alone stays an earlier deduction', [food('2026-10-20', 60), ...nextBills], thisMinimum, 1, four(810)],
  ['prior ordinary purchase and prior goal, both unpaid', [beforeFood, beforeGoal, ...nextBills], thisMinimum, 1, four(800)],
  ['prior ordinary purchase and prior goal, the latter partly repaid in the same period', [beforeFood, beforeGoal, ...paidOn('2026-10-21', 30), ...nextBills], thisMinimum, 1, four(800)],
  ['prior ordinary purchase and prior goal, the latter fully repaid in the new period', [beforeFood, beforeGoal, ...paidOn('2026-10-25', 60), ...nextBills], thisMinimum, 1, four(800)],
  ['prior ordinary purchase and prior goal, the latter partly repaid in the new period', [beforeFood, beforeGoal, ...paidOn('2026-10-25', 30), ...nextBills], thisMinimum, 1, four(800)],
  ['prior goal, only the 40 minimum is sent from Bills', [beforeGoal, ...sent('2026-10-28', 40, BILLS, CARD, namedMinimum)], thisMinimum, 1, four(810)],
  ['prior goal, two Bills transfers (40 named and 60 general)', [beforeGoal, ...sent('2026-10-28', 40, BILLS, CARD, namedMinimum), ...sent('2026-10-30', 60, BILLS)], thisMinimum, 1, four(750)],
  ['two equal prior goals, one Savings transfer unable to choose either', [beforeGoal, gift('2026-10-21', 60), ...paidOn('2026-10-25', 60), ...nextBills], thisMinimum, 1, four(750)],
  ['prior goal on a pay-down card, already counts what left Bills', [beforeGoal, ...nextBills], { ...thisMinimum, payDownOnly: [CARD] }, 1, four(750)],
);

// A matched internal transfer to Bills proves an account move, not that it repaid this particular older card purchase.
const toBills = [
  row('2026-10-30', SAVINGS, 60, 'AA101 TFR-TO FAKE-BILLS-1063'),
  row('2026-10-30', BILLS, -60, 'AA101 TFR-FR FAKE-SAV-2001'),
];
if (require.main === module) test('no goal relief from an independent Savings-to-Bills transfer', async () => {
  const F = require('../public/forecast');
  for (const [moves, proved] of [[toBills, 1], [toBills.slice(0, 1), 0], [toBills.map(tx => ({ ...tx, tagIds: [TAG] })), 1]]) {
    // The pair, when present, is really proved by the existing account-movement authority.
    const rows = [beforeGoal, ...nextBills, ...moves], input = observation(CLOSED[1], rows, thisMinimum);
    const { data } = Live.fromObservation(structuredClone(input));
    const movements = F.householdInternalMovements(data.plan, { currentPeriodActuals: data.liveOverlay.currentPeriodActuals });
    assert.equal(movements.filter(m => m.sourceAccountId === SAVINGS && m.destinationAccountId === BILLS && m.destinationTransactionId).length, proved);
    assert.deepEqual(await figures(rows, thisMinimum, 1), four(750), 'no identity linking the move to this goal, no increase');
  }
});
if (require.main === module) for (const [what, rows, options, period, right] of CASES) test(what, async () => {
  assert.deepEqual(await figures(rows, options, period), right, 'running page, finished page, refresh save, timer save');
});

module.exports = { CASES, food, observation, figures, page, archive, gift, sent, row, original, acrossPayday, originalOptions, acrossOptions,
  STARTS, ENDS, CLOSED, CARD, BILLS, SAVINGS, TAG };
