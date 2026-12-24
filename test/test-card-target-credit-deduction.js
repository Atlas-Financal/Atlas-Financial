'use strict';
/* Desk ruling (E) for #1573 (Plan #6), quoted: "Forecast owns one card-target publication per view. The Credit tile and the
 * income dropdown read the same per-card targets. The Credit deduction is their sum minus the qualifying charges already
 * counted above, each deducted from that sum only once. The waterfall, snapshot and assistant packet read the same Forecast
 * surplus, and `stackSurplus` still equals `balanceAfterDeductions`. Missing evidence must not become zero or gain trust."
 *
 * Per card (lead, on the ruling):
 *   due       = max(0, target − charges already counted above)          (a refund never hands cash back: floored)
 *   deduction = due − min(paid beyond the minimum, max(0, due − minimum))
 * Amendment 3.8 (replaces OD-088): in a pay period a card takes the larger of its purchases and its minimum, never both.
 * Purchases counted above cover the minimum up to their amount. A card with nothing counted above is unchanged.
 * Balance After Deductions takes one named term, cardRepaymentAdjustment = Σ deductions − Σ minimums (the bills already hold
 * the minimums). Surplus = BAD + held outflows, the same Credit term in both; cash paid beyond a minimum counts in both
 * (Amendment 3.11). Current and upcoming views only; a completed view keeps its remainder.
 *
 * Invented data only; every expected figure is worked by hand. `node test/test-card-target-credit-deduction.js`
 */
const { CORE_ENGINE_PATHS_BEFORE_MATCHER } = require('./lib/engine-scripts');
const assert = require('node:assert/strict');
const cp = require('node:child_process');
const vm = require('node:vm');
const path = require('node:path');
const F = require('../public/forecast');
const Live = require('../scripts/live-plan');
const fx = require('./fixtures/stack-card-week');
const { historicalStackSurplusExpected } = require('./forecast-authorized-additions');
const { world } = require('./fixtures/card-coverage-aggregate-world');

let checks = 0;
const ok = (cond, label, detail = '') => { assert.ok(cond, label + (detail ? ' — ' + detail : '')); checks++; console.log('  PASS  ' + label); };
const cents = v => Math.round(v * 100);

// The previous engine (main before this change), for the byte-equal controls.
const BASE = '006b2c3b57ffaed2e6ce82ca102dd288f768c6e7';
const show = file => cp.execFileSync('git', ['show', BASE + ':' + file], { cwd: path.join(__dirname, '..'), encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
const prior = { console };
prior.window = prior;
vm.createContext(prior);
for (const file of ['public/display-name.js', ...CORE_ENGINE_PATHS_BEFORE_MATCHER]) vm.runInContext(show(file), prior);
const OLD = prior.Forecast;

console.log('1. The per-card deduction, on the invented card week (Forecast.stackCreditLines)');
const MINIMUMS = [{ debtId: 'travelvisa', amount: 25 }, { debtId: 'tdcc', amount: 40 }, { debtId: 'triangle', amount: 30 },
  { debtId: 'heloc', amount: 50 }];
const lines = (x, beyond) => {
  const pub = F.cardPeriodMovements(x.plan, x.debts, x.asOf, x.window,
    { currentPeriodActuals: x.packet, cardPeriodBalanceEvidence: x.balanceEvidence, liveOverlay: x.overlay });
  const util = F.utilisation(x.debts, null, x.plan);
  return require('../public/forecast-card-period').stackCreditLines(pub, { cardMinimums: MINIMUMS, trust: 'calculated' },
    util.rows, beyond || new Map());
};
const lineOf = (r, id) => r.lines.find(l => l.id === id);
{
  const r = lines(fx.fixture());
  // Travel: 172.40 + 28.75 + 28.60 (pending) already counted, plus 6.25 interest.
  const t = lineOf(r, 'travelvisa');
  ok(cents(t.deduction.alreadyCounted) === 22975 && t.deduction.amount === 6.25,
    'Travel target 236.00 less purchases 229.75 leaves 6.25 interest', JSON.stringify(t.deduction));
  const c = lineOf(r, 'cashback');
  ok(cents(c.deduction.alreadyCounted) === 11420 && c.deduction.amount === 0,
    'charge counted once: Cash Back 114.20 target, all of it already counted above, deduction 0', JSON.stringify(c.deduction));
  const e = lineOf(r, 'tdcc');
  ok(cents(e.deduction.amount) === 4000 && e.deduction.trust === 'calculated',
    'target equal to the minimum: Emerald, nothing spent, deduction 40.00, its minimum', JSON.stringify(e.deduction));
  const tri = lineOf(r, 'triangle');
  // Amendment 3.8: a card holds the larger of its purchases and its minimum. The 51.30 bought on Triangle are in the Budget already, more than its 30.00 minimum.
  ok(cents(tri.deduction.amount) === 0 && tri.deduction.trust === 'estimated' && cents(tri.deduction.alreadyCounted) === 5130
    && tri.deduction.reasons.includes('already-counted-unavailable'),
    'Triangle: 51.30 of purchases counted above cover its 30.00 minimum, so nothing more comes off, estimated with its reason', JSON.stringify(tri.deduction));
  ok(cents(lineOf(r, 'heloc').deduction.amount) === 5000, 'the HELOC: its 50.00 minimum');
}
{
  // Beyond-minimum netting. (1) Emerald, min 40, nothing spent, 15 paid beyond: due 40, overlap min(15, 0) = 0, deduction 40.
  const r1 = lines(fx.fixture(), new Map([['tdcc', 1500]]));
  ok(cents(lineOf(r1, 'tdcc').deduction.amount) === 4000, 'a payment beyond the target stays cash: Emerald deduction 40.00 beside its 15.00 term');
  // (2) The over-limit amount and the period's charges come from one balance (Neon 7113251603 item 2), so the target is the
  // largest, never the sum. Travel over an 800.00 limit by 127.40 (observed) with 236.00 of new charges: max(25, 236.00,
  // 127.40) = 236.00, never 363.40. Travel's posted 100.00 payment is not added back (desk, Plan #6, on review 7116017401):
  // this world's card balance endpoints reconcile and match in value, but nothing ties them to the exact provider
  // observation behind utilisation's posted balance, so equal values are not proof. The target is estimated.
  const over = fx.fixture(); over.debts.find(d => d.id === 'travelvisa').limit = 800;
  const t2 = lineOf(lines(over), 'travelvisa');
  ok(cents(t2.target.amount) === 23600 && cents(t2.target.overLimitBy) === 12740 && t2.deduction.amount === 6.25
    && t2.target.trust === 'estimated' && t2.target.reasons.includes('over-limit-payments-unproven'),
    'over the limit by less than the new charges: target 236.00 (the larger), not 363.40; deduction 6.25; the payment not added back', JSON.stringify(t2.target));
  // (3) Over a 527.40 limit by 400.00 (observed), more than the charges: target max(25, 236.00, 400.00) = 400.00, a lower
  // bound, estimated (not 500.00 on the unproven payment). Due 400.00 − 229.75 = 170.25; min 25; 100 paid beyond: overlap
  // min(100.00, 145.25) = 100.00; deduction 70.25 (120.25 beside 50.00).
  const x = fx.fixture(); x.debts.find(d => d.id === 'travelvisa').limit = 527.40;
  const t3 = lineOf(lines(x, new Map([['travelvisa', 10000]])), 'travelvisa');
  ok(cents(t3.target.amount) === 40000 && cents(t3.target.overLimitBy) === 40000 && cents(t3.deduction.amount) === 7025
    && t3.target.trust === 'estimated' && t3.deduction.trust === 'estimated' && t3.target.reasons.includes('over-limit-payments-unproven'),
    'equal-value endpoints are not proof: target 400.00, estimated (not 500.00); deduction 70.25 beside the 100.00 term, estimated',
    JSON.stringify([t3.target, t3.deduction]));
  const t3b = lineOf(lines(x, new Map([['travelvisa', 5000]])), 'travelvisa');
  ok(cents(t3b.deduction.amount) === 12025, 'with 50.00 beyond instead: 170.25 − min(50.00, 145.25) = 120.25');
}
{
  // A withheld target withholds the deduction and the total, never 0.
  const x = fx.fixture();
  const pub = F.cardPeriodMovements(x.plan, x.debts, x.asOf, x.window,
    { currentPeriodActuals: x.packet, cardPeriodBalanceEvidence: x.balanceEvidence, liveOverlay: x.overlay });
  // No bills split: every minimum is withheld (bills-split-unavailable), so every target is.
  const r = require('../public/forecast-card-period').stackCreditLines(pub, null, null, new Map());
  const t = lineOf(r, 'travelvisa');
  ok(t.target.amount === null && t.deduction.amount === null && t.deduction.trust === 'unavailable'
    && r.totals.deduction.amount === null && r.totals.deduction.trust === 'unavailable',
    'missing target: the deduction and the Credit total are withheld (null, unavailable), never zero', JSON.stringify(r.totals.deduction));
}

console.log('2. Through recommend, the period Balance After Deductions reads (invented card-coverage world)');
// Income 1,000, the 25 card minimum due on the as-of (the only bill), groceries 150 hold: main's remainder 825.
const synced = x => { x.payload.accounts[3].last_fetch = x.asOf + 'T17:00:00Z'; x.payload.accounts[3].plaid_last_successful_update = x.asOf + 'T17:00:00Z'; };
function advise(rows, engine = F, extra = {}) {
  const x = world(rows, { edit: synced, ...extra });
  const o = Live.fromObservation(x);
  const ov = o.data.liveOverlay;
  return engine.recommend(o.data.plan, x.asOf, { debts: o.data.debts, currentPeriodActuals: ov.currentPeriodActuals,
    cardPeriodBalanceEvidence: ov.cardPeriodBalanceEvidence, cardLiveOverlay: { applied: true, overlays: ov.overlays } });
}
const active = r => r.payPeriodViews.find(p => p.role === 'active') || r.payPeriodViews.find(p => p.evidenceState === 'live');
{
  // An 80 grocery purchase on the card: target max(25, 80) = 80, all already in the groceries hold. Paying the 80 back
  // also pays the 25 minimum (Amendment 3.8), so the card takes nothing more: 1,000 − 150 = 850. The bills hold the 25
  // and the card term gives it back: −25.
  const rows = [['card', 80, null, 'purchase']];
  const observed = { edit: x => {
    synced(x);
    x.payload.accounts[0].last_fetch = x.asOf + 'T17:00:00Z'; // Bills account observed, no repayment in this window.
  } };
  const r = advise(rows, F, observed), v = active(r), old = active(advise(rows, OLD, observed));
  ok(cents(old.balanceAfterDeductions) === 82500, 'main: 825.00 (the 25 minimum and the 80 purchase both deducted)');
  ok(cents(v.balanceAfterDeductions) === 85000 && v.predictedEndingBalanceTerms.cardRepaymentAdjustment === -25
    && v.predictedEndingBalanceTerms.closes === true, 'the purchase covers the minimum: 850.00, card term −25.00, terms close',
    JSON.stringify([v.balanceAfterDeductions, v.predictedEndingBalanceTerms]));
  const s = v.stackSummary.surplus, b = v.stackSummary.creditBreakdown;
  ok(cents(s.amount) === cents(v.balanceAfterDeductions) && s.terms.credit === 0,
    'Surplus = Balance After Deductions (nothing held, nothing beyond), its Credit term 0.00', JSON.stringify(s));
  ok(b && b.rows[0].debtId === 'travelvisa' && cents(b.rows[0].amount) === 8000 && b.rows.slice(1).every(r => r.amount === null && r.trust === 'unavailable') && !Object.hasOwn(b, 'alreadyCounted') && b.total === 0,
    'the dropdown (OD-033): Travel still to pay back 80.00 (nothing paid back), no "Already counted above" row (owner decision), Credit 0.00', JSON.stringify(b));
  const line = v.stackSummary.credit.lines.find(l => l.id === 'travelvisa');
  ok(cents(line.stillToPayBack.amount) === cents(b.rows[0].amount) && cents(line.target.amount) === 8000 && cents(line.paidToward.amount) === 0,
    'the dropdown row is the Credit tile\'s Still to pay back, one figure: its 80.00 target less 0.00 paid back');
}
{
  // Plus 9.00 of interest (not counted above): target 89, counted 80, so the card takes 9 more, and the 80 covers the
  // minimum (Amendment 3.8): 1,000 − 150 − 9 = 841, card term 9 − 25 = −16.
  const v = active(advise([['card', 80, null, 'purchase'], ['card', 9, null, 'purchase', { payee: 'INTEREST CHARGES', category_name: 'Interest' }]]));
  ok(cents(v.balanceAfterDeductions) === 84100 && cents(v.stackSummary.surplus.terms.credit) === 900 && cents(v.predictedEndingBalanceTerms.cardRepaymentAdjustment) === -1600,
    'only the interest comes on top of the purchase: Credit 9.00, Balance After Deductions 841.00', JSON.stringify([v.balanceAfterDeductions, v.stackSummary.surplus.terms, v.predictedEndingBalanceTerms]));
}
{
  // No card activity: the target is the minimum, so the remainder and its terms are main's exactly. The card's provider
  // balance carries no date, so its MATCH proves no sync (#1849 keeps that refused) and the card's Spent is withheld.
  const undated = { edit: x => { synced(x); x.payload.accounts[3].balance_last_update = null; x.payload.accounts[3].updated_at = null; } };
  const v = active(advise([], F, undated)), old = active(advise([], OLD, undated));
  ok(cents(v.balanceAfterDeductions) === 82500 && JSON.stringify(v.predictedEndingBalanceTerms) === JSON.stringify(old.predictedEndingBalanceTerms),
    'no card activity: Balance After Deductions and its terms equal main (825.00, no card term)');
  // Review 7106640633: the zero term here is the fall-back of unknown card evidence (the card's Spent is withheld), not
  // proof that the target is the minimum, so the remainder keeps that uncertainty: estimated, never calculated.
  ok(old.balanceAfterDeductionsTrust == null && v.balanceAfterDeductionsTrust === 'estimated' && v.stackSummary.surplus.trust === 'estimated'
    && cents(v.stackSummary.surplus.amount) === cents(old.stackSummary.surplus.amount),
    'a zero term from unknown card evidence keeps its uncertainty: Balance After Deductions and Surplus estimated (main read calculated)',
    JSON.stringify([old.balanceAfterDeductionsTrust, v.balanceAfterDeductionsTrust, v.stackSummary.surplus.trust]));
  ok(v.stackSummary.credit.lines.find(l => l.id === 'travelvisa').spent.reasons.includes('account-date-evidence-unavailable'),
    'precondition: the undated MATCH leaves the card’s Spent withheld');
  // #1849 (LEAD 15 ruling on Revised A1): the same card with its exact balance MATCH dated today proves the sync, so its
  // Spent is a known 0.00 and the zero term is no longer a fall-back: the same 825.00, with the card evidence complete.
  const proven = active(advise([]));
  const line = proven.stackSummary.credit.lines.find(l => l.id === 'travelvisa');
  ok(cents(proven.balanceAfterDeductions) === 82500 && line.spent.amount === 0 && line.spent.reasons.length === 0,
    '#1849: a proven exact-balance MATCH dates the card: Spent 0.00 known, Balance After Deductions 825.00',
    JSON.stringify([proven.balanceAfterDeductions, line.spent]));
}
{
  // A completed view keeps its published remainder: every lookback view byte-equal to main.
  const r = advise([['card', 80, null, 'purchase']]), old = advise([['card', 80, null, 'purchase']], OLD);
  const past = r.payPeriodViews.filter(p => p.role === 'lookback' || p.evidenceState === 'historical');
  const pastOld = old.payPeriodViews.filter(p => p.role === 'lookback' || p.evidenceState === 'historical');
  ok(past.length > 0 && past.length === pastOld.length && past.every((v, i) => JSON.stringify([v.balanceAfterDeductions, v.predictedEndingBalanceTerms,
    v.stackSummary.surplus]) === JSON.stringify([pastOld[i].balanceAfterDeductions, pastOld[i].predictedEndingBalanceTerms,
    historicalStackSurplusExpected(v, pastOld[i].stackSummary.surplus)])),
  'past BAD and its terms stay byte-equal, and Stack surplus follows exact historical evidence', `${past.length} past views`);
}
{
  // A manual-card payment of 60 against the 25 minimum (35 beyond, its own term): target 25, deduction 25, so the card
  // takes 25 + 35 = 60, the cash paid; the remainder is main's 790. The Surplus counts all 60 too, in the pay period it
  // leaves Bills (Amendment 3.11): 1,000 − 150 − 60 = 790.
  const pay = ['bills', 60, null, 'cash', { payee: 'MBNA M/C', category_name: 'DEBT&PAYMENTS' }];
  const opts = { card: 'mbna', payDownOnly: ['mbna', 'triangle'] };
  const v = active(advise([pay], F, opts)), old = active(advise([pay], OLD, opts));
  ok(cents(old.balanceAfterDeductions) === 79000 && cents(v.balanceAfterDeductions) === 79000
    && v.predictedEndingBalanceTerms.manualCardPaymentBeyondMinimum === 35,
    'a payment beyond the target stays cash: 790.00, as main (25 + 35 = the 60 paid)', JSON.stringify(v.predictedEndingBalanceTerms));
  ok(cents(v.stackSummary.surplus.amount) === 79000 && cents(v.stackSummary.surplus.terms.credit) === 6000,
    'the Surplus counts the 35.00 paid beyond the minimum as well: 790.00, its Credit term 60.00', JSON.stringify(v.stackSummary.surplus));
}

console.log('3. The property, over a grid of invented values: a card takes the larger of its purchases and its minimum');
// effect = deduction + cash paid beyond the minimum (its own term). Counted charges cover the target, the minimum
// included (Amendment 3.8). The beyond-minimum cash nets only due above the minimum, and it stays its own term.
// An invented one-card publication, its target max(minimum, charges + interest).
{
  const M = require('../public/forecast-card-period');
  const pub = rows => ({ source: 'Forecast.cardPeriodMovements', currency: 'CAD', role: 'current',
    cards: [{ id: 'inv', label: 'Invented', posted: rows, pending: [], postedMovement: { trust: 'calculated', completeness: 'complete', reasons: [] } }] });
  // A preclassified refund: target 50; the Budget holds 80 − 30 = 50 of it: nothing more. The refund lowers both alike, so what is left is
  // exactly 0 and cannot go below it with any such numbers; this line shows that nothing is left, not the floor.
  const floor = M.stackCreditLines(pub([{ kind: 'charge', amount: 80, date: '2031-03-02' }, { kind: 'refund', amount: -30, date: '2031-03-03' }]),
    { cardMinimums: [{ debtId: 'inv', amount: 25 }], trust: 'calculated' }, [], new Map()).lines[0];
  assert.deepEqual([floor.target.amount, floor.deduction.alreadyCounted, floor.deduction.amount], [50, 50, 0]);
  let cases = 0, below = 0, above = 0;
  for (const charges of [0, 30, 80, 150]) for (const interest of [0, 10, 60]) for (const minimum of [25, 60, 100]) for (const beyond of [0, 20, 50, 200]) {
    const rows = [charges && { kind: 'charge', amount: charges, date: '2031-03-02' }, interest && { kind: 'interest', amount: interest, date: '2031-03-03' }].filter(Boolean);
    const line = M.stackCreditLines(pub(rows), { cardMinimums: [{ debtId: 'inv', amount: minimum }], trust: 'calculated' }, [],
      new Map([['inv', beyond * 100]])).lines.find(l => l.id === 'inv');
    const target = Math.max(minimum, charges + interest);
    const due = Math.max(0, target - charges);
    const netted = Math.min(beyond, Math.max(0, due - minimum));
    const effect = cents(line.deduction.amount) + beyond * 100;
    assert.equal(effect, (due - netted + beyond) * 100,
      `charges ${charges}, interest ${interest}, minimum ${minimum}, beyond ${beyond}: effect ${effect / 100}`);
    assert.ok(line.deduction.amount >= 0 && effect >= due * 100 && effect >= beyond * 100, 'never less than either');
    cases++; if (due < minimum) below++; else above++;
  }
  ok(cases === 144 && below > 0 && above > 0, 'the purchases counted above cover the minimum on every grid point, below and above it',
    `${cases} points, ${below} with due < minimum, ${above} with due >= minimum`);
}

console.log('4. Grok Bot\'s three conditions on the cash paid beyond a minimum (Plan #6), each on its own invented case');
{
  const opts = { card: 'mbna', payDownOnly: ['mbna', 'triangle'] };
  const line = v => v.stackSummary.credit.lines.find(l => l.id === 'mbna');
  // (1) Only a POSTED payment tied to the card counts: a pending 60 payment is not netted (and is no term).
  const pending = ['bills', 60, null, 'cash', { payee: 'MBNA M/C', category_name: 'DEBT&PAYMENTS', is_pending: true }];
  const v1 = active(advise([pending], F, opts));
  // Positive control: the same payment posted, in this cycle, is the 35 beyond the minimum, carried to the netting.
  const posted = active(advise([['bills', 60, null, 'cash', { payee: 'MBNA M/C', category_name: 'DEBT&PAYMENTS' }]], F, opts));
  ok(cents(line(posted).deduction.beyondMinimumPaid) === 3500, 'control: the same payment posted in this cycle carries its 35.00 beyond the minimum',
    JSON.stringify(line(posted).deduction));
  ok(line(v1).deduction.beyondMinimumPaid === 0 && !v1.predictedEndingBalanceTerms.manualCardPaymentBeyondMinimum,
    'condition 1: a pending payment is not netted against the target', JSON.stringify(line(v1).deduction));
  // (2) Only within the target's own cycle (its pay period): the card ledger opens 09-04 and sees a 60 payment on 09-10
  // against that period's 25 minimum (35 beyond, in the 09-04..09-17 period). It is netted there and never against the
  // 09-18..10-01 period's target.
  const { RULE } = require('./fixtures/card-coverage-aggregate-world');
  const early = ['bills', 60, '2026-09-10', 'cash', { payee: 'MBNA M/C', category_name: 'DEBT&PAYMENTS' }];
  const r2 = advise([early], F, { ...opts, windowStart: '2026-09-04', minimumDate: '2026-09-10',
    policy: { rule: RULE, opening: { asOf: '2026-09-04', confirmed: true, currency: 'cad', fundingAccountId: 'chequing-a', purchases: [] },
      payDownOnly: ['mbna', 'triangle'] } });
  const seen = (r2.cardPurchaseCoverage.payDownBeyondMinimum || []).filter(row => row.account === 'mbna' && row.date === '2026-09-10');
  const earlier = r2.payPeriodViews.find(v => v.start === '2026-09-04'), v2 = active(r2);
  ok(seen.length === 1 && cents(line(earlier).deduction.beyondMinimumPaid) === 3500 && line(v2).deduction.beyondMinimumPaid === 0,
    'condition 2: the 35.00 beyond is netted in its own cycle (09-04) and not against the next cycle\'s target',
    JSON.stringify([seen, line(earlier).deduction.beyondMinimumPaid, line(v2).deduction]));
  // (3) A payment already counted elsewhere is not netted again: a 25 payment of the 25 minimum is the bill itself, so
  // nothing is beyond it and nothing is netted; the remainder is main's.
  const exact = ['bills', 25, null, 'cash', { payee: 'MBNA M/C', category_name: 'DEBT&PAYMENTS' }];
  const v3 = active(advise([exact], F, opts)), o3 = active(advise([exact], OLD, opts));
  ok(line(v3).deduction.beyondMinimumPaid === 0 && cents(v3.balanceAfterDeductions) === cents(o3.balanceAfterDeductions),
    'condition 3: the payment of the minimum (counted as the bill) is not netted again; remainder as main', JSON.stringify(line(v3).deduction));
}

console.log('5. Consumers carry the signed card term as published (review 7106640633): the assistant packet and the published terms');
{
  const A = require('../scripts/assistant-packet');
  // The period's published terms, in cents (the previous Budget page's printed breakdown was removed with that page, C1 S7).
  const termsOf = view => {
    const out = {};
    for (const [key, value] of Object.entries(view.predictedEndingBalanceTerms || {})) if (typeof value === 'number') out[key] = Math.round(value * 100);
    return out;
  };
  const interest = n => ['card', n, null, 'purchase', { payee: 'INTEREST CHARGES', category_name: 'Interest' }];
  // Invented: income 1,000, the 25 minimum, groceries 150. Purchase 80: it covers the minimum, card
  // term −25, 850 (Amendment 3.8). Interest 40: target 40, nothing counted above, term +15, 810. Interest 25: target 25
  // equals the minimum, no term, 825.
  for (const [name, rows, term, bad] of [['purchase 80', [['card', 80, null, 'purchase']], -2500, 85000],
    ['interest 40', [interest(40)], 1500, 81000], ['interest 25', [interest(25)], null, 82500]]) {
    const x = world(rows, { edit: synced });
    const o = Live.fromObservation(x);
    const data = { ...o.data, meta: { ...(o.data.meta || {}), asOf: x.asOf } };
    const packet = A.buildPacket({ data, periods: { periods: {} }, questionsMarkdown: '', env: {}, now: x.asOf + 'T19:00:00Z' });
    const p0 = packet.forecast.payPeriodTotals.periods.find(p => p.offset === 0).balanceAfterDeductions;
    ok(p0.status === 'ok' && cents(p0.amount) === bad
      && (term === null ? !Object.hasOwn(p0.terms, 'cardRepaymentAdjustment') : cents(p0.terms.cardRepaymentAdjustment) === term),
    `packet, ${name}: Balance After Deductions ${bad / 100} with its signed card term ${term === null ? 'absent' : term / 100}`, JSON.stringify(p0));
    const advice = F.recommend(o.data.plan, x.asOf, F.budgetRecommendInputs(data, {}));
    const view = active(advice);
    const printed = termsOf(view);
    const sum = printed.periodIncome - printed.assignedBills - printed.householdBudgetHold - (printed.cardRepaymentAdjustment || 0);
    ok(printed.balanceAfterDeductions === bad && (term === null ? !('cardRepaymentAdjustment' in printed) : printed.cardRepaymentAdjustment === term)
      && sum === bad, `published terms, ${name}: the terms (card term ${term === null ? 'absent' : 'published'}) add up to the published ${bad / 100}`,
    JSON.stringify(printed));
  }
}

console.log('6. Which card evidence the remainder\'s trust reads (review 7106640633, the lead\'s option (c))');
// Rule: Balance After Deductions and the Surplus take the weakest Credit deduction among the cards the household holds,
// except a manual card with no minimum due (unseen by design, counted $0 in normal font by Dale's decision).
{
  const interest = n => ['card', n, null, 'purchase', { payee: 'INTEREST CHARGES', category_name: 'Interest' }];
  const trustOf = v => v.balanceAfterDeductionsTrust || 'calculated';
  // Complete evidence, target equal to the minimum (interest 25 against the 25 minimum): no term, and calculated, as main.
  const full = active(advise([interest(25)])), fullOld = active(advise([interest(25)], OLD));
  ok(cents(full.balanceAfterDeductions) === 82500 && trustOf(full) === 'calculated' && trustOf(fullOld) === 'calculated'
    && full.stackSummary.surplus.trust === 'calculated', 'complete card evidence, zero term: 825.00, calculated, as main');
  // A held feed card whose sync is not proven: its unknown new charges keep the remainder estimated.
  const unsynced = active(advise([], F, { edit: () => {} }));
  ok(trustOf(unsynced) === 'estimated' && unsynced.stackSummary.surplus.trust === 'estimated',
    'a feed card without a proven sync keeps Balance After Deductions and the Surplus estimated');
  // A manual card the household holds with no minimum due (the second invented card): adds no uncertainty.
  const manual = active(advise([interest(25)], F, { twoCards: true }));
  const mbna = manual.stackSummary.credit.lines.find(l => l.id === 'mbna');
  ok(mbna && mbna.deduction.trust === 'estimated' && mbna.minimum.reasons.includes('no-minimum-due-in-period')
    && trustOf(manual) === 'calculated' && manual.stackSummary.surplus.trust === 'calculated',
    'a manual card with no minimum due (its own deduction estimated) leaves the remainder calculated');
  // The same manual card, no minimum due, but 200.00 over its 1,000 limit (review 7110654511): its deduction is +200.00, so
  // it is not the unseen zero and lends its estimated trust. Balance After Deductions 825.00 - 200.00 = 625.00, estimated,
  // and the Surplus estimated too.
  const over = active(advise([interest(25)], F, { twoCards: true, edit: x => { synced(x);
    const debt = x.data.debts.find(d => d.id === 'mbna'); debt.balance = 1200;
    const acct = x.payload.accounts.find(a => a.name === 'Invented mbna'); if (acct) acct.balance = 1200; } }));
  const overLine = over.stackSummary.credit.lines.find(l => l.id === 'mbna');
  ok(overLine && cents(overLine.deduction.amount) === 20000 && overLine.deduction.trust === 'estimated'
    && overLine.minimum.reasons.includes('no-minimum-due-in-period')
    && cents(over.predictedEndingBalanceTerms.cardRepaymentAdjustment) === 20000 && cents(over.balanceAfterDeductions) === 62500
    && trustOf(over) === 'estimated' && over.stackSummary.surplus.trust === 'estimated',
    'a manual card with no minimum due but 200.00 over its limit: +200.00, 625.00, Balance After Deductions and the Surplus estimated',
    JSON.stringify([overLine && overLine.deduction, over.balanceAfterDeductions, trustOf(over), over.stackSummary.surplus.trust]));
  // The Credit publication keeps its own trust: only what it lends the remainder leaves the manual card out.
  const breakdown = manual.stackSummary.creditBreakdown;
  ok(breakdown && breakdown.trust === 'estimated' && manual.stackSummary.credit.totals.deduction.trust === 'estimated',
    'the Credit breakdown and the Credit deduction stay estimated');
  // A fall-back target: the manual card's 25 minimum stands in for its unseen new charges. Estimated. Its balance carries
  // no date, so the exact MATCH proves no sync (#1849) and the charges stay unseen.
  const fallback = active(advise([], F, { card: 'mbna', payDownOnly: ['mbna', 'triangle'], edit: x => { synced(x);
    x.payload.accounts[3].balance_last_update = null; x.payload.accounts[3].updated_at = null; } }));
  const fm = fallback.stackSummary.credit.lines.find(l => l.id === 'mbna');
  ok(cents(fm.target.amount) === 2500 && fm.target.trust === 'estimated' && trustOf(fallback) === 'estimated'
    && fallback.stackSummary.surplus.trust === 'estimated' && !fallback.predictedEndingBalanceTerms.cardRepaymentAdjustment,
  'a fall-back target (the 25 minimum for unseen charges, zero term) keeps the remainder estimated');
}

console.log('7. Already counted above agrees with what the Household budget hold counted (Neon 7113251603 item 1, desk)');
// A refund filed in a Budget category lowers that row's Spent, with or without a group. The card cannot confirm what its
// credit is for, so it keeps the purchase as the upper bound of what must be paid back, and of its minimum only what the
// Budget still holds is covered (Amendment 3.8). A group parent stays unqualified coverage on the card.
{
  const holdOf = (v, id) => ((v.householdBudget || []).find(r => r.id === id) || {}).spent;
  const travel = v => v.stackSummary.credit.lines.find(l => l.id === 'travelvisa');
  // A purchase alone: the hold counts 100.00 and the card counts the same 100.00 above.
  const one = active(advise([['card', 100, null, 'purchase']]));
  ok(cents(holdOf(one, 'groceries')) === 10000 && cents(travel(one).deduction.alreadyCounted) === 10000,
    'a purchase: the hold counts 100.00 and the card counts the same 100.00 already counted above');
  // The whole purchase returned: Spent is 100 − 100 = 0, so nothing in the Budget pays this card and its 25.00 minimum is
  // still to come: 1,000 − 150 − 25 = 825, estimated. The card's balance carries no date here, so its MATCH proves no sync
  // (#1849 keeps that refused): a second gap, and the same figures.
  const undatedCard = { edit: x => { synced(x); x.payload.accounts[3].balance_last_update = null; x.payload.accounts[3].updated_at = null; } };
  const ref = active(advise([['card', 100, null, 'purchase'], ['card', -100, null, 'refund']], F, undatedCard));
  const rl = travel(ref);
  ok(holdOf(ref, 'groceries') === 0 && cents(rl.deduction.amount) === 2500 && cents(ref.balanceAfterDeductions) === 82500
    && cents(rl.deduction.alreadyCounted) === 10000 && rl.deduction.reasons.includes('already-counted-unavailable') && rl.deduction.trust === 'estimated',
    'a standalone refund, card undated: Spent is 0.00, so the 25.00 minimum is still to come, estimated',
    JSON.stringify([holdOf(ref, 'groceries'), ref.balanceAfterDeductions, rl.deduction]));
  // #1723: with the card's evidence proven (dated), the unconfirmed credit is the only gap. It can only lower Spent, so the
  // known rows bound the target at 100.00 (the purchase). The Budget no longer holds the purchase, so the minimum is
  // still to come: 25.00, estimated. The card's own Spent stays withheld and the credit stays unmatched (rule 17).
  const bounded = active(advise([['card', 100, null, 'purchase'], ['card', -100, null, 'refund']]));
  const bl = travel(bounded);
  ok(holdOf(bounded, 'groceries') === 0 && cents(bounded.balanceAfterDeductions) === 82500 && bl.spent.amount === null && bl.spent.reasons.includes('card-credit-purpose-unconfirmed')
    && cents(bl.deduction.alreadyCounted) === 10000 && cents(bl.deduction.target) === 10000 && cents(bl.deduction.amount) === 2500
    && bl.deduction.trust === 'estimated',
    'a standalone refund, card proven: Spent stays withheld; the returned purchase does not cover the 25.00 minimum, estimated',
    JSON.stringify([holdOf(bounded, 'groceries'), bl.spent, bl.deduction]));
  // A group-parent row (the one form the hold nets): the card withholds its coverage and deducts its whole target.
  const grp = active(advise([['card', 100, null, 'purchase', { is_group: true }]]));
  const gl = travel(grp);
  ok(gl.spent.amount === null && gl.spent.reasons.includes('parent-coverage-unqualified') && gl.deduction.alreadyCounted === 0
    && gl.deduction.reasons.includes('already-counted-unavailable')
    && cents(gl.deduction.amount) === cents(gl.target.amount) && gl.deduction.trust === 'estimated',
    'a group-parent row: the card withholds its coverage and deducts its whole target, estimated', JSON.stringify(gl.deduction));
}

console.log('8. A card held To confirm keeps the unclassified-credit upper bound honest (never blank, #1965 7363229464, control b)');
// A card whose own activity is To confirm counts none of its charges as already counted above (the cautious side). The branch
// for a standalone credit of unconfirmed purpose (#1723) bounds the deduction from the card's known rows and used to read those
// counted charges whether or not the card was held, so the held card could deduct less than its provable upper bound. Invented
// card week (test/fixtures/card-posted-period-movement-data): Travel's target is the 271.00 upper bound (its known charges
// 264.75 plus 6.25 interest, the unclassified credit never lowering it), 264.75 of it already counted above, more
// than the 25.00 minimum (Amendment 3.8), so 6.25 is left.
{
  const { fixture } = require('./fixtures/card-posted-period-movement-data');
  const x = fixture();
  const pub = F.cardPeriodMovements(x.plan, x.debts, x.asOf, x.window,
    { currentPeriodActuals: x.packet, cardPeriodBalanceEvidence: x.balanceEvidence, liveOverlay: x.overlay });
  const util = F.utilisation(x.debts, null, x.plan);
  const credit = held => require('../public/forecast-card-period').stackCreditLines(pub,
    { cardMinimums: MINIMUMS, trust: 'calculated' }, util.rows, new Map(), held);
  const travel = r => r.lines.find(l => l.id === 'travelvisa');
  const free = travel(credit([])), held = travel(credit(['travelvisa']));
  ok(free.deduction.reasons.includes('card-credit-purpose-unconfirmed') && cents(free.deduction.target) === 27100
    && cents(free.deduction.alreadyCounted) === 26475 && cents(free.deduction.amount) === 625,
    'control: the unclassified credit bounds Travel at 271.00; 264.75 of it is counted above, deduction 6.25', JSON.stringify(free.deduction));
  ok(cents(held.deduction.amount) === 27100 && held.deduction.alreadyCounted === null && cents(held.deduction.countedOffset) === 0
    && cents(held.deduction.target) === 27100 && held.deduction.reasons.includes('already-counted-unavailable')
    && held.deduction.reasons.includes('card-credit-purpose-unconfirmed') && held.deduction.trust === 'estimated',
    'held: nothing counted above, so the deduction is the whole 271.00 upper bound, estimated', JSON.stringify(held.deduction));
  ok(cents(held.deduction.amount) <= cents(held.deduction.target) && cents(held.deduction.amount) >= cents(free.deduction.amount),
    'held: the deduction never exceeds the provable upper bound and never falls below the unheld one');
  ok(cents(held.deduction.target) - cents(held.deduction.countedOffset) - cents(held.deduction.beyondNetted) === cents(held.deduction.amount),
    'held: target - counted offset - beyond netted equals the deduction');
  // Every other card is unchanged by this card being held.
  for (const other of ['cashback', 'tdcc', 'triangle', 'mbna', 'heloc']) {
    ok(JSON.stringify(credit(['travelvisa']).lines.find(l => l.id === other)) === JSON.stringify(credit([]).lines.find(l => l.id === other)),
      'held Travel leaves ' + other + ' unchanged');
  }
}

console.log(`\nPASS card target Credit deduction (${checks})`);
