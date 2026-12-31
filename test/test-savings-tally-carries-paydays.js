'use strict';
// #1801 (OD-061/062): a savings item's tagged tally and its purchase list carry
// across pay periods. Before this, after the next payday the provider read
// started at the previous pay period, so it no longer reached back to the
// item's tag start: on a fresh server process the tally was withheld and the
// list went with it, and on a warm process the sheet showed an older retained
// figure that missed a newer tagged purchase.
//
// Now the read reaches back to each active savings link's start (inside the
// existing 120-day cap), so after the payday the tally is known and the list
// shows every tagged purchase since the tag start, on a cold and a warm
// process alike. A household with no savings links reads exactly as before.
// Atlas only reads the tags (rule 17); Forecast stays the only calculator.
//
// Path: invented provider over a loopback GET fake -> the real server entry
// (server-live-refresh serve) -> the served document -> the real Stack page
// scripts and the sheet's own renderer. Invented household only.
// `node test/test-savings-tally-carries-paydays.js`
const assert = require('node:assert/strict');
const F = require('../public/forecast');
const O = require('../scripts/provider-observe');
const H = require('./acceptance/harness');
const Mock = require('./test-server-observation-memory');
const { loadStackPage } = require('./lib/budget-page-harness');

const TAG = 731;
const GOAL = 'commitment:tagged';
const TAG_START = '2026-10-01';
let checks = 0;
const eq = (actual, expected, label) => { assert.deepStrictEqual(actual, expected, label); checks++; console.log('  PASS  ' + label); };
const quiet = async fn => { const e = console.error, l = console.log; console.error = console.log = () => {};
  try { return await fn(); } finally { console.error = e; console.log = l; } };
const text = h => (h || '').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
const freshProcess = () => {
  for (const key of Object.keys(require.cache)) {
    if (/server-(live-refresh|observation-memory)\.js$/.test(key)) delete require.cache[key];
  }
  return require('../scripts/server-live-refresh');
};
const pay = date => H.lm({ date, amount: -1400, category: 'Payroll', account: 'chequing-a', payee: 'Invented employer' });
const first = H.lm({ date: '2026-10-12', amount: 35, payee: 'Invented merchant', tags: [TAG] });
const second = H.lm({ date: '2026-10-25', amount: 15, payee: 'Invented second shop', tags: [TAG] });
const BEFORE = [pay('2026-10-09'), first];
const AFTER = [...BEFORE, pay('2026-10-23'), second];

function household(linked = true) {
  const w = H.baseWorld('2026-10-14');
  w.savingsPool = true;
  w.commitments = [{ id: 'tagged', label: 'Invented tagged goal', date: '2026-11-12', amount: 100,
    confidence: 'confirmed', flexibility: 'required', sinkingFund: true }];
  w.tags = [{ id: TAG, name: 'Invented tag one' }];
  w.links = linked ? [{ goalRef: { kind: 'commitment', id: 'tagged' }, tagId: String(TAG), occurrenceDate: '2026-11-12',
    effectiveFrom: TAG_START, effectiveThrough: '2026-11-26' }] : [];
  w.transactions = BEFORE;
  H.productionOpening(w);
  return { w, canonical: H.canonicalOf(w, H.planOf(w)), map: { ...H.accountMapOf(w), scope: 'live' } };
}

function checkLastVisibleDay() {
  const linked = (id, date, tagId, effectiveFrom, effectiveThrough) => ({
    goalRef: { kind: 'commitment', id }, occurrenceDate: date, tagId, effectiveFrom, effectiveThrough,
  });
  const seasonal = linked('christmas-2026', '2026-12-25', '731', '2026-12-01', '2027-01-06');
  const ordinary = linked('invented-winter-goal', '2026-12-25', '732', '2026-11-24', '2027-01-06');
  const later = linked('invented-later-goal', '2027-01-12', '733', '2026-12-07', '2027-01-12');
  const plan = { commitments: [seasonal, ordinary, later].map(link => ({
    id: link.goalRef.id, date: link.occurrenceDate, sinkingFund: true, amount: 100, flexibility: 'required',
  })) };
  const start = (day, savingsLinks) => {
    const now = day + 'T18:00:00Z';
    const days = O.postedHistoryDaysForCarriedSettlement({ now, plan, savingsLinks });
    return O.lunchMoneyTransactionsUrl(now, days).startDate;
  };

  eq(start('2027-01-08', [seasonal, ordinary, later]), '2026-11-24',
    'the earliest visible link supplies history on the ordinary item’s final day');
  for (const day of ['2027-01-09', '2027-01-10']) {
    eq(start(day, [later, ordinary, seasonal]), '2026-12-01',
      'the seasonal item still requires its December history on ' + day);
  }
  eq(start('2027-01-11', [seasonal, ordinary, later]), '2026-12-07',
    'after the seasonal item leaves, only the later item extends the read');
  eq(start('2027-01-11', [seasonal, ordinary]), start('2027-01-11', []),
    'expired links restore the ordinary history window');
}

(async () => {
  checkLastVisibleDay();
  const realNow = Date.now;
  let instant = '2026-10-14T18:00:00.000Z';
  Date.now = () => Date.parse(instant);
  const mock = await Mock.provider({ accountId: 8951 });
  const serve = async (Refresh, house, day, transactions) => {
    instant = day + 'T18:00:00.000Z';
    const p = H.rawPayload(house.w);
    mock.payload({ ...p, accounts: p.plaid_accounts.map(a => ({ ...a, balance_last_update: day + 'T12:00:00.000Z' })), transactions });
    const data = await quiet(() => Refresh.serve(house.canonical, { ...Mock.environment(mock.base), ATLAS_LIVE_OVERLAY_NOW: instant,
      ATLAS_PROVIDER_ACCOUNT_MAP_JSON: JSON.stringify(house.map) }, { forceRefresh: true }));
    // Where the provider read started, as the observer recorded it on the served packet.
    const read = data.liveOverlay.currentPeriodActuals?.transactionWindow?.startDate || null;
    const page = await loadStackPage({ data });
    assert.equal(page.status(), 'rendered', 'the Stack page renders the served document');
    const asOf = F.budgetAsOf(data);
    const advice = F.recommend(data.plan, asOf, F.budgetRecommendInputs(data));
    const funding = F.savingsFundingPublication(advice.savingsFunding, { asOf, advice });
    const tally = funding?.rows.find(row => row.key === GOAL)?.commitmentCost?.taggedSpend || null;
    const whole = text(page.sandbox.window.StackSheet.html(page.context(), 'savings:' + GOAL));
    const sheet = whole;
    return { data, read, tally, sheet };
  };
  try {
    const linked = household();
    console.log('1. Control: the first pay period');
    const cold1 = await serve(freshProcess(), linked, '2026-10-14', BEFORE);
    eq(cold1.data.liveOverlay.operatingPlan, 'live', 'the invented refresh is current');
    eq([cold1.tally?.status, cold1.tally?.amount], ['known', 35], 'the tally counts the tagged purchase');
    // RE-POINT (RP-SAVINGS; TL ruling 2 Dec 19, R40 Savings by name, owner decision SR2 2026-12-16, amendment 3.5 plain goal tag =
    // paid by Savings; the rule W2f-A applied in savings-row-matches-sheet). Was Funded $65 (net share only). Hand: pool = Savings
    //   1,000; one goal; the $35 tagged debit is on chequing-b, not a card, so the tagged-card reserve is 0. claim = 100 - 35 = 65;
    //   net = min(65, 1,000 - 0) = 65; Funded = min(100, 65 + 35) = 100; Remaining = max(100 - 35, 0) = 65 (unchanged).
    eq(cold1.sheet, 'Savings Invented tagged goal Due Nov 12, 2026 Goal $100 Funded $100 Spent $35 Remaining $65 Oct 12 Invented merchant $35', 'the sheet lists it');

    console.log('2. After the next payday, fresh process');
    const cold2 = await serve(freshProcess(), linked, '2026-10-26', AFTER);
    eq(cold2.read <= TAG_START, true, 'the provider read reaches back to the tag start');
    eq([cold2.tally?.status, cold2.tally?.amount], ['known', 50], 'the tally carries: both tagged purchases, not withheld');
    eq(cold2.tally?.trust === 'verified', false, 'and is never called verified');
    eq(cold2.sheet.includes('Withheld'), false, 'the sheet is not withheld');
    eq(cold2.sheet, 'Savings Invented tagged goal Due Nov 12, 2026 Goal $100 Funded $100 Spent $50 Remaining $50 Oct 25 Invented second shop $15 Oct 12 Invented merchant $35',
      'the sheet lists both tagged purchases, the earlier one from the previous pay period');

    console.log('3. After the next payday, warm process');
    const Warm = freshProcess();
    await serve(Warm, linked, '2026-10-14', BEFORE);
    const warm = await serve(Warm, linked, '2026-10-26', AFTER);
    eq([warm.tally?.status, warm.tally?.amount], ['known', 50], 'the tally carries on a warm process too');
    eq(warm.data.liveOverlay.retainedSavingsSpend, undefined, 'nothing older is passed off in its place');
    eq(warm.sheet, cold2.sheet, 'the warm sheet equals the cold one: the newer purchase is listed, not an older retained figure');

    console.log('4. Control: a household with no savings links reads as before');
    const plain = household(false);
    const plainBefore = await serve(freshProcess(), plain, '2026-10-26', AFTER);
    eq(plainBefore.read > TAG_START, true, 'with no savings link the read does not reach back to the tag start');
    eq(plainBefore.read, (await serve(freshProcess(), { ...plain, map: { ...plain.map, savingsLinks: undefined } },
      '2026-10-26', AFTER)).read, 'and is the same read as with no savings-link block at all');
  } finally {
    Date.now = realNow;
    await mock.close();
  }
  console.log(`\n${checks} checks passed`);
})().catch(error => { console.error(error); process.exit(1); });
