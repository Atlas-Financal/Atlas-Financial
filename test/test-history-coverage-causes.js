'use strict';
/* #1727 item 4 (Forecast withholding map, part 6 observer table). The observer's transaction coverage stamp is one
 * bare word (`incomplete` or `truncated`), so when the card answer is held for `coverage-history-incomplete` the
 * packet could not say why. The observer now writes the checks that failed (scripts/transaction-coverage-causes.js,
 * closed words only) and the assistant packet shows them beside that hold. No figure moves: the stamp, the hold and
 * every published value are unchanged.
 *
 * Invented simulator household only (test/ledger-simulator). `node test/test-history-coverage-causes.js`
 */
const assert = require('node:assert/strict');
const { TRANSACTION_COVERAGE_CAUSES, transactionCoverageCauses } = require('../scripts/transaction-coverage-causes.js');
const { observation } = require('./ledger-simulator/replay');
const Assistant = require('../scripts/assistant-packet.js');

let checks = 0;
const check = (cond, label) => { assert.ok(cond, label); checks++; console.log('  PASS  ' + label); };
const packetOf = data => Assistant.buildPacket({ data, periods: null, questionsMarkdown: '', env: {} });

(async () => {
  console.log('1. The closed words');
  check(Object.isFrozen(TRANSACTION_COVERAGE_CAUSES) && TRANSACTION_COVERAGE_CAUSES.every(w => /^[a-z]+(?:-[a-z]+)*$/.test(w)),
    'the causes are a frozen list of lowercase hyphenated words');
  check(transactionCoverageCauses(['row-unmapped', 'row-dropped', 'row-unmapped']).join() === 'row-dropped,row-unmapped',
    'known words come back sorted and once each');
  check(transactionCoverageCauses(['Invented Chequing 1234', 'row-dropped', 7, null]).join() === 'row-dropped',
    'any other value is dropped');
  check(transactionCoverageCauses(['Invented Chequing']) === null && transactionCoverageCauses('row-dropped') === null
    && transactionCoverageCauses(undefined) === null, 'nothing known, or not a list: null');

  console.log('2. The observer writes the cause, and only when the stamp is not complete');
  const clean = await observation(73, 5, [], null);
  check(clean.data.liveOverlay.currentPeriodActuals.transactionCoverage === 'complete'
    && !Object.hasOwn(clean.data.liveOverlay.currentPeriodActuals, 'transactionCoverageCauses'), 'complete: no causes');
  const held = await observation(73, 5, [], 'unmapped-account');
  const actuals = held.data.liveOverlay.currentPeriodActuals;
  check(actuals.transactionCoverage === 'incomplete' && actuals.transactionCoverageCauses.join() === 'row-unmapped',
    'an unmapped row: incomplete, cause row-unmapped');
  const dropped = await observation(73, 5, [], 'edit-between-pages');
  check(dropped.data.liveOverlay.currentPeriodActuals.transactionCoverageCauses.join() === 'row-dropped',
    'a dropped row: cause row-dropped (a different fault names a different cause)');

  console.log('3. The assistant packet shows the causes beside the history hold');
  const before = packetOf(held.data);
  check(before.forecast.status === 'unavailable' && before.forecast.cardCoverageIssues.includes('coverage-history-incomplete')
    && before.forecast.historyCoverageCauses.join() === 'row-unmapped', 'the forecast block names the cause');
  check(before.current.spendableHouseholdCash.historyCoverageCauses.join() === 'row-unmapped', 'so does the cash answer');
  check(Assistant.looksSanitized(before), 'the packet stays sanitized');
  // The causes add a field and change nothing else.
  const strip = block => { const { historyCoverageCauses, ...rest } = block; return rest; };
  const without = structuredClone(held.data);
  delete without.liveOverlay.currentPeriodActuals.transactionCoverageCauses;
  const after = packetOf(without);
  check(!Object.hasOwn(after.forecast, 'historyCoverageCauses'), 'no causes on the packet: no field');
  check(JSON.stringify(strip(before.forecast)) === JSON.stringify(after.forecast)
    && JSON.stringify(strip(before.current.spendableHouseholdCash)) === JSON.stringify(after.current.spendableHouseholdCash),
    'every other field is the same with or without the causes');

  console.log('4. Only closed words leave, and only beside the history hold');
  const hostile = structuredClone(held.data);
  hostile.liveOverlay.currentPeriodActuals.transactionCoverageCauses = ['Invented Chequing 1234', 'row-unmapped', 'x'.repeat(200)];
  check(packetOf(hostile).forecast.historyCoverageCauses.join() === 'row-unmapped', 'an unknown word never leaves');
  const onlyHostile = structuredClone(held.data);
  onlyHostile.liveOverlay.currentPeriodActuals.transactionCoverageCauses = ['Invented Chequing 1234'];
  check(!Object.hasOwn(packetOf(onlyHostile).forecast, 'historyCoverageCauses'), 'no known word: no field');
  const notHeld = structuredClone(clean.data);
  notHeld.liveOverlay.currentPeriodActuals.transactionCoverageCauses = ['row-unmapped'];
  const quiet = packetOf(notHeld);
  check(!Object.hasOwn(quiet.forecast, 'historyCoverageCauses') && !Object.hasOwn(quiet.current.spendableHouseholdCash, 'historyCoverageCauses'),
    'no history hold: no causes shown');

  console.log(`\nAll ${checks} history coverage cause checks passed`);
})().catch(error => { console.error(error); process.exit(1); });
