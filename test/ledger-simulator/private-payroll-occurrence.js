'use strict';

// #1713 — opt-in native occurrence only, from the provider read to the served
// Budget. Values, identifiers and item descriptions below are all invented.
const assert = require('node:assert/strict');
const H = require('../acceptance/harness');
const O = require('../../scripts/provider-observe');
const Live = require('../../scripts/live-plan');
const Memory = require('../../scripts/server-observation-memory');
const { provider } = require('../test-server-observation-memory');
const { loadStackPage } = require('../lib/budget-page-harness');

const NAME = 'Invented Orchard Schedule';
const ITEM = 7840201;
const PREVIOUS = '2026-10-09', DUE = '2026-10-23', POSTING = '2026-10-22';
const POSTED_AT = POSTING + 'T19:00:00.000Z';
const EARLY_ID = 7840211;
const EXTRA_ID = 7840212;
const MARK = 'early pay for scheduled payday ' + DUE;
const NOTICE = 'Early deposit to confirm';

function reviewedItem({ id = ITEM, description = NAME, status = 'reviewed', dates = [DUE], found = [EARLY_ID] } = {}) {
  return { id, description, status, transaction_criteria: {
    granularity: 'week', quantity: 2, anchor_date: PREVIOUS, start_date: PREVIOUS, end_date: null,
    payee: null, amount: '-1400.0000', currency: 'cad', plaid_account_id: null, manual_account_id: null,
  }, overrides: {}, matches: {
    expected_occurrence_dates: dates, missing_transaction_dates: [],
    found_transactions: found.map(transaction_id => ({ date: POSTING, transaction_id })),
  }, created_by: 1, created_at: '2026-10-01T00:00:00Z', updated_at: '2026-10-01T00:00:00Z', source: 'manual' };
}

function world({ native = true, raw = {}, payee, extra = false } = {}) {
  const w = H.baseWorld(POSTING);
  w.windowStart = '2026-10-01';
  w.transactions = [
    H.lm({ id: 7840210, date: PREVIOUS, amount: -1400, category: 'Payroll', account: 'chequing-a', payee: 'Invented employer' }),
    H.lm({ id: EARLY_ID, date: POSTING, amount: -1375, category: 'Payroll', account: 'chequing-a',
      payee: payee || 'Invented employer', raw: { ...(native ? { recurring_id: ITEM } : {}), ...raw } }),
  ];
  if (extra) w.transactions.push(H.lm({ id: EXTRA_ID, date: POSTING, amount: -1375, category: 'Payroll',
    account: 'chequing-a', payee: 'Invented employer' }));
  w.identityRules[0].earlyPayrollNote = true;
  H.productionOpening(w);
  return w;
}

function observation(w, payload) {
  return Live.fromObservation({ data: H.canonicalOf(w, H.planOf(w)), payload,
    accountMap: H.accountMapOf(w), identity: H.identityOf(w) });
}
const payrollAt = result => result.data.liveOverlay.currentPeriodActuals.representedActuals
  .filter(row => row.id === 'payroll' && row.date === DUE);

async function provePrivatePayrollOccurrence() {
  const mock = await provider();
  try {
    const read = async (w, items, name = NAME) => {
      const raw = H.rawPayload(w);
      mock.payload({ ...raw, accounts: raw.plaid_accounts, recurringItems: items });
      return O.fetchLunchMoneyLive('SYNTHETIC-LEDGER-ONLY', POSTED_AT, 21, { env: {
        ATLAS_LUNCHMONEY_API_BASE: mock.base, ATLAS_LUNCHMONEY_PAYROLL_RECURRING_ITEM_NAME: name,
      } });
    };
    const w = world({ payee: 'Invented revised payroll descriptor' });
    const payload = await read(w, [reviewedItem()]);
    const result = observation(w, payload);
    assert.ifError(result.error);
    assert.deepEqual(payrollAt(result).map(row => [row.postedOn, row.actual, row.occurrenceLink]),
      [[POSTING, -1375, 'provider-matched']], 'provider evidence settles only the named upcoming payday at actual');
    assert.equal(result.data.liveOverlay.operatingPlan, 'live');
    const packet = result.data.liveOverlay.currentPeriodActuals;
    const previousDay = O.observe({ provider: 'lunchmoney', payload, accountMap: H.accountMapOf(w),
      data: H.canonicalOf(w, H.planOf(w)), identity: H.identityOf(w), asOf: '2026-10-21', fetchedAt: POSTED_AT });
    assert.deepEqual(previousDay.currentPeriodActuals.representedActuals.filter(row => row.id === 'payroll' && row.date === DUE),
      [], 'an earlier observation cutoff never borrows a posting from the next day');
    assert.doesNotMatch(JSON.stringify(result.data), /Invented Orchard Schedule|7840201|7840211/,
      'the item description and native identifiers do not leak into served data');
    const replay = Memory.sourceInputs(payload);
    assert.doesNotMatch(JSON.stringify(replay), /Invented Orchard Schedule/, 'the name does not survive replay projection');
    assert.deepEqual(observation(w, replay).data.liveOverlay.currentPeriodActuals, packet, 'source replay cannot undo proven pay');
    const page = await loadStackPage({ data: result.data });
    assert.equal(page.status(), 'rendered');
    assert.equal(page.selectPeriod(DUE), DUE);
    const view = page.context().recommendation.payPeriodViews.find(row => row.start === DUE);
    assert.equal(view.income.find(row => row.id === 'payroll')?.status, 'received');
    assert.equal(view.stackSummary.income.total.amount, 1375, 'the upcoming period never counts a scheduled and actual pay');
    assert.doesNotMatch(page.blockHtml('waterfall'), new RegExp(NOTICE));

    for (const [label, candidate, items, name] of [
      ['setting absent', world(), [reviewedItem()], ''],
      ['setting lookalike', world(), [reviewedItem()], 'invented orchard schedule'],
      ['ambiguous name', world(), [reviewedItem(), reviewedItem({ id: ITEM + 1, found: [], dates: [] })], NAME],
      ['no provider occurrence', world(), [reviewedItem({ found: [], dates: [] })], NAME],
      ['recurring row claims another item', world({ raw: { recurring_id: ITEM + 1 } }), [reviewedItem()], NAME],
      ['two provider items claim receipt', world(), [reviewedItem(), reviewedItem({ id: ITEM + 1, description: 'Invented other' })], NAME],
      ['two receipts claim one payday', world({ extra: true }), [reviewedItem({ found: [EARLY_ID, EXTRA_ID] })], NAME],
      ['one receipt claims two paydays', world(), [reviewedItem({ found: [EARLY_ID, EARLY_ID], dates: [DUE, '2026-11-06'] })], NAME],
      ['pending', world({ raw: { is_pending: true } }), [reviewedItem()], NAME],
      ['conflicting exact dated mark', world({ raw: { notes: 'early pay for scheduled payday 2026-11-06' } }), [reviewedItem()], NAME],
    ]) {
      const asRead = await read(candidate, items, name);
      assert.deepEqual(payrollAt(observation(candidate, asRead)), [], label + ' cannot confirm that payday');
    }
    const marked = world({ native: false, raw: { notes: MARK } });
    const markedResult = observation(marked, await read(marked, [reviewedItem({ found: [], dates: [] })]));
    assert.deepEqual(payrollAt(markedResult).map(row => [row.postedOn, row.actual]), [[POSTING, -1375]],
      'the existing exact dated mark still works with the new selector enabled');
    const both = world({ extra: true });
    const bothResult = observation(both, await read(both, [reviewedItem()]));
    assert.deepEqual(payrollAt(bothResult).map(row => row.actual), [-1375],
      'the unlinked lookalike does not settle alongside the native receipt');
    assert.equal(bothResult.data.liveOverlay.currentPeriodActuals.representedActuals
      .filter(row => row.id === 'payroll' && row.date > DUE).length, 0, 'an unknown extra never consumes a later payday');
  } finally {
    await mock.close();
  }
}

module.exports = { provePrivatePayrollOccurrence };
if (require.main === module) provePrivatePayrollOccurrence().then(() => {
  console.log('PASS private payroll occurrence (#1713)');
}, error => { console.error(error); process.exitCode = 1; });
