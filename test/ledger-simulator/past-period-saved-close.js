'use strict';

const assert = require('node:assert/strict');
const { create } = require('../../scripts/period-history-read');
const { START, END, NEXT, input } = require('../fixtures/private-period-history-input');
const { fundingHistorical } = require('../fixtures/budget-surface-data');
const { loadStackPage } = require('../lib/budget-page-harness');

const OLDER = '2030-01-18';
const FUTURE = '2030-03-01';
const MONEY = /\$[\d,]+/;
const close = {
  schema: 'atlas-private-period-history-projection/v1',
  capturedAt: '2030-02-15T18:00:00Z',
  content: {
    period: { start: START, end: END },
    kind: 'closing',
    closingState: 'complete-at-capture',
    publication: {
      incomeTotal: 123,
      incomeTrust: 'calculated',
      income: [{ id: 'payroll', label: 'Invented income', date: START, amount: 123 }],
      bills: [],
    },
  },
};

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

async function provePastPeriodSavedClose() {
  const { data } = input({ day: '2030-02-20' });
  const { cold, loaded: empty } = await archiveResponses(data, []);
  const original = {
    schema: close.schema,
    capturedAt: '2030-01-18T18:00:00Z',
    content: { period: { start: OLDER, end: '2030-01-31' }, kind: 'original', publication: {} },
  };
  const { loaded: mixed } = await archiveResponses(data, [original, close]);
  for (const [name, packet] of [['loading', cold], ['empty', empty], ['mixed', mixed]]) {
    const page = await loadStackPage({ data: packet });
    assert.equal(page.status(), 'rendered', name);
    for (const key of [OLDER, START, NEXT, FUTURE]) {
      assert.equal(page.selectPeriod(key), key, name + ': selected period');
      const chip = new RegExp('<button[^>]+data-stack-period="' + key + '"[^>]*>([\\s\\S]*?)</button>')
        .exec(page.blockHtml('timeline'))?.[1];
      assert.ok(chip, name + ': rendered timeline chip for ' + key);
      const blocks = ['waterfall', 'cards', 'credit'].map(block => page.blockHtml(block)).join('\n');
      if (key === NEXT || key === FUTURE) {
        // Invented pay of $200 less six budget amounts totalling $80.
        assert.match(chip, />\+\$120<\/span>/, name + ': live and future surplus');
        assert.match(blocks, /data-source="stackSummary\.surplus\.amount">\+\$120<\/span>/,
          name + ': live and future waterfall');
      } else if (key === START && name === 'mixed') {
        assert.match(blocks, /data-source="stackSummary\.income\.total\.amount">\$123<\/span>/,
          'saved total income is the archived $123');
        assert.doesNotMatch(blocks, /\$200\b/, 'saved close does not show today’s $200 scheduled pay');
      } else {
        assert.match(chip, /aria-label="not available">—<\/span>/, name + ': dash for ' + key);
        assert.match(blocks, /data-source="stackSummary\.surplus\.amount" data-unpublished="true"/,
          name + ': withheld surplus in the waterfall');
        if (name === 'loading') assert.doesNotMatch(chip + blocks, MONEY, 'cold history publishes no amounts');
      }
    }
  }

  // This period has a covered grocery debit, a covered zero for restaurants,
  // and a settled bill, but its scheduled $2,600 pay has no received amount.
  // Those rows remain available independently of the closing surplus.
  const { loaded: partial } = await archiveResponses(fundingHistorical('full', 'paid'), []);
  const covered = await loadStackPage({ data: partial });
  assert.equal(covered.selectPeriod('2026-07-31'), '2026-07-31');
  const ctx = covered.context();
  const supported = ctx.recommendation.payPeriodViews.find(view => view.start === '2026-07-31');
  assert.equal(supported.stackSummary.surplus.amount, null);
  assert.equal(supported.stackSummary.surplus.terms, null, 'an unsupported result has no formula');
  assert.equal(supported.stackSummary.surplus.trust, 'unavailable');
  assert.equal(supported.stackSummary.surplus.deductions.credit, 0, 'an independent zero Credit deduction is still known');
  assert.match(covered.blockHtml('waterfall'), /data-source="stackSummary\.surplus\.deductions\.credit">\$0<\/span>/,
    'the independent Credit zero is still shown');
  const sheet = covered.sandbox.StackSheet;
  assert.match(sheet.html(ctx, 'budget:groceries'), /\$47<\/span>/, 'the posted $47.25 grocery debit remains');
  assert.match(sheet.html(ctx, 'budget:restaurants'), /\$0<\/span>/, 'a covered zero prints as zero');
  assert.match(covered.blockHtml('cards'), /data-stack-sheet="bill:historical-service@2026-08-07"[\s\S]*?\$105/,
    'the dated $105 bill remains');

  // One identity-matched posted receipt completes the missing input. The
  // covered deductions are $105 + $47.25 + $19.50 = $171.75, including
  // the case where they consume the entire received amount.
  for (const [received, surplus, printed] of [[2600, 2428.25, '+$2,428'], [171.75, 0, '$0']]) {
    const complete = structuredClone(partial);
    const actuals = complete.liveOverlay.currentPeriodActuals;
    actuals.representedActuals.push({
      id: 'payroll', date: '2026-07-31', actual: -received, postedOn: '2026-07-31', transactionId: 'history-payroll',
    });
    actuals.transactions.push({
      id: 'history-payroll', date: '2026-07-31', amount: -received, pending: false, categoryLabel: 'Income',
      accountRole: 'household-cash', atlasAccountId: 'chequing-a', displayedPayee: 'Synthetic payroll',
    });
    const page = await loadStackPage({ data: complete });
    assert.equal(page.selectPeriod('2026-07-31'), '2026-07-31');
    const view = page.context().recommendation.payPeriodViews.find(row => row.start === '2026-07-31');
    assert.equal(view.stackSummary.surplus.amount, surplus, 'complete exact-period actuals qualify the surplus');
    assert.ok(page.blockHtml('waterfall').includes(`data-source="stackSummary.surplus.amount">${printed}</span>`),
      'the qualified historical surplus is printed');
  }
}

module.exports = { provePastPeriodSavedClose };
