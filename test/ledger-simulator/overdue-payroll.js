'use strict';

const assert = require('node:assert/strict');
const { date, ids, providerId, terms, world } = require('./household');
const { observation } = require('./replay');
const { loadStackPage } = require('../lib/budget-page-harness');
const History = require('../../scripts/private-period-history');
const Archive = require('../../scripts/private-period-history-postgres');

function closingMinimum(when, amount = 3437, pending = false, received = when) {
  const rows = [
    { id: 77110, key: 'bills', label: 'Payment, Transfer', cents: amount,
      payee: 'AB123 TFR-TO C/C', notes: 'card payment: Travel Visa' },
    { id: 77111, key: 'card', label: 'Credit Card Payment', cents: -amount, payee: 'PAYMENT - THANK YOU' },
  ].map(row => ({ ...row, when: row.key === 'card' ? received : when, sync: row.key === 'card' ? received : when, pending }));
  const input = world(73, 14, [{ start: when, rows,
    entries: pending ? [] : rows.map(row => ({ id: row.id, key: row.key, day: row.when, cents: row.cents })) }]);
  input.data.plan.obligations = input.data.plan.obligations.filter(row => row.id === 'sim-card-minimum');
  input.data.debts.find(row => row.id === 'travelvisa').statementCloseDay = 23;
  input.data.plan.bills = [];
  return input;
}

// Seed 73 pays 2,314.42. The closed period has daily groceries of 22.05
// and two card purchases of 2.11 and 2.12. One 34.37 minimum remains
// part of historical Bills. The next payroll is outside this close.
function checkPeriodProof() {
  const capture = (...args) => History.captureClosing(closingMinimum(...args),
    { now: () => new Date(date(14) + 'T23:00:00Z') });
  const saved = capture(9);
  const p = saved.content.publication;
  assert.equal(saved.content.closingState, 'complete-at-capture');
  assert.equal(p.budgetProgress.income.actual.amount, 2314.42);
  assert.equal(p.budgetProgress.income.actual.completeness, 'complete');
  assert.equal(p.budgetProgress.bills.actual.completeness, 'complete');
  assert.deepEqual(p.budgetProgress.bills.actual.evidence.map(row => [row.actual, row.cashSentDates]),
    [[34.37, [date(9)]]]);
  assert.equal(p.budgetHold, 26.28);
  assert.equal(p.closeStackSurplus.amount, 2253.77);
  assert.equal(Archive.project(saved).content.publication.closeStackSurplus.amount, 2253.77);
  assert.equal(capture(9, 3437, false, 10).content.publication.closeStackSurplus.amount, 2253.77);
  for (const rejected of [capture(14), capture(9, 1600), capture(9, 3437, true), capture(13, 3437, false, 14)]) {
    const other = rejected.content.publication;
    assert.notEqual(other.budgetProgress.bills.actual.completeness, 'complete');
    assert.equal(rejected.content.closingState, 'provisional');
    assert.equal(other.closeStackSurplus, undefined, 'neither partial, pending nor next-period money completes this close');
  }
  assert.equal(History.replayPublication(saved).closeStackSurplus.amount, 2253.77);
}

// One salary scheduled each fortnight. The second arrives on time in all
// three worlds. Only the first receipt can supply the first close.
async function checkClosedPayday(postingDay) {
  const input = world(73, 14, []);
  const salary = input.payload.transactions.find(tx => tx.category_id === ids.Payroll && tx.date === date(0));
  const bank = input.payload.plaid_accounts.find(a => a.id === providerId('bills'));
  assert.ok(salary && bank);
  if (postingDay == null) {
    bank.balance = ((Math.round(Number(bank.balance) * 100) - terms(73).pay) / 100).toFixed(2);
    input.payload.transactions = input.payload.transactions.filter(tx => tx !== salary);
  } else salary.date = date(postingDay);
  const saved = History.captureClosing(input, { now: () => new Date(date(14) + 'T23:00:00Z') });
  const before = JSON.stringify(saved);
  const expected = postingDay == null ? null : 2314.42;
  const published = saved.content.publication;
  assert.equal(published.incomeTotal, expected);
  assert.equal(published.periodBillLoad, 205.20);
  assert.equal(published.budgetHold, 26.28);
  if (postingDay == null) {
    assert.equal(published.incomeTrust, 'unavailable');
    assert.equal(published.afterBills, null);
    assert.equal(published.income.find(row => row.id === 'payroll').status, 'planned');
  }
  assert.equal(History.replayPublication(saved).incomeTotal, expected);
  const reading = await observation(73, 14, [], null, input);
  const page = await loadStackPage({ data: { ...reading.data, periodHistory: [Archive.project(saved)] } });
  assert.equal(page.status(), 'rendered');
  assert.equal(page.selectPeriod(date(0)), date(0));
  const period = page.context().recommendation.payPeriodViews.find(view => view.start === date(0));
  assert.ok(period.capturedClose);
  assert.equal(period.stackSummary.income.total.amount, expected);
  assert.equal(JSON.stringify(saved), before, 'opening a close never changes its evidence');
}

// #1701, audit item 9. The simulator places the scheduled pay on Fri Oct 9.
// Supply neither its provider row nor its cash until the invented short pay.
async function readStack(day, receiptCents = 0) {
  const seed = 73;
  const input = world(seed, day, []);
  const salary = input.payload.transactions.find(row => row.category_id === ids.Payroll);
  assert.ok(salary, 'the simulator fixture must have a payday to displace');
  assert.equal(salary.date, date(0));
  const bills = input.payload.plaid_accounts.find(account => account.id === providerId('bills'));
  assert.ok(bills);
  const observedCents = Math.round(Number(bills.balance) * 100) - terms(seed).pay + receiptCents;
  bills.balance = (observedCents / 100).toFixed(2);
  if (receiptCents) {
    salary.date = date(3); // Monday, one business day late and within the plain receipt window.
    salary.amount = (-receiptCents / 100).toFixed(2);
  } else {
    input.payload.transactions = input.payload.transactions.filter(row => row !== salary);
  }
  const reading = await observation(seed, day, [], null, input);
  assert.ok(reading.qualified, 'the late-pay case needs a qualified simulator observation');
  const page = await loadStackPage({ data: reading.data });
  assert.equal(page.status(), 'rendered');
  assert.equal(page.selectedKey(), date(0));
  const period = page.context().recommendation.payPeriodViews.find(view => view.start === date(0));
  return { period, payroll: period.income.find(row => row.id === 'payroll'), html: page.blockHtml('waterfall') };
}

async function checkEarlyClosing() {
  for (const offset of [-3, -2, -1, 0]) {
    const input = closingMinimum(9);
    const salary = input.payload.transactions.find(tx => tx.category_id === ids.Payroll && tx.date === date(0));
    salary.date = date(offset);
    const rule = input.identity.rules.find(r => r.eventId === 'payroll');
    rule.postingDateRule = 'covers-early-or-due-on-or-before-posting';
    rule.earlyPayLookaheadDays = 3;
    const saved = History.captureClosing(input, { now: () => new Date(date(14) + 'T23:00:00Z') });
    const before = JSON.stringify(saved);
    assert.equal(saved.content.closingState, 'complete-at-capture');
    const close = saved.content.publication;
    // One scheduled salary, less 34.37 of bills and 26.28 of spending.
    assert.equal(close.incomeTotal, 2314.42);
    assert.equal(close.budgetProgress.income.actual.amount, 2314.42);
    assert.equal(close.closeStackSurplus.amount, 2253.77);
    assert.equal(History.replayPublication(saved).closeStackSurplus.amount, 2253.77);
    const reading = await observation(73, 14, [], null, input);
    const page = await loadStackPage({ data: { ...reading.data, periodHistory: [Archive.project(saved)] } });
    assert.equal(page.status(), 'rendered');
    assert.equal(page.selectPeriod(date(0)), date(0));
    const reopened = page.context().recommendation.payPeriodViews.find(v => v.start === date(0));
    assert.ok(reopened.capturedClose);
    assert.equal(reopened.stackSummary.income.total.amount, 2314.42);
    assert.equal(reopened.stackSummary.surplus.amount, 2253.77);
    if (offset === -1) {
      const contradictory = structuredClone(input);
      contradictory.payload.transactionWindow.endDate = date(15);
      const held = History.captureClosing(contradictory, { now: () => new Date(date(14) + 'T23:00:00Z') });
      assert.equal(held.content.closingState, 'provisional');
      assert.ok(held.content.sourceCompleteness.reasons.includes('transport:posted-window-contradictory'));
      assert.equal(held.content.publication.incomeTotal, null);
      assert.equal(History.replayPublication(held).incomeTotal, null);
      const heldPage = await loadStackPage({ data: { ...reading.data, periodHistory: [Archive.project(held)] } });
      assert.equal(heldPage.status(), 'rendered');
      assert.equal(heldPage.selectPeriod(date(0)), date(0));
      const prior = heldPage.context().recommendation.payPeriodViews.find(v => v.start === date(0));
      assert.ok(prior.capturedClose);
      assert.equal(prior.stackSummary.income.total.amount, null);
      // Rebuild without a saved record to challenge each evidence guard.
      const F = require('../../public/forecast');
      for (const [label, change] of [
        ['missing coverage', packet => { packet.coverageStart = date(0); }],
        ['duplicate', (packet, link) => packet.representedActuals.push({ ...link })],
        ['missing posting day', (packet, link) => { delete link.postedOn; }],
        ['pending', (packet, link, tx) => { tx.pending = true; }],
        ['conflicting account', (packet, link, tx) => { tx.account = 'chequing-b'; }],
        ['currency', (packet, link, tx) => { tx.currency = 'usd'; }],
      ]) {
        const data = structuredClone(reading.data);
        const packet = data.liveOverlay.currentPeriodActuals;
        const link = packet.representedActuals.find(row => row.id === 'payroll' && row.date === date(0));
        const tx = packet.transactions.find(row => row.id === link.transactionId);
        change(packet, link, tx);
        const rebuilt = F.recommend(data.plan, date(14), F.budgetRecommendInputs(data)).payPeriodViews
          .find(view => view.start === date(0));
        assert.equal(rebuilt.incomeTotal, null, label);
      }
    }
    assert.equal(JSON.stringify(saved), before);
  }
}

async function proveOverduePayroll() {
  await checkEarlyClosing();
  const grace = await readStack(3);
  assert.equal(grace.payroll.actual, null);
  assert.equal(grace.payroll.depositStatus, undefined);
  assert.equal(grace.period.stackSummary.income.total.amount, terms(73).pay / 100);
  assert.match(grace.html, /data-source="stackSummary\.income\.dale\.amount">\$2,314\.42</);

  const late = await readStack(5);
  assert.equal(late.payroll.actual, null);
  assert.equal(late.payroll.depositStatus, 'to-confirm');
  assert.equal(late.payroll.businessDaysLate, 3);
  assert.deepEqual(
    [late.period.stackSummary.income.total.amount, late.period.stackSummary.surplus.amount],
    [null, null],
    '#1701 overdue unpaid payroll cannot supply active Stack income or Surplus',
  );
  assert.match(late.html, /data-source="stackSummary\.income\.dale\.amount" data-unpublished="true"><\/span>/);
  assert.match(late.html, /Surplus after deductions<\/div>[^\n]*class="wf-dash"[^>]*>\u2014<\/span>/u);
  assert.equal(late.period.stackSummary.surplus.terms?.credit, late.period.stackSummary.creditBreakdown.total,
    'the overdue payroll hold keeps the independently published Credit deduction');
  // The three unpaid minimums total 34.37 + 11.03 + 80.90 = 126.30. The day-0 groceries (2.11 and 2.12)
  // are already in Budget, leaving 122.07 of additional planned cost.
  assert.match(late.html, /data-source="stackSummary\.surplus\.terms\.credit">\$122\.07</);
  assert.equal(late.period.stackSummary.credit.totals.minimumsDue.amount, 126.30);
  assert.equal(late.period.stackSummary.credit.totals.minimumsPaidCapped.amount, 0);

  const short = await readStack(5, 200_000);
  assert.equal(short.payroll.actual, -2000);
  assert.equal(short.payroll.status, 'received');
  assert.equal(short.period.stackSummary.income.total.amount, 2000);
  assert.match(short.html, /data-source="stackSummary\.income\.dale\.amount">\$2,000</);
  for (const postingDay of [null, 0, 4]) await checkClosedPayday(postingDay);
  checkPeriodProof();
}

module.exports = { proveOverduePayroll };
