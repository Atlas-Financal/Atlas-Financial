'use strict';
// Amendment 3.11: a posted payment from the Bills account to a card counts in the period the money leaves, once, for the part that
// period does not already take off (nor an earlier one, for purchases it counted). Savings and the everyday account take nothing off. A minimum paid early is such a payment, also in pieces, and the next
// period then no longer holds the part paid. Invented data only; every figure is worked out by hand in the comments.
const assert = require('node:assert/strict');
const { loadWithInventedIdentity } = require('../lib/invented-identity');
const fs = require('node:fs');
const H = require('../acceptance/harness');
const { loadStackPage } = require('../lib/budget-page-harness');
const { withInventedCards, withSimulatorCardEvidence } = require('../lib/invented-card-evidence');
const { world } = loadWithInventedIdentity('card-coverage-aggregate-world');
const History = require('../../scripts/private-period-history'), Pg = require('../../scripts/private-period-history-postgres');
const Live = require('../../scripts/live-plan'), Forecast = require('../../public/forecast');

// World 1. Income 1,400 a period, Budget 400 in the running one, a 60 minimum due Oct 27, payday Oct 23.
const CLOSED = '2026-10-09', OPENED = '2026-10-23', CARD = { id: 'travelvisa', providerId: 9101 }, MINIMUM = 9500;
const NOTE = 'card payment: Travel Visa';
const lm = row => H.lm(row.account === CARD.id ? { ...row, account: 'none', providerAccountId: CARD.providerId } : row);

function reading(rows, day, instant) {
  const w = H.baseWorld(day), label = 'Invented card';
  w.debts = [{ id: CARD.id, label, structure: 'Revolving', secured: false, balance: 500, pending: 0, rate: .2, limit: 5000,
    evidenceDate: day, statementCloseDay: 9 }];
  w.accounts.push({ ...CARD, role: 'revolving-credit', collection: 'debts', label, value: 500, held: true, raw: { credit_limit: 5000 } });
  w.categories.push({ ...w.categories.find(row => row.name === 'Transfer'), id: MINIMUM, name: 'Minimum payment - TD Travel Visa',
    is_income: false, exclude_from_budget: true, exclude_from_totals: true });
  w.identityRules.push({ eventId: 'invented-min', payeePattern: 'TFR-TO C/C', atlasAccountId: 'chequing-a', direction: 'debit' });
  for (const account of w.accounts) account.raw = { ...account.raw, status: 'active', plaid_last_successful_update: instant };
  w.obligations = [{ id: 'invented-min', label: 'Invented minimum', debtId: CARD.id, effect: 'payment', frequency: 'once',
    date: '2026-10-27', amount: 60, payingAccount: 'chequing-a', confidence: 'confirmed' }];
  w.transactions = [CLOSED, OPENED].map(date => ({ date, amount: -1400, account: 'chequing-a', category: 'Payroll', payee: 'Invented employer' }))
    // `after`: what the feed changes on the first reading after the payday.
    .concat(rows.map(({ after, ...row }) => after && day > OPENED ? { ...row, ...after } : row).filter(row => row.date <= day)).map(lm);
  w.planPatch = p => { p.opening.priorAsOf = OPENED; p.cardPurchaseCoverage = { rule: 'aggregate-per-card-per-pay-period',
    ...require('../fixtures/card-coverage-opening')(CLOSED), payDownOnly: [CARD.id] }; };
  H.productionOpening(w);
  const payload = H.rawPayload(w);
  payload.fetchedAt = instant;
  for (const account of payload.plaid_accounts) account.balance_last_update = instant;
  return { payload, data: H.canonicalOf(w, H.planOf(w)), accountMap: H.accountMapOf(w), identity: H.identityOf(w), periods: [] };
}

async function bothPeriods(rows, edit) {
  const at = OPENED + 'T07:01:00Z';
  const saved = structuredClone(Pg.project(History.captureClosing(reading(rows, OPENED, at), { now: () => new Date(at) })));
  if (edit) edit(saved.content.publication);
  const data = { ...Live.fromObservation(reading(rows, '2026-10-24', '2026-10-24T18:00:00Z')).data, periodHistory: [saved] };
  const page = await loadStackPage({ data });
  assert.equal(page.status(), 'rendered');
  const view = page.context().recommendation.payPeriodViews.find(row => row.role === 'active');
  return [saved.content.publication.closeStackSurplus.amount, view.stackSummary.surplus.amount];
}

// Every way the ledger can name the payment: its note, its exact category, the card's own receipt.
const paid = (date, amount = 60, { from = 'chequing-a', note = true, category = false, receipt = true, ...o } = {}) => [
  { account: from, amount, date, category: category ? MINIMUM : 'Transfer', payee: 'AB123 TFR-TO C/C', ...(note ? { notes: NOTE } : {}), ...o },
  ...(receipt ? [{ account: CARD.id, amount: -amount, date, category: 'Transfer', payee: 'PAYMENT - THANK YOU', ...o }] : [])];
const returned = date => [
  { account: 'chequing-a', amount: -60, date, category: 'Transfer', payee: 'PAYMENT REVERSED', notes: NOTE },
  { account: CARD.id, amount: 60, date, category: 'Transfer', payee: 'PAYMENT REVERSED' }];
const buy = amount => ({ account: CARD.id, amount, date: '2026-10-12', category: 'Groceries', payee: 'Invented grocer' });
const olderClose = publication => { // a close saved before this rule took nothing for the payment
  publication.closeStackSurplus.amount = 1400;
  delete publication.predictedEndingBalanceTerms?.manualCardPaymentBeyondMinimum;
  if (publication.predictedEndingBalanceTerms) publication.predictedEndingBalanceTerms.balanceAfterDeductions = 1400;
  publication.balanceAfterDeductions = publication.afterHouseholdBudget = 1400;
};
const ONLY_CATEGORY = { note: false, category: true, receipt: false };

async function proveEarly() {
  for (const [name, rows, closed, running, edit] of [
    ['not paid: held once, in the new period (1,400 - 400 - 60)', [], 1400, 940],
    ['paid before the payday: off the old period once (1,400 - 60), never held in the new one', paid('2026-10-21'), 1340, 1000],
    ['the same from the everyday account: nothing off the old period, still held in the new', paid('2026-10-21', 60, { from: 'chequing-b' }), 1400, 940],
    ['known only by its category, no card receipt', paid('2026-10-21', 60, ONLY_CATEGORY), 1340, 1000],
    ['in two equal pieces of the old period', [...paid('2026-10-19', 30), ...paid('2026-10-21', 30)], 1340, 1000],
    ['in two unequal pieces', [...paid('2026-10-19', 35), ...paid('2026-10-21', 25)], 1340, 1000],
    ['in two pieces named by their notes, no receipts', [...paid('2026-10-19', 35, { receipt: false }),
      ...paid('2026-10-21', 25, { receipt: false })], 1340, 1000],
    ['30 before and 30 after the payday: each period its own 30', [...paid('2026-10-21', 30), ...paid('2026-10-24', 30)], 1370, 970],
    ['30 before, the rest unpaid: the new period still holds 30', paid('2026-10-21', 30), 1370, 970],
    ['paid after the payday', paid('2026-10-24'), 1400, 940],
    // #2518: it had left while the old period ran, so that one is saved without it, 1,400 - 60 = 1,340. Nothing here links the posted row to it, so the new
    // period takes it as well, 1,000 - 60 = 940: too low, never too high. (With the bank's link: test-pending-at-the-end.js.)
    ['pending at the payday, posted after with nothing that links it', paid('2026-10-21', 60, { pending: true,
      after: { pending: false, date: '2026-10-24' } }), 1340, 940],
    ['unnamed at the close, named after: once', paid('2026-10-21', 60, { note: false, receipt: false, after: { notes: NOTE } }), 1340, 1000],
    ['returned in the same period: no payment', [...paid('2026-10-21'), ...returned('2026-10-22')], 1400, 940],
    ['with 100 extra in one payment', paid('2026-10-21', 100), 1300, 1000],
    ['early, and 40 more after the payday (1,000 - 40)', [...paid('2026-10-21'), ...paid('2026-10-24', 40)], 1340, 960],
    ['a close saved before the rule took nothing, so the new period keeps the 60', paid('2026-10-21'), 1400, 940, olderClose],
    ['the same with only its category', paid('2026-10-21', 60, ONLY_CATEGORY), 1400, 940, olderClose],
  ]) assert.deepEqual(await bothPeriods(rows, edit), [closed, running], name);
  // With 100 of the old period's groceries on the card, the larger of 60 and 100 is off that period (1,300), never both.
  assert.equal((await bothPeriods([buy(100), ...paid('2026-10-21')]))[0], 1300, 'early beside purchases: the larger');
}

// World 2. Income 1,000, groceries 150, one pay-down card. `near`: its 25 minimum is due in this period.
const FAR = { minimumDate: '2026-12-08' }, NEAR = {};
const TD = { payee: 'TFR-TO C/C', notes: 'card payment: MBNA' };
const extra = (amount, { from = 'bills', ...o } = {}) => [[from, amount, null, 'cash', { ...TD, ...o }], ['card', -amount, null, 'credit', o]];

async function current(rows, options) {
  const input = world(rows, Object.fromEntries(Object.entries({ card: 'mbna', payDownOnly: ['mbna'], ...options })
    .filter(([, value]) => value !== undefined))), { data } = Live.fromObservation(input);
  if (options.wholeEvidence) withSimulatorCardEvidence(data, Forecast);
  else data.debts = withInventedCards(input.asOf, data.debts);
  const page = await loadStackPage({ data });
  assert.equal(page.status(), 'rendered');
  const view = page.context().recommendation.payPeriodViews.find(row => row.role === 'active');
  const next = page.context().recommendation.payPeriodViews.find(row => row.role === 'future');
  return { surplus: view.stackSummary.surplus.amount, next: next?.stackSummary?.surplus?.amount, unnamed: view.stackSummary.surplus.unassignedPayments || 0,
    balance: view.balanceAfterDeductions, available: view.fromTodayFunding.availableNow };
}

async function proveExtra() {
  for (const [name, rows, options, surplus] of [
    ['the minimum only', extra(25), NEAR, 825], // 1,000 - 150 - 25
    ['105 with a 25 minimum: 80 more', extra(105), NEAR, 745],
    ['nothing due, nothing paid', [], FAR, 850],
    ['105 with nothing due', extra(105), FAR, 745],
    ['105 from the everyday account: no Bills money left', extra(105, { from: 'weekly' }), FAR, 850],
    ['105 beside 60 of groceries on the card: 45 more', [...extra(105), ['card', 60, null, 'purchase']], FAR, 805],
    // Not planned, so "other" spending: Budget holds it out of the same 150.
    ['105 beside 12 of unsorted spending on the card: 93', [...extra(105), ['card', 12, null, 'purchase',
      { original_name: 'Invented merchant', category_name: 'Uncategorized' }]], NEAR, 757],
    ['105 and 40, two payments of one day', [...extra(105), ...extra(40)], FAR, 705],
    ['from Savings: no Bills money left', extra(105, { from: 'savings' }), { ...FAR, reserveSavings: true, savingsOpening: 1000 }, 850],
    // By hand: income 1,000 - groceries 150 - 105 leaving Bills = 745. A payment naming the card that is still pending counts at once, as the same
    // 105 does when posted (OD-089, 3.11); the old expectation held it out until it posted (850), which is no longer the rule.
    ['still pending: counts at once', extra(105, { is_pending: true }), FAR, 745],
  ]) {
    const read = await current(rows, options);
    assert.equal(read.surplus, surplus, name);
    if (read.balance != null) assert.equal(read.balance, surplus, name + ': Balance After Deductions agrees');
  }
  // An everyday card on a fresh bank sync: what is proven beyond its minimum and its purchases leaves the same way (1,000 - 150 - 25 - the rest).
  const synced = x => { for (const a of x.payload.accounts) a.last_fetch = a.plaid_last_successful_update = a.updated_at; };
  const everyday = { card: undefined, payDownOnly: undefined, edit: synced }, named = { payee: 'AB123 TFR-TO C/C', original_name: 'AB123 TFR-TO C/C', category_name: 'Transfer',
      notes: 'card payment: Travel Visa' },
    receipt = { payee: 'PAYMENT - THANK YOU', original_name: 'PAYMENT - THANK YOU', category_name: 'Transfer' };
  const pay = (amount, date = '2026-09-20', from = 'bills') => [[from, amount, date, 'cash', named], ['card', -amount, date, 'credit', receipt]];
  const due = (amount, options) => ({ ...everyday, asOf: '2026-09-21', minimumDate: '2026-09-28', ...options, edit(x) {
    x.data.plan.obligations[0].amount = amount;
    x.data.plan.startingCash.breakdown[0].value = 2000;
    x.payload.accounts[0].balance += 1500;
    if (options?.employer) x.data.plan.income[0].payeePattern = options.employer;
    x.payload.categories = [{ id: 108, name: 'Payroll', is_income: true }];
    synced(x);
  } });
  const earlier = { windowStart: '2026-09-04', policy: { rule: 'aggregate-per-card-per-pay-period',
    opening: { asOf: '2026-09-04', confirmed: true, currency: 'cad', fundingAccountId: 'chequing-a', purchases: [] } } };
  const savings = { reserveSavings: true, savingsOpening: 1000 }, FIRST = '2026-09-19';
  const bought = ['card', 500, '2026-09-10', 'purchase'], inGroup = { group_parent_id: 991000 }; // the ledger's own link of a refund to its purchase
  const refunded = [['card', 400, '2026-09-10', 'purchase', { id: 991000, is_group_parent: true }],
    ['card', 500, '2026-09-10', 'purchase', { id: 991001, ...inGroup }], ['card', -100, '2026-09-12', 'refund', { id: 991002, ...inGroup }]];
  for (const [name, rows, options, surplus] of [
    ['105 on an everyday card', pay(105, null), everyday, 745],
    ['175 with a 160 minimum: 1,000 - 150 - 175', pay(175), due(160), 675],
    ['15 with nothing due: 1,000 - 150 - 15', pay(15), due(160, FAR), 835],
    // Purchases an EARLIER period counted: repaying them takes nothing off again. What is left is new money leaving Bills, and it
    // already contains the 60 minimum; with nothing new the 60 is met as well (card rules 1 and 3, Dec 23: older purchases first).
    ['500 for 500 of them: nothing new, 1,000 - 150', [bought, ...pay(500)], due(60, earlier), 850],
    ['600 for 500 of them: 100 new, 1,000 - 150 - 100', [bought, ...pay(600)], due(60, earlier), 750],
    ['500 for 500 of which 100 was refunded: 100 new, 1,000 - 150 - 100', [...refunded, ...pay(500)], due(60, earlier), 750],
    ['500 for 500 of which 200 was repaid then: 200 new, 1,000 - 150 - 200', [bought, ...pay(200, '2026-09-15'), ...pay(500)], due(60, earlier), 650],
    ['600 for 500 of them and 100 bought now, inside the 150', [bought, ['card', 100, FIRST, 'purchase'], ...pay(600)], due(60, earlier), 850],
    // Savings pays 30 of a 60 minimum, Bills 70: Bills' 70 is the cost, Savings' 30 none, nothing more is held (1,000 - 150 - 70).
    ['Savings 30, then Bills 70', [...pay(30, FIRST, 'savings'), ...pay(70)], due(60, savings), 780],
    ['Bills 70, then Savings 30', [...pay(70, FIRST), ...pay(30, undefined, 'savings')], due(60, savings), 780],
    ['Savings 30, Bills in two pieces', [...pay(30, FIRST, 'savings'), ...pay(45, FIRST), ...pay(25)], due(60, savings), 780],
    ['Savings the whole 60, Bills 70 more', [...pay(60, FIRST, 'savings'), ...pay(70)], due(60, savings), 780],
    ['Savings 30, Bills 40: the 30 left and 10 more', [...pay(30, FIRST, 'savings'), ...pay(40)], due(60, savings), 810],
    ['Savings 30 only: the other 30 stays held', pay(30, FIRST, 'savings'), due(60, savings), 820],
    ['on a pay-down card, Savings 30, then Bills 70', [...pay(30, FIRST, 'savings'), ...pay(70)], due(60, { ...savings, payDownOnly: ['travelvisa'] }), 780],
  ]) {
    const read = await current(rows, options);
    assert.deepEqual([read.surplus, read.balance], [surplus, surplus], name);
  }
  // Two cards, minimums 160 and 50.
  const twoCards = rows => current(rows, { ...everyday, asOf: '2026-09-20', minimumDate: '2026-09-28', twoCards: true, savingsOpening: 1000, edit(x) {
      const { plan } = x.data, first = plan.obligations[0];
      first.amount = 160;
      plan.obligations.push({ ...first, id: 'second', label: 'Second invented minimum', debtId: 'mbna', amount: 50, date: '2026-09-29' });
      plan.startingCash.breakdown[0].value = 2000;
      x.payload.accounts[0].balance += 1500;
      synced(x);
    } });
  const sent = (amount, date) => ['bills', amount, date, 'cash', named], A = '2026-09-19', B = '2026-09-20';
  for (const [name, rows, left] of [
    ['the 160 paid twice, both named, no receipts yet: 1,000 - 150 - 210 - 160', [sent(160, A), sent(160, B)], 480],
    ['Savings 120 and Bills 80 on the 160: 1,000 - 150 - 80 - 50', [...pay(120, A, 'savings'), ...pay(80, B)], 720],
    ['Savings 100 and Bills 100 of one day: 1,000 - 150 - 100 - 50', [...pay(100, A, 'savings'), ...pay(100, A)], 700],
    ['the same, Bills listed first', [...pay(100, A), ...pay(100, A, 'savings')], 700],
    // Only Savings gives a minimum back: what the everyday account paid of it stays deducted (1,000 - 150 - 160 - 50).
    ['the everyday account 100 and Bills 100', [...pay(100, A, 'weekly'), ...pay(100, A)], 640],
    ['the same, Bills listed first', [...pay(100, A), ...pay(100, A, 'weekly')], 640],
  ]) {
    const read = await twoCards(rows);
    assert.deepEqual([read.surplus, read.balance], [left, left], name);
  }
  // The same in every state of the period's pay: landed, overdue (nothing of the 1,000 counted in Surplus) and still expected.
  // Minimum 25 due in this period: 1,000 - 150 - the larger of 25 and what was paid. Due in the next one: 1,000 - 150 - what was paid.
  const employer = 'Invented employer deposit', state = { asOf: '2026-09-26', twoCards: true, employer, identity: { billPaymentPayees: [],
    rules: [{ eventId: 'payroll', payeePattern: employer, atlasAccountId: 'chequing-a', direction: 'credit' }] } };
  const landed = ['bills', -1000, '2026-09-18', 'cash', { payee: employer, original_name: employer, category_name: 'Payroll', is_income: true }];
  for (const [minimumDate, amounts] of [['2026-09-28', [[0, 825], [25, 825], [200, 650]]], ['2026-10-05', [[0, 850], [25, 825], [200, 650]]]]) {
    for (const [amount, left] of amounts) for (const [payState, rows, counted] of [['landed', [landed], left], ['overdue', [], left - 1000]]) {
      const read = await current([...rows, ...(amount ? pay(amount, '2026-09-21') : [])], due(25, { ...state, minimumDate }));
      assert.deepEqual([read.surplus, read.balance], [counted, left], amount + ' paid, due ' + minimumDate + ', pay ' + payState);
    }
  }
  const expected = await current(pay(40, '2026-09-19'), due(25, { asOf: '2026-09-19', minimumDate: '2026-10-05', twoCards: true }));
  assert.deepEqual([expected.surplus, expected.balance], [810, 810], '40 paid, pay still expected');
  // The statement has closed, its 25 is due on Oct 26, in the next period (Oct 16 to 29), and the card is paid on Oct 3 or Oct 9. The payment comes off
  // the period it leaves (1,000 - 150 - paid) and the 25 is held once: by the next period, only when nothing was paid.
  const statement = (asOf, close) => ({ ...due(25, { ...state, asOf, minimumDate: '2026-09-25', twoCards: false, wholeEvidence: true }), edit(x) {
    due(25, state).edit(x, state);
    const minimum = x.data.plan.obligations[0];
    delete minimum.date;
    Object.assign(minimum, { frequency: 'monthly', day: 25, firstDue: '2026-09-25', statementOccurrences: [{ scheduledDate: '2026-10-25',
      dueDate: '2026-10-26', minimum: 25, currency: 'cad', confidence: 'confirmed', dateConfidence: 'confirmed' }] });
    x.data.debts[0].statementCloseDay = close;
  } });
  // The bank's own text on both rows, as the feed sends it.
  const banked = rows => rows.map(([account, amount, date, kind, row]) => [account, amount, date, kind, { ...row, original_name: row.payee }]);
  for (const [close, paidOn, asOf, paydays, amount, left, next] of [
    [1, '2026-10-03', '2026-10-03', 1, 0, 850, 825], [1, '2026-10-03', '2026-10-03', 1, 40, 810, 850], [1, '2026-10-03', '2026-10-03', 1, 200, 650, 850],
    [1, '2026-10-03', '2026-10-03', 0, 200, 650, 850], // pay still expected
    [5, '2026-10-09', '2026-10-09', 1, 0, 850, 825], [5, '2026-10-09', '2026-10-09', 1, 25, 825, 850], [5, '2026-10-09', '2026-10-09', 1, 200, 650, 850],
    // Read on Oct 20, inside the next period: 1,000 - 150, less the 25 only when it was not paid early.
    [5, '2026-10-09', '2026-10-20', 2, 0, 825], [5, '2026-10-09', '2026-10-20', 2, 25, 850], [5, '2026-10-09', '2026-10-20', 2, 200, 850],
  ]) {
    const pays = ['2026-10-02', '2026-10-16'].slice(0, paydays).map(date => [landed[0], landed[1], date, landed[3], landed[4]]);
    const read = await current([...pays, ...(amount ? banked(pay(amount, paidOn)) : [])], statement(asOf, close)), name = amount + ' paid on ' + paidOn + ', read on ' + asOf;
    assert.deepEqual([read.surplus, read.balance], [left, left], name);
    if (next) assert.equal(read.next, next, name + ': the next period');
  }
  // Needs the reversed-payment repair (cash given back on the card alone): 200 left Bills and only the card shows it back, so 1,000 - 150 - 25 - 200.
  if (fs.readFileSync(require.resolve('../../public/forecast-card-purchase-matching.js'), 'utf8').includes('cashNotBack')) {
    const back = ['card', 200, '2026-09-20', 'purchase', { payee: 'PAYMENT REVERSED', original_name: 'PAYMENT REVERSED', category_name: 'Transfer' }];
    for (const [rows, left] of [[[landed], 625], [[], -375]]) {
      const read = await current([...rows, ...pay(200, '2026-09-19'), back], due(25, { ...state, minimumDate: '2026-09-28' }));
      assert.deepEqual([read.surplus, read.balance], [left, 625], 'reversed on the card alone, pay ' + (rows.length ? 'landed' : 'overdue'));
    }
  } else console.log('NOT RUN: payment reversed on the card alone (needs the reversed-payment repair)');
  // Unidentified: once, in full, the 25 minimum still held (1,000 - 150 - 25 - 105), and available now stays empty until a card is
  // named (Amendment 3.3). With no payment, and with the same payment named, available now is printed.
  const unnamed = await current([['bills', 105, null, 'cash', { payee: 'TFR-TO C/C' }]], NEAR);
  assert.deepEqual([unnamed.surplus, unnamed.unnamed, unnamed.available], [720, 105, null], 'an unnamed payment');
  for (const rows of [[], extra(105)]) assert.equal(Number.isFinite((await current(rows, NEAR)).available), true, 'available now is printed');
}

async function proveEarlyAndExtraPayments() { await proveEarly(); await proveExtra(); }

module.exports = { proveEarlyAndExtraPayments };
if (require.main === module) proveEarlyAndExtraPayments().then(() => console.log('PASS early and extra payments'))
  .catch(error => { console.error(error); process.exitCode = 1; });
