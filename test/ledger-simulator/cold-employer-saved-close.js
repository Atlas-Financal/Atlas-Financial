'use strict';

const assert = require('node:assert/strict');
const { fork } = require('node:child_process');
const { randomBytes } = require('node:crypto');
const { EventEmitter, once } = require('node:events');
const path = require('node:path');
const Fixture = require('../fixtures/budget-surface-data');
const { loadStackPage } = require('../lib/budget-page-harness');
const { provider, environment, CLOCK, PASS, settledBrowserPage, until } = require('../test-server-observation-memory');
const { providerPayload } = require('./early-employer-picture');

const start = '2026-07-31';
const end = '2026-08-13';
const capturedAt = '2026-08-14T08:12:00.000Z';
const activeStart = '2026-08-14';
// Independent ledger in cents. The saved period includes neither the held
// deposit nor the current period's planned payroll.
const ledger = { income: 240025, bills: 19311, budget: 25731, remainder: 194983 };

function savedClose(closingState = 'complete-at-capture') {
  return {
    schema: 'atlas-private-period-history-projection/v1', capturedAt, revisionId: 'invented-close',
    content: {
      kind: 'closing', closingState, asOf: end,
      period: { start, end, timezone: 'America/Vancouver' },
      publication: {
        start, end, openingKnown: true, opening: 81.17, openingAsOf: start, currentBalance: 6789.12,
        incomeTotal: ledger.income / 100, available: ledger.income / 100, incomeTrust: 'calculated',
        periodBillLoad: ledger.bills / 100, periodBillLoadTrust: 'calculated',
        totalBillsThisPeriod: ledger.bills / 100, paidBills: 0,
        afterBills: (ledger.income - ledger.bills) / 100, afterBillsTrust: 'calculated',
        budgetHold: ledger.budget / 100, budgetHoldTrust: null,
        balanceAfterDeductions: ledger.remainder / 100,
        balanceAfterDeductionsTrust: null, predictedEndingBalance: ledger.remainder / 100,
        predictedEndingBalanceTerms: {
          identity: 'balance-after-deductions', closes: true, periodIncome: ledger.income / 100,
          assignedBills: ledger.bills / 100, householdBudgetHold: ledger.budget / 100,
          balanceAfterDeductions: ledger.remainder / 100,
        },
        income: [{ id: 'payroll', label: 'Invented payroll', date: start, amount: ledger.income / 100, confidence: 'calculated' }],
        bills: [{ id: 'invented-bill', label: 'Invented bill', date: '2026-08-01', amount: ledger.bills / 100,
          planned: ledger.bills / 100, status: 'planned', confidence: 'confirmed' }],
        householdBudget: [{ id: 'invented-category', label: 'Invented category', planned: 200.19,
          plannedWeekly: 100.1, spent: ledger.budget / 100, remaining: 0 }],
        otherIncome: { amount: 0 },
      },
    },
  };
}

async function serveInvented(history) {
  const Capture = require('../../scripts/period-history-refresh-capture');
  const Archive = require('../../scripts/private-period-history-postgres');
  const createCapture = Capture.create;
  // Long enough that a read and a save without the gate do meet.
  const SESSION_MS = 400;
  let offered = false, released = false, reading = false, opens = 0, overlaps = 0;
  // Model an incumbent capture's session without starting a writer or using
  // credentials. The archive role allows one session, so a read and a save
  // may never overlap. Either may come first: a save now waits until the
  // refresh has ended (period-history-session-gate.js afterRefresh), so the
  // page can read the saved close before it. Both directions are counted
  // here, because the app catches what a session throws.
  Capture.create = () => createCapture({ spawn() {
    if (reading) overlaps++;
    offered = true;
    const worker = new EventEmitter();
    setTimeout(() => {
      released = true;
      worker.emit('message', { closing: 'already-captured', opening: 'history-forecast-capture-failed' });
      worker.emit('exit', 0); // as the real worker: its turn ends with its exit, not with its message
    }, SESSION_MS);
    return worker;
  } });
  const records = history === 'saved' ? [savedClose()]
    : history === 'provisional' ? [savedClose('provisional')] : [];
  Archive.openPeriodHistoryPostgres = async () => {
    opens++;
    if (offered && !released) overlaps++;
    reading = true;
    return {
      async read(opts) {
        if (!opts?.revisionId) await new Promise(resolve => setTimeout(resolve, SESSION_MS));
        return opts?.revisionId ? records.find(row => row.revisionId === opts.revisionId) : records.map(row => ({
          revisionId: row.revisionId, kind: row.content.kind,
        }));
      },
      async retire() { reading = false; },
    };
  };
  const { createApplication } = require('../../server');
  const server = createApplication().listen(0, '127.0.0.1');
  await once(server, 'listening');
  process.send({ port: server.address().port });
  process.on('message', message => {
    if (message?.now) { process.env.ATLAS_LIVE_OVERLAY_NOW = message.now; process.send({ now: message.now }); }
    // The save may still be running: answer once it has ended (withRestart stops a server that never gets there).
    if (message === 'archive-status') {
      const answer = () => (released ? process.send({ offered, released, opens, overlaps }) : setTimeout(answer, 50));
      answer();
    }
  });
}

async function withRestart(mock, canonical, history, run) {
  const reload = require.resolve('../test-server-observation-memory');
  const holdFixture = require.resolve('./early-employer-picture');
  const preload = file => '--require "' + file.split(path.sep).join('/') + '"';
  const child = fork(__filename, ['--invented-server', history], {
    windowsHide: true, execArgv: [], stdio: ['ignore', 'ignore', 'inherit', 'ipc'],
    env: { ...environment(mock.base), SITE_PASSWORD: PASS,
      SESSION_SECRET: randomBytes(32).toString('hex'),
      ATLAS_PERIOD_HISTORY_CAPTURE: 'on', ATLAS_INVENTED_EARLY_EMPLOYER: '1',
      ATLAS_SYNTHETIC_OBSERVATION_PRELOAD: '1', ATLAS_SYNTHETIC_OBSERVATION_CANONICAL: JSON.stringify(canonical),
      NODE_OPTIONS: [reload, holdFixture].map(preload).join(' '),
    },
  });
  const timeout = setTimeout(() => child.kill(), 60000);
  try {
    const [{ port }] = await Promise.race([
      once(child, 'message'),
      once(child, 'exit').then(([code]) => { throw Error('Invented Budget server exited before listening: ' + code); }),
    ]);
    const base = 'http://127.0.0.1:' + port;
    assert.equal((await fetch(base + '/data.json')).status, 401);
    const login = await fetch(base + '/login', {
      method: 'POST', body: new URLSearchParams({ password: PASS }), redirect: 'manual',
    });
    assert.equal(login.status, 302);
    const cookie = login.headers.get('set-cookie').split(';')[0];
    const pageData = async (force = false) => {
      const response = await settledBrowserPage({ base, cookie }, force);
      assert.equal(response.status, 200);
      let data = await response.json();
      if (!Array.isArray(data.periodHistory)) {
        await until(async () => {
          const next = await fetch(base + '/data.json', { headers: { cookie } });
          data = await next.json();
          return Array.isArray(data.periodHistory);
        }, 'the archive is available after the background capture retires');
      }
      return data;
    };
    // The server's clock is pinned; evidence is ordered by its check instant (TL s22 ruling 4, scripts/server-observation-memory.js
    // evidenceOlder), so a changed reading is checked a minute after the one before it, as a real clock would have it.
    let now = CLOCK;
    const tick = async () => {
      now = new Date(Date.parse(now) + 60000).toISOString();
      const moved = once(child, 'message');
      child.send({ now });
      assert.deepEqual((await moved)[0], { now });
    };
    await run(pageData, tick);
    const report = once(child, 'message');
    child.send('archive-status');
    assert.deepEqual((await report)[0], { offered: true, released: true, opens: 1, overlaps: 0 }, 'one read and one save, never at the same time');
  } finally {
    clearTimeout(timeout);
    if (child.exitCode === null && child.signalCode === null) {
      const exit = once(child, 'exit');
      child.kill();
      await exit;
    }
  }
}

function assertArchivedChip(page) {
  const timeline = page.blockHtml('timeline');
  const chip = Array.from(timeline.matchAll(/<button[^>]* data-stack-period="([^"]+)"[^>]*>[\s\S]*?<\/button>/g))
    .find(([, key]) => key === start);
  assert.ok(chip, 'the archived period still has a timeline chip');
  const amount = /data-stack-chip-amount[^>]*>([^<]*)<\/span>/.exec(chip[0])?.[1];
  assert.equal(amount, '\u2014', 'the archived chip keeps the current-main dash');
}

function assertHeld(data) {
  assert.equal(data.liveOverlay.operatingPlan, 'unavailable');
  assert.equal(data.liveOverlay.retainedRefresh, undefined);
  assert.equal(data.refreshTrust.exactFiguresAvailable, false);
  assert.deepEqual(data.plan.opening.incomeReconciliation.issues, [
    { id: 'payroll', date: '2026-08-28', reason: 'posted-income-occurrence-unresolved' },
  ]);
}

async function proveColdEmployerSavedClose() {
  const canonical = Fixture.canonical();
  canonical.plan.income = canonical.plan.income.filter(row => row.id === 'payroll');
  const mock = await provider({ accountId: 731101 });
  try {
    mock.payload(providerPayload(true));
    await withRestart(mock, canonical, 'saved', async read => {
      const data = await read(); // The first completed publication after the cold response.
      assertHeld(data);
      assert.ok(Array.isArray(data.periodHistory), 'the first completed publication carries the saved close');
      assert.deepEqual(data.periodHistory.map(row => row.content.publication), [savedClose().content.publication]);
      const page = await loadStackPage({ data });
      assert.equal(page.status(), 'rendered');
      assert.equal(page.context().selectedPeriodKey, start);
      const active = page.context().recommendation.payPeriodViews.find(row => row.role === 'active');
      assert.equal(active.stackSummary.income.total.amount, null);
      assert.equal(page.context().recommendation.weekly, null);
      assert.equal(ledger.income - ledger.bills - ledger.budget, ledger.remainder);
      assertArchivedChip(page);
      const html = page.blockHtml('waterfall');
      assert.match(html, /data-budget-captured-close/);
      assert.match(html, /Jul 31|2026-07-31/);
      // These face values were recorded from the old renderer on this invented
      // close, printed in whole dollars since 2026-12-29 (Dale). Multiplicity depends on
      // layout (for example its separate hero and step). Every distinct amount, including
      // explicit zero, must stay; the saved bill of 193.11 keeps its cents in the list.
      const amounts = [...new Set(html.replace(/<[^>]*>/g, ' ').match(/\$[\d,]+(?:\.\d{2})?/g))].sort();
      assert.deepEqual(amounts, [
        '$0', '$1,950', '$100', '$193', '$193.11', '$2,207', '$2,400', '$200', '$257', '$81',
      ]);
      assert.match(html, /data-bad-term="periodIncome" data-bad-term-trust="estimated"[^]*?\$2,400\b/);
      assert.match(html, /data-bad-term="householdBudgetHold" data-bad-term-trust="estimated"[^]*?\$257\b/);
      assert.match(html, /data-budget-result-trust="estimated"[^]*?\$1,950\b/);
      assert.doesNotMatch(html, /\$733\b|\$3,333\b|\$6,789\b|\$2,600\b|data-live-current-balance|data-account-last-updated/);
      // An older archive can omit the redundant available field while
      // keeping the qualified income term and the receipt on its saved close.
      const sparse = structuredClone(data);
      delete sparse.periodHistory[0].content.publication.available;
      const sparsePage = await loadStackPage({ data: sparse });
      assert.equal(sparsePage.selectedKey(), start);
      assertArchivedChip(sparsePage);
      const sparseHtml = sparsePage.blockHtml('waterfall');
      assert.match(sparseHtml, /<span class="lab">Income<\/span><span class="n">\$2,400<\/span>/);
      assert.match(sparseHtml, /Invented payroll/);
      assert.match(sparseHtml, /data-budget-result-trust="estimated"[^]*?\$1,950\b/);

      const missingTerm = structuredClone(sparse);
      delete missingTerm.periodHistory[0].content.publication.predictedEndingBalanceTerms.periodIncome;
      const missingPage = await loadStackPage({ data: missingTerm });
      const missingHtml = missingPage.blockHtml('waterfall');
      assert.match(missingHtml, /<span class="lab">Income<\/span><span class="n">Unavailable<\/span>/);
      assert.doesNotMatch(missingHtml, /Invented payroll/);
      // A separately stored extra card payment stays a separate archived term.
      const withCard = structuredClone(data);
      const terms = withCard.periodHistory[0].content.publication.predictedEndingBalanceTerms;
      const publication = withCard.periodHistory[0].content.publication;
      terms.manualCardPaymentBeyondMinimum = 35;
      publication.balanceAfterDeductions = publication.predictedEndingBalance = terms.balanceAfterDeductions = 1914.83;
      const cardPage = await loadStackPage({ data: withCard });
      const cardHtml = cardPage.blockHtml('waterfall');
      const printedCardRows = cardHtml.match(/data-bad-term="manualCardPaymentBeyondMinimum"[^>]*>/g) || [];
      assert.equal(printedCardRows.length, 1);
      assert.match(cardHtml, /data-bad-term="manualCardPaymentBeyondMinimum" data-bad-term-trust="estimated"[^]*?\$35\b/);
      assert.doesNotMatch(html, /data-bad-term="manualCardPaymentBeyondMinimum"/);
      page.selectPeriod(activeStart);
      assert.doesNotMatch(page.blockHtml('waterfall'), /\$1,950\b|\$733\b/);
      const calls = mock.calls.length;
      const replay = await read();
      assertHeld(replay);
      assert.equal(mock.calls.length, calls, 'ordinary replay uses the same incumbent observation');
      assert.deepEqual(replay.plan, data.plan);
      assert.deepEqual(replay.periodHistory, data.periodHistory);
    });
    console.log('PASS archived close and timeline chip match current main');
    for (const history of ['empty', 'provisional']) {
      await withRestart(mock, canonical, history, async read => {
        const data = await read();
        assertHeld(data);
        const page = await loadStackPage({ data });
        assert.equal(page.status(), 'rendered');
        assert.equal(page.context().selectedPeriodKey, activeStart);
        assert.match(page.blockHtml('waterfall'), /wf-dash/);
        assert.doesNotMatch(page.blockHtml('waterfall'), /\$1,950\b|data-budget-captured-close/);
        console.log('PASS ' + (history === 'empty' ? 'never-known' : 'incomplete') + ' close keeps the withheld-plan view');
      });
    }
    mock.payload(providerPayload(false));
    await withRestart(mock, canonical, 'saved', async (read, tick) => {
      const clear = await read();
      assert.equal(clear.liveOverlay.operatingPlan, 'live');
      mock.mode('failure');
      try {
        await tick();
        const failed = await read(true);
        assert.equal(failed.liveOverlay.retainedRefresh.attempt.reason, 'provider-unavailable');
        assert.equal(failed.liveOverlay.retainedRefresh.figureTrust, undefined);
        const failedPage = await loadStackPage({ data: failed });
        assert.equal(failedPage.status(), 'rendered');
        assert.equal(failedPage.context().selectedPeriodKey, activeStart);
        assert.equal(failedPage.context().recommendation.payPeriodViews
          .find(row => row.role === 'active').stackSummary.income.total.trust, 'calculated');
      } finally { mock.mode('ok'); }
      mock.payload(providerPayload(true));
      await tick();
      const warm = await read(true);
      assert.equal(warm.liveOverlay.retainedRefresh.figureTrust, 'estimated');
      assert.deepEqual(warm.plan, clear.plan);
      const warmPage = await loadStackPage({ data: warm });
      assert.equal(warmPage.status(), 'rendered');
      assert.equal(warmPage.context().selectedPeriodKey, activeStart);
      assert.match(warmPage.blockHtml('waterfall'), /\$2,600/);
      assert.doesNotMatch(warmPage.blockHtml('waterfall'), /data-budget-captured-close|\$1,950\b/);
    });
  } finally { await mock.close(); }
}

if (require.main === module) {
  const work = process.argv[2] === '--invented-server'
    ? serveInvented(process.argv[3]) : proveColdEmployerSavedClose();
  work.catch(error => { console.error(error); process.exit(1); });
}
module.exports = { proveColdEmployerSavedClose };
