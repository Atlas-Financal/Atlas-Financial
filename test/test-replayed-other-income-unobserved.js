'use strict';
// A captured close whose Other income was unobserved never replays as a
// confident $0.00 (#1077 reviewer residual). Invented household only
// (test/fixtures/private-period-history-input.js; cycle Feb 1-14).
//
// The history projection keeps otherIncome.amount (a native null stays null,
// never 0) but not the `unavailable` stamp, and drops the items. The replayed
// period therefore reaches the page as { amount: null }. The page reads a
// null amount (or an explicitly null Other income) as unobserved: Unavailable
// with a note, and never "No income in this period". A captured number,
// including a true 0, still prints as money.
//
// Path: History.captureClosing -> (Forecast's unobserved shape set on the
// captured publication, resealed) -> Pg.project (the served projection) ->
// Forecast.recommend periodHistory replay -> the held Stack view.
// `node test/test-replayed-other-income-unobserved.js`
const assert = require('node:assert/strict');
const F = require('../public/forecast');
const test = require('node:test');
const { loadHeldStackPage } = require('./lib/budget-page-harness');
const History = require('../scripts/private-period-history');
const Pg = require('../scripts/private-period-history-postgres');
const { START, END, NEXT, input } = require('./fixtures/private-period-history-input');

let checks = 0;
const ok = (value, label) => { assert.ok(value, label); checks++; };
const at = raw => { const clean = JSON.parse(JSON.stringify(raw)); const time = clean.capturedAt; delete clean.capturedAt; return [clean, () => new Date(time)]; };
const { digest } = History.contract;
const reseal = candidate => {
  const body = { schema: candidate.schema, capturedAt: candidate.capturedAt, content: candidate.content };
  return { ...body, captureId: digest(body) };
};

// A closing for Feb 1-14, captured on Feb 16.
const lateRaw = input({ day: '2030-02-16', kind: 'closing', periodStart: START });
delete lateRaw.kind; delete lateRaw.periodStart;
const [late, lateNow] = at(lateRaw);
const closing = History.captureClosing(late, { now: lateNow });
ok(closing.content.kind === 'closing' && closing.content.period.start === START, 'a closing is captured for Feb 1-14');
const withOther = otherIncome => {
  const copy = JSON.parse(JSON.stringify(closing));
  copy.content.publication.otherIncome = otherIncome;
  return Pg.project(reseal(copy));
};

const today = input({ day: '2030-02-20', kind: 'first-observed', periodStart: NEXT });
const replay = record => F.recommend(today.data.plan, '2030-02-20', { debts: [], periods: [], periodHistory: [record] })
  .payPeriodViews.find(row => row.start === START && row.end === END);

// Forecast's unobserved shape, as #1077 publishes it, through the projection.
const unobserved = withOther({ amount: null, items: [], unavailable: true });
ok(unobserved.content.publication.otherIncome.amount === null
  && !Object.hasOwn(unobserved.content.publication.otherIncome, 'unavailable'),
'the projection keeps the null amount but drops the stamp (the residual this test covers)');
const past = replay(unobserved);
ok(past && past.capturedClose && past.timelineRole === 'past', 'Feb 1-14 replays as a captured close');
ok(past.otherIncome && past.otherIncome.amount === null && past.otherIncome.unavailable === undefined,
  'the replayed period reaches the page as { amount: null }, with no stamp');
test('the held Stack prints recorded Other income and preserves unknown', async () => {
  for (const [other, named, expected] of [
    [{ amount: null }, true, 'Unavailable'], [{ amount: null }, false, 'Unavailable'],
    [null, true, 'Unavailable'], [{ amount: 0 }, true, '$0.00'], [{ amount: 25 }, true, '$25.00'],
    [{ amount: 0 }, false, null],
  ]) {
    const projected = withOther(other);
    assert.deepEqual(replay(projected).otherIncome, other);
    projected.content.closingState = 'complete-at-capture';
    if (!named) projected.content.publication.income = [];
    const page = await loadHeldStackPage(today.data, [projected]);
    assert.equal(page.status(), 'rendered');
    assert.equal(page.selectedKey(), START);
    const html = page.blockHtml('waterfall');
    const line = /data-other-income-amount>([^<]*)<\/span>/.exec(html)?.[1] ?? null;
    assert.equal(line, expected);
    if (expected === 'Unavailable') {
      // SWITCH2e re-point (WIP-31 refresh): CORE1-r4 R30 (M1) removed the sentence 'Other income is not observed for this period.' and its
      // data-other-income-unobserved marker (owner #2005: no label and no descriptor on the Budget page). The figure assertion above
      // (the row prints 'Unavailable', never a confident $0.00) and the 'No income in this period' refusal below are unchanged.
      assert.doesNotMatch(html, /data-other-income-unobserved|Other income is not observed/);
      assert.doesNotMatch(html, /No income in this period/);
    }
    if (expected === null) assert.match(html, /No income in this period/);
  }
});
