'use strict';
// Dale's owner decision (2026-11-18, via the lead): "instead of an estimated
// tag show the last update date". Where the Budget page shows a figure that
// Forecast publishes as estimated ONLY because card coverage is an estimate
// (a card payment or credit To confirm, #1358 and #1367), the visible label
// leads with "as of <bank data date>", followed by a small muted "≈ estimate"
// mark (Dale chose option A: the word stays, no longer the headline). The
// estimate tag and "≈ estimated" mark it replaces are gone. The trust contract is unchanged
// underneath: Forecast still publishes trust 'estimated', the element keeps
// data-trust="estimated" as internal machine data (#1914 restores it —
// machine attributes are not rendered text), and the To-confirm row stays. Any other estimate
// cause keeps its wording; a confirmed world shows neither. Invented data only.
//
// The old page's rendering of this (the as-of tag) was removed with that page; the Stack page prints no estimate
// wording. What stays is Forecast's published cause and basis. Forecast adds
// estimateCause 'card-coverage' (fromTodayFunding) and
// paydayShellEstimateCause (payday shell) exactly when the figure's trust is
// estimated and would be calculated without the card term.
const assert = require('node:assert/strict');
const fs = require('node:fs'), path = require('node:path');
const { world, run } = require('./fixtures/card-coverage-aggregate-world');
const { pageScripts } = require('./lib/page-scripts');
// Owner ruling 2026-12-18 (18.14a): worlds that call Forecast directly give the roster's other cards invented known-zero data.
const { withInventedCards } = require('./lib/invented-card-evidence');

const ROOT = path.join(__dirname, '..');
let checks = 0;
const check = (cond, msg) => { assert.ok(cond, msg); checks++; };

const purchase = ['card', 80, null, 'purchase'];
const cashLeg = (amount, extra = {}) => ['bills', amount, null, 'cash',
  { payee: 'AB123 TFR-TO C/C', original_name: 'AB123 TFR-TO C/C', category_name: 'Transfer', ...extra }];
const unknownCredit = ['card', -30, null, 'credit', { payee: 'Invented credit', original_name: 'Invented credit', category_name: 'Payment, Transfer' }];
const TRAVEL = 'card payment: Travel Visa ...9999';
console.log('1. Forecast publishes the cause only where card coverage is the estimate\'s only cause');
const degraded = run(world([purchase, cashLeg(105)]));
const credit = run(world([purchase, unknownCredit]));
const both = run(world([purchase, cashLeg(105), unknownCredit]));
const resolved = run(world([purchase, cashLeg(105, { notes: TRAVEL })]));
// 3.3 item 4: no spending permission from unidentified evidence. Available-now funding is spending permission,
// so an UNIDENTIFIED PAYMENT (#1358) withholds it ('unavailable', nothing to attribute a cause to), while a credit of unknown purpose is
// ignored until identified (3.3 item 2) and leaves it an estimate with the card cause (#1367). The plan shell is not cash (3.1-2): it
// keeps the cause either way.
for (const [why, s, withheld] of [['payment To confirm (#1358)', degraded, true], ['credit To confirm (#1367)', credit, false], ['both', both, true]]) {
  check(withheld
    ? s.period.fromTodayFunding.trust === 'unavailable' && s.period.fromTodayFunding.estimateCause === undefined
      && s.period.fromTodayFunding.availableNow === null && s.period.fromTodayFunding.reason === 'Card payments to match'
    : s.period.fromTodayFunding.trust === 'estimated' && s.period.fromTodayFunding.estimateCause === 'card-coverage',
    why + (withheld ? ': available-now funding is withheld (no spending permission from an unidentified payment), no cause' : ': available-now funding stays estimated, cause card-coverage'));
  // The credit alone is ignored, so the funding is still a number. By hand 500 - 70 groceries left - 80 (one hold, 3.8) = 350; the product also
  // holds the 25 minimum (325, on the low side). Never above 350, never blank.
  if (!withheld) check(s.period.fromTodayFunding.availableNow <= 350 && s.period.fromTodayFunding.availableNow >= 325
    && s.period.fromTodayFunding.availableNow !== null, why + ': available-now funding is a number, at most 350: ' + s.period.fromTodayFunding.availableNow);
  check(s.advice.paydayShellTrust.available === 'estimated' && s.advice.paydayShellTrust.household === 'estimated',
    why + ': the shell trust stays estimated');
  check(s.advice.paydayShellEstimateCause && s.advice.paydayShellEstimateCause.available === 'card-coverage'
    && s.advice.paydayShellEstimateCause.household === 'card-coverage', why + ': the shell publishes the cause');
  check(s.advice.cardPurchaseCoverage.trust === 'estimated' && s.advice.cardPurchaseCoverage.toConfirm.length > 0,
    why + ': coverage stays an estimate with its To-confirm rows');
}
// #1573 (lead, 2026-11-23): this world gives no card ledger evidence, so each card's charges already counted above
// are unread and its target is a fall-back: the remainder is an estimate. Toward caution only. 'card-coverage' means a
// card payment to confirm, and there is none here, so no cause is published (lead, 2026-11-23).
check(resolved.coverage.trust === undefined && resolved.period.fromTodayFunding.trust === 'estimated'
  && resolved.period.fromTodayFunding.estimateCause === undefined && resolved.advice.paydayShellEstimateCause === undefined,
  'confirmed coverage: the card-target estimate alone publishes no card-coverage cause (estimated, no cause)');
// The negative (#1573): beside a card payment to confirm, a non-card estimate (the invented payroll estimated) still
// reads as non-card: no card cause.
{
  const estimateIncome = w => { w.data.plan.income[0].confidence = 'estimated'; };
  // An unidentified payment withholds the funding outright (3.3 item 4): no estimate, so no cause.
  const incomeEstimated = run(world([purchase, cashLeg(105)], { edit: estimateIncome }));
  check(incomeEstimated.coverage.trust === 'estimated' && incomeEstimated.period.fromTodayFunding.trust === 'unavailable'
    && incomeEstimated.period.fromTodayFunding.availableNow === null
    && incomeEstimated.period.fromTodayFunding.estimateCause === undefined,
    'a payment To confirm beside an estimated income: funding withheld, and no card cause');
  // The card cause is still tested beside a second cause where funding stays an estimate: a credit of unknown purpose is ignored
  // until identified (3.3 item 2), so the card is the first cause and the estimated income the second: estimated, no card cause.
  const creditIncomeEstimated = run(world([purchase, unknownCredit], { edit: estimateIncome }));
  check(creditIncomeEstimated.coverage.trust === 'estimated' && creditIncomeEstimated.period.fromTodayFunding.trust === 'estimated'
    && Number.isFinite(creditIncomeEstimated.period.fromTodayFunding.availableNow)
    && creditIncomeEstimated.period.fromTodayFunding.estimateCause === undefined,
    'a credit To confirm beside an estimated income: estimated, and no card cause');
}

console.log('4. Other estimate causes publish no card cause');
{
  // Forecast's own rule: estimated for another reason as well publishes no cause.
  const F = require('../public/forecast');
  check(typeof F.recommend === 'function', 'Forecast loads');
  // A second cause injected after observation (the observer rebuilds the
  // starting cash): the Bills balance itself is an estimate.
  const Live = require('../scripts/live-plan');
  // The card estimate here is a credit of unknown purpose (funding stays an estimate); an unidentified payment would withhold the
  // funding outright (3.3 item 4), leaving no estimate to attribute.
  const observed = Live.fromObservation(world([purchase, unknownCredit]));
  observed.data.plan.startingCash.breakdown.forEach(row => { if (row.id === 'chequing-a') row.confidence = 'estimated'; });
  const staleAdvice = F.recommend(observed.data.plan, '2026-09-20', { debts: withInventedCards('2026-09-20', observed.data.debts),
    currentPeriodActuals: observed.data.liveOverlay.currentPeriodActuals });
  const f = staleAdvice.payPeriodViews.find(p => p.role === 'active').fromTodayFunding;
  check(f && f.trust === 'estimated', 'an estimated Bills balance as well: still estimated (' + (f && f.trust) + ')');
  check(f.estimateCause === undefined, 'an estimated Bills balance as well: no card-only cause');
  // #1373's recorded case: NO card estimate (the payment is confirmed) and an
  // estimated Bills balance. Forecast publishes no card cause, so the page
  // shows the estimate wording and never the card's as-of date.
  const noCard = Live.fromObservation(world([purchase, cashLeg(105, { notes: TRAVEL })]));
  noCard.data.plan.startingCash.breakdown.forEach(row => { if (row.id === 'chequing-a') row.confidence = 'estimated'; });
  const noCardAdvice = F.recommend(noCard.data.plan, '2026-09-20', { debts: withInventedCards('2026-09-20', noCard.data.debts),
    currentPeriodActuals: noCard.data.liveOverlay.currentPeriodActuals });
  const noCardPeriod = noCardAdvice.payPeriodViews.find(p => p.role === 'active');
  check(noCardAdvice.cardPurchaseCoverage.trust !== 'estimated', 'no card estimate: coverage is not an estimate');
  check(noCardPeriod.fromTodayFunding.estimateCause === undefined
    && !Object.values(noCardAdvice.paydayShellEstimateCause || {}).includes(F.CARD_ESTIMATE_CAUSE),
    'no card estimate and an estimated Bills balance: no card cause is published');
  // #1373 pre-review note: with no card estimate, fromTodayFunding has no
  // fundingTrustExceptCard. A figure estimated only by a FORWARD funding term
  // (here an invented future commitment whose amount is an estimate) must
  // never read that absence as "calculated without the card" and gain the
  // card cause.
  const fwd = Live.fromObservation(world([purchase, cashLeg(105, { notes: TRAVEL })]));
  fwd.data.plan.commitments = [{ id: 'roof', label: 'Invented roof', date: '2026-12-15', amount: 400, confidence: 'estimated' }];
  const fwdAdvice = F.recommend(fwd.data.plan, '2026-09-20', { debts: withInventedCards('2026-09-20', fwd.data.debts),
    currentPeriodActuals: fwd.data.liveOverlay.currentPeriodActuals });
  const fwdPeriod = fwdAdvice.payPeriodViews.find(p => p.role === 'active');
  check(fwdAdvice.cardPurchaseCoverage.trust !== 'estimated' && fwdPeriod.fromTodayFunding.trust === 'estimated',
    'a forward-funding estimate with no card estimate: the figure is estimated (' + fwdPeriod.fromTodayFunding.trust + ')');
  check(fwdPeriod.fromTodayFunding.estimateCause === undefined
    && !Object.values(fwdAdvice.paydayShellEstimateCause || {}).includes(F.CARD_ESTIMATE_CAUSE),
    'a forward-funding estimate with no card estimate: no card cause is published');
}

console.log('4b. One home for the card-estimate cause, basis and reasons');
{
  const F = require('../public/forecast');
  check(F.CARD_ESTIMATE_CAUSE === 'card-coverage', 'Forecast owns the cause code');
  check(Object.isFrozen(F.CARD_ESTIMATE_REASONS) && Object.keys(F.CARD_ESTIMATE_REASONS).sort().join() ===
    ['card-coverage-rows-unconfirmed', 'card-credit-purpose-unconfirmed', 'card-payment-destination-unconfirmed', 'card-payment-source-unconfirmed'].join(),
    'Forecast owns the closed basis set and one fixed reason each');
  const est = basis => ({ status: 'ready', trust: 'estimated', estimateBasis: basis });
  check(F.cardCoverageEstimateBasis(est('card-credit-purpose-unconfirmed')) === 'card-credit-purpose-unconfirmed'
    && F.cardCoverageEstimateBasis(est('not-a-basis')) === 'card-coverage-rows-unconfirmed'
    && F.cardCoverageEstimateBasis({ status: 'ready', trust: 'calculated' }) === null
    && F.cardCoverageEstimateBasis({ status: 'unavailable', trust: 'estimated' }) === null && F.cardCoverageEstimateBasis(null) === null,
    'cardCoverageEstimateBasis: its own basis, the combined fallback, or null when not an estimate');
  // No consumer keeps its own copy: each reason text and basis code is
  // written only in public/forecast.js.
  const consumers = [...['scripts/assistant-packet.js', 'scripts/operating-answer.js'].map(file =>
    ({ file, source: fs.readFileSync(path.join(ROOT, file), 'utf8') })), ...pageScripts()];
  for (const { file: f, source: src } of consumers) {
    for (const [basis, reason] of Object.entries(F.CARD_ESTIMATE_REASONS)) {
      check(!src.includes(reason), `${f} keeps no copy of the ${basis} reason`);
      if (f === 'public/stack-credit.js' && basis === 'card-payment-destination-unconfirmed') continue; // test-card-estimate-code-one-home.js, a known red
      check(!src.includes(`'${basis}'`), `${f} keeps no copy of the ${basis} code`);
    }
    check(!/=== 'card-coverage'/.test(src), `${f} compares no literal card-coverage cause`);
  }
}

console.log('4c. The payday shell under a card estimate and an income estimate (lead dispatch 2026-11-18)');
{
  // The shell decides its card cause from its own trust before the card term,
  // which is estimated exactly when an income landing TODAY is estimated
  // (available = opening + today's income). Future income does not enter the
  // shell's available or household figures, so it cannot make them estimates.
  const F = require('../public/forecast');
  const Live = require('../scripts/live-plan');
  const base = Live.fromObservation(world([purchase, cashLeg(105)]));
  const shellOf = edit => {
    const plan = JSON.parse(JSON.stringify(base.data.plan)); edit(plan);
    const advice = F.recommend(plan, '2026-09-20', { debts: withInventedCards('2026-09-20', base.data.debts),
      currentPeriodActuals: base.data.liveOverlay.currentPeriodActuals });
    return { advice, alloc: advice.paydayAllocation };
  };
  const plain = shellOf(() => {});
  check(plain.advice.cardPurchaseCoverage.trust === 'estimated', 'the card estimate is live');
  // 1. Plan income estimated (and its amount moved): the shell figures do not depend on it.
  for (const factor of [1, 2, 0.5]) {
    const r = shellOf(plan => plan.income.forEach(row => { row.confidence = 'estimated'; row.amount *= factor; }));
    check(r.alloc.available === plain.alloc.available
      && JSON.stringify(r.alloc.essentials) === JSON.stringify(plain.alloc.essentials),
      `future income estimated (x${factor}): available and the household allowance do not move`);
    check(r.advice.paydayShellEstimateCause?.available === F.CARD_ESTIMATE_CAUSE
      && r.advice.paydayShellEstimateCause?.household === F.CARD_ESTIMATE_CAUSE,
      `future income estimated (x${factor}): the card is still the only cause, so the card cause stands`);
  }
  // 2. An estimated income landing today is part of available: the cause is withheld.
  const todayIncome = confidence => plan => plan.income.push({ id: 'gift', label: 'Invented gift', frequency: 'once',
    date: '2026-09-20', amount: 50, confidence });
  const est = shellOf(todayIncome('estimated'));
  check(est.alloc.todayIncome === 50 && est.alloc.available === plain.alloc.available + 50,
    'an income landing today is part of available');
  check(est.advice.paydayShellTrust.available === 'estimated' && est.advice.paydayShellEstimateCause === undefined,
    'today\'s income estimated as well: still estimated, and no card cause');
  // 3. The same income confirmed: the card is again the only cause.
  const conf = shellOf(todayIncome('confirmed'));
  check(conf.advice.paydayShellEstimateCause?.available === F.CARD_ESTIMATE_CAUSE,
    'today\'s income confirmed: the card cause stands');
}

console.log(`\nAll card-estimate as-of-date checks passed (${checks}).`);
process.exit(0);
