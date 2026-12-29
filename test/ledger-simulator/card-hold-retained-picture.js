'use strict';

// A refresh that leaves one card in doubt: the page is not blank and does not keep the whole old picture. Clear cards refresh; a card in
// doubt keeps its last reliable figure with its date, on the page, in replay and after a restart.
//
// The doubt: the bank links one authorization to two posted receipts. Both receipts are posted, so both count; the authorization became
// one of them and is not counted again (amendment 3.3). Look-alikes with no link are two purchases and put nothing in doubt.
//
// By hand, pay 1,000, planned Groceries 150 + Restaurants 70 = 220, one pot: the larger of planned and spent comes off. The 25 minimum on
// Travel is inside its purchases, so no card takes more. Steps on three cards (Travel, Mbna, Independent):
//   1 empty server, already in doubt   Groceries 60+72+73, 33+47+48, 8 = 341. Surplus 659. Travel and Mbna have no earlier figure: none is
//                                      shown as known. Independent 8. The same again in replay.
//   2 a separate server, all clear     Sep 19: Travel 60, Mbna 33, Independent 8 = 101, inside 220. Surplus 780. Bills 500.
//   3 then in doubt                    Sep 20: Bills 610, Groceries 341, Surplus 659, no spending permission. Travel 60 and Mbna 33 to repay,
//                                      as of Sep 19. Independent 8, of this reading.
//   4 replay of 3, and a restart that has only the saved picture of 2, then 3: the same as 3.
//   5 other doubts on 2                41+42 and 22+23 instead: 229 + Restaurants 12 = 241, Surplus 759. An unnamed 19 paid out comes off once.
//   6 through the logged-in page       8 paid to Independent by a note (it pays a purchase already counted) and an unnamed 19 out: 640.
//                                      A late, a running and a withheld refresh keep the right picture; the doubt ends when its rows are clear.
// A posted purchase once shown may not vanish from the bank's list, so every later reading keeps the rows of the one before and each separate
// case starts from step 2 on its own server.
//
// Known faults, each alone in a file that is red: test-held-card-last-reliable-figure, test-late-card-beside-held-card and
// test-unnamed-card-money-in-keeps-old-page (all test/...-known-red.js).

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const { randomBytes } = require('node:crypto');
const path = require('node:path');
const { isMainThread } = require('node:worker_threads');

const identity = { schema: 'atlas-provider-transaction-identity/v1', rules: [], billPaymentPayees: [] };

// The localhost refresh worker and the simulator use the same invented inputs.
function useInventedFiles(canonical) {
  const root = path.join(__dirname, '..', '..');
  const identityFile = path.join(root, 'docs', 'connectivity', 'transaction-identity.json');
  const read = fs.readFileSync;
  fs.readFileSync = (file, ...args) => {
    const absolute = typeof file === 'string' ? path.resolve(file) : file;
    if (absolute === path.join(root, 'data.json')) {
      if (!canonical) throw new Error('Use the invented card world');
      const bytes = JSON.stringify(canonical);
      return args[0] ? bytes : Buffer.from(bytes);
    }
    if (absolute === path.join(root, 'public', 'periods.json')) return '{"monthly":[]}';
    if (absolute === identityFile) return JSON.stringify(identity);
    return read.call(fs, file, ...args);
  };
  return () => { fs.readFileSync = read; };
}

if (!isMainThread) useInventedFiles();

async function checkRefreshAndReplay(multi = false, knownRed = null) {
  const { world } = require('../fixtures/card-coverage-aggregate-world');
  const Helpers = require('../test-server-observation-memory');
  const Memory = require('../../scripts/server-observation-memory');
  const Live = require('../../scripts/live-plan');
  const Forecast = require('../../public/forecast');
  const { loadStackPage } = require('../lib/budget-page-harness');

  // Every row keeps its number from one reading to the next, as the bank's rows do.
  const day19 = '2026-09-19';
  const purchase = (amount, extra) => ['card', amount, day19, 'purchase', { id: 7760001, ...extra }];
  const pending = { is_pending: true, status: 'pending' };
  // One authorization the bank links to two posted receipts: which of them settled it cannot be known, so the card is in doubt.
  const nativeGroup = (account, id, key, value) => [
    [account, value, null, 'purchase', { ...pending, id, plaid_metadata: { transaction_id: 'invented-' + key + '-authorization' } }],
    ...[1, 2].map(i => [account, value + i, null, 'purchase', { id: id + i, plaid_metadata: {
      transaction_id: 'invented-' + key + '-posted-' + i, pending_transaction_id: 'invented-' + key + '-authorization',
    } }]),
  ];
  const clearRows = [purchase(60)];
  const twin = [...nativeGroup('card', 7761000, 'single', 25), ...clearRows];
  const reports = data => Forecast.recommend(data.plan, Forecast.budgetAsOf(data),
    Forecast.budgetRecommendInputs(data, { periods: { monthly: [] } }));
  const billsRow = data => data.plan.startingCash.breakdown.find(row => row.id === 'chequing-a');
  const available = advice => advice.payPeriodViews.find(row => row.role === 'active').fromTodayFunding.availableNow;
  const fixture = (rows, balance, edit, asOf = '2026-09-20', extraCards = false) => world(rows, { asOf, twoCards: extraCards, edit(input) {
    if (extraCards) {
      input.data.plan.budget.categories.push({ id: 'restaurants', label: 'Restaurants', class: 'discretionary',
        plannedPayday: 75, plannedWeekly: 35, confidence: 'confirmed', from: ['Restaurants'] });
      input.data.debts.push({ ...input.data.debts[0], id: 'triangle', label: 'Independent invented card',
        balance: 220, rate: 0, limit: 1000 });
      input.accountMap.mappings.push({ providerAccountId: '3007',
        canonical: { collection: 'debts', id: 'triangle' }, atlasRole: 'revolving-credit' });
      input.payload.accounts.push({ ...input.payload.accounts[3], id: 3007, name: 'Independent invented card', balance: 220 });
      input.payload.transactions.push({ id: 7770001, account_id: 3007, date: '2026-09-19', amount: 8, payee: 'Invented transit',
        category_name: 'Groceries', currency: 'cad', is_pending: false, status: 'reviewed' });
    }
    input.identity = identity;
    input.payload.tags = [];
    input.payload.categories = [];
    input.payload.pendingCoverage.truncated = false;
    input.payload.accounts[0].balance = balance;
    input.payload.accounts[3].balance = 400 + rows
      .filter(row => row[0] === 'card' && !row[4]?.is_pending).reduce((sum, row) => sum + row[1], 0);
    if (extraCards) input.payload.accounts[4].balance = 160 + rows
      .filter(row => row[0] === 'card2' && !row[4]?.is_pending).reduce((sum, row) => sum + row[1], 0);
    input.payload.accounts.forEach(account => { account.last_fetch = input.asOf + 'T17:00:00Z'; });
    edit?.(input);
  } });
  const baseRows = [...clearRows, ['card2', 33, day19, 'purchase', { id: 7760002 }]];
  const baseline = multi ? fixture(baseRows, 500, undefined, '2026-09-19', true)
    : fixture(clearRows, 500);
  // The retained-picture decision also sees #1770's later-day overlay. Start
  // with a dated opening row whose value the current reading will replace.
  Object.assign(billsRow(baseline.data), { value: 480, evidenceDate: baseline.data.plan.opening.asOf });
  const mock = await Helpers.provider({ accountId: 424242 });
  const modulePath = require.resolve('../../scripts/server-live-refresh');
  const previousRefresh = require.cache[modulePath];
  delete require.cache[modulePath];
  let Refresh = require(modulePath);
  // A server with an empty memory. A purchase once shown may not vanish, so each separate case starts from its own.
  const freshServer = () => { delete require.cache[modulePath]; Refresh = require(modulePath); };
  const fromClear = async () => { freshServer(); return fetch(baseline); };
  const originalNow = Date.now;
  let minute = 20, now, env;
  const clock = day => new Date(Date.parse(day + 'T18:00:00Z') + minute++ * 60000).toISOString().replace('.000Z', 'Z');
  Date.now = () => Date.parse(now);
  const fetch = input => {
    now = clock(input.asOf);
    mock.payload(input.payload);
    env = { ...Helpers.environment(mock.base), ATLAS_LIVE_OVERLAY_NOW: now,
      ATLAS_PROVIDER_ACCOUNT_MAP_JSON: JSON.stringify({ ...baseline.accountMap, scope: 'live' }),
      NODE_OPTIONS: '--require "' + __filename.replace(/\\/g, '/') + '"' };
    return Refresh.serve(baseline.data, env, { forceRefresh: true });
  };

  const active = data => reports(data).payPeriodViews.find(row => row.role === 'active');
  // Money into the everyday account that the ledger calls a card payment and names no card for.
  const unnamedMoneyIn = input => input.payload.transactions.push({ id: 7770012, account_id: 3002, date: input.asOf, amount: -19,
    payee: 'TFR-TO C/C', category_name: 'Credit Card Payment', currency: 'cad', is_pending: false, status: 'reviewed' });
  // The scoped picture itself, before the server decides whether to serve it.
  const scopedPicture = input => {
    const { data } = Live.fromObservation(input);
    data.liveOverlay.scopedCardRefresh = true;
    return data;
  };

  try {
    if (knownRed) return await knownRed({ fixture, fetch, fromClear, nativeGroup, baseRows, active, billsRow, loadStackPage, unnamedMoneyIn });
    if (multi) {
      const makeTwin = (asOf, shared = false) => fixture([
        ...nativeGroup('card', 7762000, 'twin-one', 71), ...nativeGroup('card2', 7763000, 'twin-two', 46), ...baseRows,
      ], 610, x => {
        for (const i of [3, 4]) x.payload.accounts[i].balance_last_update = '2026-09-17T17:00:00Z';
        if (shared) x.payload.transactions.push({ id: 7770002, account_id: 3002, date: x.asOf, amount: 19,
          payee: 'TFR-TO C/C', category_name: 'Credit Card Payment', currency: 'cad', is_pending: false, status: 'reviewed' });
      }, asOf, true);
      const report = active;
      const credit = period => period.stackSummary.credit;
      const coldData = await fetch(makeTwin('2026-09-19'));
      assert.equal(coldData.liveOverlay.scopedCardRefresh, true, 'missing prior line does not prevent independent release');
      const coldAt = now, calls = mock.calls.length;
      const coldReplay = await Refresh.serve(baseline.data, env, { preferObservation: true });
      assert.equal(mock.calls.length, calls, 'first accepted scoped observation can replay without checking the provider again');
      assert.equal(coldReplay.liveOverlay.fetchedAt, coldAt, 'cold replay keeps the genuine observation date');
      assert.equal(coldReplay.liveOverlay.scopedCardRefresh, true);
      assert.equal(billsRow(coldReplay).value, 610, 'cold replay keeps the new Bills balance');
      assert.equal(coldReplay.liveOverlay.lastKnownCardActivity, undefined, 'cold replay has no old card figures');
      const cold = credit(report(coldData));
      const relevant = lines => lines.filter(line => ['travelvisa', 'mbna'].includes(line.id));
      assert.equal(relevant(cold.lines).length, 2);
      for (const line of relevant(cold.lines)) {
        assert.equal(line.cardActivityHold, true);
        assert.equal(line.cardActivityAsOf, undefined);
        assert.equal(line.spent.amount, null, 'no prior observation: no false zero');
        assert.equal(line.target.amount, null);
      }
      assert.equal(report(coldData).stackSummary.surplus.amount, 659, 'step 1: 1,000 - 341');
      const clear = await fromClear();
      assert.equal(report(clear).stackSummary.surplus.amount, 780, 'step 2: 1,000 - 220, the plan being the larger');
      const earlier = credit(report(clear));
      const scoped = await fetch(makeTwin('2026-09-20'));
      assert.equal(scoped.liveOverlay.scopedCardRefresh, true, 'both exact twin pairs are attributable');
      assert.equal(scoped.liveOverlay.fetchedAt, now);
      assert.equal(scoped.liveOverlay.retainedRefresh, undefined);
      assert.equal(billsRow(scoped).value, 610);
      assert.ok(Date.parse(scoped.liveOverlay.fetchedAt) > Date.parse(clear.liveOverlay.fetchedAt));
      const current = report(scoped), lines = credit(current).lines;
      assert.equal(current.balanceAfterDeductions, null);
      // Step 3. The two posted rows of each doubtful group count, their authorization does not: 341 spent, over the 220 planned.
      assert.equal(current.stackSummary.surplus.amount, 659, 'step 3: 1,000 - 341, never above what the rows support');
      assert.equal(current.stackSummary.surplus.trust, 'estimated');
      assert.equal(current.budgetHold, 341);
      const groceries = current.householdBudget.find(row => row.id === 'groceries');
      assert.equal(groceries.spent, 341, 'posted 60 + 72 + 73, 33 + 47 + 48 and 8');
      assert.equal(groceries.recon.filter(row => !row.pending).reduce((sum, row) => sum + row.amount, 0), 341, 'the listed posted rows are the figure');
      assert.equal(current.fromTodayFunding.availableNow, null);
      for (const line of relevant(lines)) {
        const prior = earlier.lines.find(c => c.id === line.id);
        assert.equal(line.cardActivityHold, true);
        assert.equal(line.cardActivityAsOf, '2026-09-19');
        // That the row and its spent figure stay at the earlier reading too is in test/test-held-card-last-reliable-figure-known-red.js.
        assert.equal(line.target.amount, { travelvisa: 60, mbna: 33 }[line.id], 'step 3: the last reliable amount to repay');
        assert.equal(line.target.amount, prior.target.amount);
        const doubtful = { travelvisa: [205, 276], mbna: [128, 174] }[line.id];
        for (const amount of [line.spent.amount, line.creditRow.total]) assert.ok(!doubtful.includes(amount), 'the doubtful new amount is not shown as the card\'s');
        assert.equal(line.deduction.amount, 0, 'every purchase on it is already in the 341, so the card takes nothing more');
        assert.equal(line.targetCovered.value, 'unknown');
      }
      const independent = lines.find(line => line.id === 'triangle');
      assert.equal(independent.cardActivityHold, undefined);
      assert.equal(independent.spent.amount, 8);
      assert.equal(credit(current).totals.target.amount, null);
      // The same picture again without asking the bank, as an ordinary page load gets it.
      const readsBefore = mock.calls.length;
      const again = await Refresh.serve(baseline.data, env, { preferObservation: true });
      assert.equal(mock.calls.length, readsBefore, 'the replay asks the bank for nothing');
      assert.equal(again.liveOverlay.fetchedAt, scoped.liveOverlay.fetchedAt);
      assert.equal(report(again).stackSummary.surplus.amount, 659);
      assert.deepEqual(relevant(credit(report(again)).lines).map(line => [line.id, line.cardActivityAsOf, line.target.amount]),
        [['travelvisa', '2026-09-19', 60], ['mbna', '2026-09-19', 33]], 'replay keeps both dated figures');
      // A restart: a server with an empty memory that has only the saved picture of step 2.
      const Pictures = require('../../scripts/retained-picture-store'), createStore = Pictures.create;
      const record = Pictures.encode({ context: { accountMap: { ...baseline.accountMap, scope: 'live' },
        categoryMapping: baseline.data.plan.budget.categories.map(({ id, from, class: kind }) => JSON.parse(JSON.stringify({ id, from, class: kind }))) },
      householdAccountId: '424242', lastBudgetAccountId: '424242', credentialSource: 'env', checkedAt: clear.liveOverlay.fetchedAt, data: clear });
      assert.ok(record, 'the clear picture can be saved');
      let loaded = 0;
      Pictures.create = options => {
        const store = createStore({ ...options, open: async () => ({ readPicture: async () => { loaded++; return record; } }) });
        return { ...store, ready: (_env, context) => store.ready({ [Pictures.FLAG]: 'on', [Pictures.URL_ENV]: 'invented' }, context) };
      };
      try { freshServer(); } finally { Pictures.create = createStore; }
      const restarted = await fetch(makeTwin('2026-09-20'));
      assert.equal(loaded, 1, 'the restarted server read the saved picture');
      assert.equal(restarted.liveOverlay.scopedCardRefresh, true);
      assert.equal(restarted.liveOverlay.fetchedAt, now);
      assert.equal(billsRow(restarted).value, 610);
      assert.equal(report(restarted).stackSummary.surplus.amount, 659);
      assert.deepEqual(relevant(credit(report(restarted)).lines).map(line => [line.id, line.cardActivityAsOf, line.target.amount]),
        [['travelvisa', '2026-09-19', 60], ['mbna', '2026-09-19', 33]], 'a restart keeps both dated figures');
      const periods = { monthly: [] };
      const page = await loadStackPage({ data: scoped, periods });
      assert.equal(page.status(), 'rendered');
      // Owner ruling (2026-12-02): the Credit rows stay bare, name and paid / total. A held card shows its last
      // reliable figure or a dash; the date is in the opened card, and the line under the refresh time says only that the refresh went through.
      // The figures check also runs Forecast itself before combining its
      // count with the rendered-page capture. Compare the actual captured
      // period fields, not just the option names or the shell's own values.
      const Snapshot = require('../../scripts/figures-snapshot');
      const rendered = page.context().recommendation.payPeriodViews.find(row => row.role === 'active');
      const prefix = 'period.' + rendered.start + '.';
      const observed = Snapshot.buildFiguresSnapshot(scoped, periods);
      assert.equal(observed[prefix + 'budgetHold'], rendered.budgetHold, 'the collector observes the scoped reserve');
      assert.equal(observed[prefix + 'balanceAfterDeductions'], rendered.balanceAfterDeductions);
      assert.ok(Number.isFinite(Snapshot.buildFiguresSnapshot(clear, periods)[prefix + 'budgetHold']),
        'ordinary qualified refresh still publishes its independently verified budget reserve');
      assert.equal(Object.hasOwn(Snapshot.pageOptions(clear, periods).cardLiveOverlay, 'scopedCardRefresh'), false);
      const unapplied = { ...scoped, liveOverlay: { ...scoped.liveOverlay, applied: false } };
      assert.equal(Snapshot.pageOptions(unapplied, periods).cardLiveOverlay, null, 'an unapplied overlay cannot admit scope');
      assert.doesNotMatch(page.blockHtml('credit'), /Purchases to confirm|As of|<small(?! class="stack-credit-bal)/);
      const shell = page.document.getElementById('stack-root');
      assert.match(shell.querySelector('[data-stack-updated]').textContent, /Sep.*20/);
      assert.match(shell.querySelector('[data-stack-refresh-status]').textContent, /^Refresh updated\.$/, 'no "to confirm" words on the page');
      const opened = id => page.sandbox.StackSheet.html(page.context(), 'card:' + id);
      for (const id of ['travelvisa', 'mbna']) assert.match(opened(id), /As of [^<]*Sep[^<]*19/, 'the opened doubtful card carries the date');
      assert.doesNotMatch(opened('triangle'), /As of/, 'the clear card is of this reading');
      const { buildPacket } = require('../../scripts/assistant-packet');
      const packet = buildPacket({ data: scoped, periods: { monthly: [] }, questionsMarkdown: '' });
      for (const line of relevant(packet.current.creditRepayments.lines)) {
        // The packet states the pair the row prints, marked as not of this reading.
        assert.equal(line.status, 'to-confirm', 'a dated card amount is not republished as a current one');
        assert.equal(line.newChargesUnavailable, true);
        assert.equal(line.paidBack, 0, 'nothing was paid on either card in either reading');
        assert.ok(![205, 276, 128, 174].includes(line.target));
        assert.equal(line.retainedAsOf, '2026-09-19');
      }
      assert.ok(Number.isFinite(packet.current.creditRepayments.lines.find(line => line.id === 'triangle').target));
      const wrongPeriod = structuredClone(scoped);
      wrongPeriod.liveOverlay.lastKnownCardActivity.start = '2026-09-04';
      wrongPeriod.liveOverlay.lastKnownCardActivity.end = '2026-09-17';
      for (const line of relevant(credit(report(wrongPeriod)).lines)) {
        assert.equal(line.paidBack.amount, null, 'the preceding period cannot supply current Credit');
        assert.equal(line.target.amount, null);
        assert.equal(line.cardActivityAsOf, undefined);
      }
      const nativeCandidate = (mutate, balance = 623) => fixture([
        ...nativeGroup('card', 7764000, 'one', 40), ...nativeGroup('card2', 7765000, 'two', 21), ...baseRows,
      ], balance, input => {
        for (const i of [3, 4]) input.payload.accounts[i].balance_last_update = '2026-09-17T17:00:00Z';
        input.payload.transactions.push({ id: 7770003, account_id: 3002, date: input.asOf, amount: 12,
          payee: 'Invented diner', category_name: 'Restaurants', currency: 'cad', is_pending: false, status: 'reviewed' });
        mutate?.(input);
      }, '2026-09-20', true);
      const source = nativeCandidate();
      const observedNative = Live.fromObservation(source).data;
      const verifiedNative = reports(observedNative).cardPurchaseCoverage;
      assert.equal(verifiedNative.status, 'unavailable', 'native disagreement does not resolve a purchase');
      assert.equal(verifiedNative.issues.filter(i => i.code === 'coverage-replacement-ambiguous').length, 2);
      assert.equal(verifiedNative.issues.filter(i => i.code === 'coverage-identity-ambiguous').length, 4);
      assert.equal(verifiedNative.refreshHoldCards?.length, 2, 'native closed ambiguity is independently attributable on both cards');
      const malformed = structuredClone(observedNative);
      const groupMember = malformed.liveOverlay.currentPeriodActuals.transactions.find(row => row.nativeCardReplacementCount === 3);
      delete groupMember.nativeCardReplacementCount;
      assert.equal(reports(malformed).cardPurchaseCoverage.refreshHoldCards, undefined,
        'no native scope when even one candidate lacks the same-pass proof');
      await fromClear();
      const served = await fetch(source);
      assert.equal(served.liveOverlay.scopedCardRefresh, true);
      assert.equal(served.liveOverlay.fetchedAt, now);
      assert.equal(billsRow(served).value, 623);
      const nativeView = report(served), nativeCredit = credit(nativeView);
      // By hand: 60 + 41 + 42, 33 + 22 + 23 and 8 = 229 of Groceries, and Restaurants 12: 241 spent, over the 220 planned.
      assert.equal(nativeView.budgetHold, 241);
      assert.equal(nativeView.householdBudget.find(row => row.id === 'groceries').spent, 229);
      assert.equal(nativeView.householdBudget.find(row => row.id === 'restaurants').spent, 12,
        'independently verified budget category still advances');
      assert.equal(nativeView.stackSummary.surplus.amount, 759, '1,000 - 241');
      assert.equal(nativeView.balanceAfterDeductions, null);
      for (const line of relevant(nativeCredit.lines)) {
        assert.equal(line.cardActivityHold, true);
        assert.equal(line.cardActivityAsOf, '2026-09-19');
        assert.equal(line.target.amount, earlier.lines.find(prior => prior.id === line.id).target.amount);
      }
      assert.equal(nativeCredit.lines.find(line => line.id === 'triangle').spent.amount, 8);
      assert.equal(nativeCredit.lines.find(line => line.id === 'triangle').cardActivityHold, undefined);
      assert.ok(!JSON.stringify(served.liveOverlay.currentPeriodActuals).includes('invented-one-authorization'),
        'native predecessor identities never leave the provider reader');
      const nativePage = await loadStackPage({ data: served, periods: { monthly: [] } });
      assert.equal(nativePage.status(), 'rendered');
      assert.match(nativePage.document.getElementById('stack-root')
        .querySelector('[data-stack-updated]').textContent, /Sep.*20/);
      assert.doesNotMatch(nativePage.blockHtml('credit'), /<small(?! class="stack-credit-bal)|As of|Purchases to confirm/);
      // Which cards are in doubt, and Surplus. Moving a row to another card or category moves no money: 241 spent, 759. The shared
      // destination is 19 leaving for a card nobody named, taken off once: 740. The same row as money coming in is in
      // test/test-unnamed-card-money-in-keeps-old-page-known-red.js.
      for (const [reason, change, doubtful, surplus] of [
        ['native account disagreement', input => { input.payload.transactions[2].account_id = 3007; }, ['travelvisa', 'triangle', 'mbna'], 759],
        ['shared destination', input => { input.payload.transactions.push({ ...input.payload.transactions[2],
          id: 7770002, account_id: 3002, amount: 19, category_name: 'Credit Card Payment', payee: 'TFR-TO C/C',
          plaid_metadata: undefined }); }, ['travelvisa', 'mbna'], 740],
        ['unreadable unit', input => { input.payload.transactions[2].currency = 'usd'; }],
        ['mixed affected categories', input => { input.payload.transactions[2].category_name = 'Fuel'; }, ['travelvisa', 'mbna'], 759],
      ]) {
        const fixture = nativeCandidate(change, 624);
        const before = await fromClear();
        const heldLines = await fetch(fixture);
        if (reason === 'unreadable unit') {
          assert.equal(heldLines.liveOverlay.scopedCardRefresh, undefined, 'source qualification still refuses invalid currency');
          assert.equal(heldLines.liveOverlay.retainedRefresh?.observedAt, before.liveOverlay.fetchedAt);
        } else {
          assert.equal(heldLines.liveOverlay.scopedCardRefresh, true, reason);
          assert.equal(heldLines.liveOverlay.retainedRefresh, undefined, reason);
          assert.equal(billsRow(heldLines).value, 624, reason);
          const view = report(heldLines), held = credit(view).lines.filter(line => line.cardActivityHold);
          assert.deepEqual(held.map(line => line.id), doubtful, reason);
          for (const line of held) {
            assert.equal(line.cardActivityAsOf, '2026-09-19', reason);
            assert.equal(line.target.amount, { travelvisa: 60, mbna: 33, triangle: 8 }[line.id], reason);
          }
          assert.equal(credit(view).totals.target.amount, null, reason);
          assert.equal(view.stackSummary.surplus.amount, surplus, reason);
          assert.equal(view.balanceAfterDeductions, null, reason);
          assert.equal(view.fromTodayFunding.availableNow, null, reason);
        }
      }
      // OD-094: a generic posted Bills debit carries its own qualified
      // card note. A stale issuer reading is neither required nor refreshed
      // by it. The two independently scoped replacements above must not
      // withhold the new payment to a third card, even before its mirror.
      function namedDebit(issuer, shared = false) {
        const input = makeTwin('2026-09-20', shared);
        input.payload.accounts[0].balance = 602;
        input.payload.accounts.find(account => account.id === 3007).balance_last_update = '2026-09-17T17:00:00Z';
        input.payload.transactions.push({
          id: 7770004, account_id: 3001, date: input.asOf, amount: 8,
          payee: 'Invented generic debit', category_name: 'Credit Card Payment',
          notes: 'card payment: Triangle Mastercard', currency: 'cad', is_pending: false, status: 'reviewed',
        });
        if (issuer) input.payload.transactions.push({
          id: 7770006, account_id: 3007, date: input.asOf, amount: -8,
          payee: 'Invented issuer receipt', category_name: 'Credit Card Payment',
          currency: 'cad', is_pending: false, status: 'reviewed',
        });
        return input;
      }
      for (const issuer of [false, true]) {
        const input = namedDebit(issuer);
        const observation = Live.fromObservation(input).data;
        assert.equal(Memory.completeTransactionCohort(observation), true);
        const coverage = reports(observation).cardPurchaseCoverage;
        await fromClear();
        const accepted = await fetch(input);
        assert.equal(accepted.liveOverlay.scopedCardRefresh, true,
          'an exact Bills note admits independent slices without the issuer credit');
        assert.equal(accepted.liveOverlay.fetchedAt, now);
        assert.equal(accepted.liveOverlay.retainedRefresh, undefined);
        assert.equal(billsRow(accepted).value, 602, 'observed Bills has already paid this debit');
        assert.equal(coverage.payments.length, 1, 'one payment, even with its later issuer mirror');
        assert.equal(coverage.payments[0].amount, 8);
        assert.equal(coverage.payments[0].backfill, 8);
        assert.ok(!coverage.issues.some(issue => issue.code === 'coverage-payment-destination-unconfirmed'));
        const view = report(accepted), other = credit(view).lines.find(line => line.id === 'triangle');
        assert.equal(other.cardActivityHold, undefined);
        assert.equal(other.paidBack.amount, 8);
        assert.equal(view.stackSummary.surplus.amount, 659, 'the 8 pays a purchase already in the 341: 1,000 - 341');
        assert.equal(view.balanceAfterDeductions, null, 'replacement ambiguity still withholds combined cash');
        assert.equal(view.fromTodayFunding.availableNow, null);
      }

      // Moving the first-proof note onto the affected card cannot
      // certify an unresolved twin. Unlike the disjoint-card control
      // above, the combined cash is still unknowable.
      const sameCard = fixture([...twin, ['bills', 8, null, 'cash', {
        payee: 'Invented generic debit', category_name: 'Credit Card Payment', notes: 'card payment: Travel Visa',
      }]], 602);
      const sameProof = reports(Live.fromObservation(sameCard).data);
      assert.ok(sameProof.cardPurchaseCoverage.issues.some(issue => issue.code === 'coverage-replacement-ambiguous'));
      assert.equal(sameProof.payPeriodViews.find(row => row.role === 'active').stackSummary.surplus.amount, 850,
        'by hand 60 + 26 + 27 = 113, inside the 150 planned, and the 8 paid them back: 1,000 - 150');
      assert.equal(sameProof.payPeriodViews.find(row => row.role === 'active').balanceAfterDeductions, null);

      const underBacked = nativeCandidate(undefined, 120);
      assert.equal(reports(Live.fromObservation(underBacked).data).cardPurchaseCoverage.refreshHoldCards, undefined,
        'verified Bills stock must back every candidate, not just the incumbent first copy');
      await fromClear();
      const heldBacking = await fetch(underBacked);
      assert.equal(heldBacking.liveOverlay.scopedCardRefresh, true);
      assert.equal(report(heldBacking).balanceAfterDeductions, null);
      assert.equal(report(heldBacking).fromTodayFunding.availableNow, null);
      // One bank-posted Bills debit whose destination is unconfirmed is not a card receipt.
      // It can coexist with independently proved, stale replacement shapes without retaining old unrelated cash.
      const soft = makeTwin('2026-09-20');
      soft.payload.transactions.push({ id: 7770010, account_id: 3001, date: soft.asOf, amount: 19,
        payee: 'TFR-TO C/C', category_name: 'Credit Card Payment', currency: 'cad', is_pending: false, status: 'reviewed' });
      soft.payload.accounts[0].balance = 611;
      const mixed = reports(Live.fromObservation(soft).data).cardPurchaseCoverage;
      assert.ok(mixed.issues.some(issue => issue.code === 'coverage-payment-destination-unconfirmed'), 'destination still reads unconfirmed');
      assert.ok(mixed.issues.some(issue => issue.code === 'coverage-replacement-ambiguous'), 'replacement still reads ambiguous');
      assert.equal(mixed.payments.length, 0, 'anonymous Bills debit pays no card in Forecast');
      await fromClear();
      const released = await fetch(soft);
      assert.equal(released.liveOverlay.scopedCardRefresh, true, 'the two replacement holds are scoped even with an unallocated Bills debit');
      assert.equal(released.liveOverlay.fetchedAt, now);
      assert.equal(released.liveOverlay.retainedRefresh, undefined);
      assert.equal(billsRow(released).value, 611, 'unrelated Bills cash advances');
      const mixedView = report(released), mixedCredit = credit(mixedView);
      assert.equal(mixedView.balanceAfterDeductions, null);
      assert.equal(mixedView.stackSummary.surplus.amount, 640, '1,000 - 341 - the 19 paid to a card nobody named');
      assert.equal(mixedView.fromTodayFunding.availableNow, null);
      assert.equal(mixedCredit.totals.target.amount, null);
      assert.ok(mixedCredit.unconfirmedPayments.some(row => row.amount === 19), 'the unallocated debit still reads To confirm');
      assert.ok(relevant(mixedCredit.lines).every(line => line.cardActivityHold === true));
      assert.equal(mixedCredit.lines.find(line => line.id === 'triangle').cardActivityHold, undefined);
      const mixedPage = await loadStackPage({ data: released, periods: { monthly: [] } });
      assert.equal(mixedPage.status(), 'rendered');
      const currentCash = mixedPage.blockHtml('cards').split('data-stack-card="billsacct"')[1]?.split('</summary>')[0];
      assert.match(currentCash, /\$611\b/, 'Stack prints the current observed Bills balance');
      const mixedRoot = mixedPage.document.getElementById('stack-root');
      assert.match(mixedRoot.querySelector('[data-stack-updated]').textContent, /Sep.*20/);

      // Prove the independently confirmed gross payment on the authenticated
      // page path with both hold codes, before and after its issuer mirror.
      const accountMap = JSON.stringify({ ...baseline.accountMap, scope: 'live' });
      const flags = fs.mkdtempSync(path.join(os.tmpdir(), 'atlas-invented-whole-hold-'));
      const flag = path.join(flags, 'withhold');
      const preload = [__filename, require.resolve('../test-last-non-withheld-picture')]
        .map(file => '--require "' + file.replace(/\\/g, '/') + '"').join(' ');
      const browserEnv = { ...Helpers.environment(mock.base), ATLAS_PROVIDER_ACCOUNT_MAP_JSON: accountMap,
        SITE_PASSWORD: Helpers.PASS, SESSION_SECRET: randomBytes(32).toString('hex'),
        ATLAS_SYNTHETIC_WITHHOLD_FLAG: flag, NODE_OPTIONS: preload };
      const restoreBrowserData = useInventedFiles(baseline.data);
      freshServer();
      delete require.cache[require.resolve('../../server')];
      const site = require('../../server').createApplication({ env: browserEnv }).listen(0, '127.0.0.1');
      try {
        await require('node:events').once(site, 'listening');
        const base = 'http://127.0.0.1:' + site.address().port;
        const login = await globalThis.fetch(base + '/login', { method: 'POST', redirect: 'manual',
          body: new URLSearchParams({ password: Helpers.PASS }) });
        assert.equal(login.status, 302);
        const cookie = login.headers.get('set-cookie').split(';')[0];
        const request = (suffix = '') => globalThis.fetch(base + '/data.json' + suffix, { headers: { cookie } });
        const checkFinished = async accept => {
          let page;
          await Helpers.until(async () => {
            const status = await request('?refresh=status');
            page = await status.json();
            return status.ok && status.headers.get('X-Atlas-Refresh-State') !== 'running' && accept(page);
          }, 'qualified browser result for scoped credit');
          return page;
        };
        const readPage = async (input, accept = page => page.liveOverlay?.fetchedAt === now) => {
          now = clock(input.asOf);
          browserEnv.ATLAS_LIVE_OVERLAY_NOW = now;
          mock.payload(input.payload);
          const response = await request('?refresh=force');
          assert.equal(response.status, 202);
          await response.arrayBuffer();
          return checkFinished(accept);
        };
        const prior = await readPage(baseline);
        assert.equal(billsRow(prior).value, 500);
        assert.equal(prior.liveOverlay.retainedRefresh, undefined);
        for (const issuer of [false, true]) {
          const source = namedDebit(issuer, true);
          const published = await readPage(source);
          const after = reports(published);
          const current = report(published);
          const display = credit(current);
          const line = display.lines.find(row => row.id === 'triangle');
          assert.ok(published.liveOverlay.scopedCardRefresh, 'same-period shared coverage cannot retain the entire page');
          assert.equal(current.start, report(prior).start, 'new Bills evidence stays in the same pay period');
          assert.equal(published.liveOverlay.retainedRefresh, undefined);
          for (const code of ['coverage-payment-destination-unconfirmed', 'coverage-replacement-ambiguous'])
            assert.ok(after.cardPurchaseCoverage.issues.some(issue => issue.code === code));
          assert.equal(after.cardPurchaseCoverage.payments.length, 1, 'the issuer mirror must not count twice');
          // Its reading is late, not in doubt. What it lost of its own 8 bought is in test/test-late-card-beside-held-card-known-red.js.
          assert.equal(line.paidBack.amount, 8, 'one independently verified payment must appear on its own card line');
          assert.equal(line.creditRow.paid, 8);
          assert.equal(line.cardActivityHold, undefined, 'the doubt is local to the two cards that have it');
          assert.deepEqual(display.lines.filter(row => row.cardActivityHold).map(row => row.id), ['travelvisa', 'mbna']);
          assert.ok(display.lines.every(row => row.confirmedPaymentSent === undefined));
          assert.equal(display.totals.rowTotals.paid, 27, 'the heading: the 8 on its row and the 19 no card is named for, once');
          assert.equal(display.totals.paidBack.amount, null, 'no partial sum as the combined total');
          assert.equal(display.totals.target.amount, null);
          assert.equal(current.stackSummary.surplus.amount, 640, '1,000 - 341 - the unnamed 19; the 8 pays a purchase already counted');
          assert.equal(current.balanceAfterDeductions, null);
          assert.equal(current.fromTodayFunding.availableNow, null);
          assert.equal(billsRow(published).value, 602);
          const page = await loadStackPage({ data: published, periods: { monthly: [] } });
          assert.equal(page.status(), 'rendered');
          const cardHtml = page.blockHtml('credit').split('data-stack-sheet="card:triangle"')[1]?.split('</li>')[0];
          assert.match(cardHtml, /aria-label="Paid back \$8"/);
          assert.doesNotMatch(cardHtml, /is-good/);
          const dropdown = page.blockHtml('waterfall').split('data-debt-id="triangle"')[1]?.split('</li>')[0] || '';
          assert.match(dropdown, /wf-card-ratio"><span class="n">\$8</, 'the dropdown reads the same confirmed payment');
          const answer = buildPacket({ data: published, periods: { monthly: [] }, questionsMarkdown: '' })
            .current.creditRepayments.lines.find(row => row.id === 'triangle');
          assert.equal(answer.paidBack, 8);
          assert.equal(answer.status, undefined);
        }

        // The Budget page must serve one genuine scoped publication, not
        // revive the prior clear Budget while an unrelated card is held.
        const scopedInput = namedDebit(true, true);
        scopedInput.payload.accounts[0].balance = 631;
        const scopedPage = await readPage(scopedInput);
        const assertScopedPage = async (data, publication, mayBeDated) => {
          assert.equal(data.liveOverlay.fetchedAt, publication.liveOverlay.fetchedAt,
            'serve the qualifying scoped publication, not the earlier clear picture');
          assert.equal(data.liveOverlay.scopedCardRefresh, true);
          assert.equal(billsRow(data).value, 631, 'independent Bills evidence is visible');
          const view = report(data);
          assert.equal(view.stackSummary.surplus.amount, 640, '1,000 - 341 - the unnamed 19');
          assert.equal(view.balanceAfterDeductions, null);
          assert.equal(view.fromTodayFunding.availableNow, null);
          assert.deepEqual(credit(view).lines.filter(line => line.cardActivityHold).map(line =>
            [line.id, line.cardActivityAsOf, line.target.amount, line.paidBack.amount > 0]),
          [['travelvisa', '2026-09-19', 60, false], ['mbna', '2026-09-19', 33, false]],
          'a figure from the clear picture carries its own date, never as a current one');
          assert.equal(credit(view).totals.target.amount, null);
          assert.equal(Boolean(data.liveOverlay.retainedRefresh), mayBeDated, 'retention never makes an old check current');
          const page = await loadStackPage({ data, periods: { monthly: [] } });
          assert.equal(page.status(), 'rendered');
          const root = page.document.getElementById('stack-root');
          assert.match(root.querySelector('[data-stack-updated]').textContent, /Sep.*20/);
          assert.match(root.querySelector('[data-stack-refresh-status]').textContent,
            mayBeDated ? /^Showing the earlier reading\.$/ : /^Refresh updated\.$/);
        };
        await assertScopedPage(scopedPage, scopedPage, false);
        minute += 6;
        now = clock(scopedInput.asOf);
        const older = await request('?refresh=status');
        assert.equal(older.status, 200);
        assert.equal(older.headers.get('X-Atlas-Observation-Qualified'), 'false');
        await assertScopedPage(await older.json(), scopedPage, true);

        // Hold the fake bank before it can publish the next check. Assert
        // both the Refresh response and a reopen that joins the same worker.
        const recent = await readPage(scopedInput);
        now = clock(scopedInput.asOf);
        browserEnv.ATLAS_LIVE_OVERLAY_NOW = now;
        const reachedProvider = mock.calls.length;
        mock.hold();
        try {
          const pendingRefresh = await request('?refresh=force');
          assert.equal(pendingRefresh.status, 202);
          assert.equal(pendingRefresh.headers.get('X-Atlas-Refresh-State'), 'running');
          await assertScopedPage(await pendingRefresh.json(), recent, true);
          await Helpers.until(() => mock.calls.length > reachedProvider, 'a browser worker is waiting for the provider');
          const reopened = await request();
          assert.equal(reopened.status, 200);
          assert.equal(reopened.headers.get('X-Atlas-Refresh-State'), 'running');
          await assertScopedPage(await reopened.json(), recent, true);
        } finally { mock.release(); }
        await checkFinished(page => page.liveOverlay?.fetchedAt === now);

        // The same replacement ambiguity can coexist with a true
        // whole-display hold. Simulate that extra hold via the incumbent
        // worker preload, then let it age: only the original clear slot may
        // serve, not the newer scoped (nor whole-held) picture.
        assert.ok(reports(Live.fromObservation(scopedInput).data).cardPurchaseCoverage.issues
          .some(issue => issue.code === 'coverage-replacement-ambiguous'));
        fs.writeFileSync(flag, '1');
        const stillClear = await readPage(scopedInput, page =>
          page.liveOverlay?.retainedRefresh?.attempt?.checkedAt === now);
        assert.equal(stillClear.liveOverlay.retainedRefresh.attempt.reason, 'current-plan-withheld');
        minute += 6;
        now = clock(scopedInput.asOf);
        const whole = await request('?refresh=status');
        assert.equal(whole.status, 200);
        const fallback = await whole.json();
        assert.equal(fallback.liveOverlay.fetchedAt, prior.liveOverlay.fetchedAt);
        assert.equal(billsRow(fallback).value, 500);
        assert.equal(fallback.liveOverlay.scopedCardRefresh, undefined);
        const wholePage = await loadStackPage({ data: fallback, periods: { monthly: [] } });
        const wholeRoot = wholePage.document.getElementById('stack-root');
        assert.match(wholeRoot.querySelector('[data-stack-updated]').textContent, /Sep.*19/);
        // Owner's decision of Dec 23, 2026: no status sentence on a kept picture; its date, above, says what it is.
        assert.equal(wholeRoot.querySelector('[data-stack-refresh-status]').textContent, '');

        fs.rmSync(flag);
        // The doubt ends when the bank keeps the link on one posted row only: every posted row stays, the authorizations are gone.
        const settled = namedDebit(true, true);
        settled.payload.accounts[0].balance = 530;
        settled.payload.accounts.forEach(account => { account.balance_last_update = '2026-09-20T17:00:00Z'; });
        settled.payload.transactions = settled.payload.transactions.filter(row => !row.is_pending);
        for (const row of settled.payload.transactions) {
          if (row.plaid_metadata?.transaction_id.endsWith('-posted-2')) row.plaid_metadata.pending_transaction_id = null;
          if (row.id === 7770002) Object.assign(row, { payee: 'Invented grocer', category_name: 'Groceries' }); // corrected in the ledger
        }
        const clean = await readPage(settled);
        const cleanView = report(clean);
        assert.equal(cleanView.stackSummary.surplus.amount, 640, '1,000 - 360: the 19 is Groceries now, 341 + 19');
        assert.deepEqual(credit(cleanView).lines.filter(line => ['travelvisa', 'mbna', 'triangle'].includes(line.id))
          .map(line => [line.id, line.cardActivityHold, line.creditRow.paid, line.creditRow.total]),
        [['travelvisa', undefined, 0, 205], ['triangle', undefined, 8, 8], ['mbna', undefined, 0, 128]], 'no hold is left behind');
        assert.equal(clean.liveOverlay.scopedCardRefresh, undefined);
        assert.equal(clean.liveOverlay.retainedRefresh, undefined);
        assert.equal(billsRow(clean).value, 530, 'a clean refresh still advances the clear picture');
      } finally {
        mock.release();
        fs.rmSync(flags, { recursive: true, force: true });
        site.closeAllConnections();
        await new Promise(resolve => site.close(resolve));
        restoreBrowserData();
      }

      // One row of money coming in as a card payment for no named card: every card is in doubt (it could belong to any), what each
      // bought still stands, and it raises nothing. The server refuses to serve this picture and keeps the whole old page: see
      // test/test-unnamed-card-money-in-keeps-old-page-known-red.js. Here the picture itself is checked.
      for (const issuer of [false, true]) {
        const source = namedDebit(issuer);
        unnamedMoneyIn(source);
        const published = scopedPicture(source);
        const after = reports(published), current = report(published), display = credit(current);
        const line = display.lines.find(row => row.id === 'triangle');
        for (const code of ['coverage-payment-destination-unconfirmed', 'coverage-replacement-ambiguous'])
          assert.ok(after.cardPurchaseCoverage.issues.some(issue => issue.code === code));
        assert.equal(after.cardPurchaseCoverage.payments.length, 1, 'the issuer mirror must not count twice');
        assert.equal(line.confirmedPaymentSent?.amount, 8, 'one independently verified payment must appear on its own card line');
        assert.equal(line.target.amount, null, 'an unproved target is not an exact denominator');
        assert.equal(line.cardActivityHold, true);
        assert.ok(display.lines.filter(row => row.id !== 'triangle').every(row => row.cardActivityHold
          && row.confirmedPaymentSent === undefined));
        assert.equal(display.totals.paidBack.amount, null, 'no partial sum as the combined total');
        assert.equal(display.totals.target.amount, null);
        assert.equal(current.stackSummary.surplus.amount, 659, '1,000 - 341: money in for no named card raises nothing');
        assert.equal(current.balanceAfterDeductions, null);
        assert.equal(current.fromTodayFunding.availableNow, null);
        const answer = buildPacket({ data: published, periods: { monthly: [] }, questionsMarkdown: '' })
          .current.creditRepayments.lines.find(row => row.id === 'triangle');
        assert.equal(answer.confirmedPaymentSent, 8);
      }
      const sharedInput = makeTwin('2026-09-20');
      unnamedMoneyIn(sharedInput);
      sharedInput.payload.accounts[0].balance = 625;
      sharedInput.payload.transactions.push({ id: 7770099, account_id: 3002, date: sharedInput.asOf, amount: 13,
        payee: 'Invented diner', category_name: 'Restaurants', currency: 'cad', is_pending: false, status: 'reviewed' });
      const shared = scopedPicture(sharedInput);
      assert.equal(shared.liveOverlay.scopedCardRefresh, true, 'shared destination cannot freeze independent observations');
      assert.equal(shared.liveOverlay.retainedRefresh, undefined);
      assert.equal(billsRow(shared).value, 625);
      const uncertain = reports(shared).cardPurchaseCoverage;
      for (const code of ['coverage-payment-destination-unconfirmed', 'coverage-replacement-ambiguous'])
        assert.ok(uncertain.issues.some(issue => issue.code === code));
      assert.equal(uncertain.status, 'unavailable');
      assert.equal(uncertain.payments.length, 0);
      const sharedView = report(shared);
      assert.equal(sharedView.start, mixedView.start);
      assert.deepEqual(sharedView.stackSummary.income, mixedView.stackSummary.income);
      assert.deepEqual(sharedView.stackSummary.bills, mixedView.stackSummary.bills);
      assert.equal(sharedView.householdBudget.find(row => row.id === 'restaurants').spent, 13);
      assert.equal(sharedView.householdBudget.find(row => row.id === 'groceries').spent, 341);
      assert.equal(sharedView.balanceAfterDeductions, null);
      assert.equal(sharedView.fromTodayFunding.availableNow, null);
      assert.equal(sharedView.stackSummary.surplus.amount, 646, '1,000 - (341 + 13): the 19 coming in raises nothing');
      assert.equal(sharedView.stackSummary.surplus.terms.credit, 0, 'every purchase is in the Budget already');
      assert.equal(credit(sharedView).totals.target.amount, null);
      assert.ok(credit(sharedView).lines.every(line => line.cardActivityHold
        && line.target.amount === null && !line.cardActivityAsOf));
      assert.deepEqual(credit(sharedView).lines.filter(line => line.paidBack.amount !== null).map(line => [line.id, line.paidBack.amount, line.paidBack.trust]),
        [['triangle', 0, 'estimated']], 'only the card with a clear reading of its own has a paid-back figure');
      const sharedPacket = buildPacket({ data: shared, periods: { monthly: [] }, questionsMarkdown: '' });
      assert.ok(sharedPacket.current.creditRepayments.lines.every(line => line.status === 'to-confirm'
        && line.paidBack === 0 && line.retainedAsOf === undefined), 'every pair is marked as not confirmed');
      const sharedPage = await loadStackPage({ data: shared, periods: { monthly: [] } });
      assert.equal(sharedPage.status(), 'rendered');
      const sharedRoot = sharedPage.document.getElementById('stack-root');
      assert.match(sharedRoot.querySelector('[data-stack-updated]').textContent, /Sep.*20/);
      assert.doesNotMatch(sharedRoot.querySelector('[data-stack-refresh-status]').textContent, /Refresh withheld/);
      return;
    }
    const cold = await fetch(fixture(twin, 590));
    assert.equal(cold.liveOverlay.retainedRefresh, undefined, 'a cold card hold has no full picture');
    const coldAdvice = reports(cold);
    assert.equal(coldAdvice.cardPurchaseCoverage.status, 'unavailable');
    assert.equal(available(coldAdvice), null, 'unproven available cash stays unknown');

    const clear = await fromClear();
    assert.equal(clear.liveOverlay.retainedRefresh, undefined);
    assert.equal(billsRow(clear).evidenceDate, baseline.asOf, 'the bank reading supplies the overlaid row date');
    assert.equal(available(reports(clear)), 500 - 25 - 150, 'cash less the minimum and the grocery reserve');

    for (const [name, input, issue] of [
      ['unreadable units', fixture([purchase(60, { currency: 'usd' })], 591), 'coverage-currency-or-amount-unconfirmed'],
      ['ambiguous copies', fixture(twin, 592), 'coverage-replacement-ambiguous'],
    ]) {
      const current = reports(Live.fromObservation(input).data);
      assert.equal(current.cardPurchaseCoverage.status, 'unavailable', name);
      assert.ok(current.cardPurchaseCoverage.issues.some(row => row.code === issue), name);
      assert.equal(available(current), null, name);
      await fromClear();
      const held = await fetch(input);
      if (name === 'unreadable units') {
        assert.equal(held.liveOverlay.scopedCardRefresh, undefined, 'source qualification still refuses invalid currency');
        assert.equal(billsRow(held).value, 500);
      } else {
        assert.equal(held.liveOverlay.retainedRefresh, undefined, name);
        assert.equal(held.liveOverlay.scopedCardRefresh, true, name);
        assert.equal(held.refreshTrust.displayState, 'attention-needed', name);
        assert.equal(available(reports(held)), null, name);
      }
    }

    const calls = mock.calls.length;
    const replay = await Refresh.serve(baseline.data, env, { preferObservation: true });
    assert.equal(mock.calls.length, calls, 'ordinary load replays the held source');
    assert.equal(replay.liveOverlay.retainedRefresh, undefined);
    assert.equal(replay.liveOverlay.scopedCardRefresh, true);
    const page = await loadStackPage({ data: replay, periods: { monthly: [] } });
    assert.equal(page.status(), 'rendered');
    const billsCard = page.blockHtml('cards').split('data-stack-card="billsacct"')[1]?.split('</summary>')[0];
    assert.match(billsCard, /\$592\b/);

    const staleOne = fixture(twin, 596, x => {
      x.payload.accounts[3].balance_last_update = '2026-09-17T17:00:00Z';
    });
    await fromClear();
    const scopedSingle = await fetch(staleOne);
    assert.equal(scopedSingle.liveOverlay.scopedCardRefresh, true, 'a uniquely identified twin releases independent evidence');
    assert.equal(billsRow(scopedSingle).value, 596);
    assert.equal(scopedSingle.liveOverlay.retainedRefresh, undefined);
    assert.equal(available(reports(scopedSingle)), null, 'releasing observed cash must not release spending permission');

    // Explicit declared history bounds reach the observer directly. The
    // localhost transport above supplies the requested window instead.
    const memory = Memory.create(), context = 'invented-card-history';
    const publish = (input, data) => memory.publish(context, { schema: Memory.SCHEMA, payload: input.payload }, {
      context, checkedAt: input.payload.fetchedAt, data,
    });
    publish(baseline, Live.fromObservation(baseline).data);
    for (const [startDate, endDate] of [['2026-09-19', '2026-09-20'], ['2026-09-18', '2026-09-19']]) {
      const input = fixture(clearRows, 599, x => Object.assign(x.payload.transactionWindow, { startDate, endDate }));
      const data = Live.fromObservation(input).data;
      assert.ok(Memory.completeTransactionCohort(data), 'a complete response can miss the card history interval');
      assert.ok(reports(data).cardPurchaseCoverage.issues.some(row => row.code === 'coverage-history-incomplete'));
      publish(input, data);
      assert.equal(billsRow(memory.readDisplay(context).data).value, 599, 'the incomplete card history belongs to the new source');
      assert.equal(billsRow(memory.readClearDisplay(context).data).value, 500, 'thin or stale card history keeps the earlier picture');
    }

    // Unlinked look-alikes are two purchases: 120 of Groceries inside the 150 planned, so nothing is in doubt and 430 - 25 - 150 is free.
    const alike = await fromClear().then(() => fetch(fixture([...clearRows, purchase(60, { ...pending, id: 7760009 })], 430)));
    assert.equal(reports(alike).cardPurchaseCoverage.status, 'ready');
    assert.equal(alike.liveOverlay.scopedCardRefresh, undefined);
    assert.equal(active(alike).stackSummary.surplus.amount, 850);
    assert.equal(available(reports(alike)), 255);

    for (const [rows, cash, basis, shouldBeExact, surplus] of [
      [[...clearRows, ['bills', 20, null, 'cash']], 440, 'card-payment-destination-unconfirmed', true, 830], // 1,000 - 150 - the unnamed 20
      [[...clearRows, ['weekly', 20, null, 'cash']], 460, 'card-payment-destination-unconfirmed', true, 830], // the same from Weekly (Amendment 3.3; #2518): it held the page before
      [twin, 430, undefined, false, 850], // in doubt, not an estimate of the coverage: 113 is inside the 150 planned
      [clearRows, 5, 'card-bills-backing-shortfall', false, 850],
    ]) {
      await fromClear();
      const current = await fetch(fixture(rows, cash));
      assert.equal(current.liveOverlay.retainedRefresh, undefined, basis);
      assert.equal(billsRow(current).value, cash, basis);
      assert.equal(billsRow(current).evidenceDate, baseline.asOf, basis + ' uses the current bank reading date');
      const advice = reports(current);
      assert.equal(advice.cardPurchaseCoverage.estimateBasis, basis);
      assert.equal(advice.cardPurchaseCoverage.status, rows === twin ? 'unavailable' : 'ready');
      assert.equal(active(current).stackSummary.surplus.amount, surplus, basis);
      assert.equal(current.refreshTrust.exactFiguresAvailable, shouldBeExact);
      if (cash === 5) assert.equal(available(advice), 0, 'verified shortage preserves the actual Bills balance and the zero spending room');
    }
  } finally {
    Date.now = originalNow;
    if (previousRefresh) require.cache[modulePath] = previousRefresh;
    else delete require.cache[modulePath];
    await mock.close();
  }
}

async function proveCardHoldRetainedPicture() {
  const restoreFiles = useInventedFiles();
  try { await checkRefreshAndReplay(true); await checkRefreshAndReplay(); }
  finally { restoreFiles(); }
}
// One known fault on this file's invented world (test/test-*-known-red.js).
async function onCardHoldWorld(check) {
  const restoreFiles = useInventedFiles();
  try { await checkRefreshAndReplay(true, check); } finally { restoreFiles(); }
}

module.exports = { proveCardHoldRetainedPicture, onCardHoldWorld };
if (require.main === module) proveCardHoldRetainedPicture().then(() => console.log('PASS card hold retained picture'), error => { console.error(error); process.exitCode = 1; });
