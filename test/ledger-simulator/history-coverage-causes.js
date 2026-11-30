'use strict';

const assert = require('node:assert/strict');
const { observation } = require('./replay');
const Assistant = require('../../scripts/assistant-packet');

// #1727 item 4 (Forecast withholding map, part 6 observer table). On the invented simulator household, a fault
// that leaves the observer's transaction coverage incomplete holds the card answer with
// `coverage-history-incomplete`. Before #1727 the packet could not say why: the stamp is one bare word. The
// observer now writes which check failed, and the assistant packet shows it beside the hold. Each fault names
// its own cause; a clean reading has neither. Invented household only.
const SEED = 73, DAY = 5;

async function readPacket(fault) {
  const reading = await observation(SEED, DAY, [], fault);
  const packet = Assistant.buildPacket({ data: reading.data, periods: null, questionsMarkdown: '', env: {} });
  assert.equal(Assistant.looksSanitized(packet), true);
  return { actuals: reading.data.liveOverlay.currentPeriodActuals || {}, forecast: packet.forecast,
    cash: packet.current.spendableHouseholdCash };
}

async function proveHistoryCoverageCauses() {
  const clean = await readPacket(null);
  assert.equal(clean.actuals.transactionCoverage, 'complete');
  assert.equal(Object.hasOwn(clean.actuals, 'transactionCoverageCauses'), false, 'a complete stamp has no causes');
  assert.equal(Object.hasOwn(clean.forecast, 'historyCoverageCauses'), false, 'a clean reading shows no causes');

  for (const [fault, cause] of [['unmapped-account', 'row-unmapped'], ['edit-between-pages', 'row-dropped'],
    ['foreign-card', 'card-row-unconfirmed']]) {
    const held = await readPacket(fault);
    assert.equal(held.actuals.transactionCoverage, 'incomplete', fault + ': the stamp is incomplete');
    assert.deepEqual(held.actuals.transactionCoverageCauses, [cause], fault + ': the observer names its cause');
    assert.equal(held.forecast.status, 'unavailable', fault + ': the forecast stays held');
    assert.ok(held.forecast.cardCoverageIssues.includes('coverage-history-incomplete'), fault + ': for incomplete history');
    assert.deepEqual(held.forecast.historyCoverageCauses, [cause], fault + ': #1727: the forecast block says why');
    assert.deepEqual(held.cash.historyCoverageCauses, [cause], fault + ': and so does the cash answer');
  }
}

module.exports = { proveHistoryCoverageCauses };
