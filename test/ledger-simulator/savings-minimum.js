'use strict';
// Manual 17.5 and 18.2, Amendments 3.8 and 3.11: a card minimum paid from Savings is paid. The Bills money held for it is given back once,
// and the payment itself takes nothing off Surplus: it was never this plan's cash. What Bills pays still costs what left Bills.
// Amount and date alone tie nothing. No case may read high. Invented data only; every figure is worked out by hand:
// income 1,400 and Budget 400 leave 1,000; a 60 minimum due Oct 27 is held, so 940 on Oct 24 until it is paid.
const assert = require('node:assert/strict');
const H = require('../acceptance/harness');
const { loadStackPage } = require('../lib/budget-page-harness');
const Live = require('../../scripts/live-plan'), Forecast = require('../../public/forecast');
const History = require('../../scripts/private-period-history'), Pg = require('../../scripts/private-period-history-postgres');
const { scopedCardAdmission } = require('../../scripts/scoped-card-admission');

const CLOSED = '2026-10-09', OPENED = '2026-10-23';
// A card's exact minimum category confirms the card: the owner's ruling of 2026-10-07, brought in with #525
// (https://github.com/Atlas-Financal/Atlas-Financial/pull/525; scripts/card-minimum-category.js lines 3 and 105).
const MINIMUM = { travelvisa: [9500, 'Minimum payment - TD Travel Visa'], triangle: [9501, 'Minimum payment - Triangle Mastercard'] };
const CARDS = { travelvisa: 9101, triangle: 9102, mbna: 9103, heloc: 9104 };
const NOTE = { travelvisa: 'card payment: Travel Visa', triangle: 'card payment: Triangle Mastercard' };
const OWN = [['travelvisa', 60, '2026-10-27']];
const lm = row => H.lm(CARDS[row.account] ? { ...row, account: 'none', providerAccountId: CARDS[row.account] } : row);

function reading(rows, options = {}) {
  const { day = '2026-10-24', at = day + 'T18:00:00Z', payDown = true, closeDay = 9, minimums = OWN, statement, broken, reserve, overdue } = options;
  const w = H.baseWorld(day), ids = [...new Set(minimums.map(([id]) => id))];
  w.debts = ids.map(id => ({ id, label: 'Invented ' + id, structure: 'Revolving', secured: id === 'heloc', balance: 500, pending: 0, rate: .2,
    limit: 5000, evidenceDate: day, statementCloseDay: closeDay }));
  for (const id of ids) w.accounts.push({ id, providerId: CARDS[id], role: id === 'heloc' ? 'heloc' : 'revolving-credit', collection: 'debts',
    label: 'Invented ' + id, value: 500, held: true, raw: { credit_limit: 5000 } });
  for (const account of w.accounts) account.raw = { ...account.raw, status: 'active', plaid_last_successful_update: at, last_fetch: at };
  for (const [id, name] of Object.values(MINIMUM)) w.categories.push({ ...w.categories.find(row => row.name === 'Transfer'), id, name,
    is_income: false, exclude_from_budget: true, exclude_from_totals: true });
  if (reserve) w.savingsPool = true;
  w.obligations = minimums.map(([debtId, amount, date], i) => ({ id: 'min-' + i, label: 'Invented minimum', debtId, effect: 'payment',
    frequency: 'once', date, amount, payingAccount: 'chequing-a', confidence: 'confirmed', ...(date === statement ? { statementOccurrences: [
      { scheduledDate: date, dueDate: date, minimum: amount, currency: 'cad', confidence: 'confirmed' }] } : {}) }));
  w.transactions = [CLOSED, OPENED].slice(0, overdue ? 1 : 2)
    .map(date => ({ date, amount: -1400, account: 'chequing-a', category: 'Payroll', payee: 'Invented employer' }))
    .concat(rows.filter(row => row.date <= day)).map(lm);
  w.planPatch = p => { p.opening.priorAsOf = OPENED; p.cardPurchaseCoverage = { rule: 'aggregate-per-card-per-pay-period',
    ...require('../fixtures/card-coverage-opening')(CLOSED), payDownOnly: [...(payDown ? ['travelvisa'] : []), 'triangle', 'mbna'] }; };
  H.productionOpening(w);
  const payload = H.rawPayload(w);
  payload.fetchedAt = at;
  for (const account of payload.plaid_accounts) {
    account.balance_last_update = at;
    if (broken && account.id === w.accounts.find(row => row.id === broken).providerId) account.status = 'error';
  }
  return { payload, data: H.canonicalOf(w, H.planOf(w)), accountMap: H.accountMapOf(w), identity: H.identityOf(w), periods: [] };
}
const held = view => Object.fromEntries(view.stackSummary.credit.lines.filter(line => line.deduction.amount > 0)
  .map(line => [line.id, line.deduction.amount]));
async function read(rows, options = {}) {
  const at = OPENED + 'T07:01:00Z', saved = options.saved
    ? structuredClone(Pg.project(History.captureClosing(reading(rows, { ...options, day: OPENED, at }), { now: () => new Date(at) }))) : null;
  const page = await loadStackPage({ data: { ...Live.fromObservation(reading(rows, options)).data, ...(saved ? { periodHistory: [saved] } : {}) } });
  assert.equal(page.status(), 'rendered');
  const { payPeriodViews: views, cardPurchaseCoverage: coverage } = page.context().recommendation;
  const now = views.find(view => view.role === 'active'), next = views.find(view => view.role === 'future');
  return structuredClone({ close: saved?.content.publication.closeStackSurplus.amount, surplus: now.stackSummary.surplus.amount,
    credit: now.stackSummary.surplus.terms.credit, held: held(now), next: { surplus: next.stackSummary.surplus.amount, held: held(next) },
    unnamed: now.stackSummary.surplus.unassignedPayments, waits: now.stackSummary.surplus.trust === 'unavailable' || !!now.stackSummary.surplus.paymentHold,
    heading: now.stackSummary.credit.totals.rowTotals?.paid, balance: now.balanceAfterDeductions, planOnly: now.householdActualsUnavailable === true,
    doubts: (coverage.unconfirmedCards || []).map(card => card.periods.join()) });
}

// The bank's own text: a payment to a card names no card. The ledger's note or the card's own minimum category does; "(by amount)" is a guess.
const debit = (amount, date, from = 'chequing-a') => ({ account: from, amount, date, category: 'Transfer', payee: 'AB123 TFR-TO C/C' });
const pay = (amount, date, { card = 'travelvisa', from = 'savings', note = NOTE[card], category, receipt = 'posted' } = {}) => [
  { ...debit(amount, date, from), ...(category ? { category: MINIMUM[card][0] } : {}), ...(note ? { notes: note } : {}) },
  ...(receipt ? [{ account: card, amount: -amount, date, category: 'Transfer', payee: 'PAYMENT - THANK YOU',
    ...(receipt === 'pending' ? { pending: true } : {}) }] : [])];
const cameBack = (amount, date) => ({ account: 'travelvisa', amount, date, category: 'Transfer', payee: 'PAYMENT REVERSED' });
const groceries = date => ({ account: 'travelvisa', amount: 40, date, category: 'Groceries', payee: 'Invented grocer' });
const PAID = '2026-10-24', EARLY = '2026-10-21', BILLS = { from: 'chequing-a' };
const UNNAMED = { note: null }, SECOND = { from: 'savings-dont-touch' }, late = { closeDay: 20 };
const GUESS = { note: NOTE.travelvisa + ' (by amount)' };
const NAMED = { ...UNNAMED, category: true }, ALONE = { ...NAMED, receipt: null }; // by category; ALONE has no receipt either
// Several payments from Savings to one card in one period, each with its note and its receipt.
const several = (...list) => list.flatMap(([amount, date]) => pay(amount, date));

async function proveShapes() {
  const two = { minimums: [...OWN, ['triangle', 70, '2026-10-28']] }, everyday = { only: false }, pool = { only: true };
  // Balance After Deductions is the same figure as Surplus, unless `balance` says otherwise: null is withheld, as it was before.
  const noBalance = { balance: payDown => (payDown ? 940 : null) };
  const guessed = (amount, date) => pay(amount, date, { ...BILLS, ...GUESS, receipt: null });
  const small = { ...everyday, minimums: [['travelvisa', 25, '2026-10-27']] };
  const overdue = { overdue: true, day: '2026-10-28', minimums: [['travelvisa', 60, '2026-11-02']] };
  const cases = [
    ['not paid', [], 940],
    ['paid from Savings', pay(60, PAID), 1000],
    ['30 of it', pay(30, PAID), 970],
    ['more than the minimum: only the 60 back', pay(100, PAID), 1000],
    ['60 and 40', several([60, OPENED], [40, PAID]), 1000],
    ['30 and 30', several([30, OPENED], [30, PAID]), 1000],
    ['20, 20 and 20', several([20, OPENED], [20, PAID], [20, PAID]), 1000],
    ['two of 60 on one day', several([60, PAID], [60, PAID]), 1000],
    ['20 and 20: the last 20 stays held', several([20, OPENED], [20, PAID]), 980],
    ['60 and 40, and 25 from Bills', [...several([60, OPENED], [40, PAID]), ...pay(25, PAID, BILLS)], 975],
    ['30 and 30, and 25 from Bills', [...several([30, OPENED], [30, PAID]), ...pay(25, PAID, BILLS)], 975],
    ['20, 20 and 20, and 25 from Bills', [...several([20, OPENED], [20, OPENED], [20, PAID]), ...pay(25, PAID, BILLS)], 975],
    ['two of 60 on one day, and 25 from Bills', [...several([60, PAID], [60, PAID]), ...pay(25, OPENED, BILLS)], 975],
    ['20 and 20, and 45 from Bills', [...several([20, OPENED], [20, PAID]), ...pay(45, PAID, BILLS)], 955],
    ['a. paid before the payday', pay(60, EARLY), 1000],
    ['a. part before the payday, part after', [...pay(30, EARLY), ...pay(25, PAID)], 995],
    ['a. before the statement closed: that was for the statement before', pay(60, '2026-10-12'), 940, late],
    ['b. the card\'s receipt still pending', pay(60, PAID, { receipt: 'pending' }), 1000],
    ['b. the receipt pending and paid before the payday', pay(60, EARLY, { receipt: 'pending' }), 1000],
    ['b. named only by a guess, the receipt pending: held until confirmed (Amendment 3.2)', pay(60, PAID, { ...GUESS, receipt: 'pending' }), 940, noBalance],
    ['b. the same before the payday', pay(60, EARLY, { ...GUESS, receipt: 'pending' }), 940],
    ['a guess, posted and paid before the payday: held the same way', pay(60, EARLY, GUESS), 940],
    ['the debit itself still pending: not yet', pay(60, PAID).map(row => ({ ...row, pending: true })), 940],
    ['c. another 40 from Bills that nobody named: off once', [...pay(60, PAID), debit(40, PAID)], 960],
    ['c. the same with another card\'s 70 open: the 40 gives nothing back', [...pay(60, PAID), debit(40, PAID)], 890, two],
    ['c. the same with the 60 paid before the payday', [...pay(60, EARLY), debit(40, PAID)], 960],
    ['d. no note, the card\'s own minimum category', pay(60, PAID, NAMED), 1000],
    ['d. the same before the payday', pay(60, EARLY, NAMED), 1000],
    ['d. the same without a receipt', pay(60, PAID, ALONE), 1000],
    ['d. the same, the receipt pending', pay(60, PAID, { ...NAMED, receipt: 'pending' }), 1000],
    ['d. the same without a receipt, and 45 from Bills', [...pay(60, OPENED, ALONE), ...pay(45, PAID, BILLS)], 955],
    ['d. the same without a receipt, and groceries of 40 with 45 from Bills', [...pay(60, OPENED, ALONE), groceries(OPENED), ...pay(45, PAID, BILLS)], 995, everyday],
    ['d. the same beside a credit nobody explains', [...pay(60, OPENED, NAMED), { ...cameBack(-15, PAID), payee: 'INVENTED CREDIT' }], 1000],
    ['d. the category on a debit still pending: not yet', pay(60, PAID, ALONE).map(row => ({ ...row, pending: true })), 940],
    ['d. the category beside a guessed note: held', pay(60, PAID, { ...ALONE, ...GUESS }), 940],
    ['d. the category beside another card\'s note: held', pay(60, PAID, { ...ALONE, note: NOTE.triangle }), 940],
    ['d. the category beside a payee that names another card: held', pay(60, PAID, ALONE).map(row => ({ ...row, payee: 'MBNA M/C' })), 940],
    ['d. no note, a receipt of that day and amount: held, and nothing else comes off', pay(60, PAID, UNNAMED), 940],
    ['d. no note and no receipt: the same', [debit(60, PAID, 'savings')], 940],
    ['d. unnamed from Savings beside 40 unnamed from Bills: only the 40 comes off', [debit(60, PAID, 'savings'), debit(40, PAID)], 900, { balance: null }],
    // Groceries of 40 already cover a minimum of 25 (Amendment 3.8), so an unnamed 105 from Savings changes nothing.
    ['d. an unnamed 105 from Savings beside groceries of 40', [groceries(PAID), debit(105, PAID, 'savings')], 1000, small],
    ['d. the same with its receipt on the card', [groceries(PAID), ...pay(105, PAID, UNNAMED)], 1000, small],
    ['an unnamed 35 from Bills in the earlier period', [debit(35, '2026-10-16'), ...pay(60, PAID)], 1000],
    ['an unnamed 60 from Savings in the earlier period: it may be this minimum, held', pay(60, '2026-10-22', UNNAMED), 940],
    ['Savings 35, then Bills 25', [...pay(35, OPENED), ...pay(25, PAID, BILLS)], 975],
    ['Bills 25, then Savings 35', [...pay(25, OPENED, BILLS), ...pay(35, PAID)], 975],
    ['Savings 30 and Bills 45: Bills costs what left Bills', [...pay(30, OPENED), ...pay(45, PAID, BILLS)], 955],
    ['Savings 30 before the payday, Bills 25', [...pay(30, EARLY), ...pay(25, PAID, BILLS)], 970],
    ['Savings 30 before the payday, Bills 45', [...pay(30, EARLY), ...pay(45, PAID, BILLS)], 955],
    ['Savings 30 before the payday, Bills 70', [...pay(30, EARLY), ...pay(70, PAID, BILLS)], 930],
    ['Savings 30 and Bills 25 before the payday, Bills 40 after', [...pay(30, EARLY), ...pay(25, '2026-10-20', BILLS), ...pay(40, PAID, BILLS)], 960],
    ['Bills 25 before the payday, Savings 30 and Bills 40 after', [...pay(25, EARLY, BILLS), ...pay(30, OPENED), ...pay(40, PAID, BILLS)], 960],
    ['Savings 30 before the statement closed, Bills 70', [...pay(30, '2026-10-12'), ...pay(70, PAID, BILLS)], 930, late],
    // A payment from Bills named only by a guess, with no receipt: its cash counts, and only what Savings left open can take it in.
    ['Savings 60, Bills 45 by a guess', [...pay(60, OPENED), ...guessed(45, PAID)], 955],
    ['Savings 60 before the payday, Bills 45 by a guess', [...pay(60, EARLY), ...guessed(45, PAID)], 955],
    ['Savings 30 before the payday, Bills 20 by a guess', [...pay(30, EARLY), ...guessed(20, PAID)], 970],
    ['paid before the payday, then groceries of 40 inside the Budget', [...pay(60, EARLY), groceries(PAID)], 1000, everyday],
    ['from a second Savings account', pay(60, PAID, SECOND), 1000, pool],
    ['from a second Savings account, unnamed', [debit(60, PAID, SECOND.from)], 940, pool],
    ['from Bills', pay(60, PAID, BILLS), 940],
    ['from the everyday account', pay(60, PAID, { from: 'chequing-b' }), 940],
    // One account cannot be read, so the plan's own figures are used: Savings takes nothing off there either.
    ['plan only, unnamed from Savings', [debit(60, PAID, 'savings')], 940, { broken: 'chequing-b', balance: null }],
    ['plan only, unnamed from Bills', [debit(40, PAID)], 900, { broken: 'chequing-b', balance: null }],
    // The pay of this period has not come: 0 less Budget 400 and the 60.
    // An unnamed payment never blanks it, from Savings either. Balance After Deductions still counts the 1,400.
    ['pay overdue, unnamed from Savings', [debit(60, PAID, 'savings')], -460, { ...overdue, balance: 940 }],
    ['pay overdue, 40 unnamed from Bills', [debit(40, PAID)], -500, { ...overdue, balance: 900 }],
  ];
  // Savings reads as a reserve account beside the pay-down card and as a cash account beside the everyday one: a ledger maps it either way.
  for (const [name, rows, surplus, options] of cases) for (const payDown of [true, false]) {
    if (options?.only === !payDown) continue;
    const seen = await read(rows, { payDown, reserve: payDown, ...options });
    const { balance = surplus } = options || {};
    assert.deepEqual([seen.surplus, seen.balance, seen.planOnly, seen.unnamed === 0, seen.waits],
      [surplus, typeof balance === 'function' ? balance(payDown) : balance, !!options?.broken, false, false],
      (payDown ? 'pay-down card, ' : 'everyday card, ') + name);
  }
}

// A row still To confirm on the card. One of an EARLIER period says nothing about this period's payment, and does not stop it.
async function proveDoubts() {
  // 20 paid before the statement closed, then 35 came back that belongs to no payment.
  const old = [...pay(20, '2026-10-12', BILLS), cameBack(35, '2026-10-16')];
  for (const [name, rows, surplus, doubt, options] of [
    ['an old row, not paid', old, 940, CLOSED, late],
    ['an old row, paid from Savings in this period', [...old, ...pay(60, PAID)], 1000, CLOSED, late],
    ['a row of this period: held', [groceries(PAID), ...pay(60, PAID)], 940, OPENED],
    ['a row in each period: held', [...old, groceries(PAID), ...pay(60, PAID)], 940, CLOSED + ',' + OPENED, late],
    // Here the older doubt is still about this period's money. Held: low at worst, never high.
    ['an older purchase nobody has paid for yet', [groceries('2026-10-16'), ...pay(60, PAID)], 940, CLOSED],
    ['a row of the period the early payment was made in', [groceries('2026-10-22'), ...pay(60, EARLY)], 940, CLOSED],
  ]) {
    const seen = await read(rows, options);
    assert.deepEqual([seen.surplus, seen.doubts], [surplus, [doubt]], 'To confirm, ' + name);
  }
  for (const payDown of [true, false]) for (const [name, rows, surplus] of [
    ['paid and came back in this period', [...pay(60, PAID), cameBack(60, PAID)], 940],
    ['paid before the payday, came back after it', [...pay(60, EARLY), cameBack(60, PAID)], 940],
    ['paid and came back before the payday', [...pay(60, EARLY), cameBack(60, '2026-10-22')], 940],
    ['came back before the payday, paid again after it', [...pay(60, EARLY), cameBack(60, '2026-10-22'), ...pay(60, PAID)], 1000],
  ]) assert.equal((await read(rows, { payDown })).surplus, surplus, name);
}

// Never without the early-payment rule: a 70 line of credit, a 55 minimum paid from Savings on a card with an old row To confirm, and the
// 45 of the first day of the NEXT period paid from Bills as 25 and 20. 70 + 45 = 115 is held back now; the next period holds 60, not 105.
async function proveTwoCures() {
  const world = { day: '2026-10-28', minimums: [['travelvisa', 55, '2026-10-30'], ['triangle', 45, '2026-11-06'], ['mbna', 60, '2026-11-10'],
    ['heloc', 70, '2026-11-02']] };
  const early = [...pay(25, '2026-10-26', { card: 'triangle', ...BILLS }), ...pay(20, '2026-10-28', { card: 'triangle', ...BILLS })];
  for (const [name, rows, credit, now, next, later] of [
    ['nothing paid', [], 125, { travelvisa: 55, heloc: 70 }, 895, { triangle: 45, mbna: 60 }],
    ['both paid', [cameBack(55, '2026-10-16'), ...pay(55, PAID), ...early], 115, { heloc: 70, triangle: 45 }, 940, { mbna: 60 }],
  ]) {
    const seen = await read(rows, world);
    assert.deepEqual([seen.surplus, seen.credit, seen.held, seen.next], [1000 - credit, credit, now, { surplus: next, held: later }], 'two cures, ' + name);
  }
}

// What Savings pays is counted for one minimum, once: the one of this period, else the next one it is early for.
async function proveNext() {
  const both = { minimums: [...OWN, ['travelvisa', 60, '2026-11-10']] }, next = { minimums: both.minimums.slice(1) };
  // 20 of an earlier 60 was paid, so 40 is carried into this period: what Savings pays on it is not counted again for the next 60.
  const carried = { statement: '2026-10-13', minimums: [['travelvisa', 60, '2026-10-13'], ...next.minimums] }, part = pay(20, '2026-10-12', BILLS);
  for (const payDown of [true, false]) for (const [name, rows, world, surplus] of [
    ['nothing paid', [], next, 940],
    ['the next 60 paid now', pay(60, PAID), next, 1000],
    ['the next 60 paid now, the debit still pending', pay(60, PAID).map(row => ({ ...row, ...(row.notes ? { pending: true } : {}) })), next, 940],
    ['100 paid with 60 due in this period: the 40 beyond it is not the next one', pay(100, PAID), both, 940],
    ...[[40, 940], [70, 970], [100, 1000]].map(([amount, left]) => [`carried 40, Savings paid ${amount}`, [...part, ...pay(amount, PAID)], carried, left]),
  ]) assert.equal((await read(rows, { ...world, payDown })).next.surplus, surplus, name + ': the next period');
}

// 60 was due before and Bills paid 20 of it: the 40 left over stays held, whatever else on the card is still in doubt.
async function proveCarried() {
  const world = { statement: '2026-10-13', minimums: [['travelvisa', 60, '2026-10-13'], ['travelvisa', 60, '2026-11-10']] };
  const part = pay(20, '2026-10-12', BILLS), waiting = { receipt: 'pending' };
  for (const payDown of [true, false]) for (const [name, rows, surplus] of [
    ['nothing else', [], 960], ['a pending receipt nobody explains', pay(40, PAID, waiting).slice(1), 960],
    ['Savings 40, unnamed', pay(40, PAID, { ...UNNAMED, ...waiting }), 960], ['Savings 40, noted for another card', pay(40, PAID, { note: NOTE.triangle }), 960],
    ['Bills 40, unnamed: off once', pay(40, PAID, { ...BILLS, ...UNNAMED, ...waiting }), 920],
  ]) assert.equal((await read([...part, ...rows], { ...world, payDown })).surplus, surplus, 'carried 40, ' + name);
}

// What the Credit heading shows as paid: every payment to a card once, one from Savings that nobody named included (Amendment 3.1-3).
async function proveHeading() {
  for (const payDown of [true, false]) for (const [name, rows, paid] of [
    ['named, from Savings', pay(60, PAID), 60], ['by category, from Savings', pay(60, PAID, NAMED), 60],
    ['by category, 60 and 40 from Savings', [...pay(60, OPENED, ALONE), ...pay(40, PAID, ALONE)], 100], ['unnamed, from Savings', [debit(60, PAID, 'savings')], 60],
    ['unnamed, from Savings and from Bills', [debit(60, PAID, 'savings'), debit(40, PAID)], 100],
  ]) assert.equal((await read(rows, { payDown, reserve: payDown })).heading, paid, name + ': the heading');
}

// The period that closed: Savings took nothing off it, named or not, and its saved close gives this period no less back.
async function proveClosed() {
  for (const [name, rows, close, running] of [
    ['Savings 35 and Bills 25', [...pay(35, '2026-10-19'), ...pay(25, EARLY, BILLS)], 1375, 1000],
    ['an unnamed 60 from Savings', pay(60, EARLY, UNNAMED), 1400, 940],
  ]) {
    const seen = await read(rows, { saved: true });
    assert.deepEqual([seen.close, seen.surplus], [close, running], 'saved close, ' + name);
  }
}

// 60 due in the period that closed: the open figure before the payday and the saved close give the same answer. An untouched Budget comes
// back in the close, so it is 400 above. Triangle has no card feed: no receipt ever comes, and the note or the category is enough.
async function proveOpenAndSaved() {
  const D = '2026-10-19', nothing = { receipt: null };
  for (const card of ['travelvisa', 'triangle']) for (const [name, rows, open] of [
    ['by note, no receipt', pay(60, D, { card, ...nothing }), 1000], ['by category, no receipt', pay(60, D, { card, ...ALONE }), 1000],
    ['Savings 30 and 30, Bills 25', [...pay(30, D, { card, ...nothing }), ...pay(30, EARLY, { card, ...ALONE }), ...pay(25, EARLY, { card, ...BILLS, ...nothing })], 975],
    ['from Bills', pay(60, D, { card, ...BILLS, ...nothing }), 940],
  ]) for (const payDown of card === 'triangle' ? [true] : [true, false]) {
    const world = { payDown, reserve: payDown, minimums: [[card, 60, '2026-10-22']] };
    assert.deepEqual([(await read(rows, { ...world, day: EARLY })).surplus, (await read(rows, { ...world, saved: true })).close], [open, open + 400],
      'open and saved, ' + card + ', ' + name);
  }
}

// A held card beside an unnamed payment from Savings: the refreshed picture is still accepted, and only the 40 from Bills is counted.
function proveRefresh() {
  const data = Live.fromObservation(reading([debit(60, PAID, 'savings'), debit(40, PAID), ...pay(60, PAID, { card: 'triangle', note: null }),
    { account: 'triangle', amount: 25, date: PAID, category: 'Groceries', payee: 'Invented grocer' }],
  { minimums: [...OWN, ['triangle', 70, '2026-10-28']] })).data;
  const recommend = input => Forecast.recommend(input.plan, Forecast.budgetAsOf(input), Forecast.budgetRecommendInputs(input));
  const scoped = recommend({ ...structuredClone(data), liveOverlay: { ...structuredClone(data.liveOverlay), scopedCardRefresh: true } });
  const { credit, surplus } = scoped.payPeriodViews.find(view => view.role === 'active').stackSummary;
  assert.deepEqual([credit.unconfirmedPayments.map(row => row.amount), surplus.unassignedPayments], [[60, 40, 60], 40]);
  assert.deepEqual(scopedCardAdmission(scoped, recommend(structuredClone(data))), { admit: true, clause: null });
}

async function proveSavingsMinimum() {
  proveRefresh();
  await proveNext();
  await proveCarried();
  await proveClosed();
  await proveOpenAndSaved();
  await proveHeading();
  await proveDoubts();
  await proveTwoCures();
  await proveShapes();
}

module.exports = { proveSavingsMinimum };
if (require.main === module) proveSavingsMinimum().then(() => console.log('PASS a minimum paid from Savings'))
  .catch(error => { console.error(error); process.exitCode = 1; });
