'use strict';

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

async function checkRefreshAndReplay(multi = false) {
  const { world } = require('../fixtures/card-coverage-aggregate-world');
  const Helpers = require('../test-server-observation-memory');
  const Memory = require('../../scripts/server-observation-memory');
  const Live = require('../../scripts/live-plan');
  const Forecast = require('../../public/forecast');
  const { loadStackPage } = require('../lib/budget-page-harness');

  const purchase = (amount, extra) => ['card', amount, null, 'purchase', extra];
  const pending = { is_pending: true, status: 'pending' };
  const clearRows = [purchase(60)];
  const twin = [...clearRows, purchase(60, pending)];
  const ambiguous = [...twin, purchase(25), purchase(25, pending)];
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
  const baseline = multi ? fixture([...clearRows, ['card2', 33, '2026-09-19', 'purchase']], 500, undefined, '2026-09-19', true)
    : fixture(clearRows, 500);
  // The retained-picture decision also sees #1770's later-day overlay. Start
  // with a dated opening row whose value the current reading will replace.
  Object.assign(billsRow(baseline.data), { value: 480, evidenceDate: baseline.data.plan.opening.asOf });
  const mock = await Helpers.provider({ accountId: 424242 });
  const modulePath = require.resolve('../../scripts/server-live-refresh');
  const previousRefresh = require.cache[modulePath];
  delete require.cache[modulePath];
  const Refresh = require(modulePath);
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

  try {
    if (multi) {
      const makeTwin = (asOf, shared = false) => fixture([
        purchase(71), purchase(71, pending), ['card2', 46, null, 'purchase'], ['card2', 46, null, 'purchase', pending],
      ], 610, x => {
        for (const i of [3, 4]) x.payload.accounts[i].balance_last_update = '2026-09-17T17:00:00Z';
        if (shared) x.payload.transactions.push({ id: 7770002, account_id: 3002, date: x.asOf, amount: -19,
          payee: 'TFR-TO C/C', category_name: 'Credit Card Payment', currency: 'cad', is_pending: false, status: 'reviewed' });
      }, asOf, true);
      const report = data => reports(data).payPeriodViews.find(row => row.role === 'active');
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
      const clear = await fetch(baseline);
      const earlier = credit(report(clear));
      const scoped = await fetch(makeTwin('2026-09-20'));
      assert.equal(scoped.liveOverlay.scopedCardRefresh, true, 'both exact twin pairs are attributable');
      assert.equal(scoped.liveOverlay.fetchedAt, now);
      assert.equal(scoped.liveOverlay.retainedRefresh, undefined);
      assert.equal(billsRow(scoped).value, 610);
      assert.ok(Date.parse(scoped.liveOverlay.fetchedAt) > Date.parse(clear.liveOverlay.fetchedAt));
      const current = report(scoped), lines = credit(current).lines;
      assert.equal(current.balanceAfterDeductions, null);
      assert.equal(current.stackSummary.surplus.amount, null);
      assert.equal(current.budgetHold, null);
      assert.equal(current.householdBudget.find(row => row.id === 'groceries').spent, null);
      assert.deepEqual(current.householdBudget.find(row => row.id === 'groceries').recon, []);
      assert.equal(current.fromTodayFunding.availableNow, null);
      for (const line of relevant(lines)) {
        const prior = earlier.lines.find(c => c.id === line.id);
        assert.equal(line.cardActivityHold, true);
        assert.equal(line.cardActivityAsOf, '2026-09-19');
        assert.equal(line.spent.amount, prior.spent.amount);
        assert.equal(line.target.amount, prior.target.amount);
        assert.equal(line.deduction.amount, null);
        assert.equal(line.targetCovered.value, 'unknown');
      }
      const independent = lines.find(line => line.id === 'triangle');
      assert.equal(independent.cardActivityHold, undefined);
      assert.equal(independent.spent.amount, 8);
      assert.equal(credit(current).totals.target.amount, null);
      const periods = { monthly: [] };
      const page = await loadStackPage({ data: scoped, periods });
      assert.equal(page.status(), 'rendered');
      // Owner ruling (2026-12-02): the Credit rows stay bare, name and paid / total. A held card shows its last
      // reliable figure or a dash; the note and the date live only in the refresh-status line below.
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
      assert.match(shell.querySelector('[data-stack-refresh-status]').textContent, /Purchases to confirm|purchases to confirm/);
      assert.match(shell.querySelector('[data-stack-refresh-status]').textContent, /Invented.*Invented/i);
      assert.doesNotMatch(shell.querySelector('[data-stack-refresh-status]').textContent, /Independent invented card/i);
      const { buildPacket } = require('../../scripts/assistant-packet');
      const packet = buildPacket({ data: scoped, periods: { monthly: [] }, questionsMarkdown: '' });
      for (const line of relevant(packet.current.creditRepayments.lines)) {
        assert.equal(line.paidBack, null, 'a current-value packet field cannot republish a dated card amount');
        assert.equal(line.target, null);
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
      // A native authorization is claimed by two independently identified posted records
      // on a single card. Keep every row unresolved; this is a display proof, not a match.
      const nativeGroup = (account, key, value) => [
        [account, value, null, 'purchase', { ...pending, plaid_metadata: { transaction_id: 'invented-' + key + '-authorization' } }],
        ...[1, 2].map(i => [account, value + i, null, 'purchase', { plaid_metadata: {
          transaction_id: 'invented-' + key + '-posted-' + i, pending_transaction_id: 'invented-' + key + '-authorization',
        } }]),
      ];
      const nativeCandidate = (mutate, balance = 623) => fixture([
        ...nativeGroup('card', 'one', 40), ...nativeGroup('card2', 'two', 21),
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
      const served = await fetch(source);
      assert.equal(served.liveOverlay.scopedCardRefresh, true);
      assert.equal(served.liveOverlay.fetchedAt, now);
      assert.equal(billsRow(served).value, 623);
      const nativeView = report(served), nativeCredit = credit(nativeView);
      assert.equal(nativeView.budgetHold, null);
      assert.equal(nativeView.householdBudget.find(row => row.id === 'groceries').spent, null);
      assert.equal(nativeView.householdBudget.find(row => row.id === 'restaurants').spent, 12,
        'independently verified budget category still advances');
      assert.equal(nativeView.stackSummary.surplus.amount, null);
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
      for (const [reason, change] of [
        ['native account disagreement', input => { input.payload.transactions[2].account_id = 3007; }],
        ['shared destination', input => { input.payload.transactions.push({ ...input.payload.transactions[2],
          id: 7770002, account_id: 3002, amount: -19, category_name: 'Credit Card Payment', payee: 'TFR-TO C/C',
          plaid_metadata: undefined }); }],
        ['unreadable unit', input => { input.payload.transactions[2].currency = 'usd'; }],
        ['mixed affected categories', input => { input.payload.transactions[2].category_name = 'Fuel'; }],
      ]) {
        const fixture = nativeCandidate(change, 624);
        const heldLines = await fetch(fixture);
        if (reason === 'unreadable unit') {
          assert.equal(heldLines.liveOverlay.scopedCardRefresh, undefined, 'source qualification still refuses invalid currency');
          assert.equal(heldLines.liveOverlay.retainedRefresh?.observedAt, clear.liveOverlay.fetchedAt);
        } else {
          assert.equal(heldLines.liveOverlay.scopedCardRefresh, true, reason);
          assert.equal(heldLines.liveOverlay.retainedRefresh, undefined, reason);
          assert.equal(billsRow(heldLines).value, 624, reason);
          assert.ok(credit(report(heldLines)).lines.every(line => line.target.amount === null), reason);
        }
      }
      // OD-094: a generic posted Bills debit carries its own qualified
      // card note. A stale issuer reading is neither required nor refreshed
      // by it. The two independently scoped replacements above must not
      // withhold the new payment to a third card, even before its mirror.
      function namedDebit(issuer) {
        const input = makeTwin('2026-09-20');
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
        assert.equal(view.stackSummary.surplus.amount, null, 'replacement ambiguity still withholds combined cash');
      }

      // Moving the first-proof note onto the affected card cannot
      // certify an unresolved twin. Unlike the disjoint-card control
      // above, the combined total is still unknowable.
      const sameCard = fixture([...twin, ['bills', 8, null, 'cash', {
        payee: 'Invented generic debit', category_name: 'Credit Card Payment', notes: 'card payment: Travel Visa',
      }]], 602);
      const sameProof = reports(Live.fromObservation(sameCard).data);
      assert.ok(sameProof.cardPurchaseCoverage.issues.some(issue => issue.code === 'coverage-replacement-ambiguous'));
      assert.equal(sameProof.payPeriodViews.find(row => row.role === 'active').stackSummary.surplus.amount, null);

      const underBacked = nativeCandidate(undefined, 120);
      assert.equal(reports(Live.fromObservation(underBacked).data).cardPurchaseCoverage.refreshHoldCards, undefined,
        'verified Bills stock must back every candidate, not just the incumbent first copy');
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
      const released = await fetch(soft);
      assert.equal(released.liveOverlay.scopedCardRefresh, true, 'the two replacement holds are scoped even with an unallocated Bills debit');
      assert.equal(released.liveOverlay.fetchedAt, now);
      assert.equal(released.liveOverlay.retainedRefresh, undefined);
      assert.equal(billsRow(released).value, 611, 'unrelated Bills cash advances');
      const mixedView = report(released), mixedCredit = credit(mixedView);
      assert.equal(mixedView.balanceAfterDeductions, null);
      assert.equal(mixedView.stackSummary.surplus.amount, null);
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
          const source = namedDebit(issuer);
          source.payload.transactions.push({ id: 7770002, account_id: 3002, date: source.asOf, amount: -19,
            payee: 'TFR-TO C/C', category_name: 'Credit Card Payment', currency: 'cad', is_pending: false, status: 'reviewed' });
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
          assert.equal(line.confirmedPaymentSent?.amount, 8, 'one independently verified payment must appear on its own card line');
          assert.equal(line.paidBack.amount, null, 'gross money sent is not the current paid-back total');
          assert.equal(line.target.amount, null, 'an unproved target is not an exact denominator');
          assert.equal(line.cardActivityHold, true);
          assert.ok(display.lines.filter(row => row.id !== 'triangle').every(row => row.cardActivityHold
            && row.confirmedPaymentSent === undefined));
          assert.equal(display.totals.paidBack.amount, null, 'no partial sum as the combined total');
          assert.equal(display.totals.target.amount, null);
          assert.equal(current.stackSummary.surplus.amount, null);
          assert.equal(current.balanceAfterDeductions, null);
          assert.equal(current.fromTodayFunding.availableNow, null);
          assert.equal(billsRow(published).value, 602);
          const page = await loadStackPage({ data: published, periods: { monthly: [] } });
          assert.equal(page.status(), 'rendered');
          const cardHtml = page.blockHtml('credit').split('data-stack-sheet="card:triangle"')[1]?.split('</li>')[0];
          assert.match(cardHtml, /Confirmed payment sent \$8/);
          assert.match(cardHtml, /stack-credit-of.*not available/);
          assert.doesNotMatch(cardHtml, /Paid back|is-good/);
          const dropdown = page.blockHtml('waterfall').split('data-debt-id="triangle"')[1]?.split('</li>')[0] || '';
          assert.match(dropdown, /confirmedPaymentSent\.amount"[^>]*>\$8</, 'the dropdown reads the same confirmed payment');
          assert.match(dropdown, /target\.amount" data-unpublished="true"/, 'the dropdown does not print an exact target');
          assert.equal((dropdown.match(/\$8\b/g) || []).length, 1, 'the dropdown displays the payment once');
          const answer = buildPacket({ data: published, periods: { monthly: [] }, questionsMarkdown: '' })
            .current.creditRepayments.lines.find(row => row.id === 'triangle');
          assert.equal(answer.confirmedPaymentSent, 8);
          assert.equal(answer.paidBack, null);
          assert.equal(answer.target, null);
        }

        // The Budget page must serve one genuine scoped publication, not
        // revive the prior clear Budget while an unrelated card is held.
        const scopedInput = makeTwin('2026-09-20', true);
        scopedInput.payload.accounts[0].balance = 631;
        const scopedPage = await readPage(scopedInput);
        const assertScopedPage = async (data, publication, mayBeDated) => {
          assert.equal(data.liveOverlay.fetchedAt, publication.liveOverlay.fetchedAt,
            'serve the qualifying scoped publication, not the earlier clear picture');
          assert.equal(data.liveOverlay.scopedCardRefresh, true);
          assert.equal(billsRow(data).value, 631, 'independent Bills evidence is visible');
          const view = report(data);
          assert.equal(view.stackSummary.surplus.amount, null);
          assert.equal(view.balanceAfterDeductions, null);
          assert.equal(view.fromTodayFunding.availableNow, null);
          assert.ok(credit(view).lines.length > 0 && credit(view).lines.every(line =>
            line.cardActivityHold === true && line.paidBack.amount === null && line.target.amount === null),
            'withheld Credit does not borrow current figures from the clear picture');
          assert.equal(Boolean(data.liveOverlay.retainedRefresh), mayBeDated, 'retention never makes an old check current');
          const page = await loadStackPage({ data, periods: { monthly: [] } });
          assert.equal(page.status(), 'rendered');
          const root = page.document.getElementById('stack-root');
          assert.match(root.querySelector('[data-stack-updated]').textContent, /Sep.*20/);
          assert.match(root.querySelector('[data-stack-refresh-status]').textContent, /Refresh updated\. Card purchases to confirm/);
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
        assert.match(wholeRoot.querySelector('[data-stack-refresh-status]').textContent, /Refresh withheld/);

        fs.rmSync(flag);
        const clean = await readPage(fixture(clearRows, 530, undefined, '2026-09-20', true));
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

      const sharedInput = makeTwin('2026-09-20', true);
      sharedInput.payload.accounts[0].balance = 625;
      sharedInput.payload.transactions.push({ id: 7770099, account_id: 3002, date: sharedInput.asOf, amount: 13,
        payee: 'Invented diner', category_name: 'Restaurants', currency: 'cad', is_pending: false, status: 'reviewed' });
      const shared = await fetch(sharedInput);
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
      assert.equal(sharedView.householdBudget.find(row => row.id === 'groceries').spent, null);
      assert.equal(sharedView.balanceAfterDeductions, null);
      assert.equal(sharedView.fromTodayFunding.availableNow, null);
      assert.equal(sharedView.stackSummary.surplus.amount, null);
      assert.equal(sharedView.stackSummary.surplus.terms?.credit, undefined);
      assert.equal(credit(sharedView).totals.target.amount, null);
      assert.ok(credit(sharedView).lines.every(line => line.cardActivityHold && line.paidBack.amount === null
        && line.target.amount === null && !line.cardActivityAsOf));
      const sharedPacket = buildPacket({ data: shared, periods: { monthly: [] }, questionsMarkdown: '' });
      assert.ok(sharedPacket.current.creditRepayments.lines.every(line => line.paidBack === null && line.target === null));
      const sharedPage = await loadStackPage({ data: shared, periods: { monthly: [] } });
      assert.equal(sharedPage.status(), 'rendered');
      const sharedRoot = sharedPage.document.getElementById('stack-root');
      assert.match(sharedRoot.querySelector('[data-stack-updated]').textContent, /Sep.*20/);
      assert.doesNotMatch(sharedRoot.querySelector('[data-stack-refresh-status]').textContent, /Refresh withheld/);
      return;
    }
    const cold = await fetch(fixture(ambiguous, 590));
    assert.equal(cold.liveOverlay.retainedRefresh, undefined, 'a cold card hold has no full picture');
    const coldAdvice = reports(cold);
    assert.equal(coldAdvice.cardPurchaseCoverage.status, 'unavailable');
    assert.equal(available(coldAdvice), null, 'unproven available cash stays unknown');

    const clear = await fetch(baseline);
    assert.equal(clear.liveOverlay.retainedRefresh, undefined);
    assert.equal(billsRow(clear).evidenceDate, baseline.asOf, 'the bank reading supplies the overlaid row date');
    assert.equal(available(reports(clear)), 500 - 25 - 150, 'cash less the minimum and the grocery reserve');

    for (const [name, input, issue] of [
      ['ambiguous copies', fixture(ambiguous, 590), 'coverage-replacement-ambiguous'],
      ['unreadable units', fixture([purchase(60, { currency: 'usd' })], 591), 'coverage-currency-or-amount-unconfirmed'],
      ['unpaired payment', fixture([...clearRows, ['weekly', -20, null, 'cash']], 592), 'coverage-payment-destination-unconfirmed'],
    ]) {
      const current = reports(Live.fromObservation(input).data);
      assert.equal(current.cardPurchaseCoverage.status, 'unavailable', name);
      assert.ok(current.cardPurchaseCoverage.issues.some(row => row.code === issue), name);
      assert.equal(available(current), null, name);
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

    for (const [rows, cash, basis, shouldBeExact] of [
      [[...clearRows, ['bills', 20, null, 'cash']], 440, 'card-payment-destination-unconfirmed', true],
      [twin, 430, 'card-purchase-replacement-unresolved', false],
      [clearRows, 5, 'card-bills-backing-shortfall', false],
    ]) {
      const current = await fetch(fixture(rows, cash));
      assert.equal(current.liveOverlay.retainedRefresh, undefined, basis);
      assert.equal(billsRow(current).value, cash, basis);
      assert.equal(billsRow(current).evidenceDate, baseline.asOf, basis + ' uses the current bank reading date');
      const advice = reports(current);
      assert.equal(advice.cardPurchaseCoverage.estimateBasis, basis);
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

module.exports = { proveCardHoldRetainedPicture };
