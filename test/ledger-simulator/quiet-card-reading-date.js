'use strict';

const assert = require('node:assert/strict');
const { date, providerId, world } = require('./household');
const { observation } = require('./replay');
const { loadStackPage } = require('../lib/budget-page-harness');
const F = require('../../public/forecast');
const Memory = require('../../scripts/server-observation-memory');

const SEED = 37;
const DAY = 25; // Nov 3. The invented cards' latest statement cycle began Oct 14.
const CARD = 'travelvisa';
const READING_DATE = /<time datetime="([^"]+)" data-stack-credit-as-of>/;

async function show(balanceDay, priorDay = null) {
  const input = world(SEED, DAY, []);
  const providerCard = input.payload.plaid_accounts.find(row => row.id === providerId('card'));
  const storedCard = input.data.debts.find(row => row.id === CARD);
  // Keep the single Oct 9 posted $2.11 purchase. The other card and the rest
  // of the feed still have current activity. The stock matches the stored one.
  input.payload.transactions = input.payload.transactions.filter(
    row => row.plaid_account_id !== providerCard.id || row.date === '2026-10-09');
  const quietRows = input.payload.transactions.filter(row => row.plaid_account_id === providerCard.id);
  assert.deepEqual(quietRows.map(row => [row.date, Number(row.amount)]), [['2026-10-09', 2.11]]);
  const expectedBalance = (Math.round(storedCard.balance * 100) + 211) / 100;
  storedCard.balance = expectedBalance;
  providerCard.balance = String(expectedBalance);
  providerCard.balance_last_update = balanceDay ? balanceDay + 'T12:00:00Z' : null;
  if (priorDay) storedCard.evidenceDate = priorDay;
  else delete storedCard.evidenceDate;

  const reading = await observation(SEED, DAY, [], null, input);
  assert.ok(reading.qualified, 'the quiet transaction history leaves the normal observation qualified');
  assert.equal(reading.data.meta.asOf, date(DAY));
  assert.ok(!reading.data.liveOverlay.overlays.some(row => row.locator === 'debts:' + CARD && row.field === 'balance'),
    'the provider reported the same posted balance, so no balance replacement was needed');

  const page = await loadStackPage({ data: reading.data });
  assert.equal(page.status(), 'rendered');
  const view = page.context().recommendation.payPeriodViews.find(period => period.start === page.selectedKey());
  assert.equal(view.role, 'active');
  const line = view.stackSummary.credit.lines.find(row => row.id === CARD);
  const rowHtml = id => {
    const row = page.blockHtml('credit').split('data-stack-sheet="card:' + id + '"')[1]?.split('</button>')[0];
    assert.ok(row, 'the real Credit renderer draws ' + id);
    return row;
  };
  assert.equal(line.balance.amount, expectedBalance, 'the published stock is the opening plus the one invented purchase');
  return { line, html: rowHtml(CARD), sibling: rowHtml('cashback') };
}

// #2488 Fable 4. The simulator adds one 2.11 charge to the first card
// on payday and 2.12 to its peer. Compare the same observed rows with
// a different card feed date, then let the missing purchases arrive.
async function feed({ day = 23, lag, recovered = false, quiet = false, newerFetch = false, payDay } = {}) {
  const charge = (id, key, when, cents) => ({ id, key, when, sync: when, cents, label: 'Groceries', payee: 'Invented shop' });
  const rows = [charge(9902, 'second', 21, 2100)];
  if (!quiet) rows.push(charge(9901, 'card', 15, 4500));
  if (recovered) for (let d = 17; d <= 22; d++) rows.push(charge(9900 + d, 'card', d, 3000 + d * 100));
  if (payDay != null) {
    rows.push({ id: 9910, key: 'bills', when: payDay, sync: payDay, cents: 1500, label: 'Payment, Transfer',
      payee: 'AB123 TFR-TO C/C', notes: 'card payment: Travel Visa' });
    if (payDay <= 16) rows.push({ id: 9911, key: 'card', when: payDay, sync: payDay, cents: -1500,
      label: 'Credit Card Payment', payee: 'PAYMENT - THANK YOU' });
  }
  const events = [{ start: 15, rows, entries: rows.map(({ id, key, cents, when }) => ({ id, key, cents, day: when })) }];
  const input = world(SEED, day, events);
  const source = input.payload.plaid_accounts.find(row => row.id === providerId('card'));
  if (quiet) {
    input.payload.transactions = input.payload.transactions.filter(tx => tx.plaid_account_id !== source.id || tx.date < date(14));
    source.balance = String((Math.round(Number(source.balance) * 100) - 211) / 100);
  }
  if (lag != null) {
    source.balance_last_update = source.last_fetch = date(lag) + 'T17:00:00Z';
    if (newerFetch) {
      source.plaid_last_successful_update = source.last_fetch;
      source.last_fetch = date(day) + 'T17:00:00Z';
    }
  }
  const { data, qualified } = await observation(SEED, day, events, null, input);
  assert.equal(qualified, true);
  const packet = data.liveOverlay.currentPeriodActuals;
  assert.equal(packet.transactionCoverage, 'complete');
  const page = await loadStackPage({ data, periods: { monthly: [] } });
  assert.equal(page.status(), 'rendered');
  const view = page.context().recommendation.payPeriodViews.find(v => v.role === 'active');
  const { credit, surplus } = view.stackSummary;
  const line = id => credit.lines.find(row => row.id === id);
  return { data, input, view, line: line(CARD), peer: line('cashback'), totals: credit.totals, surplus,
    groceries: view.householdBudget.find(row => row.id === 'groceries'),
    html: page.blockHtml('credit'), sheet: page.sandbox.StackSheet.html(page.context(), 'card:' + CARD) };
}
function checkDelayedMemory(older, newer, empty, fresh) {
  const memory = Memory.create();
  const context = 'invented-reading', householdAccountId = 'invented-household';
  function read({ data, input }, minute) {
    const checkedAt = F.budgetAsOf(data) + 'T19:0' + minute + ':00.000Z';
    const payload = { ...input.payload, fetchedAt: checkedAt };
    const served = memory.withLastKnownCardActivity(context, householdAccountId, checkedAt, data);
    const advice = F.recommend(served.plan, F.budgetAsOf(served), F.budgetRecommendInputs(served));
    const snapshot = F.cardActivityForDisplay(served, advice);
    memory.publish('source', { schema: Memory.SCHEMA, payload }, { context, householdAccountId,
      lastBudgetAccountId: householdAccountId, credentialSource: 'env', data: served, checkedAt }, undefined, snapshot);
    const lines = advice.payPeriodViews.find(view => view.role === 'active').stackSummary.credit.lines;
    return { line: lines.find(row => row.id === CARD), peer: lines.find(row => row.id === 'cashback'),
      saved: snapshot.cards.find(row => row.id === CARD), prior: served.liveOverlay.lastKnownCardActivity?.cards.find(row => row.id === CARD), checkedAt };
  }
  const first = read(older, 1), advanced = read(newer, 2);
  assert.equal(first.saved.spent.amount, 47.11);
  assert.equal(advanced.prior.asOf, date(16));
  assert.equal(advanced.saved.spent.amount, 344.11);
  for (const attempt of [read(older, 3), read(empty, 4)]) {
    assert.equal(attempt.prior.asOf, date(22));
    assert.equal(attempt.line.spent.amount, 344.11, 'a shorter reading cannot erase known charges');
    assert.equal(attempt.line.activity.asOf, date(22));
    assert.equal(attempt.line.activityObservedAt, advanced.checkedAt);
    assert.equal(attempt.saved, undefined, 'displaying a prior amount is not another observation');
    assert.equal(attempt.peer.spent.trust, 'calculated');
  }
  const caught = read(fresh, 5);
  assert.deepEqual([caught.saved.spent.amount, caught.line.spent.trust, caught.line.activity.asOf],
    [344.11, 'calculated', date(24)]);
}
async function proveDelayedCardActivity() {
  const current = await feed();
  assert.deepEqual([current.line.spent.amount, current.line.spent.trust], [47.11, 'calculated']);
  assert.equal(current.surplus.trust, 'calculated');
  for (const lag of [16, 22]) {
    const late = await feed({ lag, newerFetch: lag === 22 });
    assert.deepEqual([late.line.activity.asOf, late.line.spent.amount, late.line.spent.trust],
      [date(lag), 47.11, 'estimated'], 'current observation must not retime older card activity');
    assert.equal(late.line.currentPurchaseRepayment.amount, null, 'no fresh zero repayment from delayed evidence');
    assert.equal(late.line.currentPurchaseRemainder.amount, null);
    assert.equal(late.peer.activity.asOf, date(23));
    assert.deepEqual([late.peer.spent.amount, late.peer.spent.trust], [23.12, 'calculated']);
    assert.deepEqual(Array.from(late.totals.currentSubtotal.ids), ['cashback']);
    assert.equal(late.totals.currentSubtotal.spent.amount, 23.12);
    assert.equal(late.groceries.spentTrust, 'estimated');
    assert.equal(late.view.budgetHoldTrust, 'estimated');
    assert.equal(late.view.budgetProgress.household.actual.trust, 'estimated');
    assert.equal(late.view.budgetProgress.household.planned.trust, current.view.budgetProgress.household.planned.trust);
    assert.equal(late.view.balanceAfterDeductionsTrust, 'estimated');
    assert.equal(late.surplus.trust, 'estimated');
    assert.deepEqual([late.view.budgetHold, late.view.plannedPeriodClose, late.surplus.amount],
      [current.view.budgetHold, current.view.plannedPeriodClose, current.surplus.amount], 'dating alone cannot move money');
    assert.doesNotMatch(late.html, /data-stack-credit-as-of|as of Oct/i);
    assert.ok(late.sheet.includes('Charges as of ' + (lag === 16 ? 'Oct 25' : 'Oct 31')));
  }
  // The first 2.11 of a posted 15 repays the opening purchase. The
  // remaining 12.89 repays this period's 47.11 while both reads agree.
  const pair = await feed({ lag: 16, payDay: 16 });
  assert.deepEqual([pair.line.currentPurchaseRepayment.amount, pair.line.currentPurchaseRepayment.trust,
    pair.line.currentPurchaseRemainder.amount], [12.89, 'estimated', 34.22]);
  assert.deepEqual(Array.from(pair.totals.currentSubtotal.ids), ['cashback']);
  const advanced = await feed({ lag: 16, payDay: 20 });
  assert.deepEqual([advanced.line.postedPaymentSent.amount, advanced.line.activity.paymentsAsOf,
    advanced.line.activity.asOf, advanced.line.currentPurchaseRepayment.amount],
    [15, date(23), date(16), null], 'a newer debit cannot certify repayment of the older purchase list');
  const freshZero = await feed({ quiet: true });
  assert.equal(freshZero.line.spent.amount, 0);
  const postedBeforeSync = await feed({ lag: 16, recovered: true });
  assert.deepEqual([postedBeforeSync.line.spent.amount, postedBeforeSync.line.spent.trust],
    [344.11, 'estimated'], 'individually observed charges outlive a lagging sync timestamp');
  assert.equal(postedBeforeSync.line.activity.asOf, date(22), 'the newest observed charge is still dated');
  assert.equal(postedBeforeSync.line.currentPurchaseRepayment.amount, null);
  for (const lag of [13, 16]) {
    const silent = await feed({ quiet: true, lag });
    assert.equal(silent.line.spent.amount, null, 'a stale or preceding-period empty feed is not proof of zero');
    assert.equal(silent.line.currentPurchaseRepayment.amount, null);
    assert.equal(silent.peer.spent.amount, 23.12);
  }
  const caught = await feed({ day: 24, recovered: true });
  assert.deepEqual([caught.line.spent.amount, caught.line.spent.trust, caught.line.activity.asOf],
    [344.11, 'calculated', date(24)], '47.11 plus 47, 48, 49, 50, 51 and 52 exactly once');
  assert.equal(caught.surplus.trust, 'calculated');
  checkDelayedMemory(await feed({ lag: 16 }), postedBeforeSync, await feed({ quiet: true, lag: 16 }), caught);
}

async function proveQuietCardReadingDate() {
  await proveDelayedCardActivity();
  const stale = await show('2026-10-13');
  assert.equal(stale.line.balance.asOf, '2026-10-13', 'the matched stock takes the actual older balance reading date');
  assert.equal(stale.line.balance.trust, 'estimated', 'a reading before the statement cycle remains estimated');
  assert.doesNotMatch(stale.html, /data-stack-credit-as-of|\bas of\b/i,
    'the Credit row prints no reading date (owner, Dale, 2026-12-02: a card row is its name and paid / total only)');
  assert.doesNotMatch(stale.sibling, READING_DATE, 'the active card with a current reading stays unmarked');

  const current = await show('2026-11-03', '2026-10-09');
  assert.equal(current.line.balance.asOf, '2026-11-03', 'the same quiet ledger can have a current reading');
  assert.equal(current.line.balance.trust, 'calculated');
  assert.doesNotMatch(current.html, READING_DATE, 'old activity alone cannot produce a stale date');

  const unknown = await show(null);
  assert.equal(unknown.line.balance.asOf, null, 'the opening and fetch dates do not supply missing balance evidence');
  assert.equal(unknown.line.balance.trust, 'estimated');
  assert.doesNotMatch(unknown.html, READING_DATE);

  const future = await show('2026-11-04');
  assert.equal(future.line.balance.asOf, null, 'a reading after the page date cannot date the stock');
  assert.doesNotMatch(future.html, READING_DATE);

  const newerStored = await show('2026-10-13', '2026-10-17');
  assert.equal(newerStored.line.balance.asOf, '2026-10-17', 'an older repeat cannot replace the stock’s newer known date');
  assert.equal(newerStored.line.balance.trust, 'calculated');
  assert.doesNotMatch(newerStored.html, READING_DATE);
}

module.exports = { proveQuietCardReadingDate };

if (require.main === module) {
  proveQuietCardReadingDate().then(() => console.log('PASS quiet card balance reading date (#1762 item 6)'), error => {
    console.error(error);
    process.exitCode = 1;
  });
}
