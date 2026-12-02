'use strict';
// #2005: the observer pairs a held card charge with its exactly equal posting (rank 3: the bank's identical original
// description, same account, 0 to 3 days, one candidate each side) and then redacts the held row's bank description
// before delivery. The served page reader paired only on that description, so the pair counted twice in Budget ->
// Groceries while the Ledger simulator counted it once. The observer's own resolved pair now crosses the boundary as
// the posted row's local id on the held row (supersededByPostedId): no bank text, no new matching.
//
// Through the real server and the real Budget page scripts, invented data only. Controls: a lone pending row, a
// posting of a different amount, a second equal pending authorization (doubt pairs nothing), and an equal posting
// under another description. Mutant: the same served packet with the carried pair dropped counts the purchase twice.
// No provider write, credential or household file.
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
// The Groceries category's Spent figure as the served Budget page prints it, in cents.
function groceriesSpent(shown) {
  const m = shown.match(/Groceries Planned \$[\d,.]+ Spent Spent \$([\d,]+\.\d\d)/);
  assert.ok(m, 'the Groceries row prints its Spent figure');
  return Math.round(Number(m[1].replace(/,/g, '')) * 100);
}

const card = (id, date, amount, pending, extra = {}) => ({ id, account_id: 2001, date, amount, currency: 'cad',
  payee: 'Synthetic coffee house', original_name: 'SYNTH COFFEE 0042', category_id: 11, is_pending: pending,
  status: pending ? 'pending' : 'cleared', ...extra });

(async () => {
  const Helpers = require('./test-server-observation-memory');
  const Fixture = require('./fixtures/budget-surface-data');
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
      payload.transactions.push(...structuredClone(rows));
      mock.payload(payload);
      const data = await Refresh.serve(Fixture.canonical(), Helpers.environment(mock.base), { forceRefresh: true });
      await Promise.all(exits);
      const cardRows = data.liveOverlay.currentPeriodActuals.transactions.filter(tx => tx.accountRole === 'revolving-credit');
      return { data, cardRows, spent: groceriesSpent(pageText(data)) };
    } finally { await Promise.all(exits).catch(() => {}); await mock.close(); }
  }
  try {
    // A lone 41.10 pending row adds 41.10 over the fixture's own Groceries figure.
    const lone = await serve([card(95001, '2026-08-18', 41.10, true)]);
    const base = lone.spent - 4110;
    check(lone.cardRows.length === 1 && lone.cardRows[0].supersededByPostedId === undefined,
      '1. Control: a lone pending row carries no pair and counts once');

    console.log('2. A held charge and its exactly equal posting count once');
    const pair = await serve([card(95011, '2026-08-18', 41.10, true), card(95012, '2026-08-19', 41.10, false)]);
    const held = pair.cardRows.find(tx => tx.pending), post = pair.cardRows.find(tx => !tx.pending);
    check(held.originalMerchant == null && held.displayedPayee == null && post.originalMerchant === 'SYNTH COFFEE 0042',
      'the held row is still served with no bank description (redaction intact)');
    check(held.supersededByPostedId === post.id && typeof post.id === 'string' && !/SYNTH|COFFEE/i.test(JSON.stringify(held)),
      'the held row carries only the posted row local id as the pair (' + held.supersededByPostedId + '); no bank text');
    check(pair.spent === base + 4110, 'Groceries counts the purchase once: +41.10 over the fixture, not +82.20 (' + (pair.spent - base) + ')');

    console.log('3. Mutant: the same served packet without the carried pair counts it twice');
    {
      const mutant = structuredClone(pair.data);
      for (const tx of mutant.liveOverlay.currentPeriodActuals.transactions) delete tx.supersededByPostedId;
      check(groceriesSpent(pageText(mutant)) === base + 8220, 'dropping the pair reference double-counts (+82.20): the regression test fails');
      const forged = structuredClone(pair.data);
      forged.liveOverlay.currentPeriodActuals.transactions.find(tx => tx.pending).supersededByPostedId = 'tx-does-not-exist';
      check(groceriesSpent(pageText(forged)) === base + 8220, 'a reference to a row that is not an equal posted candidate pairs nothing');
    }

    console.log('4. Controls: nothing else pairs');
    const different = await serve([card(95021, '2026-08-18', 41.10, true), card(95022, '2026-08-19', 52, false)]);
    check(different.cardRows.every(tx => tx.supersededByPostedId === undefined) && different.spent === base + 4110 + 5200,
      'a posting of a different amount is a second purchase: both count');
    const twoHolds = await serve([card(95031, '2026-08-18', 41.10, true), card(95032, '2026-08-18', 41.10, true),
      card(95033, '2026-08-19', 41.10, false)]);
    check(twoHolds.cardRows.every(tx => tx.supersededByPostedId === undefined),
      'two equal authorizations beside one posting are in doubt: no pair is carried');
    const other = await serve([card(95041, '2026-08-18', 41.10, true),
      card(95042, '2026-08-19', 41.10, false, { original_name: 'SYNTH OTHER 9', payee: 'Synthetic other shop' })]);
    check(other.cardRows.every(tx => tx.supersededByPostedId === undefined) && other.spent === base + 8220,
      'an equal posting under another bank description is a distinct purchase: both count');

    console.log('5. A carried pointer is honoured only when the packet agrees with it (fail closed: the held row stays counted)');
    const render = (source, mutate) => {
      const data = structuredClone(source);
      const rows = data.liveOverlay.currentPeriodActuals.transactions;
      const cards = rows.filter(tx => tx.accountRole === 'revolving-credit');
      const h = cards.find(tx => tx.pending), q = cards.find(tx => !tx.pending);
      const extra = mutate(h, q, rows) || 0;
      return groceriesSpent(pageText(data)) - base - extra;
    };
    // The reported repro: two different purchases (different bank descriptions); only the held row's pointer is set.
    check(render(other.data, (h, q) => { h.supersededByPostedId = q.id; }) === 8220,
      '5a. A pointer to an equal posting under another description (no back pointer) drops nothing: both count (+82.20)');
    check(render(other.data, (h, q) => { h.supersededByPostedId = q.id; q.supersedesPendingId = 'tx-elsewhere'; }) === 8220,
      '5b. A back pointer to a different held row does not agree: both count');
    check(render(pair.data, (h, q) => { delete q.supersedesPendingId; }) === 8220,
      '5c. The pointer without its back pointer pairs nothing');
    check(render(pair.data, (h, q) => { delete h.supersededByPostedId; }) === 8220,
      '5d. The back pointer without the pointer pairs nothing');
    check(render(pair.data, (h, q) => { h.supersededByPostedId = [q.id, 'tx-other']; }) === 8220,
      '5e. One held row naming two candidates (not one id) pairs nothing');
    check(render(pair.data, (h, q) => { q.account = q.atlasAccountId = 'othercard'; }) === 8220,
      '5f. Same description evidence but another account: both count');
    check(render(pair.data, (h, q) => { q.amount = 41.2; }) === 8230,
      '5g. An unequal amount: both count (41.10 + 41.20)');
    check(render(pair.data, (h, q) => { h.date = '2026-08-14'; }) === 8220,
      '5h. An equal amount posted more than 3 days after the hold: both count');
    check(render(pair.data, (h, q) => { q.pending = true; q.savingsPostingEvidence = 'pending'; }) === 8220,
      '5i. A pointer to a row that is itself still pending pairs nothing');
    check(render(pair.data, (h, q) => { h.supersededByPostedId = 'tx-does-not-exist'; }) === 8220,
      '5j. A pointer to a row that is not in the packet pairs nothing');
    // One posted row may supersede only one held row: a second hold naming the same posted row puts both in doubt.
    check(render(pair.data, (h, q, rows) => { rows.push({ ...structuredClone(h), id: 'tx-second-hold', coverageRef: 'pc-second' }); }) === 12330,
      '5k. Two held rows naming one posted row: neither pairs, all three count (+123.30)');
    check(render(other.data, (h, q) => { h.supersededByPostedId = q.id; q.supersedesPendingId = h.id; }) === 8220,
      '5m. Both pointers set on two purchases whose held row still shows its own, different description: that description decides, both count');
    check(render(pair.data, () => 0) === 4110, '5l. Control: the untouched pair still counts once');

    const empty = await serve([]);
    check(!empty.cardRows.some(tx => Object.hasOwn(tx, 'supersededByPostedId')), 'a day with no card rows serves no new field');
  } finally {
    threads.Worker = RealWorker; Date.now = originalNow;
  }
  console.log('PASS test-served-rank3-pair-once (' + checks + ' checks)');
})().catch(error => { console.error(error); process.exit(1); });
