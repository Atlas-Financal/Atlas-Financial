'use strict';
/* #1980, narrowed by the owner's never-blank rule. A purchase on a pay-down-only card is that one
 * card's own problem: its Credit row is To confirm and every other figure keeps publishing, with
 * the purchase counted in the Household budget. Amendment 3.8 (one card, one hold): the card holds
 * the larger of the purchase and its minimum, never both, so what the budget already holds comes off
 * the minimum. A failure that cannot be scoped to one card (here, a credit into Weekly from no known
 * card) still trips the card coverage hold: with no earlier reliable picture saved, the served Stack
 * waterfall must not print a surplus (it printed a larger one than the control without the purchase).
 * Since the cold start change (amendment 3.3) a credit into Bills from an unknown card is ignored and
 * holds nothing.
 *
 *   1. control, no purchase: the waterfall prints the surplus, 825 (invented);
 *   2. the control plus one invented 12 purchase on the pay-down card: the display is not held; the
 *      12 is inside the 150 budget, so 13 of the 25 minimum is still held and the surplus prints
 *      837 = 1,000 - 150 - 13; later periods equal the control; that card's Credit row is To confirm,
 *      its paid back unknown, and so the Credit total's too: a zero is shown only when verified
 *      (amendments 3.1-1 and 3.6(b)); the shared proof accepts the terms;
 *   2c. the same with a 30 purchase, above the minimum: nothing held on top, 850 = 1,000 - 150;
 *   3. the same plus an unscoped 12 credit into Weekly, held and cold: the display is withheld,
 *      the assistant reports pay-period totals unavailable, and the waterfall prints no amount,
 *      with the surplus published unavailable;
 *   4. a mutant without the guard prints a surplus the guard withholds, so the check bites.
 * Invented data only. `node test/test-stack-card-hold-surplus.js` */
require('./acceptance/harness');
const identity = { rules: [], billPaymentPayees: [] };
const reg = require.resolve('../docs/connectivity/transaction-identity.json');
require.cache[reg] = { id: reg, loaded: true, exports: identity };
const { world } = require('./fixtures/card-coverage-aggregate-world');
const { account } = require('./ledger-simulator/household');
const Live = require('../scripts/live-plan');
const A = require('../scripts/assistant-packet');
const Memory = require('../scripts/server-observation-memory');
const { loadStackPage } = require('./lib/budget-page-harness');
const {
  readForecastPageProbe, compileForecastPageProbe, replaceForecastPageProbeSource: replaceOnce,
} = require('./lib/engine-source');

let failures = 0, checks = 0;
const ok = (cond, label, detail = '') => {
  checks++;
  if (!cond) failures++;
  console.log(`  ${cond ? 'PASS' : 'FAIL'}  ${label}${detail !== '' ? ' - ' + detail : ''}`);
};

const { withoutAuthorizedAdditions } = require('./forecast-authorized-additions');
const SOURCE = readForecastPageProbe();
const GUARD = "      if (result && result.cardCoverageUnavailable === true && view.role !== 'lookback' && !laggedPeriodTerms.has(view) && !independent && !cashOnlyHold) {";
const mutant = compileForecastPageProbe(replaceOnce(SOURCE, GUARD, '      if (false) {', 'guard off'), module, 'no-card-hold-guard');

// The pay-down purchase plus a credit into Weekly from no known card: the second row cannot be scoped to one card.
// Named limit, not the rule: amendment 3.3 says one unsorted item does not withhold Surplus. When a credit into Weekly
// stops withholding, give this check another real hold.
const HOLD = [['card', 12, null, 'purchase'], ['weekly', -12, null, 'cash']];
async function read(rows, Forecast) {
  const input = world(rows, { card: account.manual, payDownOnly: [account.manual], identity,
    edit(w) { for (const a of w.payload.accounts) a.last_fetch = w.asOf + 'T17:00:00Z'; } });
  const { data } = Live.fromObservation({ ...input, periods: [] });
  const page = await loadStackPage({ data, ...(Forecast ? { Forecast } : {}) });
  const packet = A.buildPacket({ data, periods: null, questionsMarkdown: '' });
  const html = page.blockHtml('waterfall');
  return { held: Memory.displayWithheld(data), assistant: packet.forecast.payPeriodTotals.status,
    printed: /data-source="stackSummary\.surplus\.amount">([^<]+)/.exec(html)?.[1] ?? null,
    surplus: page.context().recommendation.payPeriodViews.filter(v => v.role !== 'lookback').map(v => v.stackSummary?.surplus), status: page.status(),
    advice: page.context().recommendation };
}

(async () => {
  console.log('1. Control: no purchase');
  const control = await read([]);
  ok(control.status === 'rendered' && !control.held && control.printed === '+$825', 'surplus prints', String(control.printed));
  // By hand, control: 825 = 1,000 - 150 - 25 now, then 850 in the six later periods, which hold no minimum.
  const CONTROL = [825, 850, 850, 850, 850, 850, 850];
  const amounts = state => state.surplus.map(s => s?.amount);
  ok(JSON.stringify(amounts(control)) === JSON.stringify(CONTROL), 'control, per period', JSON.stringify(amounts(control)));

  // One purchase on the pay-down card. `added` is what the purchase frees from the 25 minimum in its own period:
  // the whole 12, or all 25 once the purchase is as large as the minimum (3.8).
  const purchase = async (amount, added, deduction) => {
    const scoped = await read([['card', amount, null, 'purchase']]);
    ok(scoped.status === 'rendered' && !scoped.held && scoped.assistant !== 'unavailable', 'display not held, assistant not unavailable', scoped.assistant);
    ok(scoped.printed === '+$' + (825 + added), 'surplus prints ' + (825 + added), String(scoped.printed));
    const expected = CONTROL.map((value, i) => value + (i === 0 ? added : 0));
    ok(JSON.stringify(amounts(scoped)) === JSON.stringify(expected) && scoped.surplus.every(s => s.trust !== 'unavailable'),
      'every active and future period: the control, plus exactly ' + added + ' where the purchase falls', JSON.stringify(amounts(scoped)));
    const credit = scoped.advice.payPeriodViews.find(v => v.role === 'active').stackSummary.credit;
    const line = credit.lines.find(l => l.id === account.manual);
    ok(line && line.stillToPayBack.amount === null && line.stillToPayBack.reasons.join() === 'card-activity-unexpected',
      'that card Credit row reads To confirm');
    ok(line.deduction.amount === deduction, 'the card holds ' + deduction + ' beside the budget', String(line.deduction.amount));
    // Nothing was seen paid and this card's own 0 is not proved, so there is no total either (3.1-1, 3.6(b)).
    ok(line.paidBack.amount === null && line.paidBack.trust === 'unavailable' && line.paidBack.reasons.includes('repayment-zero-unproved'),
      'that card paid back is unknown', JSON.stringify(line.paidBack));
    const total = credit.totals.paidBack;
    ok(total.amount === null && total.trust === 'unavailable' && line.paidBack.reasons.every(reason => total.reasons.includes(reason)),
      'Credit total paid back is unknown, with that card reasons', JSON.stringify(total));
    ok((() => { try { withoutAuthorizedAdditions(structuredClone(scoped.advice)); return true; } catch (e) { console.log('   ', e.message.slice(0, 160)); return false; } })(), 'the shared proof accepts the scoped publication');
    return scoped;
  };
  console.log('2. One purchase on a pay-down card: only that card is To confirm');
  const small = await purchase(12, 12, 13);
  // No figure may stand as the total beside that card.
  const refusesTotal = edit => {
    const advice = structuredClone(small.advice);
    edit(advice.payPeriodViews.find(v => v.role === 'active').stackSummary.credit.totals.paidBack);
    try { withoutAuthorizedAdditions(advice); return false; } catch (e) { return /totals\.paidBack/.test(e.message); }
  };
  ok(refusesTotal(total => Object.assign(total, { amount: 0, trust: 'estimated' })), 'mutant: a zero total beside the unproved card is refused');
  ok(refusesTotal(total => Object.assign(total, { amount: 25, trust: 'estimated' })), 'mutant: a total that counts money for it is refused');
  console.log('2c. A purchase above the minimum: nothing is held on top of it');
  await purchase(30, 25, 0);
  console.log('3. A failure that names no card, with the same purchase, no earlier picture');
  const cold = await read(HOLD);
  ok(cold.status === 'rendered' && cold.advice.cardPurchaseCoverage.status === 'unavailable' && cold.held && cold.assistant === 'unavailable',
    'coverage withheld, display held, assistant unavailable');
  ok(!/\d/.test(cold.printed || ''), 'waterfall prints no surplus amount', String(cold.printed));
  ok(cold.surplus.every(s => s && s.amount === null && s.trust === 'unavailable'),
    'every active and future period surplus published unavailable (a closed lookback period keeps its figure)');
  console.log('2b. The shared proof accepts only supported, exactly equal terms');
  const proves = edit => {
    const advice = structuredClone(cold.advice);
    const view = advice.payPeriodViews.find(v => v.role === 'active');
    edit(view);
    try { withoutAuthorizedAdditions(advice); return true; } catch (e) { return /withheld surplus/.test(e.message) ? false : 'other: ' + e.message.slice(0, 120); }
  };
  // Refused means the surplus proof itself refused the kept terms (not some other check).
  proves.refused = edit => { const r = proves(edit); if (typeof r === 'string') console.log('   ', r); return r === false; };
  ok(proves(() => {}) === true, 'the held view with its true terms is accepted');
  ok(proves.refused(v => { v.incomeTotal = null; v.stackSummary.surplus.terms.income = 0;
    for (const key of ['dale', 'amanda', 'other', 'total']) v.stackSummary.income[key] = { amount: null, trust: 'unavailable', reason: 'invented' }; }),
    'mutant: a fabricated 0 income term beside an unavailable income is refused');
  ok(proves.refused(v => { v.stackSummary.surplus.terms.income += 1; }), 'mutant: an income term off by one is refused');
  ok(proves.refused(v => { v.stackSummary.surplus.terms.bills += 1; }), 'mutant: a bills term off by one is refused');
  ok(proves.refused(v => { v.operatingPlanUnavailable = true; }), 'mutant: terms kept with the operating plan unavailable are refused');
  // A cold hold that names no card may already withhold Balance After Deductions (R43), so the lie flips whatever is there.
  ok(proves.refused(v => { v.balanceAfterDeductions = v.balanceAfterDeductions === null ? 825 : null; }),
    'mutant: a changed Balance After Deductions beside the withheld surplus is refused');
  ok(proves.refused(v => { v.stackSummary.surplus.terms.extra = 0; }), 'mutant: an extra fabricated term is refused');
  console.log('4. Mutant without the guard');
  const bad = await read(HOLD, mutant);
  ok(/\d/.test(bad.printed || ''), 'mutant prints a surplus the guard withholds', String(bad.printed));
  console.log(`\n${checks - failures}/${checks} passed`);
  process.exit(failures ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });
