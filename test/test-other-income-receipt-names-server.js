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
const H = require('./acceptance/harness');
const F = require('../public/forecast.js');
const Pictures = require('../scripts/retained-picture-store');

const NAME = 'Invented gift giver', NOTE = 'Invented gift', REFUND = 'Invented refund shop';
// The refund is a line of the Budget list: its own row says who sent it (refundName), and nothing else may.
const leaks = text => [NAME, NOTE, REFUND, 'otherIncomeReceipts'].filter(s => text.split('"refundName":"' + REFUND + '"').join('').includes(s));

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

  // 2b. POSITIVE: a counted receipt really had text in a fresh qualified response, then warm replay and failed-refresh retention.
  {
    const w = H.baseWorld();
    w.categories.push({ id: 120, name: 'Windfall', is_income: true });
    w.transactions = [
      H.lm({ date: '2026-10-09', amount: -1400, category: 'Payroll', account: 'chequing-a', payee: 'Invented employer' }),
      H.lm({ date: '2026-10-12', amount: -300, category: 120, account: 'chequing-a', payee: NAME, notes: 'item: ' + NOTE }),
    ];
    H.productionOpening(w);
    const raw = H.rawPayload(w);
    const positive = await provider({ accountId: 424242 });
    positive.payload({ accounts: raw.plaid_accounts, categories: raw.categories, tags: raw.tags || [], transactions: raw.transactions });
    const clock = w.asOf + 'T18:00:00.000Z';
    const site = await atlas(positive, { canonical: H.canonicalOf(w, H.planOf(w)), env: {
      ATLAS_LIVE_OVERLAY_NOW: clock, ATLAS_SYNTHETIC_OBSERVATION_IDENTITY: JSON.stringify(H.identityOf(w)),
      ATLAS_PROVIDER_ACCOUNT_MAP_JSON: JSON.stringify({ ...H.accountMapOf(w), scope: 'live' }) } });
    const header = (response, name) => response.headers.get('X-Atlas-Observation-' + name);
    try {
      // Fresh and qualified, established by evidence rather than by the memory header: a full provider read happened for
      // this open, the evidence qualifies at the provider's own check time, the overlay is applied and is not a retained one.
      const before = positive.calls.length;
      const fresh = await settledBrowserPage(site);
      const freshText = await fresh.text(), freshData = JSON.parse(freshText);
      assert.ok(positive.calls.length - before >= 1, 'a real provider read produced this publication');
      assert.equal(header(fresh, 'Qualified'), 'true');
      assert.equal(header(fresh, 'Checked-At'), clock);
      assert.equal(freshData.liveOverlay.applied, true);
      assert.equal(freshData.liveOverlay.retainedRefresh, undefined, 'not a retained refresh');
      const receipts = freshData.liveOverlay.otherIncomeReceipts;
      assert.ok(Array.isArray(receipts) && receipts.length === 1 && receipts[0].name === NAME && receipts[0].note === NOTE,
        'the counted receipt had its text in the fresh qualified response');
      const current = F.recommend(freshData.plan, freshData.meta.asOf, F.budgetRecommendInputs(freshData, { periods: null }))
        .payPeriodViews.find(p => p.timelineRole === 'current');
      const item = current.stackSummary.income.other.items.find(i => i.name === NAME);
      assert.ok(item && item.note === NOTE && item.counted === 300, 'it is published as a counted receipt on the page');
      // Warm direct replay of that same populated source: no provider read, same document, same final scoped list, nothing more.
      const mark = positive.calls.length;
      const warm = await fetch(site.base + '/data.json', { headers: { cookie: site.cookie } });
      const warmText = await warm.text();
      assert.equal(positive.calls.length, mark, 'warm replay performs no provider read');
      assert.equal(header(warm, 'Source'), 'memory');
      assert.equal(header(warm, 'Checked-At'), clock, 'same evidence as the fresh response');
      assert.equal(warmText, freshText, 'warm replay is exactly the fresh qualified document');
      // Failed Refresh over that same populated source: retained, not qualified, and nothing identifying.
      positive.mode('failure');
      const failed = await settledBrowserPage(site, true);
      const failedText = await failed.text(), failedData = JSON.parse(failedText);
      assert.equal(header(failed, 'Qualified'), 'false');
      assert.ok(failedData.liveOverlay.retainedRefresh, 'served as a retained refresh');
      assert.deepEqual(leaks(failedText), [], 'retained reply bytes');
      const again = await fetch(site.base + '/data.json', { headers: { cookie: site.cookie } });
      assert.deepEqual(leaks(await again.text()), [], 'the next reply bytes');
      // Restored: the saved picture of the fresh document and the withheld/retained views of it carry no identity.
      const picture = { context: { accountMap: { invented: true }, categoryMapping: [] }, householdAccountId: 7, lastBudgetAccountId: 7,
        credentialSource: 'env', checkedAt: clock, data: structuredClone(freshData) };
      const saved = Pictures.encode(picture);
      assert.deepEqual(leaks(saved), [], 'saved picture text');
      const injected = JSON.parse(saved); injected.picture.data.liveOverlay.otherIncomeReceipts = [{ id: 'x', name: NAME, note: NOTE }];
      const restored = Pictures.decode(JSON.stringify(injected));
      assert.ok(restored, 'the picture restores');
      assert.deepEqual(leaks(JSON.stringify(restored)), [], 'restored saved picture');
      assert.deepEqual(leaks(JSON.stringify(Live.withoutCompleteRefresh(structuredClone(freshData)))), [], 'withheld view');
      assert.deepEqual(leaks(JSON.stringify(Live.withLatestCompleteRefresh({ data: structuredClone(freshData), checkedAt: clock },
        { source: 'provider', qualified: false }))), [], 'retained view');
    } finally { await site.close(); await positive.close(); }
  }

  // 3. Restored and withheld views, helper level on the same real publication.
  const publication = direct;
  {
    const attempt = { source: 'provider', qualified: false };
    assert.deepEqual(leaks(JSON.stringify(Live.withoutCompleteRefresh(structuredClone(publication)))), []);
    assert.deepEqual(leaks(JSON.stringify(Live.withLatestCompleteRefresh({ data: structuredClone(publication), checkedAt: '2026-08-17T00:00:00Z' }, attempt))), []);
  }
  console.log('PASS test-other-income-receipt-names-server');
})().catch(e => { console.error(e); process.exit(1); });
