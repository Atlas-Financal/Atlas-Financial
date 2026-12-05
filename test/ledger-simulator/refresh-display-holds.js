'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { isMainThread } = require('node:worker_threads');
const Fixture = require('../fixtures/budget-surface-data');
const Helpers = require('../test-server-observation-memory');
const { providerPayload } = require('./early-employer-picture');
const oldAt = '2026-08-20T15:00:00.000Z';
const planHold = 'operating-plan-unavailable', cardHold = 'card-purchase-coverage-unconfirmed';

// Only the test server and its workers receive this preload. All source files used as inputs are invented.
if (process.env.ATLAS_SYNTHETIC_OBSERVATION_PRELOAD === '1') {
  const root = path.resolve(__dirname, '../..');
  const files = new Map([
    [path.join(root, 'docs/connectivity/transaction-identity.json'), JSON.stringify(Fixture.identity)],
    [path.join(root, 'public/periods.json'), '{"monthly":[]}'],
    [path.join(root, 'docs/01_OPEN_QUESTIONS.md'), ''],
  ]);
  const read = fs.readFileSync;
  fs.readFileSync = (file, ...args) => {
    const text = typeof file === 'string' ? files.get(path.resolve(file)) : undefined;
    return text === undefined ? read(file, ...args) : args[0] ? text : Buffer.from(text);
  };
  if (isMainThread) {
    const Pictures = require('../../scripts/retained-picture-store');
    const create = Pictures.create;
    const context = { accountMap: { ...Fixture.map, scope: 'live' },
      categoryMapping: Fixture.canonical().plan.budget.categories.map(({ id, from, class: kind }) => ({ id, from, class: kind })) };
    const record = Pictures.encode({ context, householdAccountId: '501', lastBudgetAccountId: '501',
      credentialSource: 'env', checkedAt: oldAt, data: Fixture.served() });
    assert.ok(record);
    Pictures.create = options => {
      const store = create({ ...options, open: async () => ({ readPicture: async () => record }) });
      return { ...store, ready: (_env, ctx) => store.ready({ [Pictures.FLAG]: 'on', [Pictures.URL_ENV]: 'invented' }, ctx) };
    };
  }
}

async function proveRefreshDisplayHolds() {
  const mock = await Helpers.provider({ accountId: 501 });
  let site;
  try {
    site = await Helpers.atlas(mock, { preload: __filename });
    const get = async (route, headers) => {
      const res = await fetch(site.base + route, { headers });
      assert.equal(res.status, 200);
      return res.json();
    };
    const packet = () => get('/assistant/current', { authorization: 'Bearer ' + Helpers.TOKEN });
    const browser = async () => {
      const response = await Helpers.settledBrowserPage(site, true);
      assert.equal(response.status, 200);
      return response.json();
    };
    let retained;
    for (const [early, card, expected] of [[true, false, [planHold]], [false, true, [cardHold]], [true, true, [planHold, cardHold]]]) {
      const payload = providerPayload(early);
      if (card) {
        const purchase = { ...payload.transactions[2], id: 92101, account_id: 2001,
          date: Fixture.AS_OF, amount: 47, payee: 'Invented purchase' };
        payload.transactions.push(purchase, { ...purchase, id: 92102, is_pending: true, status: 'pending' });
      }
      payload.accounts[0].balance += 777;
      mock.payload(payload);
      const { metadata } = await packet();
      const receipt = metadata.freshness.retainedRefresh;
      if (!early && card) {
        assert.equal(metadata.sourceCheck.qualified, true, 'the card hold did not invalidate the source');
        assert.equal(receipt, undefined);
        const shown = await browser();
        assert.equal(shown.liveOverlay.scopedCardRefresh, true);
        assert.equal(shown.liveOverlay.retainedRefresh, undefined);
        assert.equal(shown.plan.startingCash.breakdown.find(row => row.id === 'chequing-a').value, 1215 + 777,
          'the card-only hold cannot retain the earlier opening');
        continue;
      }
      assert.equal(metadata.sourceCheck.reason, 'reconciliation-not-ready');
      assert.equal(receipt.observedAt, oldAt, 'the first rejected read must rehydrate the saved picture');
      assert.equal(receipt.attempt.checkedAt, Helpers.CLOCK);
      assert.equal(receipt.attempt.reason, 'current-plan-withheld');
      assert.equal(receipt.attempt.qualified, false);
      assert.deepEqual(receipt.attempt.displayHolds, expected);
      const shown = await browser();
      assert.equal(shown.plan.startingCash.breakdown.find(row => row.id === 'chequing-a').value, 1215,
        'the saved opening excludes the extra cash in each current candidate');
      if (retained) {
        assert.deepEqual(shown.plan, retained.plan);
        assert.deepEqual(shown.debts, retained.debts);
        assert.deepEqual(shown.liveOverlay.currentPeriodActuals, retained.liveOverlay.currentPeriodActuals);
      }
      assert.ok(!Object.hasOwn(shown.liveOverlay.retainedRefresh.attempt, 'displayHolds'));
      retained = shown;
    }
    // Try to inject a reason and candidate data from both sides of the rehydrated receipt.
    const incoming = retained.liveOverlay.retainedRefresh.attempt;
    incoming.displayHolds = ['invented-extra'];
    incoming.candidate = { text: 'invented-extra' };
    const check = { ...incoming, retained: true, displayHolds: [planHold, 'invented-extra', { code: cardHold }, planHold] };
    const metadataFor = overrides => require('../../scripts/assistant-packet').buildPacket({
      data: retained, periods: { monthly: [] }, questionsMarkdown: '', env: {}, now: Helpers.CLOCK,
      sourceCheck: { check: { ...check, ...overrides }, attemptedAt: incoming.attemptedAt },
    }).metadata;
    const clean = metadataFor({});
    assert.deepEqual(clean.freshness.retainedRefresh.attempt.displayHolds, [planHold]);
    assert.ok(!JSON.stringify(clean).includes('invented-extra'));
    for (const overrides of [{ attemptedAt: oldAt }, { qualified: true }, { displayHolds: 'invented-extra' }]) {
      assert.ok(!Object.hasOwn(metadataFor(overrides).freshness.retainedRefresh.attempt, 'displayHolds'));
    }
    assert.deepEqual(incoming.displayHolds, ['invented-extra'], 'projection leaves its input alone');

    mock.mode('failure');
    const failed = await packet();
    assert.ok(!Object.hasOwn(failed.metadata.freshness.retainedRefresh.attempt, 'displayHolds'));
    mock.mode('ok');
    mock.payload(providerPayload(false));
    const qualified = await packet();
    assert.equal(qualified.metadata.sourceCheck.qualified, true);
    assert.equal(qualified.metadata.freshness.retainedRefresh, undefined);
  } finally {
    await site?.close();
    await mock.close();
  }
}
module.exports = { proveRefreshDisplayHolds };
