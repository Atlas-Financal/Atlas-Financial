'use strict';
/* Savings and Bills each send one card the same amount, a few days apart. Each payment's own note names the card, so which card receipt
 * answers which payment changes nothing: Savings repaid its goal purchase, and what Bills sent beyond the minimum comes off once
 * (Amendments 3.5, 3.7, 3.11). By hand, goal purchase G, repaid by Savings S, minimum M 60, P bought in the Budget, Bills sent B:
 *   off = M + X, extra X = B - (G - S + the larger of P and M), never below 0. G 100, S 100, B 100: 60 + 40 = 100.
 *   open pay period  1500 income - 200 Budget - off, plus what of M also repays P (the 200 holds that already)
 *   saved close      1500 - P - off, plus the same; both ways of saving, and the page with the close and without it
 * A Savings payment that is only noted by amount is a guess: it repays no goal purchase, so 40 of Bills' 100 does (3.1).
 *
 * Invented world: see test-one-doubtful-card-payment.js; pay period Oct 9 to Oct 22, the statement closed on Sep 28 and is due Oct 21.
 * `node test/test-equal-card-payments-two-accounts.js`
 */
const fs = require('node:fs'), path = require('node:path');
if (!fs.existsSync(path.join(__dirname, '..', '.git'))) Object.assign(process.env, { RENDER: 'true', RENDER_GIT_COMMIT: 'a'.repeat(40) });
const H = require('./acceptance/harness'), Live = require('../scripts/live-plan'), F = require('../public/forecast');
const Auto = require('../scripts/period-history-auto-capture'), Capture = require('../scripts/period-history-refresh-capture');
const { project } = require('../scripts/private-period-history-postgres');
const { memoryArchive } = require('./ledger-simulator/previous-day-period-close');
const { observation, pay, buy } = require('./test-one-doubtful-card-payment');

const CARD = 'travelvisa', LINE = 'card payment: Travel Visa', PERIOD = { start: '2026-10-09', end: '2026-10-22' };
const named = closed => LINE + '\nminimum: TD Travel Visa, ' + closed + ' statement';
const world = ({ goal = 100, down = false, next = false }) => w => {
  w.obligations[0].date = next ? '2026-11-04' : '2026-10-21'; w.debts[0].statementCloseDay = next ? 12 : 28;
  w.commitments = [{ id: 'trip', label: 'Invented trip', date: '2026-11-20', amount: 500, confidence: 'confirmed', sinkingFund: true }];
  w.tags = [{ id: 7001, name: 'Invented trip' }];
  w.links = [{ tagId: 7001, goalRef: { kind: 'commitment', id: 'trip' }, occurrenceDate: '2026-11-20', effectiveFrom: '2026-09-01', effectiveThrough: '2026-12-31' }];
  if (goal) w.transactions.push(H.lm({ id: 63001, date: '2026-10-13', amount: goal, account: CARD, providerAccountId: 9101, pending: false, category: 'Trip', payee: 'Invented shop', tagIds: [7001] }));
  w.accounts.find(row => row.id === CARD).value += goal;
  if (down) { const plan = w.planPatch; w.planPatch = one => { plan(one); one.cardPurchaseCoverage.payDownOnly = [CARD]; }; }
};
const S = (day, amount, note = LINE) => pay(day, amount, 'savings', note), B = (day, amount, note = LINE) => pay(day, amount, 'chequing-a', note);
const unseen = rows => rows.slice(0, 1); // the card does not show it yet

// What the page says for the pay period, with the closes it is given.
const page = (data, day, closes = []) => F.recommend(data.plan, day, { ...F.budgetRecommendInputs(data), periodHistory: closes.map(project) })
  .payPeriodViews.find(view => view.start === PERIOD.start).stackSummary.surplus.amount;
async function figures(rows, options) {
  const early = Live.fromObservation(observation(20, rows, options)).data, input = observation(23, rows, options), stores = [memoryArchive(), memoryArchive()];
  const now = () => new Date(Date.parse(input.payload.fetchedAt) + 60000), late = Live.fromObservation(input).data;
  await Auto.runOnce({ canonical: input.data, period: PERIOD, windowStart: input.payload.fetchedAt, now, openStore: async () => stores[0],
    buildInput: (data, payload) => ({ ...input, data, payload }), observe: async () => ({ qualified: true, evidence: { payload: input.payload } }) });
  await Capture.captureOnce({ input, store: stores[1], now });
  const closes = stores.map(store => store.rows.find(row => row.content.kind === 'closing'));
  return { open: page(early, '2026-10-20'), 'saved on payday': closes[0]?.content.publication.closeStackSurplus.amount,
    'saved by the refresh': closes[1]?.content.publication.closeStackSurplus.amount,
    'finished page': page(late, '2026-10-23'), 'page with the close': closes[0] && page(late, '2026-10-23', [closes[0]]) };
}

const CASES = [ // name, off, rows by note, world, P
  ['Savings 100, Bills 100 three days later', 100, n => [S(14, 100), B(17, 100, n)]],
  ['Bills one day later', 100, n => [S(14, 100), B(15, 100, n)]],
  ['Bills first', 100, n => [B(14, 100, n), S(17, 100)]],
  ['the same day', 100, n => [S(14, 100), B(14, 100, n)]],
  ['the minimum is due next period', 100, n => [S(14, 100), B(17, 100, n)], { next: true }],
  ['the same, Bills first', 100, n => [B(14, 100, n), S(17, 100)], { next: true }],
  ['Bills sends 40 more', 140, n => [S(14, 100), B(17, 100, n), B(18, 40)]],
  ['Bills sends 100 twice', 200, n => [S(14, 100), B(16, 100, n), B(17, 100)]],
  ['40 bought in the Budget', 100, n => [buy(10, 40), S(14, 100), B(17, 100, n)], {}, 40], // 60 + (100 - 60), 40 of it in the 200
  ['the card does not show what Bills sent', 100, n => [S(14, 100), unseen(B(17, 100, n))]],
  ['the card does not show what Savings sent', 100, n => [unseen(S(14, 100)), B(17, 100, n)]],
  ['no goal purchase', 100, n => [S(14, 100), B(17, 100, n)], { goal: 0 }], // 60 + (100 - 60)
  ['no goal purchase and nothing from Savings, Bills 100 twice', 200, n => [B(14, 100, n), B(17, 100)], { goal: 0 }],
  ['a pay-down card', 100, n => [S(14, 100), B(17, 100, n)], { down: true }],
  ['Savings noted by amount only', 60, n => [S(14, 100, LINE + ' (by amount)'), B(17, 100, n)]], // 60 + (100 - (100 - 0 + 60) = 0)
];
async function proveEqualPayments() {
  let failures = 0, checks = 0;
  for (const [name, off, rows, where = {}, bought = 0] of CASES) for (const byName of [true, false]) {
    const note = byName ? named(where.next ? '2026-10-12' : '2026-09-28') : LINE, wrong = [];
    const guess = name.includes('by amount') && !byName; // nothing confirms it: the finished period waits, as before
    let got = {};
    try { got = await figures(rows(note), { minimum: 60, edit: world(where) }); } catch (error) { wrong.push(error.message.slice(0, 80)); }
    for (const [what, want] of [['open', 1300 - off + bought], ...['saved on payday', 'saved by the refresh', 'finished page', 'page with the close'].map(key => [key, 1500 - off])]) {
      if (guess && what !== 'open') continue;
      checks++;
      if (got[what] !== want) wrong.push(`${what} ${got[what]} for ${want}`);
    }
    if (wrong.length) failures++;
    console.log(`  ${wrong.length ? 'FAIL' : 'PASS'}  ${name}, ${byName ? 'the statement named' : 'the card line only'}${wrong.length ? '  - ' + wrong.join(', ') : ''}`);
  }
  console.log(failures ? `\n${failures} FAILED` : `\nAll ${checks} checks passed`);
  process.exitCode = failures ? 1 : 0;
}
proveEqualPayments();
