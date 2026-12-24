'use strict';

const assert = require('node:assert/strict');
const { baseWorld, lm, productionOpening, rawPayload, accountMapOf,
  identityOf, canonicalOf, planOf } = require('./acceptance/harness');
const { loadStackPage } = require('./lib/budget-page-harness');
const { input, capture, START, NEXT } = require('./fixtures/private-period-history-input');
const { project } = require('../scripts/private-period-history-postgres');
const { PAYDAY_TRANSFER_CORRECTION } = require('../scripts/private-period-history');
const Read = require('../scripts/period-history-read');
const Auto = require('../scripts/period-history-auto-capture');
const Capture = require('../scripts/period-history-refresh-capture');
const Retained = require('../scripts/retained-picture-store');
const Memory = require('../scripts/server-observation-memory');
const Live = require('../scripts/live-plan');

const PAST = '2026-09-25';
const CURRENT = '2026-10-09';
const PAYDAY = '2026-10-23';
const BLOCKS = ['waterfall', 'cards', 'credit', 'sheet'];
const currency = /\$\s*[\d,]/;
const quiet = () => {};
const turn = () => new Promise(resolve => setImmediate(resolve));
const settings = mode => ({ [Read.FLAG]: mode, [Auto.FLAG]: 'on', [Retained.URL_ENV]: 'invented' });
// 'off' stands for a household without an archive: nothing saved to show, so the page is Forecast's own.
const offlineReader = mode => Read.create({ env: mode === 'off' ? { ...settings(mode), [Retained.URL_ENV]: '' } : settings(mode),
  openStore: () => assert.fail('unexpected archive open'), log: quiet });

function observe(world) {
  productionOpening(world);
  const plan = planOf(world);
  const payload = rawPayload(world);
  const accountMap = accountMapOf(world);
  const canonical = canonicalOf(world, plan);
  const data = Live.fromObservation({ data: canonical, payload, accountMap, identity: identityOf(world) }).data;
  return { data, canonical, plan, payload, accountMap };
}

function currentWorld(kind) {
  const world = baseWorld('2026-10-14');
  world.categories.push({ id: 111, name: 'Credit Card Payment', exclude_from_totals: true });
  const cards = ['travelvisa', 'cashback', 'tdcc', 'triangle', 'mbna'];
  world.debts = [];
  for (const account of world.accounts) {
    account.raw = { plaid_last_successful_update: '2026-10-14T12:00:00Z', status: 'active' };
  }
  for (const [i, id] of cards.entries()) {
    const label = 'Invented card ' + (i + 1);
    const providerId = 9101 + i;
    world.accounts.push({ id, providerId, role: 'revolving-credit', collection: 'debts', label, value: 420,
      raw: { plaid_last_successful_update: '2026-10-14T12:00:00Z', status: 'active' } });
    world.debts.push({ id, label, balance: 180, limit: 5000, minPayment: 25, apr: 19.99 });
  }
  world.planPatch = plan => {
    plan.cardPurchaseCoverage = { rule: 'aggregate-per-card-per-pay-period',
      opening: { confirmed: true, asOf: CURRENT, currency: 'cad', fundingAccountId: 'chequing-a', purchases: [] },
      payDownOnly: [] };
  };
  const add = fields => {
    const account = world.accounts.find(row => row.id === fields.account);
    world.transactions.push(lm({ ...fields, id: 95000 + world.transactions.length, providerAccountId: account.providerId }));
  };
  for (const date of [PAST, CURRENT]) add({ date, account: 'chequing-a', amount: -1400,
    payee: 'Invented employer', category: 'Payroll' });
  if (kind === 'A') {
    add({ account: cards[0], amount: 280, date: '2026-10-11', payee: 'Invented market', category: 'Groceries' });
  } else {
    world.bills.push({ id: 'sample', label: 'Invented service', payee: 'Invented service', frequency: 'monthly',
      day: 13, amount: 73, payingAccount: 'chequing-a', confidence: 'confirmed' });
    add({ account: 'chequing-a', amount: 73, date: '2026-10-13', category: null,
      payee: kind === 'V' ? 'Invented debit' : 'Invented service',
      notes: kind === 'V' ? 'Invented service' : null, pending: kind === 'X' });
  }
  return observe(world);
}

function transferWorld(amounts) {
  const world = baseWorld('2026-10-26');
  world.budget[0].plannedPayday = 300;
  world.transactions = [CURRENT, PAYDAY].map(date => lm({ date, amount: -1400, account: 'chequing-a',
    category: 'Payroll', payee: 'Invented employer' }));
  for (const [i, amount] of amounts.entries()) {
    const token = i === 0 ? 'AB987' : 'CD321';
    world.transactions.push(
      lm({ date: PAYDAY, amount, account: 'chequing-a', category: 'Transfer', payee: token + ' TFR-TO ACCT' }),
      lm({ date: PAYDAY, amount: -amount, account: 'savings', category: 'Transfer', payee: token + ' TFR-FR ACCT' }),
    );
  }
  const swept = amounts.reduce((total, amount) => total + amount, 0);
  world.accounts.find(account => account.id === 'chequing-a').value += 1400 - swept;
  world.accounts.find(account => account.id === 'savings').value += swept;
  return observe(world).data;
}

async function printed(data, key) {
  const page = await loadStackPage({ data, periods: [] });
  assert.equal(page.status(), 'rendered', 'Stack must boot');
  assert(page.periodKeys().includes(key), 'period chip remains available');
  assert.equal(page.selectPeriod(key), key, 'period chip is selectable');
  const view = page.context().recommendation.payPeriodViews.find(period => period.start === key);
  assert(view, 'selected period has a view');
  assert.deepEqual(page.errors, []);
  return { view: structuredClone(view), html: BLOCKS.map(block => page.blockHtml(block)) };
}

function hidden(painted, label) {
  assert.equal(painted.view.savedHistoryUnavailable?.reason, 'history-held', label + ': missing hold marker');
  assert.equal(painted.view.stackSummary?.surplus, undefined, label + ': past Surplus leaked');
  assert.equal(painted.view.capturedClose, undefined, label + ': captured close leaked');
  assert.doesNotMatch(painted.html.join(' '), currency, label + ': past currency was rendered');
}

function roundTrip({ data, plan, payload, accountMap }) {
  const memory = Memory.create();
  const context = { accountMap, categoryMapping: plan.budget.categories.map(({ id, from, class: kind }) => ({ id, from, class: kind })) };
  const evidence = { schema: Memory.SCHEMA, payload: Memory.sourceInputs({
    provider: 'lunchmoney', fetchedAt: payload.fetchedAt, accounts: payload.plaid_accounts,
    categories: payload.categories, tags: payload.tags, transactions: payload.transactions,
    transactionWindow: { ...payload.transactionWindow, truncated: false },
    pendingCoverage: { ...payload.pendingCoverage, truncated: false },
  }) };
  memory.publish('invented', evidence, { context, householdAccountId: '4242', lastBudgetAccountId: '4242',
    credentialSource: 'env', checkedAt: payload.fetchedAt, data });
  memory.observeBudget('4242');
  const picture = memory.exportClear();
  assert(picture, 'the invented qualified observation must yield a retained picture');
  const encoded = Retained.encode(picture);
  const decoded = Retained.decode(encoded);
  assert(decoded, 'the retained picture must decode');
  const restored = Memory.create();
  assert(restored.restoreClear(decoded), 'the decoded picture must restore');
  assert.equal(restored.exportClear(), null, 'restored picture starts unattested');
  assert(restored.confirmRestored('4242'), 'current invented account attests the picture');
  assert.deepEqual(restored.exportClear(), decoded, 'restore preserves the serialized picture');
  const attempt = { source: null, qualified: false, checkedAt: null, attemptedAt: null, reason: 'current-plan-withheld' };
  return Live.withLatestCompleteRefresh(restored.exportClear(), attempt);
}

async function zeroWrites(world) {
  const env = settings('hold');
  const calls = { archiveOpen: 0, refreshWorker: 0, schedulerCanonical: 0, schedulerWorker: 0, retainedOpen: 0 };
  const count = key => () => { calls[key]++; throw Error('unexpected held I/O'); };
  const reader = Read.create({ env, openStore: count('archiveOpen'), log: quiet });
  reader.withHistory(world.data);
  await reader.prepareBudgetHold(world.data);
  assert.equal(Capture.create({ spawn: count('refreshWorker'), log: quiet }).offer({ env,
    canonical: world.canonical, evidence: { payload: world.payload }, transferPeriods: [{ start: PAST }] }), 'disabled');
  const clock = () => Date.parse('2026-10-14T15:00:00Z');
  const loadCanonical = count('schedulerCanonical');
  const spawn = count('schedulerWorker');
  assert.equal(Auto.start({ env, loadCanonical, clock, spawn, log: quiet }), null);
  assert.equal(await Auto.create({ env, loadCanonical, clock, spawn, log: quiet }).tick(), 'disabled');
  const retained = Retained.create({ env, observations: { holdsPicture: () => false }, open: count('retainedOpen'), log: quiet });
  assert.equal(retained.ready(env, {}), null);
  await retained.offer(env);
  await turn();
  assert.deepEqual(calls, { archiveOpen: 0, refreshWorker: 0, schedulerCanonical: 0, schedulerWorker: 0, retainedOpen: 0 });
}

async function savedCloseReplay() {
  const saved = project(capture(input({ day: '2030-02-16', kind: 'closing', periodStart: START })));
  const source = input({ day: '2030-02-20', periodStart: NEXT }).data;
  const correctedAmount = 35;
  const correction = { content: {
    period: saved.content.period, kind: 'actual-correction', reason: PAYDAY_TRANSFER_CORRECTION,
    publication: { balanceAfterDeductions: correctedAmount, balanceAfterDeductionsTrust: 'calculated', paydayTransferDate: NEXT },
    provenance: { fetchedAt: '2030-02-19T18:00:00Z' },
  } };
  const env = settings('on');
  let opens = 0;
  const archive = Read.create({ env, log: quiet, openStore: async () => {
    opens++;
    return { read: async options => {
      if (options?.revisionId) return structuredClone(options.revisionId === 'close' ? saved : correction);
      return [{ revisionId: 'close', kind: 'closing' }, { revisionId: 'correction', kind: 'actual-correction' }];
    } };
  } });
  const cold = archive.withHistory(source);
  assert.equal(cold.periodHistoryStatus?.reason, 'history-not-loaded');
  await turn();
  const warm = archive.withHistory(source);
  assert.equal(warm.periodHistory?.[0]?.content.publication.balanceAfterDeductions, correctedAmount);
  const originalPage = await printed(warm, START);
  assert.equal(originalPage.view.capturedClose.source, 'period-history');
  env[Read.FLAG] = 'hold';
  hidden(await printed(archive.withHistory(warm), START), 'preattached corrected close');
  hidden(await printed(archive.withHistory(source), START), 'cached corrected close');
  assert.equal(opens, 1, 'hold neither reads nor evicts the cached close');
  env[Read.FLAG] = 'on';
  assert.deepEqual(await printed(archive.withHistory(source), START), originalPage, 'unhold restores the corrected close');
  for (const mode of ['off', 'HOLD', ' hold ', 'hold\n', undefined]) {
    env[Read.FLAG] = mode;
    assert.deepEqual(await printed(archive.withHistory(source), START), originalPage, 'saving is off, the saved close still shows: ' + mode);
  }
  console.log('PASS preattached and cached corrected close hidden, same page after release');
}

async function main() {
  const held = offlineReader('hold');
  const off = offlineReader('off');
  const worlds = ['A', 'U', 'V', 'X'].map(kind => [kind, currentWorld(kind)]);
  const [known] = worlds.map(([, world]) => world);

  // Removing the reader hunk lets the original reconstruction through.
  const injected = { ...known.data, periodHistory: [{ invented: true }] };
  const heldData = held.withHistory(injected);
  assert.deepEqual(heldData.periodHistoryStatus, { status: 'unavailable', reason: 'history-held' }, 'reader hunk: exact hold marker');
  assert(!Object.hasOwn(heldData, 'periodHistory'), 'reader hunk: preattached history is removed');
  assert.equal(injected.periodHistory.length, 1, 'reader leaves the input intact');
  assert.equal(off.withHistory(injected), injected, 'no archive: the document is left intact');

  for (const [label, data, key, expected] of [
    ['reconstruction', known.data, PAST, 1400],
    ['one transfer', transferWorld([35]), CURRENT, 35],
    ['two transfers', transferWorld([80, 35]), CURRENT, 115],
  ]) {
    const ordinary = await printed(off.withHistory(data), key);
    assert.equal(ordinary.view.stackSummary?.surplus?.amount, expected, label + ': unheld control');
    assert.match(ordinary.html[0], currency, label + ': unheld control displays an amount');
    hidden(await printed(held.withHistory(data), key), label);

    const failed = Read.create({ env: settings('on'), log: quiet,
      openStore: async () => { throw Error('invented archive outage'); } });
    assert.equal(failed.withHistory(data).periodHistoryStatus.reason, 'history-not-loaded');
    await turn();
    const unavailable = await printed(failed.withHistory(data), key);
    assert.equal(unavailable.view.savedHistoryUnavailable.reason, 'history-read-failed');
    if (label === 'reconstruction') {
      assert.equal(unavailable.view.stackSummary?.surplus, undefined);
    } else {
      assert.deepEqual(unavailable.view.stackSummary?.surplus, ordinary.view.stackSummary.surplus);
      assert.match(unavailable.html[0], currency, 'ordinary archive failure still displays the proved transfer');
    }
    console.log('PASS past hold and ordinary outage:', label);
  }

  await savedCloseReplay();

  for (const [kind, world] of worlds) {
    const offPage = await printed(off.withHistory(world.data), CURRENT);
    const heldPage = await printed(held.withHistory(world.data), CURRENT);
    assert.deepEqual(heldPage, offPage, 'current view and blocks under hold: ' + kind);
    const restored = roundTrip(world);
    const restoredOff = await printed(off.withHistory(restored), CURRENT);
    const restoredHeld = await printed(held.withHistory(restored), CURRENT);
    assert.deepEqual(restoredHeld, restoredOff, 'restored current view and blocks under hold: ' + kind);
    console.log('PASS current and retained:', kind);
    if (kind === 'V') console.log('Invented V current Surplus:', heldPage.view.stackSummary?.surplus?.amount);
  }
  await zeroWrites(known);
  console.log('PASS zero archive opens, refresh workers, scheduler work and retained opens under hold');
  console.log('Counts: 3 past scenarios, 1 corrected close (preattached, cached, release), 4 fresh current, 4 retained current round trips, 3 ordinary failures, 0 write-owner entries.');
}

main().catch(error => { console.error(error); process.exitCode = 1; });
