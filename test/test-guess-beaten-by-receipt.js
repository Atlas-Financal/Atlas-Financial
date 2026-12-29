'use strict';
// #2573 (OD-042, OD-044, Amendment 3.2): "(by amount)" only guesses the card a payment went to. A posted receipt on another card beats the guess, also
// where the bank's own words name that card. Without such a receipt, and beside a note without "(by amount)", nothing changes.
// Everything invented. By hand: income 1,000 less the Budget of 150 or what was spent, less what a payment repays beyond the purchases on the
// card that got it, less a minimum nobody paid. Four readings: the running page, the finished page, the save by a refresh and by the timer.
const assert = require('node:assert/strict');
const H = require('./acceptance/harness');
const Live = require('../scripts/live-plan');
const Refresh = require('../scripts/period-history-refresh-capture');
const Timer = require('../scripts/period-history-auto-capture');
const Pg = require('../scripts/private-period-history-postgres');
const { loadStackPage } = require('./lib/budget-page-harness');

const START = '2026-12-18', END = '2026-12-31', NEXT = '2027-01-01', SEEN = '2027-01-04';
const BILLS = 'chequing-a', WEEKLY = 'chequing-b', TRAVEL = 'travelvisa', MBNA = 'mbna', TRIANGLE = 'triangle';
const row = (date, account, amount, payee, more = {}) => ({ date, account, amount, payee, category: 'Transfer', ...more });
const bought = (card, amount) => row('2026-12-20', card, amount, 'Invented grocer', { category: 'Groceries' });
const sent = (payee, notes, date = '2026-12-22', more = {}) => row(date, BILLS, 100, payee, { notes, ...more });
const receipt = (card, date = '2026-12-24', more = {}) => row(date, card, -100, 'PAYMENT - THANK YOU', more);
const guess = 'card payment: Travel Visa (by amount)', sure = 'card payment: Travel Visa';
const PLAIN = 'AB123 TFR-TO C/C', WORDS = 'MBNA M/C';

function observation(asOf, extra, { spent = 150, minimum }) {
  const w = H.baseWorld(asOf);
  w.windowStart = '2026-12-04';
  Object.assign(w.income[0], { anchor: START, amount: 1000 });
  w.budget[0].plannedPayday = 150;
  w.budget[1].plannedPayday = 0;
  w.debts = [MBNA, TRIANGLE, TRAVEL].map((id, i) => {
    const label = 'Invented Card ' + 'ABC'[i];
    w.accounts.push({ id, label, providerId: 9101 + i, role: 'revolving-credit', collection: 'debts', value: 1000, held: true, balanceDate: asOf,
      raw: { credit_limit: 5000 } });
    return { id, label, structure: 'Revolving', secured: false, balance: 1000, pending: 0, limit: 5000, rate: 0, evidenceDate: asOf, statementCloseDay: 12 };
  });
  w.obligations = minimum ? [{ id: 'invented-minimum', label: 'Invented minimum', debtId: minimum, effect: 'payment', frequency: 'once', date: '2026-12-30',
    amount: 60, payingAccount: BILLS, confidence: 'confirmed',
    statementOccurrences: [{ scheduledDate: '2026-12-30', dueDate: '2026-12-30', minimum: 60, currency: 'cad', confidence: 'confirmed' }] }] : [];
  const pay = date => row(date, BILLS, -1000, 'Invented employer', { category: 'Payroll' });
  const own = (date, amount) => row(date, WEEKLY, amount, 'Invented grocer', { category: 'Groceries' });
  for (const tx of [pay(START), own('2026-12-19', spent), pay(NEXT), own('2027-01-02', 150), ...extra].filter(tx => tx.date <= asOf)) {
    const account = w.accounts.find(a => a.id === tx.account);
    w.transactions.push(H.lm({ ...tx, providerAccountId: account.providerId }));
    if (!tx.pending) account.value += account.held ? tx.amount : -tx.amount;
  }
  w.planPatch = plan => {
    plan.opening = { asOf: START, representedEvents: [] };
    plan.cardPurchaseCoverage = { rule: 'aggregate-per-card-per-pay-period', payDownOnly: [], ...require('./fixtures/card-coverage-opening')(w.windowStart) };
  };
  H.productionOpening(w);
  const payload = H.rawPayload(w);
  for (const tx of payload.transactions.filter(t => /PAYMENT|TFR-TO|M\/C|TIRE/.test(t.payee))) Object.assign(tx, { category_id: null, category_name: 'Credit Card Payment' });
  for (const account of payload.plaid_accounts) {
    Object.assign(account, { status: 'active', balance_last_update: payload.fetchedAt, last_fetch: payload.fetchedAt, plaid_last_successful_update: payload.fetchedAt });
  }
  return { payload, data: H.canonicalOf(w, H.planOf(w)), accountMap: H.accountMapOf(w), identity: H.identityOf(w), periods: [] };
}
async function page(input) {
  const stack = await loadStackPage({ data: { ...Live.fromObservation(structuredClone(input)).data, periodHistory: [] } });
  assert.equal(stack.status(), 'rendered');
  assert.equal(stack.selectPeriod(START), START);
  const text = stack.blockHtml('waterfall').match(/data-source="stackSummary\.surplus\.amount"[^>]*>([^<]*)</)?.[1];
  return text ? Number(text.replace(/\u2212/g, '-').replace(/[^\d.-]/g, '')) : null;
}
function archive() {
  const rows = [];
  return { read: async () => [], claimWindow: async () => true, retire: async () => {}, onLoss: () => () => {},
    append: async ({ candidate }) => { rows.push(Pg.project(candidate)); return { status: 'appended' }; },
    closed: () => rows.find(r => r.content.kind === 'closing' && r.content.period.start === START)?.content.publication.closeStackSurplus.amount ?? null };
}
async function figures(rows, options) {
  const input = observation(SEEN, rows, options), now = () => new Date(Date.parse(input.payload.fetchedAt) + 60000);
  const refresh = archive(), timer = archive();
  await Refresh.captureOnce({ input: structuredClone(input), store: refresh, now });
  await Timer.runOnce({ canonical: input.data, period: { start: START, end: END }, windowStart: input.payload.fetchedAt, now, openStore: async () => timer,
    observe: async () => ({ qualified: true, evidence: { payload: input.payload } }), buildInput: () => structuredClone(input) });
  return [await page(observation(END, rows, options)), await page(input), refresh.closed(), timer.closed()];
}

const HELD = running => [running, null, null, null];
// The guessed card's minimum of 60 was not paid: held while the period runs, and rolled to the next one when it ends (OD-055, #2719). 1,000 - 150 - 100 = 750.
const ROLLS = [1000 - 150 - 100 - 60, 750, 750, 750];
const cases = [
  // The issue as reported: the bank's words name no card. The launch build read 850 here.
  ['the receipt lands on another card', [sent(PLAIN, guess), receipt(MBNA)], 750],
  ['before the receipt', [sent(PLAIN, guess)], 750],
  ['the receipt lands on the guessed card', [sent(PLAIN, guess), receipt(TRAVEL)], 750],
  ['60 bought on the card that got it', [bought(MBNA, 60), sent(PLAIN, guess), receipt(MBNA)], 1000 - 90 - 60 - 40, { spent: 90 }],
  ['60 bought on the guessed card', [bought(TRAVEL, 60), sent(PLAIN, guess), receipt(MBNA)], 1000 - 150 - 100, { spent: 90 }],
  ['the guessed card still owes its minimum', [sent(PLAIN, guess), receipt(MBNA)], ROLLS, { minimum: TRAVEL }],
  // The bank's own words name the card that got it, and the guess another: the receipt settles it.
  ['bank words', [sent(WORDS, guess), receipt(MBNA)], 750],
  ['bank words, the receipt a day before', [sent(WORDS, guess), receipt(MBNA, '2026-12-21')], 750],
  ['bank words, across payday', [sent(WORDS, guess, '2026-12-30'), receipt(MBNA, '2027-01-02')], 750],
  ['bank words, 60 bought on that card', [bought(MBNA, 60), sent(WORDS, guess), receipt(MBNA)], 810, { spent: 90 }],
  ['bank words, 60 bought on the guessed card', [bought(TRAVEL, 60), sent(WORDS, guess), receipt(MBNA)], 750, { spent: 90 }],
  ['bank words, the minimum of that card', [sent(WORDS, guess), receipt(MBNA)], 750, { minimum: MBNA }],
  ['bank words, the minimum of the guessed card', [sent(WORDS, guess), receipt(MBNA)], ROLLS, { minimum: TRAVEL }],
  ['bank words, returned', [sent(WORDS, guess), receipt(MBNA), row('2026-12-28', MBNA, 100, 'PAYMENT REVERSAL'),
    row('2026-12-28', BILLS, -100, 'MBNA PAYMENT REVERSAL')], 850],
  ['bank words of the third card', [sent('CAN TIRE MC', guess), receipt(TRIANGLE)], 750],
  ['bank words, the guess is the HELOC', [sent(WORDS, 'card payment: HELOC (by amount)'), receipt(MBNA)], 750],
  ['bank words, the guessed card got a payment of its own', [sent(WORDS, guess), receipt(MBNA), sent(PLAIN, sure), receipt(TRAVEL)], 650],
  // Never a proof: a note without "(by amount)", another card's receipt, a receipt another payment can claim, bank words of two cards.
  ['a sure note beside other bank words stays open', [sent(WORDS, sure), receipt(MBNA)], HELD(750)],
  ['only the guessed card shows a receipt', [bought(TRAVEL, 60), sent(WORDS, guess), receipt(TRAVEL)], HELD(750), { spent: 90 }],
  ['bank words agree with the guess, another card shows a receipt', [bought(TRAVEL, 60), sent(WORDS, 'card payment: MBNA (by amount)'), receipt(TRAVEL)],
    HELD(750), { spent: 90 }],
  ['bank words of two cards', [sent('MBNA TRAVEL VISA PAYMENT', guess), receipt(MBNA)], HELD(750)],
];
// Two payments of 100 and one receipt: the unnamed one keeps it, as it always did. 1,000 - 90 - 60 - (200 - 60). Only the running page is right yet (#2586).
const RIVAL = [bought(MBNA, 60), sent(WORDS, guess), sent(WORDS, null, '2026-12-23'), receipt(MBNA)];

(async () => {
  const wrong = [];
  for (const [name, rows, hand, options = {}] of cases) {
    const got = await figures(rows, options), want = Array.isArray(hand) ? hand : Array(4).fill(hand);
    if (JSON.stringify(got) !== JSON.stringify(want)) wrong.push(`${name}: by hand ${JSON.stringify(want)}, read ${JSON.stringify(got)}`);
  }
  const rival = await page(observation(END, RIVAL, { spent: 90 }));
  if (rival !== 710) wrong.push(`an unnamed payment beside the guess, one receipt: by hand 710, read ${rival}`);
  assert.deepEqual(wrong, []);
  console.log(`${cases.length + 1} cases read as by hand`);
})().catch(error => { console.error(error.message); process.exitCode = 1; });
