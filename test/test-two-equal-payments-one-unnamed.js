'use strict';
/* CROSS-1-P: two equal card payments, one of them not named yet (a payment has no name on its first day), and a return that only the card shows.
 * Amendment 3.3(1), 3.3(2): Surplus prints, and the unnamed payment counts once, in full. 3.1-1: the doubt stays on its own card.
 * By hand (the TL's worlds): pay 1,000 expected and not received, groceries 150, card minimums 160 and 50.
 *   160 and 160: Surplus 0 - 150 - 210 - 160 = -520, left 1,000 - 150 - 210 - 160 = 480, the first card's minimum is paid.
 *   200 and 200: the named one is 40 beyond the minimum, so -600 and 400.
 *   200 paid, then returned on the card only: the cash is still gone and 160 is due again, so 1,000 - 150 - 210 - 200 = 440 (pay-down card).
 * Invented figures, invented accounts.
 */
const assert = require('node:assert/strict');
const Live = require('../scripts/live-plan');
const Forecast = require('../public/forecast');
const { world } = require('./fixtures/card-coverage-aggregate-world');
const { withSimulatorCardEvidence } = require('./lib/invented-card-evidence');
const { loadStackPage } = require('./lib/budget-page-harness');

let checks = 0;
const check = (name, actual, expected) => {
  checks += 1;
  try { assert.deepEqual(actual, expected, name); } catch (error) { console.error('FAIL ' + error.message); process.exitCode = 1; }
};
const CARD = 'travelvisa', TODAY = '2026-09-26';
let ref = 0;
const paid = (amount, date, notes) => ['bills', amount, date, 'cash', { payee: `AB${120 + ref} TFR-TO C/C`, original_name: `AB${120 + ref++} TFR-TO C/C`,
  category_name: 'Transfer', ...(notes ? { notes } : {}) }];
const named = (amount, date) => paid(amount, date, 'card payment: Travel Visa');
const receipt = (amount, date) => ['card', -amount, date, 'credit',
  { payee: 'PAYMENT - THANK YOU', original_name: 'PAYMENT - THANK YOU', category_name: 'Transfer' }];
const returned = (amount, date) => ['card', amount, date, 'purchase',
  { payee: 'PAYMENT REVERSED', original_name: 'PAYMENT REVERSED', category_name: 'Transfer' }];

async function read(rows, { silent = false, payDownOnly } = {}) {
  const x = world(rows, { asOf: TODAY, minimumDate: '2026-09-28', twoCards: true, savingsOpening: 1000, payDownOnly, edit({ data, payload }) {
    const first = data.plan.obligations[0];
    first.amount = 160;
    data.plan.obligations.push({ ...first, id: 'second', label: 'Second invented minimum', debtId: 'mbna', amount: 50, date: '2026-09-29' });
    data.plan.startingCash.breakdown[0].value = 2000;
    payload.accounts[0].balance += 1500;
    for (const account of payload.accounts) account.last_fetch = account.plaid_last_successful_update = account.updated_at;
  } });
  const { data } = Live.fromObservation(x);
  withSimulatorCardEvidence(data, Forecast);
  if (silent) {
    const live = data.liveOverlay, packet = live.currentPeriodActuals;
    packet.syncEvidence = packet.syncEvidence.filter(row => row.id !== CARD);
    live.overlays = live.overlays.filter(row => row.locator !== 'debts:' + CARD);
  }
  const page = await loadStackPage({ data });
  const { recommendation } = page.context(), view = recommendation.payPeriodViews.find(period => period.role === 'active');
  const { surplus, credit } = view.stackSummary, line = id => credit.lines.find(row => row.id === id);
  return { status: page.status(), surplus: surplus.amount, unnamed: surplus.unassignedPayments ?? 0, left: view.balanceAfterDeductions,
    now: view.fromTodayFunding?.availableNow ?? null, coverage: recommendation.cardPurchaseCoverage.status,
    held: Array.from(recommendation.cardPurchaseCoverage.holdAffectedCards || [], card => card.cardId),
    first: [line(CARD).minimumCovered.value, line(CARD).paidToward.amount, line(CARD).deduction.amount],
    second: [line('mbna').minimumCovered.value, line('mbna').paidToward.amount, line('mbna').deduction.amount] };
}

(async () => {
  const day = '2026-09-19';
  for (const [amount, surplus, left] of [[160, -520, 480], [200, -600, 400]]) {
    for (const [apart, later] of amount === 160 ? [[1, '2026-09-20'], [3, '2026-09-22']] : [[1, '2026-09-20']]) for (const first of ['unnamed', 'named']) {
      for (const receipts of [true, false]) {
        const debits = first === 'unnamed' ? [paid(amount, day), named(amount, later)] : [named(amount, day), paid(amount, later)];
        check(`${amount} twice, ${first} first, ${apart} day(s) apart, ${receipts ? 'with' : 'without'} receipts`,
          await read([...debits, ...(receipts ? [receipt(amount, day), receipt(amount, later)] : [])]),
          { status: 'rendered', surplus, unnamed: amount, left, now: null, coverage: 'ready', held: receipts ? [CARD] : [],
            first: [true, amount, amount], second: [false, 0, 50] });
      }
    }
  }
  // #2554: one receipt too few, and one of the two payments names the card. The named payment wins it; the nameless one counts once:
  // Surplus 0 - 150 - 210 - 160 = -520, left 480.
  check('one receipt: the named payment takes it', await read([paid(160, day), named(160, '2026-09-20'), receipt(160, day)]),
    { status: 'rendered', surplus: -520, unnamed: 160, left: 480, now: null, coverage: 'ready', held: [],
      first: [true, 160, 160], second: [false, 0, 50] });

  // A note that names the card by the amount alone (OD-042) still says which card the cash went to: it counts once, 480 and never 640
  // (Amendment 3.11), and ticks no minimum by itself.
  const guessed = date => paid(160, date, 'card payment: Travel Visa (by amount)');
  for (const [name, debits] of [['the second', [named(160, day), guessed('2026-09-20')]], ['the first', [guessed(day), named(160, '2026-09-20')]]]) {
    const counted = await read([...debits, receipt(160, day), receipt(160, '2026-09-20')]);
    check(`${name} of two named by the amount alone: counted once`, [counted.coverage, counted.surplus, counted.left], ['ready', -520, 480]);
  }

  // The return that only the card shows gives no cash back, on a working day and on a silent one.
  const bounced = [named(200, day), receipt(200, day), returned(200, '2026-09-20')];
  for (const payDownOnly of [[CARD], undefined]) {
    const working = await read(bounced, { payDownOnly }), quiet = await read(bounced, { payDownOnly, silent: true });
    const name = payDownOnly ? 'pay-down card' : 'everyday card';
    if (payDownOnly) check(`returned on the ${name} only: the cash is still gone`, working.left, 440);
    check(`returned on the ${name} only: a silent day reads the same`, [quiet.left, quiet.surplus, quiet.now], [working.left, working.surplus, working.now]);
  }
  console.log(`two equal payments, one unnamed: ${checks} checks`);
})().catch(error => { console.error(error); process.exitCode = 1; });
