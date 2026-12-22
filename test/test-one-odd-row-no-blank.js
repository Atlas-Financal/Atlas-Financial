'use strict';
// #1715 (Budget page truth audit, part 4, blank-page situation 3): one posted
// row in another currency, or with an amount that cannot be read, turned every
// figure on the page into a dash on a process with no retained picture (every
// restart: the hosting plan sleeps when idle). The refresh was otherwise good,
// but the server served the whole-plan hold.
//
// Now the row is held out of its one budget category, the page shows, the
// figures that row touches show the existing dash, and every other figure is
// the clean ledger's own. A process that already holds a full picture keeps
// serving it, as before. No row-specific word or label is added. Forecast stays the only
// calculator; no row is matched or re-sorted.
//
// Path: invented provider over a loopback GET fake -> the real server entry
// (server-live-refresh serve, provider read in a worker) on a fresh process ->
// the served document -> the real Stack page scripts.
// Invented household only (test/fixtures/budget-surface-data.js). No data.json,
// credential, provider write or network beyond the loopback fake.
// `node test/test-one-odd-row-no-blank.js`
const assert = require('node:assert/strict');
const Fixture = require('./fixtures/budget-surface-data');
const helpers = require('./test-server-observation-memory');
const { loadStackPage } = require('./lib/budget-page-harness');
const Capture = require('../scripts/period-history-refresh-capture');

// Every period-capture offer the server makes, counted at the module boundary
// (no archive is opened; the real offer is never called).
const offers = [];
Capture.create = () => Object.freeze({ offer(input) { offers.push(input); return 'counted'; } });

let checks = 0;
const openWords = [];
const eq = (actual, expected, label) => { assert.deepStrictEqual(actual, expected, label); checks++; console.log('  PASS  ' + label); };
const quiet = async fn => { const e = console.error, l = console.log; console.error = console.log = () => {};
  try { return await fn(); } finally { console.error = e; console.log = l; } };
const freshProcess = () => {
  for (const key of Object.keys(require.cache)) {
    if (/server-(live-refresh|observation-memory)\.js$/.test(key)) delete require.cache[key];
  }
  return require('../scripts/server-live-refresh');
};
// The invented posted grocery row on a household cash account (Synthetic market, 96.15).
const ROW = 92006;
const FAULTS = [
  ['a row in another currency', tx => { tx.currency = 'usd'; }],
  ['a row with an unreadable amount', tx => { tx.amount = 'unreadable'; }],
];
const answer = edit => {
  const p = { ...Fixture.payload(), tags: [] };
  if (edit) edit(p.transactions.find(tx => tx.id === ROW));
  return p;
};
const text = h => h.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
const paydayMarkers = html => [...html.matchAll(
  /<span[^>]+data-shortfall-(?:reported|unavailable)[^>]*>([^<]*)<\/span>/g,
)].map(match => match[1]);
// One line of the Budget card: its label and what follows, up to the next label.
const line = (cards, label, next) => {
  const i = cards.indexOf(label + ' ');
  return i < 0 ? null : cards.slice(i, next ? cards.indexOf(next, i + label.length) : undefined).trim();
};

(async () => {
  const mock = await helpers.provider({ accountId: 501 });
  const env = helpers.environment(mock.base);
  const realNow = Date.now;
  Date.now = () => Date.parse(helpers.CLOCK);
  const serve = async (Refresh, payload, options = {}) => {
    mock.payload(payload);
    let check = null;
    const data = await quiet(() => Refresh.serve(Fixture.canonical(), env, { ...options, onCheck(value) { check = value; } }));
    return { data, check };
  };
  // An ordinary page load: replay is preferred when the server holds evidence.
  const reload = (Refresh, payload) => serve(Refresh, payload, { preferObservation: true });
  const page = async data => {
    const p = await loadStackPage({ data });
    assert.equal(p.status(), 'rendered', 'the Stack page renders the served document');
    const cards = p.blockHtml('cards');
    const billsHead = cards.match(/data-stack-card="billsacct"[^>]*>\s*<summary[^>]*>([\s\S]*?)<\/summary>/)?.[1] || '';
    const current = p.context().recommendation.payPeriodViews.find(v => v.timelineRole === 'current');
    return { waterfall: text(p.blockHtml('waterfall')), cards: text(cards),
      currentContribution: current?.fromTodayFunding?.contribution,
      paydayMarkers: paydayMarkers(cards), billsHeadMarkers: paydayMarkers(billsHead) };
  };
  try {
    console.log('1. Control: a clean ledger on a fresh process');
    const clean = await serve(freshProcess(), answer());
    const cleanPage = await page(clean.data);
    eq([clean.check.qualified, clean.data.liveOverlay.operatingPlan], [true, 'live'], 'the clean refresh is current');
    eq(line(cleanPage.cards, 'Groceries', 'Fuel'), 'Groceries $309 / $450', 'Groceries counts 212.40 + 96.15');
    // One pot (Amendment 3.7): the larger of 450 + 160 + 120 = 730 and 212.40 + 96.15 + 74.20 + 38.75 + 1,400 + 22.99 = 1,844.49.
    eq(line(cleanPage.waterfall, '− Budget', '− Mortgage'), '− Budget $1,844.49', 'the clean Budget line is all that was spent');

    for (const [name, edit] of FAULTS) {
      console.log('2. ' + name + ', fresh process (no retained picture)');
      const cold = await serve(freshProcess(), answer(edit));
      const coldPage = await page(cold.data);
      eq(cold.data.liveOverlay.operatingPlan, 'live', name + ': the page is not the whole-plan hold');
      eq(cold.data.liveOverlay.retainedRefresh, undefined, name + ': nothing retained is passed off as today');
      eq(cold.data.liveOverlay.currentPeriodActuals.transactionCoverage, 'incomplete', name + ': still not a complete reading');
      eq(cold.data.liveOverlay.currentPeriodActuals.transactions.some(tx => /market/i.test(tx.payee || '')), false,
        name + ': the row is held out');
      // Figures the row cannot touch: the same as the clean page, to the dollar.
      for (const [label, next] of [['Fuel', 'Eating out'], ['Eating out', 'Other spending'], ['Mortgage', 'Hydro'],
        ['Hydro', 'Internet'], ['Internet', 'Budget']]) {
        eq(line(coldPage.cards, label, next), line(cleanPage.cards, label, next), name + ': ' + label + ' shows the clean figure');
      }
      eq(coldPage.waterfall.includes('− Bills $1,605'), true, name + ': Bills $1,605 plan total shows');
      // The Budget line is one pot, the larger of 730 planned and all that was spent (Amendment 3.7). Without the held-out row nobody
      // knows what was spent, and the known 1,535.94 would read too low and lift Surplus, so the line is a dash (3.6: a blank stays a
      // blank; 3.3: Surplus never high). The card still prints what is known: 74.20 + 38.75 + 1,400 + 22.99 = 1,535.94, of 730.
      eq(line(coldPage.waterfall, '− Budget', '− Mortgage'), '− Budget —', name + ': the Budget line shows the dash');
      eq(coldPage.cards.includes('Budget Subtotal known spending / budget $1,536 / $730 '), true,
        name + ': the Budget card shows the known spending, as a subtotal');
      // The row's own category shows the existing dash (no spent figure), without a row-specific notice.
      eq(line(coldPage.cards, 'Groceries', 'Fuel'), 'Groceries — / $450', name + ': Groceries spent shows the dash');
      eq(coldPage.waterfall.endsWith('Surplus after deductions —'), true, name + ': Surplus shows the dash');
      // The payday check cannot run on this reading, and it says nothing about it anywhere (docs/OWNER_DECISIONS.md, Display:
      // "no label and no discriptor"). Every word on the cards faces the check below, with none let off.
      eq(coldPage.currentContribution, null, name + ': the payday check publishes no contribution');
      eq(coldPage.billsHeadMarkers, [], name + ': no notice on the closed Bills account card');
      eq(coldPage.paydayMarkers, [], name + ': no report, amount or notice on any card');
      const extra = coldPage.cards.replace(/\$[\d,]+|—|\//g, '').split(/\s+/).filter(word => !cleanPage.cards.includes(word));
      eq(extra.filter(word => !['Subtotal', 'known'].includes(word)), [], name + ': no word about the held-out row or a check');
      openWords.push([extra, name]);

      console.log('3. ' + name + ', then a clean ledger on the next ordinary load, same process');
      const Cold = freshProcess();
      offers.length = 0;
      await serve(Cold, answer(edit));
      eq(offers.length, 0, name + ': the held-out reading is never offered to period capture');
      const next = await reload(Cold, answer());
      eq(next.check?.source, 'provider', name + ': the next ordinary load asks the provider, not a replay of the held-out reading');
      eq(next.data.liveOverlay.currentPeriodActuals.transactionCoverage, 'complete', name + ': the clean ledger is picked up');
      eq(line((await page(next.data)).cards, 'Groceries', 'Fuel'), 'Groceries $309 / $450', name + ': with its clean figures');
      eq(offers.length, 1, name + ': the clean reading is offered to period capture as before');

      console.log('4. ' + name + ', warm process (a full picture retained)');
      const Warm = freshProcess();
      offers.length = 0;
      await serve(Warm, answer());
      eq(offers.length, 1, name + ': control: the clean reading is offered to period capture');
      const warm = await serve(Warm, answer(edit));
      eq(offers.length, 1, name + ': the held-out reading is not offered to period capture');
      const warmPage = await page(warm.data);
      eq(warm.data.liveOverlay.currentPeriodActuals.transactionCoverage, 'complete', name + ': the retained full picture is served');
      eq(typeof warm.data.liveOverlay.retainedRefresh?.observedAt, 'string', name + ': as the retained reading');
      eq(line(warmPage.cards, 'Groceries', 'Fuel'), 'Groceries $309 / $450', name + ': its figures stand unchanged');
      const again = await reload(Warm, answer(edit));
      eq(again.check?.source, 'provider', name + ': the held-out reading never becomes replay evidence');
      eq(again.data.liveOverlay.currentPeriodActuals.transactionCoverage, 'complete', name + ': the retained full picture still stands');
      eq(offers.length, 1, name + ': and is still not offered to period capture');
    }
    // OPEN, left red and asked last (tech lead, 2026-12-22): beside the known spending the Budget card adds "Subtotal known spending".
    // No recorded rule says whether those words may stay on a partial sum.
    for (const [extra, name] of openWords) eq(extra, [], name + ': no other word the clean page does not already use');
  } finally {
    Date.now = realNow;
    await mock.close();
  }
  console.log(`\n${checks} checks passed`);
})().catch(error => { console.error(error); process.exit(1); });
