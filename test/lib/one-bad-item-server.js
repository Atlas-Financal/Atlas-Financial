'use strict';
// One invented household through the real server entry (server-live-refresh serve, provider read in a worker, loopback
// GET fake), with or without yesterday's full page kept in memory. Invented data only; no network beyond the loopback.
const Fixture = require('../fixtures/budget-surface-data');
const helpers = require('../test-server-observation-memory');
const Forecast = require('../../public/forecast');

const TODAY = '2026-08-20', YESTERDAY = '2026-08-19';
const quiet = async fn => {
  const { error, log } = console;
  console.error = console.log = () => {};
  try { return await fn(); } finally { console.error = error; console.log = log; }
};
const freshProcess = () => {
  for (const key of Object.keys(require.cache)) if (/server-(live-refresh|observation-memory)\.js$/.test(key)) delete require.cache[key];
  return require('../../scripts/server-live-refresh');
};
function reading(day, edit) {
  const p = { ...Fixture.payload(), tags: [], fetchedAt: day + 'T18:00:00.000Z' };
  p.transactionWindow = { ...p.transactionWindow, endDate: day };
  for (const a of p.accounts) a.updated_at = a.balance_last_update = day + 'T17:55:00.000Z';
  if (edit) edit(p);
  return p;
}
function figures(data) {
  const advice = Forecast.recommend(data.plan, Forecast.budgetAsOf(data), Forecast.budgetRecommendInputs(data));
  const view = advice.payPeriodViews.find(row => row.role === 'active'), stack = view.stackSummary;
  return { day: data.meta.asOf, kept: !!data.liveOverlay.retainedRefresh, surplus: stack.surplus.amount,
    bills: stack.bills?.other ?? null, credit: stack.credit?.totals?.deduction?.amount ?? null,
    balance: view.balanceAfterDeductions, availableNow: view.fromTodayFunding?.availableNow ?? null,
    billsAccount: stack.billsAccount?.now?.amount ?? null };
}
// readings: the payloads served one after another by one process. Returns the figures of the last one.
async function served(...readings) {
  const mock = await helpers.provider({ accountId: 501 }), realNow = Date.now, refresh = freshProcess();
  try {
    let data;
    for (const payload of readings) {
      Date.now = () => Date.parse(payload.fetchedAt);
      mock.payload(payload);
      data = await quiet(() => refresh.serve(Fixture.canonical(),
        { ...helpers.environment(mock.base), ATLAS_LIVE_OVERLAY_NOW: payload.fetchedAt }, payload.forced ? { forceRefresh: true } : {}));
    }
    return figures(data);
  } finally { Date.now = realNow; await mock.close(); }
}
// The browser's way: the page opens, the refresh runs behind it, and the page asks for its result. The first reading is already kept.
async function opened(kept, reading) {
  const mock = await helpers.provider({ accountId: 501 }), realNow = Date.now, refresh = freshProcess(), canonical = Fixture.canonical();
  try {
    let data;
    for (const payload of [kept, reading]) {
      Date.now = () => Date.parse(payload.fetchedAt);
      mock.payload(payload);
      const env = { ...helpers.environment(mock.base), ATLAS_LIVE_OVERLAY_NOW: payload.fetchedAt };
      let running = true;
      await quiet(async () => {
        await refresh.servePage(canonical, env, { browserActor: 'a' });
        for (let i = 0; running && i < 400; i++) {
          await new Promise(resolve => setTimeout(resolve, 50));
          running = false;
          data = await refresh.servePage(canonical, env, { browserActor: 'a', refreshStatusOnly: true, onBackgroundRefresh() { running = true; } });
        }
      });
    }
    return figures(data);
  } finally { Date.now = realNow; await mock.close(); }
}
const account = (p, id) => p.accounts.find(row => row.id === id);
const row = (p, id) => p.transactions.find(tx => tx.id === id);
module.exports = { TODAY, YESTERDAY, reading, served, opened, account, row };
