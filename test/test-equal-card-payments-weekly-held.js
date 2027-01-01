'use strict';
/* Two or three equal payments to one card on nearby days, one of them from Weekly. What Weekly sends beyond the minimum comes off nowhere
 * yet, so the figure would be too high: the card stays to be confirmed, a finished pay period is not saved, and an open one whose pay is
 * not in yet shows no Surplus (Amendment 3.3: Surplus may read low, never high). An open one with its pay in prints an estimate, as it did
 * before; that figure is not checked here. Bills and Savings alone keep their figures: each payment's own note names the card (3.7, 3.11).
 * By hand, minimum 60, nothing bought on the card, Bills and Weekly being one pot of household cash:
 *   off = the larger of what left Bills and Weekly, and what Savings leaves open of the 60
 *   open pay period 1500 income - 200 Budget - off; saved close 1500 - off (no unspent Budget in it)
 * Bills 100 and Weekly 100: 200 off, so a close of 1300; counting only Bills' part would save 1400.
 * "Saved" is the real scheduled save and the real save after a refresh, each into the PostgreSQL store's own append with its projection,
 * over the injected session of the store's tests.
 *
 * Invented world: see test-one-doubtful-card-payment.js; pay period Oct 9 to Oct 22, the minimum is due Oct 21.
 * `node test/test-equal-card-payments-weekly-held.js`
 */
const fs = require('node:fs'), path = require('node:path'), assert = require('node:assert/strict');
if (!fs.existsSync(path.join(__dirname, '..', '.git'))) Object.assign(process.env, { RENDER: 'true', RENDER_GIT_COMMIT: 'a'.repeat(40) });
const Live = require('../scripts/live-plan'), F = require('../public/forecast'), Pg = require('../scripts/private-period-history-postgres');
const Auto = require('../scripts/period-history-auto-capture'), Capture = require('../scripts/period-history-refresh-capture');
const { pgWorld, withClaims } = require('./fixtures/period-history-pg-double');
const { observation, pay, buy } = require('./test-one-doubtful-card-payment');

const LINE = 'card payment: Travel Visa', PERIOD = { start: '2026-10-09', end: '2026-10-22' }, AMBIGUOUS = 'coverage-payment-pair-ambiguous';
const [B, S, W] = ['chequing-a', 'savings', 'chequing-b'].map(account => (day, amount = 100) => pay(day, amount, account, LINE));
const late = rows => rows.slice(0, 1); // the card does not show it yet

const unpaid = { edit(w) { w.transactions = w.transactions.filter(row => row.amount > -500); } }; // the pay is not in the ledger yet
function page(rows, today, options) {
  const { data } = Live.fromObservation(observation(today, rows, options)), day = '2026-10-' + today;
  const advice = F.recommend(data.plan, day, F.budgetRecommendInputs(data)), coverage = advice.cardPurchaseCoverage;
  return { surplus: advice.payPeriodViews.find(view => view.role === 'active').stackSummary.surplus.amount, coverage: coverage.status,
    codes: [...new Set(Array.from(coverage.issues, issue => issue.code))] };
}
// The real store over the injected session.
function hosted() {
  const world = pgWorld(), refusals = []; withClaims(world.catalog);
  const client = new world.Client({}); client.seen = 4;
  const store = Pg.createPeriodHistoryPostgresStore({ client, claims: true });
  return { refusals, read: store.read, claimWindow: store.claimWindow, onLoss: () => () => {}, retire: async () => {},
    async append(options) { try { return await store.append(options); } catch (error) { refusals.push(error.code); throw error; } },
    async close() { const row = (await store.read()).find(one => one.kind === 'closing' && one.period.start === PERIOD.start);
      return row ? (await store.read({ revisionId: row.revisionId })).content.publication.closeStackSurplus?.amount : 'not saved'; } };
}
async function saved(rows, today = 23) {
  const input = observation(today, rows), stores = [hosted(), hosted()], now = () => new Date(Date.parse(input.payload.fetchedAt) + 60000);
  await Auto.runOnce({ canonical: input.data, period: PERIOD, windowStart: input.payload.fetchedAt, now, openStore: async () => stores[0],
    buildInput: (data, payload) => ({ ...input, data, payload }), observe: async () => ({ qualified: true, evidence: { payload: input.payload } }) });
  await Capture.captureOnce({ input, store: stores[1], now });
  return Promise.all(stores.map(store => store.close()));
}

const HELD = {
  'Bills, then Weekly': [B(14), W(17)], 'Weekly, then Bills': [W(14), B(17)], 'Savings, then Weekly': [S(14), W(17)], 'Weekly, then Savings': [W(14), S(17)],
  'Savings, Bills and Weekly': [S(14), B(15), W(17)], 'Bills twice and Weekly': [B(14), B(15), W(17)],
  'Bills, then Weekly, the first not on the card yet': [late(B(14)), W(17)], 'Bills, then Weekly, the second not on the card yet': [B(14), late(W(17))],
  'Savings, Bills and Weekly, one not on the card yet': [S(14), B(15), late(W(17))],
};
const CLEAN = { // rows, off
  'Savings, then Bills': [[S(14), B(17)], 100], 'Bills, then Savings': [[B(14), S(17)], 100], 'Savings, then Bills twice': [[S(14), B(15), B(17)], 200],
  'Savings, then Bills, not on the card yet': [[S(14), late(B(17))], 100],
  'Weekly alone, inside the minimum': [[W(14, 50)], 60], 'Savings and Bills 20 each, and 10 from Weekly': [[S(14, 20), B(15, 20), W(17, 10)], 40],
};
async function proveWeeklyHeld() {
  let checks = 0;
  const same = (got, want, label) => { assert.deepEqual(got, want, label); checks++; };
  for (const [name, rows] of Object.entries(HELD)) for (const [order, list] of [['', rows], [', other row order', [...rows].reverse()]]) {
    const { coverage, codes } = page(list, 20);
    same({ coverage, codes }, { coverage: 'unavailable', codes: [AMBIGUOUS] }, name + order + ': the card stays to be confirmed');
    same(page(list, 20, unpaid), { surplus: null, coverage: 'unavailable', codes: [AMBIGUOUS] }, name + order + ', the pay not in yet: no Surplus');
  }
  for (const [name, [rows, off]] of Object.entries(CLEAN)) same(page(rows, 20), { surplus: 1300 - off, coverage: 'ready', codes: [] }, name + ': its own figure');
  for (const name of ['Bills, then Weekly', 'Savings, then Weekly', 'Savings, Bills and Weekly']) same(await saved(HELD[name]), ['not saved', 'not saved'], name + ': the finished pay period is not saved');
  for (const name of ['Savings, then Bills', 'Bills, then Savings']) same(await saved(CLEAN[name][0]), [1400, 1400], name + ': the finished pay period is saved');
  // Both payer debits belong to the ended cycle; issuer receipts only arrive
  // in its successor. The ambiguity holds Weekly's payer period, not the
  // later receipt period. The Savings/Bills control still saves 1500−100.
  const delayed = (rows, receiptDay) => rows.map((row, i) => i ? { ...row, day: receiptDay } : row);
  same(await saved([...delayed(B(20), 23), ...delayed(W(22), 24)], 25), ['not saved', 'not saved'], 'Weekly payer before payday, ambiguous card receipts later: hold the payer close');
  same(await saved([...delayed(B(20), 23), ...delayed(S(22), 24)], 25), [1400, 1400], 'Savings payer before payday, card receipts later: own cash only');
  console.log(checks + ' checks passed');
}
module.exports = { page, saved, HELD, CLEAN, B, S, W, late, unpaid };
if (require.main === module) proveWeeklyHeld().catch(error => { console.error(error); process.exit(1); });
