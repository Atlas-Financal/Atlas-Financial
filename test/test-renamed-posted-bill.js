'use strict';

const assert = require('node:assert/strict');
const { budgetsAnswer } = require('./lib/ledger-without-budgets');
const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');
const threads = require('node:worker_threads');
const Forecast = require('../public/forecast');
const Live = require('../scripts/live-plan');
const Observe = require('../scripts/provider-observe');
const { world } = require('./fixtures/card-coverage-aggregate-world');
const { loadStackPage } = require('./lib/budget-page-harness');

const date = '2026-09-20';
const original = 'Invented utility';
const renamed = { payee: 'Invented new display name', notes: 'Invented memo' };
const identity = { rules: [{ eventId: 'lamp', payeePattern: original,
  atlasAccountId: 'chequing-a', direction: 'debit' }], billPaymentPayees: [] };
// [bill paid, bill planned, Budget deduction, Surplus]. Amendment 3.7 (one Budget pot): the deduction is the larger of all
// budgeted (150 + 50 = 200) and all spent. The household has bought groceries for the whole 200 (80 on the card, 120 from
// the weekly account), so a debit that pays no bill comes off in full: 1105 - 16 - 216 - 95 - 105 = 673. With only the 80
// bought it stays inside the pot: 80 + 16 = 96 is under 200 and Surplus stays 689 (untouched below).
const settled = [16, 16, 200, 689];
const unlinked = [0, 16, 216, 673];
const untouched = [0, 16, 200, 689];
// OD-089: a pending payment counts as paid, once. A pending 16 under the bill's own name pays the bill; a posted 16 with
// another name and nothing that ties the two together is a second debit, and comes off as spending.
const pendingPaid = [16, 16, 216, 673];
// Owner rule 2 of 2026-12-16: a name alone never settles an ordinary recurring bill, it needs an earlier payment. This is
// the bill's payment of the month before, under its own name.
const earlier = (account = 3001) => ({ transactions: [{ id: 95, account_id: account, date: '2026-08-20', amount: 16, payee: original,
  original_name: null, category_name: 'Utilities', is_pending: false, status: 'reviewed', currency: 'cad', notes: null }],
transactionWindow: { startDate: '2026-03-01', endDate: date, complete: true, hasMore: false, truncated: false } });

// The live worker and capture path both consult the monthly publication.
// Install the fixture before either can read it, including during worker replay.
const read = fs.readFileSync;
fs.readFileSync = (file, ...args) => {
  const relative = typeof file === 'string' ? path.relative(path.join(__dirname, '..'), file).split(path.sep).join('/') : '';
  assert.doesNotMatch(relative, /^(?:data\.json$|(?:snapshots|raw|derived)(?:\/|$))/);
  if (relative === 'public/periods.json') return JSON.stringify({ monthly: [] });
  if (!threads.isMainThread && file === Observe.DEFAULT_IDENTITY) return JSON.stringify(identity);
  return read(file, ...args);
};

function input(attrs = {}, pendingCopy, twoCards = false, potUsed = true) {
  const bill = (changes) => ['bills', 16, date, 'purchase', {
    id: 105, payee: original, original_name: null, category_name: 'Utilities', ...changes,
  }];
  return world([
    ['card', 80, '2026-09-19', 'purchase', { id: 101, original_name: 'Invented grocer' }],
    ...(potUsed ? [['weekly', 120, '2026-09-19', 'purchase', { id: 102, original_name: 'Invented market' }]] : []),
    ['bills', 25, date, 'cash', { id: 104, notes: 'card payment: Travel Visa', original_name: 'TFR-TO C/C' }],
    bill(attrs),
    ...(pendingCopy ? [bill({ is_pending: true, ...pendingCopy })] : []),
  ], { twoCards, edit(x) {
    const { plan } = x.data;
    x.identity = identity;
    x.payload.tags = [];
    x.payload.categories = [];
    x.payload.pendingCoverage.truncated = false;
    x.payload.amountHistory = earlier();
    x.payload.accounts.forEach(a => { a.last_fetch = date + 'T17:00:00Z'; });
    for (const [account, opening] of [[3001, 500], [3002, potUsed ? 120 : 0]]) {
      const debits = x.payload.transactions.filter(t => t.account_id === account && t.is_pending === false);
      x.payload.accounts.find(a => a.id === account).balance = opening - debits.reduce((sum, t) => sum + t.amount, 0);
    }
    x.payload.accounts[3].balance = 517;
    plan.budget.categories.push({ id: 'fuel', label: 'Fuel', from: ['Fuel'], class: 'essential',
      plannedPayday: 50, confidence: 'confirmed' });
    plan.bills = [{ id: 'lamp', label: original, frequency: 'monthly', day: 20,
      amount: 16, confidence: 'confirmed', payee: original }];
    if (twoCards) plan.obligations.push({ id: 'invented-second-minimum', label: 'Invented second minimum',
      debtId: 'mbna', effect: 'payment', frequency: 'once', date, amount: 16,
      confidence: 'confirmed', payingAccount: 'chequing-a' });
    plan.obligations.push({ id: 'mortgage', label: 'Invented mortgage', debtId: 'mortgage', effect: 'payment',
      frequency: 'once', date: '2026-09-24', amount: 95, confidence: 'confirmed', payingAccount: 'chequing-a' });
  } });
}

async function stackSummary(data) {
  const page = await loadStackPage({ data });
  assert.equal(page.status(), 'rendered');
  return page.context().recommendation.payPeriodViews.find(v => v.start === page.selectedKey()).stackSummary;
}

async function paymentIdentityCases() {
  const first = Live.fromObservation(input({}, undefined, true));
  const before = await stackSummary(first.data);
  assert.equal(before.bills.paid, 16);
  assert.equal(before.credit.totals.minimumsPaid.amount, 25);
  for (const [payee, evidence, value] of [
    ['MBNA PAYMENT', 'cardPaymentDestination', 'mbna'],
    ['CAN TIRE MC', 'cardPaymentIdentity', true],
    ['AB123 TFR-TO C/C', 'internalTransferIdentity', true],
    ['ATM W/D', 'cashWithdrawalIdentity', true],
    ['ATM DEP', 'externalCashDeposit', true],
  ]) {
    const refreshed = Live.fromObservation({ ...input({ payee }, undefined, true),
      priorPostedBillReceipts: first.report.postedBillReceipts });
    const row = refreshed.report.currentPeriodActuals.transactions.find(tx => tx.amount === 16);
    assert.equal(row?.[evidence], value, `${payee} must exercise its existing published identity`);
    const after = await stackSummary(refreshed.data);
    if (value === 'mbna') assert.equal(after.credit.totals.minimumsPaid.amount, 41);
    assert.equal(after.bills.paid, 0, `${payee} must no longer count as a paid bill`);
  }
  console.log('  PASS  a receipt cannot keep its bill match after acquiring a conflicting payment or cash-movement identity');
}

async function conflictingClassificationCases() {
  const cancelledPayee = 'Invented former service';
  // charged: what the card rows add up to on the Credit card, 80 bought and with the card's own interest 96.
  for (const [account, providerId, payee, reason, budget, credit, category = 'Utilities', postedHold = 0, charged = 80] of [
    ['chequing-a', 3001, cancelledPayee, 'cancelled-service-charge', 216, 0],
    ['travelvisa', 3004, 'INTEREST CHARGE', 'revolving-finance-charge', 200, 16, 'Utilities', 0, 96],
    ['heloc', 3006, 'INTEREST CHARGE', 'heloc-capitalised-interest', 200, 0],
    // Forecast can hold a cancelled-service debit with this category.
    ['chequing-a', 3001, cancelledPayee, 'mortgage-labelled-debit', 200, 0, 'Mortgage', 16],
  ]) {
    const scenario = name => {
      const x = input({ payee: name, account_id: providerId, category_name: category });
      x.identity = { ...identity, rules: [{ ...identity.rules[0], atlasAccountId: account }] };
      x.data.plan.bills[0].payingAccount = account;
      x.payload.amountHistory = earlier(providerId);
      if (account === 'chequing-a') {
        x.data.plan.cancelledServices = [{ id: 'old-service', label: cancelledPayee,
          confirmedCancelledAsOf: '2026-09-19', merchantKeys: [cancelledPayee] }];
      }
      if (account === 'heloc') {
        x.accountMap.mappings.push({ providerAccountId: String(providerId),
          canonical: { collection: 'debts', id: account }, atlasRole: 'heloc' });
        x.payload.accounts.push({ id: providerId, type: 'credit', currency: 'cad', balance: 416,
          updated_at: date + 'T17:00:00Z', balance_last_update: date + 'T17:00:00Z' });
        x.data.debts.push({ id: account, label: 'Invented line of credit', structure: 'HELOC',
          balance: 400, rate: 0, limit: 2000 });
      }
      return x;
    };
    const before = Live.fromObservation(scenario(original));
    assert.ok(before.report.postedBillReceipts, 'the original bill has a receipt to carry forward');
    await rendered(before.data, settled);
    const after = Live.fromObservation({ ...scenario(payee),
      priorPostedBillReceipts: before.report.postedBillReceipts });
    const row = after.report.currentPeriodActuals.transactions.find(tx => tx.amount === 16);
    assert.equal(Forecast.classifyCurrentPeriodTransaction(row, after.data.plan).reason, reason);

    // The scheduled bill remains due. The posted mortgage-labelled debit fits no other row, so it is a
    // line item under Other spending: the Budget deduction includes it once (D6) and nothing else deducts it.
    const budgetWithDebit = budget + postedHold;
    const surplus = 1000 - 16 - budgetWithDebit - 95 - credit;
    const page = await rendered(after.data, [0, 16, budgetWithDebit, surplus]);
    // The Credit deduction (${credit} here) is pinned by the surplus remainder rendered() asserts above and is what the
    // line prints. The sum of the rows, paid back / charged (ruling of 2026-12-21), is on the Credit card: the 25 paid to the card and
    // what was charged on it.
    const creditLine = page.blockHtml('waterfall').match(/<button[^>]*data-wf-toggle="credit"[\s\S]*?<\/button>/)?.[0] || '';
    assert.ok(creditLine.endsWith(`>$${credit}</span></button>`), `${reason}: the line is the ${credit} deduction: ${creditLine}`);
    const heading = page.blockHtml('credit').split('data-stack-credit-total')[1].split('stack-credit-go')[0].replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ');
    assert.ok(heading.includes(`$25 / $${charged} `), `${reason}: 25 paid back of ${charged} charged: ${heading}`);
    console.log(`  PASS  ${reason} leaves the bill unpaid in Stack`);
  }
}

async function mixedPendingCases() {
  const link = { id: 106, ...renamed, plaid_metadata: { transaction_id: 'invented-posted',
    pending_transaction_id: 'invented-pending' } };
  const pending = { plaid_metadata: { transaction_id: 'invented-pending' } };
  const rule = { ...identity.rules[0], lunchMoneyRecurringIds: [84] };
  for (const [changes, posted, expected] of [
    [{}, link, unlinked],
    [{ recurring_id: 84, payee: 'Invented unrelated display' }, link, settled],
    [{}, { ...link, payee: original }, settled],
  ]) {
    const scenario = input(posted, { ...pending, ...changes });
    scenario.identity = { ...identity, rules: [rule] };
    await rendered(Live.fromObservation(scenario).data, expected);
  }
  console.log('  PASS  one payee-plus-recurring rule distinguishes payee-only pending evidence from a real recurring link');
}

async function rendered(data, expected) {
  const page = await loadStackPage({ data });
  assert.equal(page.status(), 'rendered');
  const view = page.context().recommendation.payPeriodViews.find(v => v.start === page.selectedKey());
  const { bills, surplus } = view.stackSummary;
  assert.deepEqual([bills.paid, surplus.terms.bills, view.budgetHold, surplus.amount], expected);
  const [paid, scheduled, budget, remainder] = expected;
  const cards = page.blockHtml('cards').match(/<details\b[^>]*data-stack-card="bills"[\s\S]*?<\/details>/)?.[0];
  assert.match(cards, new RegExp(`data-stack-card="bills"[^>]*>[\\s\\S]*?\\$${paid}<i> / \\$${scheduled}</i>`));
  const waterfall = page.blockHtml('waterfall');
  assert.match(waterfall, new RegExp(`data-source="stackSummary\\.surplus\\.terms\\.household">\\$${budget}<`));
  assert.match(waterfall, new RegExp(`data-source="stackSummary\\.surplus\\.amount">\\+\\$${remainder}<`));
  return page;
}

async function observationCases() {
  const first = Live.fromObservation(input());
  // Independent fixture arithmetic: income 1105 less Bills 16, Budget 200,
  // mortgage 95 and Credit 105 leaves 689. The renamed $16 debit is that same bill.
  await rendered(first.data, settled);
  const fresh = Live.fromObservation(input(renamed));
  await rendered(fresh.data, unlinked);
  await rendered(Live.fromObservation(input(renamed, undefined, false, false)).data, untouched);
  const refresh = (x, previous = first) => Live.fromObservation({ ...x,
    priorPostedBillReceipts: previous.report.postedBillReceipts });
  const refreshed = refresh(input(renamed));
  await rendered(refreshed.data, settled);
  const receipt = refreshed.report.obligationReconciliationReceipt.occurrences.find(row => row.id === 'lamp');
  assert.equal(receipt?.settlement, 'represented');
  await rendered(refresh(input({ ...renamed, payee: 'Invented second display edit' }), refreshed).data, settled);
  await rendered(refresh(input({ ...renamed, amount: 17 })).data, [0, 16, 217, 672]);
  await rendered(refresh(input({ ...renamed, account_id: 3002 })).data, unlinked);
  await rendered(refresh(input({ ...renamed, date: '2026-09-19' })).data, unlinked);
  await rendered(refresh(input({ ...renamed, id: 106 })).data, unlinked);
  for (const changes of [{ category_name: 'Transfer' }, { notes: 'item: Invented other bill' },
    { notes: 'card payment: Travel Visa' }, { recurring_id: 84 }, { original_name: 'Different bank descriptor' },
    { currency: 'usd' }, { exclude_from_budget: true }, { is_split_parent: true }]) {
    const contradicted = refresh(input({ ...renamed, ...changes }));
    assert.equal(contradicted.report.currentPeriodActuals.representedActuals.some(row => row.id === 'lamp'), false);
    await rendered(refresh(input(renamed), contradicted).data, unlinked);
  }
  const pending = Live.fromObservation(input({ is_pending: true }));
  assert.equal(pending.report.postedBillReceipts, undefined);
  await rendered(refresh(input({ ...renamed, id: 106 }, {}), pending).data, pendingPaid);
  for (const id of [105, 106]) {
    const prior = { plaid_metadata: { transaction_id: 'invented-pending' } };
    const linked = { id, plaid_metadata: { transaction_id: 'invented-posted', pending_transaction_id: 'invented-pending' } };
    await rendered(refresh(input({ ...linked, ...renamed }, prior), pending).data, unlinked);
    await rendered(refresh(input(linked, prior), pending).data, settled);
  }
  const mixed = input({ id: 106, ...renamed, plaid_metadata: { pending_transaction_id: 'invented-pending' } },
    { plaid_metadata: { transaction_id: 'invented-pending' } });
  mixed.identity = { ...identity, rules: [...identity.rules, { ...identity.rules[0],
    payeePattern: 'Invented second merchant', originalNamePattern: 'Invented bank descriptor' }] };
  await rendered(refresh(mixed, pending).data, unlinked);
  console.log('  PASS  posted receipt continuity, conflicting evidence and pending replacements through Stack');
}

async function archiveCase() {
  const History = require('../scripts/private-period-history');
  const before = Live.fromObservation(input());
  const next = input(renamed);
  const archive = History.capture({ ...next, accountMap: { ...next.accountMap, scope: 'live' }, periods: [],
    priorPostedBillReceipts: before.report.postedBillReceipts }, { now: () => new Date(next.payload.fetchedAt) });
  await rendered(archive.content.evidence.refreshedData, settled);
  assert.deepEqual(History.replayPublication(archive), archive.content.publication);
  assert.doesNotMatch(JSON.stringify(archive), /priorPostedBillReceipts|postedBillReceipts/);
  console.log('  PASS  period capture uses the served linkage while the receipt key stays in memory');
}

async function refreshCases() {
  const before = input();
  const after = input(renamed);
  let payload = before.payload, householdAccountId = 701, reads = 0;
  const provider = http.createServer((req, res) => {
    assert.equal(req.method, 'GET');
    const url = new URL(req.url, 'http://127.0.0.1');
    reads++;
    const pending = url.searchParams.get('is_pending') === 'true';
    // Like the real ledger, each read gets the rows of the days it asks for: the long read also brings the earlier payment.
    const from = url.searchParams.get('start_date') || '', to = url.searchParams.get('end_date') || '9999';
    const rows = [...payload.amountHistory.transactions, ...payload.transactions].filter(tx => tx.date >= from && tx.date <= to);
    const body = {
      '/v2/me': { id: 1, account_id: householdAccountId },
      '/v2/plaid_accounts': { plaid_accounts: payload.accounts },
      '/v2/manual_accounts': { manual_accounts: [] },
      '/v2/categories': { categories: [] },
      '/v2/tags': { tags: [] },
      '/v2/recurring_items': { recurring_items: [] },
      '/v2/transactions': { transactions: rows.filter(tx => !pending || tx.is_pending), has_more: false },
    }[url.pathname] || budgetsAnswer(url.pathname);
    res.writeHead(body ? 200 : 404, { 'content-type': 'application/json' });
    res.end(JSON.stringify(body || {}));
  });
  await new Promise(resolve => provider.listen(0, '127.0.0.1', resolve));
  const env = {
    ...Object.fromEntries(['PATH', 'SystemRoot', 'WINDIR', 'TEMP', 'TMP']
      .filter(name => process.env[name]).map(name => [name, process.env[name]])),
    ATLAS_LIVE_OVERLAY: 'live', ATLAS_LIVE_OVERLAY_NOW: before.payload.fetchedAt,
    ATLAS_LUNCHMONEY_API_BASE: `http://127.0.0.1:${provider.address().port}/v2`,
    LUNCHMONEY_ACCESS_TOKEN: 'INVENTED-READ-CANARY',
    ATLAS_PROVIDER_ACCOUNT_MAP_JSON: JSON.stringify({ ...before.accountMap, scope: 'live' }),
  };
  const now = Date.now;
  const Worker = threads.Worker;
  const workers = [];
  Date.now = () => Date.parse(before.payload.fetchedAt);
  threads.Worker = class extends Worker {
    constructor(filename, options) {
      super(filename, { ...options, execArgv: ['--require', __filename] });
      workers.push(new Promise(resolve => this.once('exit', resolve)));
    }
  };
  try {
    const Refresh = require('../scripts/server-live-refresh');
    const force = () => Refresh.serve(before.data, env, { forceRefresh: true });
    await rendered(await force(), settled);
    payload = after.payload;
    await rendered(await force(), settled);
    const fetched = reads;
    const replay = await Refresh.serve(before.data, env, { preferObservation: true });
    assert.equal(reads, fetched, 'replay retained the same posted match without a provider request');
    await rendered(replay, settled);
    assert.equal(JSON.stringify(replay).includes('postedBillReceipts'), false, 'receipt proof stays server-side');
    householdAccountId++;
    await rendered(await force(), unlinked);
    householdAccountId--;
    await rendered(await force(), unlinked);
    console.log('  PASS  live worker refresh and replay retain posted proof only for the attested budget');
  } finally {
    Date.now = now;
    threads.Worker = Worker;
    provider.closeAllConnections();
    await new Promise(resolve => provider.close(resolve));
    await Promise.all(workers);
  }
}

if (threads.isMainThread) {
  observationCases().then(paymentIdentityCases).then(conflictingClassificationCases)
    .then(mixedPendingCases).then(archiveCase).then(refreshCases)
    .catch(error => { console.error(error); process.exitCode = 1; });
}
