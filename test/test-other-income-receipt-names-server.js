'use strict';
// Other income receipt names: the ACTUAL authenticated server response bytes (invented data only).
//   The observer really produces an identity candidate for an income-flagged named credit, yet:
//   - the warm direct retained.data replay (X-Atlas-Observation-Source: memory) carries only the document's final scoped list;
//   - the retained page after a failed Refresh, and a restored or withheld view, replay no identity;
//   - a held row, a refund credit and a general row never disclose a name, a note or the list key.
const assert = require('node:assert/strict');
const { provider, atlas, settledBrowserPage } = require('./test-server-observation-memory');
const Fixture = require('./fixtures/budget-surface-data');
const O = require('../scripts/provider-observe');
const Live = require('../scripts/live-plan');

const NAME = 'Invented gift giver', NOTE = 'Invented gift', REFUND = 'Invented refund shop';
const leaks = text => [NAME, NOTE, REFUND, 'otherIncomeReceipts'].filter(s => text.includes(s));

(async () => {
  const payload = { ...Fixture.payload(), tags: [] };
  payload.categories = payload.categories.concat([{ id: 9701, name: 'Invented windfall', is_income: true }]);
  const tx = (id, date, amount, payee, category_id, notes) => ({ id, account_id: 1001, date, amount, currency: 'cad', payee,
    category_id, is_pending: false, status: 'cleared', ...(notes ? { notes } : {}) });
  payload.transactions = payload.transactions.concat([
    tx(92901, '2026-08-17', -300, NAME, 9701, 'item: ' + NOTE), tx(92902, '2026-08-17', -45, REFUND, 11)]);

  // 1. The observer really holds a candidate for the income-flagged named credit (so the absence below is scoping, not luck).
  const saved = [O.loadLiveAccountMap, O.resolveLiveCredential, O.fetchLunchMoneyLive];
  O.loadLiveAccountMap = () => structuredClone(Fixture.map);
  O.resolveLiveCredential = async () => ({ token: 'SYNTHETIC-OFFLINE-NOT-A-CREDENTIAL', source: 'env' });
  O.fetchLunchMoneyLive = async () => structuredClone(payload);
  let candidate = null;
  const observe = O.observe;
  const spy = (...args) => { const report = observe.apply(O, args); candidate = report && report.otherIncomeReceipts || candidate; return report; };
  O.observe = Object.assign(spy, observe);
  let direct;
  try {
    direct = await Live.applyForServer(Fixture.canonical(), { ATLAS_LIVE_OVERLAY: 'live' }, {});
    assert.ok(direct && direct.liveOverlay && direct.liveOverlay.applied === true, 'live overlay applied');
    assert.ok(Array.isArray(candidate) && candidate.some(e => e.name === NAME && e.note === NOTE), 'observer produced the candidate');
    assert.ok(!candidate.some(e => e.name === REFUND), 'a refund credit is never a candidate');
    assert.deepEqual(leaks(JSON.stringify(direct)), [], 'the unscoped candidate never reaches the live overlay when no counted receipt matches');
  } finally { [O.loadLiveAccountMap, O.resolveLiveCredential, O.fetchLunchMoneyLive] = saved; O.observe = observe; }

  // 2. Real server bytes.
  const mock = await provider({ accountId: 424242 });
  mock.payload(payload);
  const app = await atlas(mock);
  try {
    const first = await settledBrowserPage(app);
    assert.equal(first.status, 200);
    assert.deepEqual(leaks(await first.text()), [], 'settled first response');
    const warm = await fetch(app.base + '/data.json', { headers: { cookie: app.cookie } });
    assert.equal(warm.status, 200);
    assert.equal(warm.headers.get('X-Atlas-Observation-Source'), 'memory', 'warm direct retained.data branch');
    assert.deepEqual(leaks(await warm.text()), [], 'warm direct retained replay bytes');
    mock.mode('failure');
    const retained = await settledBrowserPage(app, true);
    assert.equal(retained.status, 200);
    assert.deepEqual(leaks(await retained.text()), [], 'retained page after a failed Refresh bytes');
  } finally { await app.close(); await mock.close(); }

  // 3. Restored and withheld views, helper level on the same real publication.
  const publication = direct;
  {
    const attempt = { source: 'provider', qualified: false };
    assert.deepEqual(leaks(JSON.stringify(Live.withoutCompleteRefresh(structuredClone(publication)))), []);
    assert.deepEqual(leaks(JSON.stringify(Live.withLatestCompleteRefresh({ data: structuredClone(publication), checkedAt: '2026-08-17T00:00:00Z' }, attempt))), []);
  }
  console.log('PASS test-other-income-receipt-names-server');
})().catch(e => { console.error(e); process.exit(1); });
