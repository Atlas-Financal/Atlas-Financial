'use strict';
// Independent clocks, invented accounts. The balance observation and the
// complete transaction feed can arrive on different reads of the same card.
const assert = require('node:assert/strict');
const Memory = require('../../scripts/server-observation-memory');
const Forecast = require('../../public/forecast');
const Live = require('../../scripts/live-plan');
const { loadStackPage } = require('../lib/budget-page-harness');
const identity = { rules: [], billPaymentPayees: [] };
const context = { accountMap: 'invented', categoryMapping: [] };
const household = 3121, day = '2026-09-20';

function fixture() {
  const registry = require.resolve('../../docs/connectivity/transaction-identity.json');
  const source = require.resolve('../fixtures/card-backfill-data');
  const world = require.resolve('../fixtures/card-coverage-aggregate-world');
  const previous = [registry, source, world].map(id => require.cache[id]);
  require.cache[registry] = { id: registry, loaded: true, exports: identity };
  try { return require(world).world; }
  finally {
    [registry, source, world].forEach((id, i) => {
      if (previous[i]) require.cache[id] = previous[i];
      else delete require.cache[id];
    });
  }
}

async function proveIndependentCardReadings() {
  const memory = Memory.create(), world = fixture(), periods = { monthly: [] };
  const advise = data => Forecast.recommend(data.plan, Forecast.budgetAsOf(data), Forecast.budgetRecommendInputs(data, { periods }));
  const summary = advice => advice.payPeriodViews.find(row => row.role === 'active').stackSummary;
  const manual = s => s.credit.lines.find(line => line.id === 'mbna');
  const peer = s => s.credit.lines.find(line => line.id === 'travelvisa');
  async function read(hour, firstSpend, secondSpend, secondBalance, balanceDate = day, asOf = day, paid = null) {
    const checkedAt = asOf + 'T' + hour + ':00:00Z';
    const rows = [['card', firstSpend, asOf, 'purchase', { id: 11201 }]];
    if (paid != null) rows.push(
      ['bills', paid, asOf, 'cash', { id: 11203, payee: 'AB123 TFR-TO C/C', original_name: 'AB123 TFR-TO C/C',
        category_name: 'Transfer', notes: 'card payment: Travel Visa' }],
      ['card', -paid, asOf, 'credit', { id: 11204, original_name: 'PAYMENT - THANK YOU', category_name: 'Transfer' }]);
    if (secondSpend != null) rows.push(['card2', secondSpend, asOf, 'purchase', { id: 11202 }]);
    const input = world(rows, { asOf, identity, twoCards: true, windowStart: '2026-09-18', edit(x) {
      x.data.plan.obligations.length = 0;
      x.data.debts[1].balance = 30;
      const p = x.payload;
      // Provide the remaining fed cards so the complete combined figures
      // can be tested separately from the deliberately partial roster.
      if (paid != null) for (const [i, id] of ['cashback', 'tdcc'].entries()) {
        const account = 3040 + i, label = 'Invented peer ' + i;
        x.data.debts.push({ ...x.data.debts[0], id, label, balance: 50 });
        x.accountMap.mappings.push({ providerAccountId: String(account),
          canonical: { collection: 'debts', id }, atlasRole: 'revolving-credit' });
        p.accounts.push({ ...p.accounts[3], id: account, name: label, balance: 65 + i });
        p.transactions.push({ id: 70000 + i, account_id: account, date: asOf, amount: 15 + i, payee: 'Invented grocer',
          category_name: 'Groceries', currency: 'cad', is_pending: false, status: 'reviewed' });
      }
      Object.assign(p, { tags: [], categories: [], fetchedAt: checkedAt });
      p.pendingCoverage.truncated = false;
      p.accounts.forEach(a => { a.last_fetch = checkedAt; });
      const second = p.accounts[4];
      second.balance = secondBalance;
      if (secondSpend == null) delete second.last_fetch;
      second.balance_last_update = second.updated_at = balanceDate + 'T17:00:00Z';
    } });
    const { data } = Live.fromObservation(input), current = advise(data);
    const activity = Forecast.cardActivityForDisplay(data, current);
    memory.publish('invented', { schema: Memory.SCHEMA, payload: input.payload }, {
      context, householdAccountId: household, lastBudgetAccountId: household, credentialSource: 'env', data, checkedAt
    }, undefined, activity);
    const served = memory.withLastKnownCardActivity(context, household, checkedAt, data);
    const page = await loadStackPage({ data: served, periods });
    assert.equal(page.status(), 'rendered');
    const s = summary(page.context().recommendation);
    // Retained display data must not change cash, the income plan or any
    // other section relative to the direct result of the same new read.
    for (const field of ['bills', 'income', 'billsAccount', 'savings', 'surplus', 'cashAssessment'])
      assert.deepEqual(JSON.parse(JSON.stringify(s[field])), JSON.parse(JSON.stringify(summary(current)[field])), field);
    assert.equal(peer(s).spent.amount, firstSpend);
    assert.equal(peer(s).balance.amount, 400 + firstSpend - (paid ?? 0));
    assert.equal(s.income.total.amount, 1000);
    assert.equal(s.cashAssessment.status, 'covered');
    return { s, served, checkedAt, data, html: page.blockHtml('credit') };
  }
  const warm = await read(18, 22, 38, 190);
  assert.equal(warm.s.credit.totals.currentSubtotal.spent.amount, 60);
  // The stock total is independent of purchase repayment, and excludes
  // the line of credit. Calculate expected values from the fixture.
  const checkBalance = (summary, expected, trust) => {
    const { balance } = summary.credit.totals;
    const shown = summary.credit.lines.filter(line => line.id !== 'heloc' && line.balance.amount !== null);
    assert.equal(balance.amount, expected, 'total uses the latest snapshot for each card');
    assert.equal(balance.amount, shown.reduce((sum, line) => sum + line.balance.amount, 0));
    assert.equal(balance.trust, trust);
    assert.equal(balance.completeness, 'partial');
    assert.equal(balance.excluded.includes('heloc'), false);
    assert.equal(balance.excluded.includes('mbna'), false);
    assert.equal(balance.excluded.includes('travelvisa'), false);
  };
  checkBalance(warm.s, 422 + 190, 'calculated');
  const thin = await read(19, 42, null, 209);
  checkBalance(thin.s, 442 + 209, 'calculated');
  assert.equal(manual(thin.s).balance.amount, 209, 'new balance survives even while the transaction feed is delayed');
  assert.equal(manual(thin.s).balance.trust, 'calculated');
  assert.match(thin.html, /\$209/);
  assert.equal(manual(thin.s).spent.amount, 38);
  assert.equal(manual(thin.s).activityObservedAt, warm.checkedAt);
  assert.equal(manual(thin.s).spent.trust, 'estimated');
  assert.equal(thin.s.credit.totals.currentSubtotal.spent.amount, 42, 'only fresh pairs enter the partial subtotal');
  assert.equal(thin.s.credit.totals.currentSubtotal.ids.join(), 'travelvisa');
  const older = await read(20, 51, null, 211, '2026-09-18');
  assert.equal(manual(older.s).balance.amount, 209, 'a later poll with an older balance cannot rewind the card');
  assert.equal(manual(older.s).balance.asOf, day);
  assert.equal(manual(older.s).balance.trust, 'estimated');
  assert.equal(manual(older.s).balance.observedAt, thin.checkedAt);
  checkBalance(older.s, 451 + 209, 'estimated');
  assert.equal(manual(older.s).activityObservedAt, warm.checkedAt);
  assert.equal(older.s.credit.totals.currentSubtotal.spent.amount, 51);
  for (const [key, id] of [[context, household + 1], [{ accountMap: 'different' }, household]]) {
    const other = memory.withLastKnownCardActivity(key, id, older.checkedAt, older.data);
    assert.equal(other.liveOverlay.lastKnownCardActivity, undefined);
  }
  const recovered = await read(21, 51, 48, 228);
  checkBalance(recovered.s, 451 + 228, 'calculated');
  assert.equal(manual(recovered.s).balance.amount, 228);
  assert.equal(manual(recovered.s).activityObservedAt, undefined);
  assert.equal(manual(recovered.s).spent.amount, 48);
  assert.equal(recovered.s.credit.totals.currentSubtotal.spent.amount, 99);
  const next = await read(22, 28, null, 238, '2026-10-02', '2026-10-02');
  checkBalance(next.s, 428 + 238, 'calculated');
  assert.equal(manual(next.s).spent.amount, null, 'neither last period spending nor a synthetic zero');
  assert.equal(manual(next.s).balance.amount, 238);
  assert.equal(next.served.liveOverlay.lastKnownCardActivity, undefined);

  // Another period, now with a full roster. The extra peers contribute
  // 15 + 16 of spending. Only the first card has a purchase repayment.
  const following = '2026-10-03';
  const combined = async (hour, a, b, balance, paid, expected) => {
    const { s } = await read(hour, a, b, balance, following, following, paid);
    const totals = s.credit.totals;
    assert.equal(totals.currentSubtotal, null);
    assert.equal(totals.currentSpent.amount, expected);
    assert.equal(totals.currentRepaid.amount, paid);
    assert.equal(manual(s).balance.amount, balance);
    return s;
  };
  await combined(18, 22, 38, 190, 8, 91);
  const delayed = await combined(19, 42, null, 209, 9, 111);
  assert.equal(manual(delayed).activityObservedAt, following + 'T18:00:00Z');
  assert.equal(delayed.credit.totals.currentSpent.trust, 'estimated');
  const caughtUp = await combined(20, 51, 48, 228, 11, 130);
  assert.equal(manual(caughtUp).activityObservedAt, undefined);

  // A delayed card feed and an up-to-date paying account are two
  // different sources. Retain the earlier spending, not the old unpaid tick.
  const paidMemory = Memory.create();
  async function minimumReading(hour, paid, thin, pending = false, readingDay = day) {
    const checkedAt = readingDay + 'T' + hour + ':00:00Z';
    const rows = [['card', 22, day, 'purchase', { id: 14201 }]];
    if (paid) rows.push(['bills', paid, readingDay, 'cash', { id: 14202, payee: 'AB123 TFR-TO C/C',
      original_name: 'AB123 TFR-TO C/C', category_name: 'Transfer', notes: 'card payment: Travel Visa',
      ...(pending ? { is_pending: true, status: 'pending' } : {}) }]);
    if (paid && !pending) rows.push(['card', -paid, readingDay, 'credit',
      { id: 14203, original_name: 'PAYMENT - THANK YOU', category_name: 'Transfer' }]);
    const input = world(rows, { identity, asOf: readingDay, minimumDate: '2026-09-25', edit(x) {
      x.data.plan.obligations[0].statementOccurrences = [{ scheduledDate: '2026-09-25',
        dueDate: '2026-09-25', minimum: 25, currency: 'cad', confidence: 'confirmed', dateConfidence: 'confirmed' }];
      Object.assign(x.payload, { tags: [], categories: [], fetchedAt: checkedAt });
      x.payload.pendingCoverage.truncated = false;
      x.payload.accounts.forEach(a => { a.last_fetch = checkedAt; });
      if (thin) delete x.payload.accounts[3].last_fetch;
      if (pending) x.payload.accounts[0].balance += paid;
    } });
    const { data } = Live.fromObservation(input), direct = advise(data);
    paidMemory.publish('invented', { schema: Memory.SCHEMA, payload: input.payload }, {
      context, householdAccountId: household, lastBudgetAccountId: household, credentialSource: 'env', data, checkedAt
    }, undefined, Forecast.cardActivityForDisplay(data, direct));
    const enriched = paidMemory.withLastKnownCardActivity(context, household, checkedAt, data);
    const page = await loadStackPage({ data: enriched, periods });
    const view = page.context().recommendation.payPeriodViews.find(v => v.role === 'active');
    assert.equal(view.stackSummary.surplus.amount, summary(direct).surplus.amount);
    const line = peer(view.stackSummary), totals = view.stackSummary.credit.totals;
    return { line, totals, bill: view.bills.find(row => row.id === 'travel'),
      sheet: page.sandbox.StackSheet.html(page.context(), 'card:travelvisa').replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ') };
  }
  const unpaid = await minimumReading(17, 0, false);
  assert.equal(unpaid.line.minimumCovered.value, false);
  const inFlight = await minimumReading(18, 25, true, true);
  assert.notEqual(inFlight.line.minimumCovered.value, true);
  const part = await minimumReading(19, 10, true);
  assert.equal(part.line.minimumPaid.amount, 10);
  assert.equal(part.line.minimumCovered.value, false);
  assert.equal(part.totals.minimumsPaidCapped.amount, 10);
  const paid = await minimumReading(20, 25, true, false, '2026-09-21');
  assert.equal(paid.bill.paidState, 'paid');
  assert.equal(paid.line.spent.amount, 22);
  assert.equal(paid.line.activityObservedAt, day + 'T17:00:00Z');
  assert.equal(paid.line.minimumPaid.amount, 25);
  assert.equal(paid.line.minimumCovered.value, true);
  assert.equal(paid.totals.minimumsPaidCapped.amount, 25);
  assert.equal(paid.totals.minimumsCoveredCount, 1);
  assert.equal(paid.line.currentPurchaseRepayment.amount, 0, 'a minimum is not automatically a purchase repayment');
  assert.match(paid.sheet, /Paid this pay period \$25 To the minimum \$25 ✓/);
  assert.match(paid.sheet, /Payment sent \+\$25/);
  assert.match(paid.sheet, /Charges as of Sep 20/);
  assert.match(paid.sheet, /Sep 21 Payment sent \+\$25/);
  const synced = await minimumReading(21, 25, false, false, '2026-09-21');
  assert.equal(synced.line.activityObservedAt, undefined);
  assert.equal(synced.line.minimumCovered.value, true);
}
module.exports = { proveIndependentCardReadings };
if (require.main === module) proveIndependentCardReadings().then(() => console.log('PASS independent readings'),
  error => { console.error(error); process.exitCode = 1; });
