'use strict';

// #1713, Rule 17: the ledger note can prove one scheduled early receipt.
// A lookalike proves nothing; cold and retained Budget reads show only a notice.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { isMainThread } = require('node:worker_threads');
const H = require('../acceptance/harness');
const Fixture = require('../fixtures/budget-surface-data');
const { provider, environment, CLOCK } = require('../test-server-observation-memory');
const { loadStackPage } = require('../lib/budget-page-harness');
const { providerPayload } = require('./early-employer-picture');

function useInventedInputs() {
  const root = path.resolve(__dirname, '../..');
  const identity = { ...Fixture.identity,
    rules: Fixture.identity.rules.map(rule => rule.eventId === 'payroll' ? { ...rule, earlyPayrollNote: true } : rule) };
  const mockFiles = new Map([
    [path.join(root, 'docs/connectivity/transaction-identity.json'), JSON.stringify(identity)],
    [path.join(root, 'public/periods.json'), 'null'],
  ]);
  const read = fs.readFileSync;
  fs.readFileSync = (file, ...options) => {
    const resolved = typeof file === 'string' ? path.resolve(file) : null;
    if (resolved === path.join(root, 'data.json')) throw new Error('invented Budget input required');
    if (!mockFiles.has(resolved)) return read(file, ...options);
    const body = mockFiles.get(resolved);
    return options[0] ? body : Buffer.from(body);
  };
  return () => { fs.readFileSync = read; };
}
if (!isMainThread && process.env.ATLAS_INVENTED_EARLY_EMPLOYER_NOTICE === '1') useInventedInputs();

// Owner, Dec 7, 2026 ("no label and no discriptor"): the notice is the planned pay on its own row, with its date and amount
// and no confirmation words.
const NOTICE = 'data-row="income-plan-to-confirm"';

async function stack(data) {
  const page = await loadStackPage({ data });
  assert.equal(page.status(), 'rendered');
  return page;
}

async function markedPayroll() {
  const due = '2026-10-23', previous = '2026-10-09', posting = '2026-10-22';
  const marker = 'early pay for scheduled payday ' + due;
  const amount = 1375;
  const receipt = (id, date, pay, extra = {}) => H.lm({
    id, date, amount: -pay, category: 'Payroll', account: 'chequing-a', payee: 'Invented employer', ...extra,
  });
  const Live = require('../../scripts/live-plan');
  const scenarios = [
    { key: 'marked before payday', asOf: posting, marked: true },
    { key: 'same receipt on payday', asOf: due, marked: true },
    { key: 'unmarked extra looks identical', extra: {} },
    { key: 'wrong date', extra: { raw: { notes: 'early pay for scheduled payday 2026-10-24' } } },
    { key: 'impossible date', extra: { raw: { notes: 'early pay for scheduled payday 2026-11-31' } } },
    { key: 'quoted in a sentence', extra: { raw: { notes: 'example: ' + marker } } },
    { key: 'duplicate marker', extra: { raw: { notes: marker + '\n' + marker } } },
    { key: 'wrong account', extra: { account: 'chequing-b', raw: { notes: marker } } },
    { key: 'wrong payee', extra: { payee: 'Invented unrelated sender', raw: { notes: marker } } },
    { key: 'pending', extra: { raw: { notes: marker, is_pending: true } } },
    { key: 'competing marked receipts', extra: { raw: { notes: marker } }, second: true },
  ];
  for (const { key, asOf = posting, marked, extra, second } of scenarios) {
    const w = H.baseWorld(asOf);
    w.windowStart = '2026-10-01';
    H.productionOpening(w);
    const past = receipt(7140312, previous, 1400);
    // A matched receipt is deliberately off-amount. An unmarked lookalike
    // perfectly matches the scheduled amount, payee and expected account.
    const early = marked ? receipt(7140313, posting, amount, { raw: { notes: marker } })
      : receipt(7140313, posting, 1400, extra);
    w.transactions = [past, early];
    if (second) w.transactions.push(receipt(7140314, posting, 1400, extra));
    w.identityRules[0].earlyPayrollNote = true;
    const seen = Live.fromObservation({ data: H.canonicalOf(w, H.planOf(w)), payload: H.rawPayload(w),
      accountMap: H.accountMapOf(w), identity: H.identityOf(w) });
    assert.ifError(seen.error);
    const packet = seen.data.liveOverlay.currentPeriodActuals;
    const links = packet.representedActuals.filter(row => row.id === 'payroll' && row.date === due);
    assert.doesNotMatch(JSON.stringify(packet), /early pay for scheduled payday|7140313|7140314/,
      'the original note and native transaction identifiers do not leave the observer');
    const page = await stack(seen.data);
    if (!marked) {
      assert.deepEqual(links, [], key + ' does not confirm the payday');
      if (key === 'unmarked extra looks identical') {
        assert.match(page.blockHtml('waterfall'), new RegExp(NOTICE));
        // By hand: one payday is open, Oct 23, planned at 1,400. The 1,400 that came on Oct 22 is not added (never 2,800).
        assert.match(page.blockHtml('waterfall'), /<span class="lab">Planned income · Oct 23<\/span><span [^>]*>\$1,400</);
        assert.doesNotMatch(page.blockHtml('waterfall'), /to confirm|\$2,800/i);
      }
      continue;
    }
    assert.deepEqual(links.map(row => [row.postedOn, row.actual]), [[posting, -amount]], 'one receipt on the named payday');
    assert.equal(seen.data.liveOverlay.operatingPlan, 'live');
    assert.equal(page.selectPeriod(due), due);
    const view = page.context().recommendation.payPeriodViews.find(row => row.start === due);
    assert.equal(view.income.find(row => row.id === 'payroll')?.status, 'received');
    assert.equal(view.stackSummary.income.total.amount, amount, 'the occurrence shows actual pay, never actual plus scheduled');
    assert.match(page.blockHtml('waterfall'), /data-source="stackSummary\.income\.dale\.amount">\$1,375</);
    assert.doesNotMatch(page.blockHtml('waterfall'), new RegExp(NOTICE));
  }
}

async function retainedNotice() {
  const restoreReads = useInventedInputs();
  const refreshModule = require.resolve('../../scripts/server-live-refresh');
  const savedRefresh = require.cache[refreshModule], clock = Date.now;
  const mock = await provider({ accountId: 7140321 });
  const canonical = Fixture.canonical();
  canonical.debts.find(row => row.id === 'travelvisa').evidenceDate = Fixture.AS_OF;
  canonical.plan.income = canonical.plan.income.filter(row => row.id === 'payroll');
  const env = { ...environment(mock.base), ATLAS_INVENTED_EARLY_EMPLOYER_NOTICE: '1',
    NODE_OPTIONS: '--require "' + __filename.replace(/\\/g, '/') + '"' };
  const fresh = () => {
    delete require.cache[refreshModule];
    return require(refreshModule);
  };
  const show = async data => {
    const page = await stack(data);
    return { income: page.context().recommendation.payPeriodViews.find(row => row.role === 'active').stackSummary.income,
      html: page.blockHtml('waterfall') };
  };
  Date.now = () => Date.parse(CLOCK);
  // A reading at the same instant as the picture already held is not newer than it, so the changed answer comes a minute later.
  const aMinuteLater = () => {
    env.ATLAS_LIVE_OVERLAY_NOW = new Date(Date.parse(CLOCK) + 60000).toISOString();
    Date.now = () => Date.parse(env.ATLAS_LIVE_OVERLAY_NOW);
  };
  try {
    const warm = fresh();
    mock.payload(providerPayload(false));
    const prior = await warm.serve(canonical, env, { forceRefresh: true });
    const baseline = await show(prior);
    assert.doesNotMatch(baseline.html, new RegExp(NOTICE));

    mock.mode('failure');
    const unavailable = await warm.serve(canonical, env, { forceRefresh: true });
    const failed = await show(unavailable);
    assert.doesNotMatch(failed.html, new RegExp(NOTICE), 'an ordinary provider failure is not a pay concern');
    assert.equal(failed.income.earlyDeposit, undefined, 'nor is it published as one');
    mock.mode('ok');

    mock.payload(providerPayload(true));
    aMinuteLater();
    const cold = await fresh().serve(canonical, env, { forceRefresh: true });
    const coldShown = await show(cold);
    assert.match(coldShown.html, new RegExp(NOTICE), 'the notice appears without a prior picture');
    assert.equal(coldShown.income.total.amount, null, 'the cold notice confirms no receipt');
    assert.ok(coldShown.income.earlyDeposit.planned.length > 0, 'existing planned (not received) disclosure remains');
    for (const options of [{ forceRefresh: true }, { preferObservation: true }]) {
      const before = mock.calls.length;
      const held = await warm.serve(canonical, env, options);
      if (options.preferObservation) assert.equal(mock.calls.length, before, 'ordinary re-open does not acquire a new read');
      assert.equal(held.liveOverlay.retainedRefresh?.attempt?.reason, 'current-plan-withheld');
      assert.deepEqual(held.plan, prior.plan, 'do not copy the unmatched candidate into the retained plan');
      assert.deepEqual(held.liveOverlay.currentPeriodActuals, prior.liveOverlay.currentPeriodActuals);
      const displayed = await show(held);
      assert.doesNotMatch(displayed.html, /to confirm/i, 'the retained picture prints no confirmation words');
      assert.doesNotMatch(displayed.html, /data-row="income-plan-to-confirm"/, 'the retained notice has neither a date nor an amount');
      assert.equal(held.meta.asOf, prior.meta.asOf, 'retain the accepted figure date');
      assert.equal(displayed.income.earlyDeposit.status, 'to-confirm');
      assert.deepEqual(Array.from(displayed.income.earlyDeposit.planned), []);
      assert.equal(displayed.income.total.amount, baseline.income.total.amount, 'the notice never blanks the retained total');
      assert.doesNotMatch(displayed.html, /\$733(?:\.11)?\b/, 'do not disclose the unmatched payment as received');
    }
  } finally {
    Date.now = clock;
    restoreReads();
    if (savedRefresh) require.cache[refreshModule] = savedRefresh;
    else delete require.cache[refreshModule];
    await mock.close();
  }
}

async function proveEarlyEmployerItemNotice() {
  await markedPayroll();
  await retainedNotice();
}

module.exports = { proveEarlyEmployerItemNotice };
if (require.main === module) proveEarlyEmployerItemNotice().then(() => console.log('PASS early employer note and notice (#1713)'), error => {
  console.error(error);
  process.exitCode = 1;
});
