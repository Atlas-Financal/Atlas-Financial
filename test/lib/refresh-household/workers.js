'use strict';
// The same household through genuine worker threads: Refresh.servePage starts them, nothing is substituted.
// Run as: node --require ./preload.js workers.js <case>, with SIM_ROOT and SIM_IDENTITY set (test-refresh-and-closes.js).
const http = require('node:http'), path = require('node:path');
const { H, at, rowsFor, reading } = require('./scenario');
const root = process.env.SIM_ROOT, sc = require('./cases')[process.argv[2]];
let state, mode;
const server = http.createServer((q, r) => {
  const u = new URL(q.url, 'http://x'), end = u.pathname.split('/').slice(2).join('/'), p = u.searchParams;
  const send = (body, code = 200) => { r.writeHead(code, { 'content-type': 'application/json' }); r.end(JSON.stringify(body)); };
  const fixed = { me: { id: 1, account_id: 424242 }, plaid_accounts: { plaid_accounts: state.accounts }, manual_accounts: { manual_accounts: [] },
    categories: { categories: state.categories }, tags: { tags: state.tags }, recurring_items: { recurring_items: state.recurring },
    'budgets/settings': { budget_period_granularity: 'month', budget_period_quantity: 1, budget_period_anchor_date: '2026-01-01' },
    summary: { aligned: false, categories: state.budgets || [] } }[end];
  if (mode === 'nohistory' && end === 'transactions' && Date.parse(p.get('end_date')) - Date.parse(p.get('start_date')) === 200 * 864e5) return send({}, 503);
  if (mode === 'nolist' && end === 'recurring_items' || mode === 'nobudgets' && end === 'summary') return send({}, 503);
  if (fixed) return send(fixed);
  if (end !== 'transactions') return send({}, 404);
  const off = +p.get('offset') || 0, limit = +p.get('limit') || 100;
  const rows = state.transactions.filter(t => (p.get('is_pending') === 'true' ? t.is_pending
    : t.date >= p.get('start_date') && t.date <= p.get('end_date')));
  send({ transactions: rows.slice(off, off + limit), has_more: off + limit < rows.length });
});
server.listen(0, '127.0.0.1', async () => {
  const Refresh = require(path.join(root, 'scripts/server-live-refresh.js')), F = require(path.join(root, 'public/forecast.js'));
  const rows = rowsFor(sc), out = [];
  for (const [date, hour, answers] of sc.reads) {
    const t = at(date, hour), now = new Date(t).toISOString();
    globalThis.SIM.now = t; mode = answers; state = H.snapshot(rows, t - 600000);
    if (sc.state) state = sc.state(state, t);
    const env = { ...process.env, SIM_NOW: now, ATLAS_LIVE_OVERLAY: 'live', ATLAS_LIVE_OVERLAY_NOW: now,
      ATLAS_LUNCHMONEY_API_BASE: 'http://127.0.0.1:' + server.address().port + '/v2', ATLAS_PROVIDER_ACCOUNT_MAP_JSON: JSON.stringify(H.accountMap) };
    const canonical = sc.plan ? sc.plan(H.canonical()) : H.canonical();
    Refresh.servePage(canonical, env, { forceRefresh: true, browserActor: 'one', onBackgroundRefresh() {} });
    let data, running;
    do {
      await new Promise(resolve => setTimeout(resolve, 50)); running = false;
      data = await Refresh.servePage(canonical, env, { refreshStatusOnly: true, browserActor: 'one', onBackgroundRefresh() { running = true; } });
    } while (running);
    const { period, money, ...row } = reading(data, F.recommend(data.plan, F.budgetAsOf(data), F.budgetRecommendInputs(data, { periods: { monthly: [] } })));
    out.push({ ...row, at: date + ' ' + hour });
  }
  console.log('RESULT ' + JSON.stringify(out));
  process.exit(0);
});
