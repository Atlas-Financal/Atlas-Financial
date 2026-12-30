'use strict';

const assert = require('node:assert/strict');
const History = require('../../scripts/private-period-history');
const Pg = require('../../scripts/private-period-history-postgres');
const Read = require('../../scripts/period-history-read');
const { input, START, NEXT } = require('../fixtures/private-period-history-input');
const { loadHeldStackPage } = require('../lib/budget-page-harness');

async function proveHeldBalanceAfterDeductions() {
  const raw = input({ day: '2030-02-16', kind: 'closing', periodStart: START });
  const at = raw.capturedAt;
  delete raw.capturedAt;
  delete raw.kind;
  delete raw.periodStart;
  const close = Pg.project(History.captureClosing(raw, { now: () => new Date(at) }));
  close.content.closingState = 'complete-at-capture';
  close.revisionId = 'invented-close';
  const published = close.content.publication;
  assert.equal(typeof published.predictedEndingBalance, 'number');
  const original = await loadHeldStackPage(raw.data, [close]);
  assert.equal(original.selectedKey(), START);
  assert.match(original.blockHtml('waterfall'), /data-saved-close/);

  // An invented admitted correction has a different named closing balance.
  // The old prediction and its storage are not themselves revised.
  const correction = { revisionId: 'invented-correction', content: {
    ...close.content, kind: 'actual-correction', reason: History.PAYDAY_TRANSFER_CORRECTION,
    provenance: { ...close.content.provenance, fetchedAt: '2030-02-16T22:00:00.000Z' },
    publication: { balanceAfterDeductions: 73.21, balanceAfterDeductionsTrust: 'calculated', paydayTransferDate: NEXT },
  } };
  assert.notEqual(published.predictedEndingBalance, 73.21);
  const rows = [close, correction];
  const ready = Promise.withResolvers();
  const read = Read.create({ env: { [Read.FLAG]: 'on' }, log: ready.resolve,
    openStore: async () => ({
      async read(query) { return query?.revisionId ? rows.find(row => row.revisionId === query.revisionId)
        : rows.map(row => ({ revisionId: row.revisionId, kind: row.content.kind, period: row.content.period })); },
      async retire() {},
    }) });
  read.withHistory(raw.data);
  await ready.promise;
  const history = read.withHistory(raw.data).periodHistory;
  assert.equal(history[0].content.publication.predictedEndingBalance, published.predictedEndingBalance);
  assert.deepEqual(history[0].content.publication.closeStackSurplus, published.closeStackSurplus,
    'the archived Stack Surplus belongs to the original close and stays unchanged');
  const page = await loadHeldStackPage(raw.data, history);
  assert.equal(page.selectedKey(), START);
  const html = page.blockHtml('waterfall');
  assert.equal(page.context().recommendation.payPeriodViews.find(view => view.start === START).balanceAfterDeductions, 73.21,
    'the drawn period holds the corrected balance to the cent; the page prints it in whole dollars');
  assert.match(html, /data-budget-result-amount>\$73<\/span>/,
    'the restored header prints the proof for Balance After Deductions, not its old prediction');
  assert.match(html, /Balance After Deductions<\/span><span class="n">\$73<\/span>/,
    'the detail summary uses the same separate balance');
}

module.exports = { proveHeldBalanceAfterDeductions };
if (require.main === module) proveHeldBalanceAfterDeductions().catch(error => { console.error(error); process.exitCode = 1; });
