'use strict';
/* #2793, the server's own routes: the page, the assistant's current state and the start-up reading take their figures through the same
 * refresh. When the list of planned bills, the ledger's budgets or the past payments cannot be read, each answers what it answers when the rows cannot be read, on a first start and
 * beside a kept picture. The real server in its own process, an invented household. `node test/test-planned-bills-small-routes.js` */
const assert = require('node:assert/strict');
const { provider, atlas, TOKEN, until, settledBrowserPage } = require('./test-server-observation-memory');

async function answers(mode, warm) {
  const mock = await provider({ accountId: 424242 }), out = {};
  mock.mode(mode);
  const site = await atlas(mock, { env: warm ? { ATLAS_LIVE_REFRESH_WARMUP: 'on' } : null });
  const heads = response => Object.fromEntries(['x-atlas-observation-qualified', 'x-atlas-refresh-state'].map(name => [name, response.headers.get(name)]));
  const ask = async () => {
    const page = await settledBrowserPage(site), assistant = await fetch(site.base + '/assistant/current', { headers: { authorization: 'Bearer ' + TOKEN } });
    // The assistant's answer names the moments of asking; the two servers were not asked at the same one.
    const timeless = JSON.parse(await assistant.text(), (key, value) => (key === 'generatedAt' || key === 'attemptedAt' ? 'asked' : value));
    return { page: [page.status, heads(page), await page.json()], assistant: [assistant.status, timeless] };
  };
  try {
    if (warm) await until(() => mock.calls.includes('/v2/plaid_accounts'), 'the start-up reading asks');
    out.first = await ask();
    mock.mode('ok'); await (await settledBrowserPage(site, true)).arrayBuffer(); out.good = await ask();
    mock.mode(mode); await (await settledBrowserPage(site, true)).arrayBuffer(); out.kept = await ask();
  } finally { await site.close(); await mock.close(); }
  return out;
}
(async () => {
  for (const warm of [false, true]) for (const [mode, what] of [['noList', 'the list of planned bills'], ['noBudgets', 'the budgets'], ['noHistory', 'the past payments']]) {
    const list = await answers(mode, warm), rows = await answers('laterFailure', warm), name = ' without ' + what + (warm ? ', with the start-up reading' : '');
    for (const at of ['first', 'good', 'kept']) for (const route of ['page', 'assistant']) assert.deepEqual(list[at][route], rows[at][route], at + ' ' + route + name);
    assert.equal(list.first.page[2].liveOverlay.applied, false, 'a first start shows no figure of the day' + name);
    assert.equal(list.good.page[2].liveOverlay.applied, true, 'control: the good reading' + name);
    assert.ok(list.kept.page[2].liveOverlay.applied === true && list.kept.page[2].liveOverlay.retainedRefresh, 'then the kept picture, dated' + name);
    console.log('  PASS  the page and the assistant answer as when the rows cannot be read,' + name);
  }
  process.exit(0);
})().catch(error => { console.error(error); process.exit(1); });
