'use strict';
/* #1980: a purchase on a pay-down-only card trips the card coverage hold. With
 * no earlier reliable picture saved, the served Stack waterfall must not print
 * a surplus (it printed a larger one than the control without the purchase).
 *
 *   1. control, no purchase: the waterfall prints the surplus, 825 (invented);
 *   2. the same world plus one invented 12 purchase, held and cold: the display
 *      is withheld, the assistant reports pay-period totals unavailable, and the
 *      waterfall prints no amount, with the surplus published unavailable;
 *   3. a mutant without the guard prints the larger figure, so the check bites.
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
const GUARD = "      if (result && result.cardCoverageUnavailable === true && view.role !== 'lookback') {";
const mutant = compileForecastPageProbe(replaceOnce(SOURCE, GUARD, '      if (false) {', 'guard off'), module, 'no-card-hold-guard');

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
  console.log('2. One purchase on a pay-down card, no earlier picture');
  const cold = await read([['card', 12, null, 'purchase']]);
  ok(cold.status === 'rendered' && cold.held && cold.assistant === 'unavailable', 'display held, assistant unavailable');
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
  ok(proves.refused(v => { v.balanceAfterDeductions = null; }), 'mutant: terms kept with Balance After Deductions withheld are refused');
  ok(proves.refused(v => { v.stackSummary.surplus.terms.extra = 0; }), 'mutant: an extra fabricated term is refused');
  console.log('3. Mutant without the guard');
  const bad = await read([['card', 12, null, 'purchase']], mutant);
  ok(/\$837/.test(bad.printed || ''), 'mutant prints the larger figure', String(bad.printed));
  console.log(`\n${checks - failures}/${checks} passed`);
  process.exit(failures ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });
