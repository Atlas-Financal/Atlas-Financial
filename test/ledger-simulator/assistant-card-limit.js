'use strict';

const assert = require('node:assert/strict');
const { world } = require('./household');
const { loadStackPage } = require('../lib/budget-page-harness');
const { buildPacket } = require('../../scripts/assistant-packet');

async function proveAssistantCardLimit() {
  const periods = { monthly: [] };
  const cardId = 'travelvisa';
  // At a limit of 1,000, a pending charge of 40 can reverse the verdict
  // on 980 posted. Once 1,020 is posted, the limit is already exceeded.
  // #1884: with the posted balance missing, the room is unknown, never the
  // whole 1,000 limit; a real posted zero leaves the full 1,000.
  for (const { posted, pending, overLimit, room, shownExcess } of [
    { posted: 980, pending: 0, overLimit: false, room: 20, shownExcess: 0 },
    { posted: 980, pending: 40, overLimit: true, room: 0, shownExcess: 20 },
    { posted: 1020, pending: null, overLimit: true, room: 0, shownExcess: null },
    { posted: 980, pending: null, overLimit: null, room: null, shownExcess: null },
    { posted: 0, pending: 0, overLimit: false, room: 1000, shownExcess: 0 },
    { posted: null, pending: 0, overLimit: null, room: null, shownExcess: null },
  ]) {
    const { data, payload } = world(37, 0, []);
    const debt = data.debts.find(row => row.id === cardId);
    Object.assign(debt, { limit: 1000, balance: posted, pending, pendingUnknown: pending === null });

    const page = await loadStackPage({ data, periods });
    assert.equal(page.status(), 'rendered');
    const ctx = page.context();
    const active = ctx.recommendation.payPeriodViews.find(view => view.start === page.selectedKey());
    const credit = active.stackSummary.credit.lines.find(row => row.id === cardId);
    assert.equal(credit.target.overLimitBy, shownExcess, 'Credit only quantifies a proven excess');
    const sheet = page.sandbox.StackSheet.html(ctx, 'card:' + cardId);
    assert.doesNotMatch(sheet, /Over the limit by|<dt>Target<\/dt>/, 'room and limits stay in the facility view');
    assert.equal((sheet.match(/<dt>/g) || []).length, 3, 'the card sheet has three period figures');

    const facility = ctx.Forecast.utilisation(ctx.data.debts, ctx.data.revolvingExtra, ctx.plan)
      .rows.find(row => row.id === cardId);
    assert.equal(facility.overLimit, overLimit, 'the page authority matches the invented position');
    assert.equal(facility.available, room);

    const packet = buildPacket({ data, periods, questionsMarkdown: '', env: {}, now: payload.fetchedAt });
    const answer = packet.current.debts.facilities.find(row => row.id === cardId);
    assert.equal(answer.available, facility.available);
    assert.equal(answer.overLimit, facility.overLimit, 'the assistant preserves the facility verdict');
    if (posted === null) {
      assert.equal(facility.used, null, 'an unknown balance has no known credit used');
      assert.equal(answer.balanceUnknown, true, 'the assistant is told the balance could not be read');
      assert.equal(packet.current.debts.totalAvailableCredit, null, 'total credit left is unknown, not the limit');
      assert.ok(packet.uncertainty.staleOrManualAccounts.some(row => row.id === cardId && row.kind === 'unknown-balance'),
        'the assistant names the card whose balance is unknown');
    }
  }
}

module.exports = { proveAssistantCardLimit };

if (require.main === module) {
  proveAssistantCardLimit().catch(error => { console.error(error); process.exitCode = 1; });
}
