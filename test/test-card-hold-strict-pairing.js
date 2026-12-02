'use strict';
// #1711 (LEAD 15 under Dale's B5, 2026-11-29, within Grok Bot's rank-3 boundary): a pending card charge is taken as
// the same purchase as a posted one only with the bank's identical original description, an exactly equal amount,
// the posting 0 to 3 days later, and one candidate on each side; never for a fuel row. The old rule (same merchant,
// up to 7 days, within the larger of 20% and $25) took a distinct authorization for a hold and hid it: the observer
// classified it as a hold and served it with no merchant ("Card transaction ... Pending authorization").
//
// Through the real server and the real Budget page scripts, invented data only (test/fixtures/budget-surface-data.js
// and its synthetic provider). Controls: a true hold and its equal posting still pair once; a fuel hold is never
// paired by amount; a day with no card rows serves no new field. No provider write, credential or household file.
const assert = require('node:assert/strict');
const path = require('node:path');
const threads = require('node:worker_threads');

const ROOT = path.join(__dirname, '..');
let checks = 0;
const check = (cond, msg) => { assert.ok(cond, msg); checks++; };
const text = html => String(html || '').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();

function pageText(data) {
  const { capturePages } = require('../scripts/figures-page-capture');
  const { runs: [page] } = capturePages(data, { asOf: data.meta.asOf, periods: {} }, ROOT, { instrument: false, recordHtml: true });
  assert.deepEqual(page.loadErrors, [], 'the Budget page scripts load');
  const state = page.states.at(-1);
  assert.equal(state.error, null, 'the Budget page renders');
  return text(Object.values(state.html).join(' '));
}
// How the page's card evidence names the pending row of a given amount.
const pendingName = (shown, amount) => (shown.match(new RegExp('Pending Aug 18 (.+?) Pending authorization \\+\\$'
  + amount.replace('.', '\\.'))) || [])[1] || null;

const card = (id, date, amount, pending, extra = {}) => ({ id, account_id: 2001, date, amount, currency: 'cad',
  payee: 'Synthetic coffee house', original_name: 'SYNTH COFFEE 0042', category_id: 14, is_pending: pending,
  status: pending ? 'pending' : 'cleared', ...extra });
const FUEL = { payee: 'Synthetic fuel bar', original_name: 'SYNTH FUEL 7', category_id: 17 };

(async () => {
  const Helpers = require('./test-server-observation-memory');
  const Fixture = require('./fixtures/budget-surface-data');
  const F = require('../public/forecast');
  const exits = [], RealWorker = threads.Worker;
  threads.Worker = class extends RealWorker {
    constructor(...args) { super(...args); exits.push(new Promise(resolve => this.once('exit', resolve))); }
  };
  const originalNow = Date.now;
  Date.now = () => Date.parse(Helpers.CLOCK);
  async function serve(rows) {
    delete require.cache[require.resolve('../scripts/server-live-refresh')];
    const Refresh = require('../scripts/server-live-refresh');
    const mock = await Helpers.provider({ accountId: 424242 });
    try {
      const payload = { ...Fixture.payload(), tags: [] };
      payload.categories.push({ id: 17, name: 'Fuel', is_income: false, exclude_from_totals: false });
      payload.transactions.push(...structuredClone(rows));
      mock.payload(payload);
      const data = await Refresh.serve(Fixture.canonical(), Helpers.environment(mock.base), { forceRefresh: true });
      await Promise.all(exits);
      const cardRows = data.liveOverlay.currentPeriodActuals.transactions.filter(tx => tx.accountRole === 'revolving-credit');
      return { data, cardRows, shown: pageText(data) };
    } finally { await Promise.all(exits).catch(() => {}); await mock.close(); }
  }
  try {
    console.log('1. A distinct authorization beside a posting of another amount is a purchase, not a hold');
    {
      const { cardRows, shown } = await serve([card(94001, '2026-08-18', 40, true), card(94002, '2026-08-19', 52, false)]);
      const pending = cardRows.find(tx => tx.pending && tx.amount === 40);
      check(pending && pending.originalMerchant === 'SYNTH COFFEE 0042' && pending.originalDescriptionKnown === true,
        'the served 40.00 pending row keeps its bank description: it is not classified as a hold (' + JSON.stringify(pending && pending.originalMerchant) + ')');
      check(pendingName(shown, '40.00') === 'Synthetic coffee house',
        'the page names the 40.00 authorization by its merchant, not as an unnamed hold (' + pendingName(shown, '40.00') + ')');
      check(/Synthetic coffee house Pending Card purchase · Synthetic card · \$40\.00/.test(shown)
        && /Synthetic coffee house Card purchase · Synthetic card · \$52\.00/.test(shown), 'both purchases are listed in the Budget');
    }

    console.log('2. Control: a true hold and its equal posting still pair once');
    {
      const { cardRows, shown } = await serve([card(94011, '2026-08-18', 41.10, true), card(94012, '2026-08-19', 41.10, false)]);
      const pending = cardRows.find(tx => tx.pending && tx.amount === 41.10);
      check(pending && pending.originalMerchant == null, 'the 41.10 pending row is the hold of the posted 41.10: served as a hold');
      check(pendingName(shown, '41.10') === null && (shown.match(/Card purchase · Synthetic card · \$41\.10/g) || []).length === 1,
        'and the page lists that purchase once, its posting, with the superseded hold no longer listed beside it (#2005: the pair crosses to the page)');
      const posted = cardRows.find(tx => !tx.pending && tx.amount === 41.10);
      check(posted && posted.originalDescriptionKnown === true, 'the posted row carries the bank description flag');
    }

    console.log('3. Control: a fuel hold is never paired by amount');
    {
      const { cardRows, shown } = await serve([card(94021, '2026-08-18', 75, true, FUEL), card(94022, '2026-08-19', 62.40, false, FUEL)]);
      const pending = cardRows.find(tx => tx.pending && tx.amount === 75);
      check(pending && pending.originalMerchant === 'SYNTH FUEL 7' && F.pendingHoldReleases({ transactions: cardRows }).superseded.length === 0,
        'the 75.00 fuel hold is not taken as the 62.40 posting');
      check(pendingName(shown, '75.00') === 'Synthetic fuel bar', 'the page lists the fuel hold by its merchant (' + pendingName(shown, '75.00') + ')');
      const equal = await serve([card(94031, '2026-08-18', 60, true, FUEL), card(94032, '2026-08-19', 60, false, FUEL)]);
      check(equal.cardRows.find(tx => tx.pending && tx.amount === 60)?.originalMerchant === 'SYNTH FUEL 7',
        'nor is a fuel hold taken as an equal fuel posting');
    }

    console.log('4. Control: a day with no card rows serves no new field');
    {
      const { data } = await serve([]);
      check(!data.liveOverlay.currentPeriodActuals.transactions.some(tx => Object.hasOwn(tx, 'originalDescriptionKnown')),
        'the fixture\'s rows carry no bank description, so no row gains the flag');
    }
  } finally {
    threads.Worker = RealWorker; Date.now = originalNow;
  }
  console.log('PASS test-card-hold-strict-pairing (' + checks + ' checks)');
})().catch(error => { console.error(error); process.exit(1); });
