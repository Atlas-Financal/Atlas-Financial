'use strict';

const assert = require('node:assert/strict');
const { loadStackPage } = require('../lib/budget-page-harness');
const { date, world } = require('./household');
const { observation } = require('./replay');

// An invented Bills-to-reserve transfer on the payday morning after a period closes (the same shape as
// payday-transfer-surplus.js). Cents are integers; the journal owns direction and posting state.
function transfer(id, cents, when) {
  const legs = [['bills', cents, 'TO'], ['pool', -cents, 'FR']];
  return { start: when, entries: legs.map(([key, c]) => ({ key, day: when, cents: c })),
    rows: legs.map(([key, c, direction], index) => ({ id: 910000 + id * 2 + index, when, sync: when, key, cents: c,
      pending: false, label: 'Transfer', payee: 'AB' + (100 + id) + ' TFR-' + direction + ' ACCT' })) };
}

// One qualified read in which the period that began on date(0) closed with a posted payday transfer, and the period
// before it (date(-14)) has none, so Forecast can only rebuild it.
async function served(status) {
  const events = [transfer(1, 1234, 14)];
  const input = world(73, 14, events);
  input.payload.fetchedAt = date(14) + 'T18:15:00.000Z';
  const reading = await observation(73, 14, events, null, input);
  assert.ok(reading.qualified);
  const data = reading.data;
  if (status) data.periodHistoryStatus = status;
  return data;
}

const chipOf = (page, start) => {
  const html = page.blockHtml('timeline').split(`data-stack-period="${start}"`)[1];
  assert.ok(html, 'period ' + start + ' is on the timeline');
  return html.split('</button>')[0];
};
const amountOf = chip => (/data-stack-chip-amount>([^<]*)</.exec(chip) || [])[1];

async function open(status) {
  const page = await loadStackPage({ data: await served(status) });
  assert.equal(page.status(), 'rendered');
  return page;
}

// Archive read unavailable: the period with a qualified posted transfer keeps its dated result, and a period Forecast
// could only rebuild stays unavailable. Nothing else about either period is published.
async function proveKeptPastSurplus() {
  const proved = date(0), rebuilt = date(-14);
  const control = await open(null);
  const surplusOf = page => page.context().recommendation.payPeriodViews.find(view => view.start === proved).stackSummary.surplus.amount;
  assert.deepEqual([surplusOf(control), amountOf(chipOf(control, proved))], [12.34, '+$12'], 'control: the archive is readable and the transfer is posted');

  for (const reason of ['history-not-loaded', 'history-read-failed']) {
    const page = await open({ status: 'unavailable', reason });
    const views = page.context().recommendation.payPeriodViews;
    const kept = views.find(view => view.start === proved), other = views.find(view => view.start === rebuilt);
    assert.equal(kept.savedHistoryUnavailable.reason, reason, 'Forecast still marks the archive unavailable');
    assert.deepEqual([surplusOf(page), amountOf(chipOf(page, proved))], [12.34, '+$12'], reason + ': the proved surplus stays on its chip');
    assert.equal(kept.stackSummary.surplus.basis, 'posted-payday-transfer');
    assert.equal(kept.stackSummary.surplus.asOf, date(14), 'and stays dated by its transfer');
    assert.deepEqual(Object.keys(kept.stackSummary), ['surplus'], 'nothing else of the period is published');
    assert.equal(kept.balanceAfterDeductions, undefined);
    assert.match(chipOf(page, rebuilt), /not available/);
    assert.equal(other.stackSummary, undefined, reason + ': a reconstruction is not kept');
    assert.equal(page.selectPeriod(proved), proved);
    assert.match(page.blockHtml('waterfall'), /\+\$12</, 'the selected period prints the kept surplus');
    assert.equal(page.status(), 'rendered');
    assert.equal(page.selectPeriod(rebuilt), rebuilt);
    assert.doesNotMatch(page.blockHtml('waterfall'), /\$\d/, 'the rebuilt period prints no amount');
  }
}

module.exports = { proveKeptPastSurplus };
