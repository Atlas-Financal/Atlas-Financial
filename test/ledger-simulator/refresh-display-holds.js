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
    // The test server's clock is pinned. A reading moves it forward by naming its own time, so no two readings share an instant.
    const { Server } = require('node:http'), { emit } = Server.prototype;
    Server.prototype.emit = function (type, req, ...rest) {
      const now = type === 'request' && req.headers['x-invented-now'];
      if (now) process.env.ATLAS_LIVE_OVERLAY_NOW = now;
      return emit.call(this, type, req, ...rest);
    };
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
    // Evidence is ordered by its check instant (TL s22 ruling 4, scripts/server-observation-memory.js evidenceOlder): each
    // changed reading is checked a minute after the one before it, as a real clock would have it.
    let now = Helpers.CLOCK;
    const packet = () => {
      now = new Date(Date.parse(now) + 60000).toISOString();
      return get('/assistant/current', { authorization: 'Bearer ' + Helpers.TOKEN, 'x-invented-now': now });
    };
    const browser = async () => {
      const response = await Helpers.settledBrowserPage(site, true);
      assert.equal(response.status, 200);
      return response.json();
    };
    let retained, receipts;
    for (const [early, card, expected] of [[true, false, [planHold]], [false, true, [cardHold]], [true, true, [planHold, cardHold]]]) {
      const payload = providerPayload(early, '17:55');
      if (card) {
        const purchase = { ...payload.transactions[2], id: 92101, account_id: 2001,
          date: Fixture.AS_OF, amount: 47, payee: 'Invented purchase' };
        // Two unlinked card rows are two purchases (TL ruling), so they hold nothing. One authorization the bank links to two
        // posted receipts is still a replacement nobody can settle (provider-observe.js, pendingPostedAmbiguous): the card hold.
        const linked = (transaction_id, pending_transaction_id = null) => ({ plaid_metadata: JSON.stringify({ transaction_id, pending_transaction_id }) });
        receipts = [{ ...purchase, ...linked('invented-post-1', 'invented-pend') },
          { ...purchase, id: 92103, ...linked('invented-post-2', 'invented-pend') }];
        payload.transactions.push(...receipts, { ...purchase, id: 92102, is_pending: true, status: 'pending', ...linked('invented-pend') });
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
      assert.equal(receipt.attempt.checkedAt, now);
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
      data: retained, periods: { monthly: [] }, questionsMarkdown: '', env: {}, now,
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
    // Purchases already seen this period stay in the bank's list (TL s22 ruling 3): only the authorization has cleared.
    const cleared = providerPayload(false, '17:55');
    cleared.transactions.push(...receipts);
    mock.payload(cleared);
    const qualified = await packet();
    assert.equal(qualified.metadata.sourceCheck.qualified, true);
    assert.equal(qualified.metadata.freshness.retainedRefresh, undefined);
  } finally {
    await site?.close();
    await mock.close();
  }
}
module.exports = { proveRefreshDisplayHolds };
