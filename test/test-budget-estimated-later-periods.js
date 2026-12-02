'use strict';
/* While today's cash is unconfirmed, the assistant packet never prints a
 * later pay period's released estimate.
 *
 * Owner decision (Dale, #821 6964438984): when today's cash cannot be
 * confirmed, Forecast withholds only the current period and releases later
 * periods as estimates (#1295). Forecast's own released figures and their
 * estimated tags are pinned in test-estimated-future-periods.js (same
 * invented plan, hand-derived). The old Budget page's markup for them retired
 * with that page. What this suite keeps is the packet side: it carries only
 * the current period's Balance After Deductions, which stays withheld, and
 * publishes no later-period figure at all.
 *
 * `node test/test-budget-estimated-later-periods.js`
 */
let failures = 0;
const ok = (cond, label, detail) => {
  if (!cond) failures++;
  console.log(`  ${cond ? 'PASS' : 'FAIL'}  ${label}${detail !== undefined ? ' — ' + detail : ''}`);
};

const AS_OF = '2026-10-09';
const plan = () => ({
  defaults: { targetBuffer: 500 }, windowDays: 91,
  startingCash: { breakdown: [
    { id: 'chequing-a', label: 'Invented chequing', value: 2500, class: 'spendable' },
    { id: 'chequing-b', value: 0 },
  ] },
  opening: { asOf: AS_OF },
  nextDollar: { policy: 'true-surplus-highest-interest', provenance: 'owner-stated' },
  income: [{ id: 'payroll', label: 'Invented payroll', frequency: 'biweekly', anchor: '2026-10-09', amount: 3000, confidence: 'confirmed' }],
  bills: [{ id: 'rent', label: 'Invented rent', amount: 1200, frequency: 'monthly', day: 1, confidence: 'confirmed', payingAccount: 'chequing-a' }],
  obligations: [], commitments: [],
  budget: { categories: [{ id: 'groceries', label: 'Invented groceries', plannedWeekly: 100 }] },
});

console.log('\n=== the assistant packet never prints a released figure more strongly ===');
{
  // The packet carries only the current period's Balance After Deductions,
  // which stays withheld; it publishes no later-period figure at all.
  const Assistant = require('../scripts/assistant-packet');
  const p = plan();
  p.startingCash.breakdown[0].value = null; // unknown chequing opening -> today's plan unavailable
  const packet = Assistant.buildPacket({ data: { meta: { asOf: AS_OF }, plan: p, debts: [], accounts: [], revolvingExtra: [] },
    periods: { periods: {} }, questionsMarkdown: '', env: {}, now: AS_OF + 'T19:00:00Z' });
  const text = JSON.stringify(packet);
  const bad = packet.forecast && packet.forecast.predictedEndingBalance;
  ok(!!bad && bad.status === 'unavailable', 'the packet\'s current Balance After Deductions stays unavailable', bad && bad.status);
  ok(!/"amount":(1600|2800)\b/.test(text) && !/currentCashUnconfirmed/.test(text),
    'no released later-period amount appears in the packet');
}

if (failures) { console.log(`\n${failures} failure(s)`); process.exit(1); }
console.log('\nAll Budget estimated-later-period checks passed.');
