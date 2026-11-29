'use strict';

const assert = require('node:assert/strict');
const { create } = require('../../scripts/period-history-read');
const { START, END, NEXT, input } = require('../fixtures/private-period-history-input');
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
        assert.doesNotMatch(chip + blocks, MONEY, name + ': no redrawn amounts for ' + key);
      }
    }
  }
}

module.exports = { provePastPeriodSavedClose };
