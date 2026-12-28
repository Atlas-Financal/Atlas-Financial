'use strict';
// #2599. A card gives a payment back before payday and the bank's own credit reaches Bills after it. The money was gone when the
// period ended, so that period closes without it; the period the credit arrives in gets it back, once, when the ledger proves it is
// that payment. Nothing new is written into the saved record: an older build still has to read it. Invented figures only.
const assert = require('node:assert/strict');
const H = require('./acceptance/harness');
const Live = require('../scripts/live-plan');
const Refresh = require('../scripts/period-history-refresh-capture');
const Auto = require('../scripts/period-history-auto-capture');
const Pg = require('../scripts/private-period-history-postgres');
const History = require('../scripts/period-history-read');
const { loadStackPage } = require('./lib/budget-page-harness');

const START = '2026-12-18', END = '2026-12-31', NEXT = '2027-01-01', NEXT_END = '2027-01-14', AFTER = '2027-01-15';
const CARD = 'mbna', OTHER = 'triangle', BILLS = 'chequing-a', WEEKLY = 'chequing-b';
const dec = day => '2026-12-' + day, jan = day => '2027-01-' + String(day).padStart(2, '0');
const row = (date, account, amount, extra = {}) => ({ date, account, amount, category: 'Transfer', ...extra });
const NOTE = 'card payment: MBNA';
const send = (day, amount, ref = 'AB103') => [
  row(dec(day), BILLS, amount, { payee: ref + ' TFR-TO C/C', notes: NOTE }),
  row(dec(day), CARD, -amount, { payee: 'PAYMENT - THANK YOU' })];
const undo = (date, amount) => row(date, CARD, amount, { payee: 'PAYMENT REVERSED' });
const back = (date, amount, extra = {}) => row(date, BILLS, -amount, { payee: 'AB103 TFR-FR C/C PAYMENT REVERSAL', notes: NOTE, ...extra });

// The leftover moved from Bills to savings on payday: it is what December closes with.
const move = amount => [row(NEXT, BILLS, amount, { payee: 'AB456 TFR-TO ACCT' }), row(NEXT, 'savings', -amount, { payee: 'AB456 TFR-FR ACCT' })];

// Every period: 1,000 pay (1,400 with a minimum) less 100 groceries (400), planned and spent.
function observation(asOf, extra, { down = false, minimum = 0 } = {}) {
  const w = H.baseWorld(asOf), pay = minimum ? 1400 : 1000, food = minimum ? 400 : 100;
  w.windowStart = '2026-12-04';
  w.income[0] = { ...w.income[0], anchor: START, amount: pay };
  w.budget[0].plannedPayday = food;
  w.budget[1].plannedPayday = 0;
  w.debts = [CARD, OTHER].map((id, i) => {
    const label = 'Invented Card ' + 'AB'[i];
    w.accounts.push({ id, label, providerId: 9101 + i, role: 'revolving-credit', collection: 'debts', value: 1000, held: true,
      balanceDate: asOf, raw: { credit_limit: 5000 } });
    return { id, label, structure: 'Revolving', secured: false, balance: 1000, pending: 0, limit: 5000, rate: 0, evidenceDate: asOf,
      statementCloseDay: 17 };
  });
  w.obligations = minimum ? [{ id: 'minimum-a', label: 'Invented minimum', debtId: CARD, effect: 'payment', frequency: 'once',
    date: dec(29), amount: minimum, payingAccount: BILLS, confidence: 'confirmed' }] : [];
  const everyPeriod = [START, NEXT].flatMap(start => [
    row(start, BILLS, -pay, { category: 'Payroll', payee: 'Invented employer' }),
    row(start.slice(0, 8) + (start === START ? '19' : '02'), WEEKLY, food, { category: 'Groceries' })]);
  for (const tx of [...everyPeriod, ...extra].filter(tx => tx.date <= asOf)) {
    const account = w.accounts.find(a => a.id === tx.account);
    w.transactions.push(H.lm({ ...tx, providerAccountId: account.providerId }));
    if (!tx.pending) account.value += account.held ? tx.amount : -tx.amount;
  }
  w.planPatch = plan => {
    plan.opening = { asOf: START, representedEvents: [] };
    plan.cardPurchaseCoverage = { rule: 'aggregate-per-card-per-pay-period', payDownOnly: down ? [CARD] : [],
      ...require('./fixtures/card-coverage-opening')(w.windowStart) };
  };
  H.productionOpening(w);
  const payload = H.rawPayload(w);
  for (const tx of payload.transactions.filter(t => /PAYMENT|TFR-TO C/.test(t.payee))) {
    Object.assign(tx, { category_id: null, category_name: 'Credit Card Payment' });
  }
  for (const account of payload.plaid_accounts) Object.assign(account, { status: 'active', balance_last_update: payload.fetchedAt,
    last_fetch: payload.fetchedAt, plaid_last_successful_update: payload.fetchedAt });
  return { payload, data: H.canonicalOf(w, H.planOf(w)), accountMap: H.accountMapOf(w), identity: H.identityOf(w), periods: [] };
}

async function surplus(input, start, history = {}) {
  const page = await loadStackPage({ data: { ...Live.fromObservation(input).data, periodHistory: [], ...history } });
  assert.equal(page.status(), 'rendered');
  assert.equal(page.selectPeriod(start), start);
  const amount = page.blockHtml('waterfall').match(/data-source="stackSummary\.surplus\.amount"[^>]*>([^<]*)</)?.[1];
  assert.notEqual(amount, undefined, 'the Surplus row has an amount cell');
  return amount === '' ? null : Number(amount.replace(/[^.\d\u2212-]/g, '').replace('\u2212', '-'));
}

// Both writers against stores in memory, each record through the real archive projection.
function archive(prior) {
  const added = [];
  return { added,
    read: async () => prior.map(record => ({ kind: record.content.kind, period: record.content.period, closingState: record.content.closingState,
      asOf: record.content.asOf, record })),
    append: async ({ candidate }) => { added.push(Pg.project(candidate)); return { status: 'appended' }; },
    onLoss: () => () => {}, claimWindow: async () => true, retire: async () => {} };
}
async function save(input, start, end, prior = [[], []]) {
  const stores = prior.map(archive), now = () => new Date(input.payload.fetchedAt);
  const results = [await Refresh.captureOnce({ input, store: stores[0], now }),
    await Auto.runOnce({ canonical: input.data, env: {}, period: { start, end }, windowStart: input.payload.fetchedAt,
      openStore: async () => stores[1], observe: async () => ({ qualified: true, evidence: { payload: input.payload } }),
      buildInput: () => input, now })];
  const closes = stores.map(store => store.added.filter(r => r.content.kind === 'closing' && r.content.period.start === start));
  return { closes, amounts: closes.map((list, i) => list[0]?.content.publication.closeStackSurplus.amount ?? results[i].closing) };
}

const WAIT = 'history-closing-incomplete';
const paid = send(28, 300), away = [...paid, undo(dec(30), 300)];
// name, rows, the finished December, January at its end [, options]
const worlds = [
  ['the bank gives it back on January 4', [...away, back(jan(4), 300)], 600, 1200],
  ['on January 2', [...away, back(jan(2), 300)], 600, 1200],
  ['a pay-down card', [...away, back(jan(4), 300)], 600, 1200, { down: true }],
  ['beside a minimum of 70 paid by itself', [...send(27, 70, 'AB101'), ...away, back(jan(4), 300)], 630, 1300, { minimum: 70 }],
  ['the note alone, no bank reference', [...away, back(jan(4), 300, { payee: 'PAYMENT REVERSAL' })], 600, 1200],
  ['the bank reference alone, no note', [...away, back(jan(4), 300, { notes: null })], 600, 1200],
  ['two equal payments, one back', [...send(28, 200), ...send(29, 200, 'AB104'), undo(dec(31), 200), back(jan(4), 200)], 500, 1100],
  ['two payments back, one before payday', [...away, back(dec(31), 300, { payee: 'AB103 TFR-FR C/C PAYMENT REVERSAL' }),
    ...send(29, 110, 'AB104'), undo(dec(31), 110), back(jan(4), 110, { payee: 'AB104 TFR-FR C/C PAYMENT REVERSAL' })], 790, 1010],
  ['the card takes it back after payday', [...paid, undo(jan(2), 300), back(jan(4), 300)], 600, 1200],
  ['beside a purchase of 50 on that card', [row(dec(20), CARD, 50, { category: 'Groceries' }), ...away, back(jan(4), 300)], 550, 1200],
  ['beside another payment of 110 that stands', [...send(20, 110, 'AB107'), ...away, back(jan(4), 300)], 490, 1200],
  ['600 moved to savings on payday', [...away, back(jan(4), 300), ...move(600)], 600, 1200],
  ['900 moved to savings on payday: it closed with the money', [...away, back(jan(4), 300), ...move(900)], 900, 900],
  ['another deposit of the same amount', [...away, row(jan(4), BILLS, -300, { payee: 'Invented deposit' })], 600, 900],
  ['the same amount filed as a payment, naming no card', [...away, back(jan(4), 300, { payee: 'PAYMENT REVERSAL', notes: null })], 600, 900],
  ['the reference of another payment', [...away, back(jan(4), 300, { payee: 'AB104 TFR-FR C/C PAYMENT REVERSAL' })], 600, 900],
  ['never given back by the card', paid, 600, 900],
  ['given back before payday', [...away, back(dec(31), 300)], 900, 900],
  ['no credit seen: the close waits', away, 600, 900, { waits: true }],
];

(async () => {
  const wrong = [];
  const check = (name, got, want) => { if (JSON.stringify(got) !== JSON.stringify(want)) wrong.push({ name, got, want }); };
  let first;
  for (const [name, rows, december, january, options = {}] of worlds) {
    const during = observation(jan(5), rows, options), after = observation(AFTER, rows, options);
    check(name + ': December finished', await surplus(during, START), december);
    check(name + ': January running', await surplus(during, NEXT), january);
    check(name + ': January finished', await surplus(after, NEXT), january);
    const closed = await save(during, START, END);
    check(name + ': December saved', closed.amounts, options.waits ? [WAIT, WAIT] : [december, december]);
    const next = await save(after, NEXT, NEXT_END, closed.closes);
    check(name + ': January saved', next.amounts, [january, january]);
    for (const list of closed.closes) check(name + ': January beside the saved December',
      await surplus(during, NEXT, { periodHistory: list.map(History.served) }), january);
    first ||= { rows, during, after, closes: closed.closes };
  }

  // While the credit is missing or only pending nothing is given back and the close waits.
  const pending = observation(jan(2), [...away, back(jan(2), 300, { pending: true })]);
  check('pending: December, January', [await surplus(pending, START), await surplus(pending, NEXT)], [600, 900]);
  check('pending: December waits', (await save(pending, START, END)).amounts, [WAIT, WAIT]);

  // The saved record has only what builds before this one accept: their list of a close's terms, written out here on purpose.
  const KNOWN = ['periodIncome', 'assignedBills', 'householdBudgetHold', 'savingsItemSpending', 'heldOutflowSpending',
    'manualCardPaymentBeyondMinimum', 'balanceAfterDeductions', 'identity', 'closes'];
  for (const [record] of first.closes) {
    const { predictedEndingBalanceTerms: terms, closeStackSurplus } = record.content.publication;
    check('no new saved term', Object.keys(terms).filter(key => !KNOWN.includes(key)), []);
    check('no new saved surplus field', Object.keys(closeStackSurplus).sort(), ['amount', 'asOf', 'basis', 'trust']);
  }

  // A December saved at 900 by a build before this one already has the money: January gets nothing a second time.
  const older = first.closes.map(([record]) => {
    const copy = structuredClone(record), { publication } = copy.content, terms = publication.predictedEndingBalanceTerms;
    publication.closeStackSurplus.amount = publication.balanceAfterDeductions = terms.balanceAfterDeductions = 900;
    delete terms.manualCardPaymentBeyondMinimum;
    return [copy];
  });
  check('older close: January saved', (await save(first.after, NEXT, NEXT_END, older)).amounts, [900, 900]);
  const shown = { periodHistory: older[0].map(History.served) };
  check('older close: the page', [await surplus(first.during, START, shown), await surplus(first.during, NEXT, shown)], [900, 900]);
  // A payment saved as an ordinary one that the card takes back later: that close took it off, so January gets it.
  const kept = observation(jan(2), paid), later = [...paid, undo(jan(3), 300), back(jan(4), 300)];
  const ordinary = await save(kept, START, END);
  check('saved before the card took it back', [ordinary.amounts, (await save(observation(AFTER, later), NEXT, NEXT_END, ordinary.closes)).amounts],
    [[600, 600], [1200, 1200]]);
  // Closes that cannot be read, as after a restart, prove nothing: never more than the page showed before.
  const unread = { periodHistoryStatus: { status: 'unavailable', reason: 'history-read-failed' } };
  check('closes not read', await surplus(first.during, NEXT, { ...unread, periodHistory: undefined }), 900);
  // Nor does an earlier reading that does not hold December. One that does hold it still says what December lost.
  check('closes of an earlier reading, without December', await surplus(first.during, NEXT, { ...unread, periodHistory: [] }), 900);
  check('closes of an earlier reading, December at 600', await surplus(first.during, NEXT,
    { ...unread, periodHistory: first.closes[0].map(History.served) }), 1200);
  // The leftover moved to savings on payday. Nothing read at all: 450 or 600 may be a part of 900, so it proves nothing until the closes are
  // read. Beside an earlier reading it decides as before: 600 went without the money, 900 with it.
  for (const [periodHistory, moved, january] of [[undefined, 450, 900], [undefined, 600, 900], [undefined, 900, 900], [[], 600, 1200], [[], 900, 900]]) {
    check('closes ' + (periodHistory ? 'of an earlier reading' : 'not read') + ', ' + moved + ' moved to savings',
      await surplus(observation(jan(5), [...first.rows, ...move(moved)]), NEXT, { ...unread, periodHistory }), january);
  }
  check('closes of an earlier reading, December at 900', await surplus(first.during, NEXT, { ...unread, ...shown }), 900);

  assert.deepEqual(wrong, []);
  console.log('ok: a card payment given back over a payday, ' + worlds.length + ' households through the page and both writers');
})().catch(error => { console.error(error); process.exitCode = 1; });
