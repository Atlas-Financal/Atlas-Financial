'use strict';

// A completed period with no saved close (#1704, OD-045): its Stack surplus is the period's latest
// recorded baseline snapshot with its date, at most estimated; never today's plan redrawn as history; unavailable only
// when nothing was ever recorded. Saved closes, current and future periods, and periods with complete actuals keep
// their existing figures. Invented data and invented dates only; every expected figure is written by hand.
const assert = require('node:assert/strict');
const { create } = require('../../scripts/period-history-read');
const { START, END, NEXT, input } = require('../fixtures/private-period-history-input');
const { fundingHistorical } = require('../fixtures/budget-surface-data');
const { loadStackPage } = require('../lib/budget-page-harness');
const Packet = require('../../scripts/assistant-packet');

const OLDER = '2030-01-18';
const OLDER_END = '2030-01-31';
const FUTURE = '2030-03-01';
const close = {
  schema: 'atlas-private-period-history-projection/v1',
  capturedAt: '2030-02-15T18:00:00Z',
  content: {
    period: { start: START, end: END }, kind: 'closing', closingState: 'complete-at-capture',
    publication: {
      incomeTotal: 123, incomeTrust: 'calculated',
      income: [{ id: 'payroll', label: 'Invented income', date: START, amount: 123 }], bills: [],
    },
  },
};
const baseline = (capturedAt, amount, trust, kind = 'original', start = OLDER, end = OLDER_END) => ({
  schema: close.schema, capturedAt,
  content: { period: { start, end }, kind, publication: { balanceAfterDeductions: amount, balanceAfterDeductionsTrust: trust } },
});

async function archiveResponses(data, records) {
  let readCompleted;
  const completed = new Promise(resolve => { readCompleted = resolve; });
  const reader = create({
    env: { ATLAS_PERIOD_HISTORY_CAPTURE: 'on' },
    gate: { tryAcquire: () => () => {} },
    openStore: async () => ({
      read: async query => query ? records[query.revisionId]
        : records.map(({ content }, revisionId) => ({ kind: content.kind, revisionId })),
    }),
    log: readCompleted,
  });
  const cold = reader.withHistory(data);
  assert.equal(cold.periodHistoryStatus?.status, 'unavailable');
  await completed;
  const loaded = reader.withHistory(data);
  assert.equal(loaded.periodHistoryStatus, undefined);
  assert.equal(loaded.periodHistory?.length, records.length);
  return { cold, loaded };
}

async function read(packet, key) {
  const page = await loadStackPage({ data: packet });
  assert.equal(page.status(), 'rendered');
  assert.equal(page.selectPeriod(key), key);
  const chip = new RegExp('<button[^>]+data-stack-period="' + key + '"[^>]*>([\\s\\S]*?)</button>').exec(page.blockHtml('timeline'))?.[1];
  assert.ok(chip, 'timeline chip for ' + key);
  const view = page.context().recommendation.payPeriodViews.find(row => row.start === key);
  return { page, chip, view, waterfall: page.blockHtml('waterfall') };
}

async function provePastPeriodSurplusLastKnown() {
  const { data } = input({ day: '2030-02-20' });
  const { cold, loaded: empty } = await archiveResponses(data, []);

  // Nothing ever recorded: unavailable, a dash, never today's $200 scheduled pay. Cold (unreadable) stays unavailable.
  for (const [name, packet] of [['loading', cold], ['empty', empty]]) {
    const { chip, view, waterfall } = await read(packet, OLDER);
    assert.match(chip, /aria-label="not available">—<\/span>/, name + ': dash chip');
    assert.equal(view.stackSummary?.surplus?.amount ?? null, null, name + ': no amount');
    assert.doesNotMatch(waterfall, /wf-asof/, name + ': no as-of note without a snapshot');
  }
  const emptyView = (await read(empty, OLDER)).view;
  assert.equal(emptyView.stackSummary.surplus.trust, 'unavailable', 'an empty archive: unavailable');

  // A recorded snapshot, beside a saved close for another period. The later baseline wins, dated, estimated.
  const records = [baseline('2030-01-31T17:00:00Z', 75, 'calculated'), baseline('2030-01-31T18:00:00Z', 60, 'calculated', 'plan-amendment'), close];
  const { loaded: mixed } = await archiveResponses(data, records);
  const snap = await read(mixed, OLDER);
  const surplus = snap.view.stackSummary.surplus;
  assert.equal(surplus.amount, 60, 'the latest recorded snapshot');
  assert.equal(surplus.trust, 'estimated', 'a calculated record is shown no stronger than estimated');
  assert.equal(surplus.terms, null, 'a snapshot has no formula');
  assert.equal(surplus.asOf, '2030-01-31');
  assert.equal(surplus.basis, 'last-recorded-snapshot');
  assert.match(snap.chip, />\+\$60<\/span>/, 'the chip prints the snapshot');
  assert.match(snap.waterfall,
    /data-source="stackSummary\.surplus\.amount">\+\$60<\/span><span class="wf-asof" data-source="stackSummary\.surplus\.asOf">As of Jan 31<\/span>/,
    'the waterfall prints the snapshot with the date it was recorded');
  assert.doesNotMatch(snap.chip + /data-row="surplus"[\s\S]*/.exec(snap.waterfall)[0], /\$200\b/, 'never today\'s scheduled pay as the surplus');

  // Nothing else on a snapshot period is today's rebuild: every row above the total reads a dash, so nothing printed for
  // the period adds up to something else. The as-of date stays with the total.
  const rows = /^[\s\S]*?(?=<div class="wf-slab)/.exec(snap.waterfall)[0];
  assert.doesNotMatch(rows, /\$\d/, 'no amount from today\'s plan beside the snapshot');
  assert.equal((rows.match(/class="wf-dash"/g) || []).length, 8, 'both income rows, Other, Total, Bills, Budget, Mortgage and Credit each read a dash');
  assert.doesNotMatch(rows, /savings-item|Savings items/, 'Savings items has no term on a snapshot period, so it prints no line');
  assert.equal((rows.match(/data-unpublished="true"/g) || []).length, (rows.match(/data-source=/g) || []).length, 'every row is unpublished');

  for (const [amount, printed, label] of [
    [0.49, '+$0.49', 'Surplus after deductions'],
    // D60: “label stays "Surplus after deductions" with negative figure shown”
    // (TL-DECISIONS-OPEN.md:235). AMENDMENTS-EXPORT.md:119 allows using the last known
    // value for planning, and :120 says “Preserve saved history unchanged.”
    // This is the older period's saved estimate: -0.49 dollars = -49 cents, displayed as −$0.49.
    [-0.49, '−$0.49', 'Surplus after deductions'],
    [0, '$0', 'Surplus after deductions'],
  ]) {
    const { loaded } = await archiveResponses(data, [baseline('2030-01-31T18:00:00Z', amount, 'estimated')]);
    const shown = await read(loaded, OLDER);
    assert.equal(shown.view.stackSummary.surplus.amount, amount, 'the snapshot keeps its published amount');
    assert.ok(shown.waterfall.includes(`${label}</div><span`), 'the waterfall uses the ruled surplus heading');
    assert.ok(shown.waterfall.includes(`data-source="stackSummary.surplus.amount">${printed}</span>`),
      'the waterfall prints the exact snapshot amount');
    assert.match(shown.waterfall, /data-source="stackSummary\.surplus\.asOf">As of Jan 31<\/span>/);
    assert.ok(shown.chip.includes(`data-stack-chip-amount>${printed}</span>`), 'the timeline prints the same snapshot amount');
  }

  // A baseline recorded before the period's last day is a plan (above all the opening day's), never how it ended.
  for (const day of [OLDER, '2030-01-30']) {
    const { loaded } = await archiveResponses(data, [baseline(day + 'T18:00:00Z', 75, 'calculated')]);
    const shown = await read(loaded, OLDER);
    assert.equal(shown.view.stackSummary.surplus.amount, null, 'an opening or mid-period plan is not shown: ' + day);
    assert.match(shown.chip, /aria-label="not available">—<\/span>/);
  }
  // A record without a usable figure is no snapshot.
  for (const record of [baseline('2030-01-31T17:00:00Z', 75, 'unknown'), baseline('2030-01-31T17:00:00Z', 75, 'unavailable'),
    baseline('2030-01-31T17:00:00Z', null, 'estimated')]) {
    const { loaded } = await archiveResponses(data, [record]);
    const shown = await read(loaded, OLDER);
    assert.equal(shown.view.stackSummary.surplus.amount, null, 'not a usable snapshot: ' + JSON.stringify(record.content.publication));
    assert.match(shown.chip, /aria-label="not available">—<\/span>/);
  }
  // A snapshot of another period is never borrowed.
  const { loaded: other } = await archiveResponses(data,
    [baseline('2030-01-31T17:00:00Z', 75, 'estimated', 'original', '2030-01-04', '2030-01-17')]);
  assert.equal((await read(other, OLDER)).view.stackSummary.surplus.amount, null, 'a snapshot of another period is never borrowed');

  // Controls: the saved close, the next period and a future period keep their figures.
  const saved = await read(mixed, START);
  assert.match(saved.waterfall, /data-source="stackSummary\.income\.total\.amount">\$123<\/span>/, 'the saved close prints its archived $123');
  assert.doesNotMatch(saved.waterfall, /wf-asof/, 'a saved close is not marked as a snapshot');
  for (const key of [NEXT, FUTURE]) {
    const live = await read(mixed, key);
    assert.match(live.chip, />\+\$120<\/span>/, 'live and future surplus');
    assert.match(live.waterfall, /data-source="stackSummary\.surplus\.amount">\+\$120<\/span>/);
    assert.notEqual(live.view.stackSummary.surplus.basis, 'last-recorded-snapshot');
  }

  // The assistant packet reads only the current and next two periods, so a snapshot cannot differ between page and packet.
  const packet = Packet.buildPacket({ data: mixed, periods: [], questionsMarkdown: '' });
  const totals = packet.forecast?.payPeriodTotals;
  assert.ok(totals && Array.isArray(totals.periods), 'the packet publishes pay-period totals');
  assert.ok(totals.periods.every(period => period.role !== 'past' && period.periodStart >= NEXT.slice(0, 7)),
    'no completed period is in the packet, so the snapshot has no packet twin to differ from');

  // Complete actuals keep their computed surplus, even when a snapshot exists. Without them: the snapshot, else unavailable.
  const { loaded: partial } = await archiveResponses(fundingHistorical('full', 'paid'), []);
  const covered = await read(partial, '2026-07-31');
  assert.equal(covered.view.stackSummary.surplus.amount, null);
  assert.equal(covered.view.stackSummary.surplus.terms, null, 'an unsupported result has no formula');
  assert.equal(covered.view.stackSummary.surplus.deductions.credit, 0, 'an independent zero Credit deduction is still known');
  // Seal 2c prints this past period's known Credit deduction (public/stack-waterfall.js:71,104,172,488).
  assert.match(covered.waterfall, /data-source="stackSummary\.surplus\.deductions\.credit">\$0<\/span>/);
  const withSnapshot = await archiveResponses(fundingHistorical('full', 'paid'),
    [baseline('2026-08-13T18:00:00Z', 321, 'estimated', 'original', '2026-07-31', '2026-08-13')]);
  const dated = await read(withSnapshot.loaded, '2026-07-31');
  assert.equal(dated.view.stackSummary.surplus.amount, 321, 'unsupported actuals show the recorded snapshot');
  assert.doesNotMatch(dated.waterfall, /stackSummary\.surplus\.deductions\.credit">\$/, 'a snapshot period prints no deduction beside it');
  for (const [received, expected, printed] of [[2600, 2428.25, '+$2,428.25'], [171.75, 0, '$0']]) {
    const complete = structuredClone(withSnapshot.loaded);
    const actuals = complete.liveOverlay.currentPeriodActuals;
    actuals.representedActuals.push({ id: 'payroll', date: '2026-07-31', actual: -received, postedOn: '2026-07-31', transactionId: 'history-payroll' });
    actuals.transactions.push({ id: 'history-payroll', date: '2026-07-31', amount: -received, pending: false, categoryLabel: 'Income',
      accountRole: 'household-cash', atlasAccountId: 'chequing-a', displayedPayee: 'Synthetic payroll' });
    const done = await read(complete, '2026-07-31');
    assert.equal(done.view.stackSummary.surplus.amount, expected, 'complete exact-period actuals qualify the surplus over any snapshot');
    assert.notEqual(done.view.stackSummary.surplus.basis, 'last-recorded-snapshot');
    assert.ok(done.waterfall.includes(`data-source="stackSummary.surplus.amount">${printed}</span>`));
  }
}

module.exports = { provePastPeriodSurplusLastKnown };
