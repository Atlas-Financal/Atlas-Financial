'use strict';
// Amendment 3.11 at the saved close: a posted payment from the Bills account to a card counts in the period the money leaves, once, for
// the part that period does not already take off. The close takes the same as the open period, on an everyday card and on a
// pay-down card, and the next period does not hold a minimum again that such a payment met. A close already saved is not rewritten.
// Invented data only. By hand: income 1,400 less the 150 spent, less per card the larger of its minimum and what Bills paid it.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const H = require('../acceptance/harness');
const { loadStackPage } = require('../lib/budget-page-harness');
const History = require('../../scripts/private-period-history'), Pg = require('../../scripts/private-period-history-postgres');
const Live = require('../../scripts/live-plan');

const PAYDAYS = ['2026-10-09', '2026-10-23', '2026-11-06'], CARDS = { travelvisa: 9101, mbna: 9102 };
const NOTE = { travelvisa: 'card payment: Travel Visa', mbna: 'card payment: MBNA' };
const lm = row => H.lm(CARDS[row.account] ? { ...row, account: 'none', providerAccountId: CARDS[row.account] } : row);

function reading(rows, day, instant, { payDown, minimums }) {
  const w = H.baseWorld(day), ids = Object.keys(CARDS);
  w.debts = ids.map(id => ({ id, label: 'Invented card ' + id, structure: 'Revolving', secured: false, balance: 900, pending: 0, rate: .2,
    limit: 5000, evidenceDate: day, statementCloseDay: 9 }));
  for (const id of ids) w.accounts.push({ id, providerId: CARDS[id], role: 'revolving-credit', collection: 'debts', label: 'Invented card ' + id,
    value: 900, held: true, raw: { credit_limit: 5000 } });
  for (const account of w.accounts) account.raw = { ...account.raw, status: 'active', plaid_last_successful_update: instant };
  w.obligations = minimums.map(([debtId, amount, date]) => ({ id: 'min-' + debtId, label: 'Invented minimum', debtId, effect: 'payment',
    frequency: 'once', date, amount, payingAccount: 'chequing-a', confidence: 'confirmed' }));
  w.transactions = PAYDAYS.map(date => ({ date, amount: -1400, account: 'chequing-a', category: 'Payroll', payee: 'Invented employer' }))
    .concat(['2026-10-12', '2026-10-26'].map(date => ({ account: 'chequing-b', amount: 150, date, category: 'Groceries', payee: 'Invented grocer' })), rows)
    .filter(row => row.date <= day).map(lm);
  w.planPatch = p => { p.opening.priorAsOf = PAYDAYS[day >= PAYDAYS[2] ? 2 : 1]; p.cardPurchaseCoverage = { rule: 'aggregate-per-card-per-pay-period',
    ...require('../fixtures/card-coverage-opening')(PAYDAYS[0]), ...(payDown ? { payDownOnly: ids } : {}) }; };
  H.productionOpening(w);
  const payload = H.rawPayload(w);
  payload.fetchedAt = instant;
  for (const account of payload.plaid_accounts) account.balance_last_update = instant;
  return { payload, data: H.canonicalOf(w, H.planOf(w)), accountMap: H.accountMapOf(w), identity: H.identityOf(w), periods: [] };
}
const capture = (rows, day, world) => { const at = day + 'T07:01:00Z';
  return structuredClone(Pg.project(History.captureClosing(reading(rows, day, at, world), { now: () => new Date(at) }))); };
const savedSurplus = record => record.content.publication.closeStackSurplus?.amount;
async function periods(rows, world, history) {
  const page = await loadStackPage({ data: { ...Live.fromObservation(reading(rows, '2026-10-24', '2026-10-24T18:00:00Z', world)).data, periodHistory: history } });
  assert.equal(page.status(), 'rendered');
  const views = page.context().recommendation.payPeriodViews, surplus = view => view.stackSummary.surplus.amount;
  return { past: surplus(views.find(view => view.start === PAYDAYS[0])), running: surplus(views.find(view => view.role === 'active')) };
}

const pay = (amount, day, { card = 'travelvisa', from = 'chequing-a', receipt = true, shows = day, note = NOTE[card] } = {}) => [
  { account: from, amount, date: '2026-10-' + day, category: 'Transfer', payee: 'AB123 TFR-TO C/C', notes: note },
  ...(receipt ? [{ account: card, amount: -amount, date: '2026-10-' + shows, category: 'Transfer', payee: 'PAYMENT - THANK YOU' }] : [])];
const buy = (amount, day) => ({ account: 'travelvisa', amount, date: '2026-10-' + day, category: 'Groceries', payee: 'Invented grocer' });

async function proveClosedExtraPayments() {
  // The equal payments a day or two apart are told apart only by the reversed-payment repair.
  const ownDay = fs.readFileSync(require.resolve('../../public/forecast-card-purchase-matching.js'), 'utf8').includes('cashNotBack');
  if (!ownDay) console.log('NOT RUN: equal payments a day or two apart (need the reversed-payment repair)');
  for (const payDown of [false, true]) {
    const kind = payDown ? 'pay-down cards: ' : 'everyday cards: ';
    // Minimums 160 and 50, both due and paid in the closed period. Nothing is due in the next one (1,400 - 150).
    const two = { payDown, minimums: [['travelvisa', 160, '2026-10-13'], ['mbna', 50, '2026-10-14']] }, other = pay(50, '14', { card: 'mbna' });
    for (const [name, rows, close, next, needsRepair] of [
      ['the minimums only', [...pay(160, '13'), ...other], 1040, 1250],
      ['the 160 in two pieces of 80', [...pay(80, '13'), ...pay(80, '14'), ...other], 1040, 1250, true],
      ['15 more', [...pay(160, '13'), ...pay(15, '15'), ...other], 1025, 1250],
      ['160 twice', [...pay(160, '13'), ...pay(160, '19'), ...other], 880, 1250],
      ['160 twice, two days apart', [...pay(160, '13'), ...pay(160, '15'), ...other], 880, 1250, true],
      ['160 three times', [...pay(160, '13'), ...pay(160, '14'), ...pay(160, '15'), ...other], 720, 1250, true],
      ['160 twice, the second receipt still to come', [...pay(160, '13'), ...pay(160, '21', { receipt: false }), ...other], 880, 1250],
      // Sent on the last day, on the card on payday: off in the period it left (OD-043), and not again in the next one.
      ['160 more on the last day, on the card the day after', [...pay(160, '13'), ...pay(160, '22', { shows: '23' }), ...other], 880, 1250],
      ['the same without a note', [...pay(160, '13'), ...pay(160, '22', { shows: '23', note: null }), ...other], 880, 1250],
      ['160 on each card', [...pay(160, '13'), ...pay(160, '13', { card: 'mbna' })], 930, 1250],
      ['160 on each side of the payday: each close its own', [...pay(160, '13'), ...pay(160, '24'), ...other], 1040, 1090],
      ['160 more from the everyday account: nothing more leaves Bills', [...pay(160, '13'), ...pay(100, '19', { from: 'chequing-b' }), ...other], 1040, 1250],
    ]) if (ownDay || !needsRepair) assert.deepEqual([savedSurplus(capture(rows, PAYDAYS[1], two)), savedSurplus(capture(rows, PAYDAYS[2], two))], [close, next], kind + name);
    // The minimum and 15 more in ONE payment read as in two.
    const once = capture([...pay(175, '13'), ...other], PAYDAYS[1], two);
    assert.deepEqual([savedSurplus(once), once.content.publication.balanceAfterDeductions], [1025, 1025], kind + '175 at once');

    // One minimum of 60, due Oct 27 in the next period. That period's Budget is 400: 1,400 - 400 - what is still held of the 60.
    const early = { payDown, minimums: [['travelvisa', 60, '2026-10-27']] };
    for (const [name, rows, close, running] of [
      ['nothing paid', [], 1250, 940],
      ['paid early', pay(60, '21'), 1190, 1000],
      ['paid early in two pieces', [...pay(35, '19'), ...pay(25, '21')], 1190, 1000],
      ['30 of it paid early', pay(30, '21'), 1220, 970],
      ['200 paid early', pay(200, '21'), 1050, 1000],
      ['paid early from the everyday account', pay(60, '21', { from: 'chequing-b' }), 1250, 940],
      ['paid after the payday', pay(60, '24'), 1250, 940],
    ]) {
      const saved = capture(rows, PAYDAYS[1], early), read = await periods(rows, early, [saved]);
      assert.deepEqual([savedSurplus(saved), read.running, read.past], [close, running, close], kind + name);
      // A close saved before this rule took nothing for the payment: it stays as saved, and the next period keeps the 60.
      if (name !== 'paid early') continue;
      const { publication } = saved.content;
      publication.closeStackSurplus.amount = publication.balanceAfterDeductions = publication.afterHouseholdBudget = 1250;
      delete publication.predictedEndingBalanceTerms.manualCardPaymentBeyondMinimum;
      publication.predictedEndingBalanceTerms.balanceAfterDeductions = 1250;
      const older = await periods(rows, early, [saved]);
      assert.deepEqual([older.past, older.running], [1250, 940], kind + 'an older close');
    }
    // 100 of purchases on the card, 160 paid: the purchases are in what was spent, 60 more leaves (1,400 - 150 - 100 - 60).
    assert.equal(savedSurplus(capture([buy(100, '12'), ...pay(160, '21')], PAYDAYS[1], early)), 1090, kind + 'past its purchases');
  }
}

module.exports = { proveClosedExtraPayments };
if (require.main === module) proveClosedExtraPayments().then(() => console.log('PASS closed extra payments'))
  .catch(error => { console.error(error); process.exitCode = 1; });
