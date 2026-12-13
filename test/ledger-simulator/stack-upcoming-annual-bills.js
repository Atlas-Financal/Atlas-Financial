'use strict';
// An annual fee appears only in the pay period that owns it. Removing the
// year-long Bills list leaves the schedule, in-period total and posted charge
// intact. Every reading below uses an invented ledger or plan.
const assert = require('node:assert/strict');
const Live = require('../../scripts/live-plan');
const { loadStackPage } = require('../lib/budget-page-harness');
const feeData = require('../fixtures/travel-visa-annual-fee-data');
const { world, date } = require('./household');

const FEE = 'travelvisa-annual-fee-2027', AMOUNT = 149;
const flag = bills => { bills.find(row => row.id === FEE).savingsGoal = false; };
const remove = bills => { bills.splice(bills.findIndex(row => row.id === FEE), 1); };
const dueOn = (bill, due) => Object.assign(bill, { month: Number(due.slice(5, 7)),
  day: Number(due.slice(8)), firstDue: due });
const billsCard = html => html.match(/<details [^>]*data-stack-card="bills"[\s\S]*?<\/details>/)?.[0] || '';
const billsHead = html => (billsCard(html).match(/<summary[\s\S]*?<\/summary>/)?.[0] || '').replace(/<[^>]+>/g, '');
const billsTotal = html => Number((billsHead(html).match(/\/\s*\$([\d,]+)/) || [])[1]?.replace(/,/g, ''));
const occurrences = html => (billsCard(html).match(/Travel Visa annual fee/g) || []).length;
const noAnnualList = html => assert.doesNotMatch(html, /data-stack-annual-bill|Upcoming annual bills/);
const day = (key, offset) => new Date(Date.parse(key + 'T00:00:00Z') + offset * 86400000).toISOString().slice(0, 10);

async function render(edit = () => {}) {
  const { data } = feeData('ready');
  edit(data.plan.bills);
  const page = await loadStackPage({ data });
  assert.equal(page.status(), 'rendered');
  return page;
}

async function proveStackUpcomingAnnualBills() {
  const outside = await render(flag);
  const bare = await render(remove);
  const unpublished = await render();
  const out = () => outside.blockHtml('cards');
  for (const html of [out(), bare.blockHtml('cards'), unpublished.blockHtml('cards')]) {
    noAnnualList(html);
    assert.equal(occurrences(html), 0, 'a fee outside the period is absent from Bills');
  }
  assert.equal(billsHead(out()), billsHead(bare.blockHtml('cards')), 'a future fee never enters the selected period total');
  const schedule = outside.context().recommendation.upcomingAnnualBills;
  assert.ok(schedule.items.some(row => row.id === FEE && row.date === '2027-10-06' && row.amount === AMOUNT),
    'hiding the list does not remove the planned fee from Forecast');

  const undated = await render(bills => {
    flag(bills);
    bills.push({ ...bills.find(row => row.id === FEE), firstDue: '2027-10-07', day: 7 });
  });
  const duplicate = undated.context().recommendation.upcomingAnnualBills.items.find(row => row.id === FEE);
  assert.equal(duplicate.duplicate, true);
  assert.equal(duplicate.date, null);
  assert.equal(duplicate.amount, null, 'a duplicated identity still earns no scheduled amount');
  noAnnualList(undated.blockHtml('cards'));
  assert.equal(occurrences(undated.blockHtml('cards')), 0);

  const past = outside.periodKeys().find(key => key < '2026-10-02');
  assert.ok(past, 'the fixture includes a completed period');
  assert.equal(outside.selectPeriod(past), past);
  noAnnualList(out());
  assert.equal(occurrences(out()), 0);

  const inPeriod = await render(bills => { flag(bills); dueOn(bills.find(row => row.id === FEE), '2026-10-14'); });
  assert.equal(inPeriod.selectedKey(), '2026-10-02');
  const native = inPeriod.blockHtml('cards');
  noAnnualList(native);
  assert.equal(occurrences(native), 1);
  assert.match(billsCard(native), /data-stack-sheet="bill:travelvisa-annual-fee-2027@2026-10-14"/);

  // Test both ends of a later period. The fee belongs once to its own
  // period's native row and total, including a fee on the next payday.
  const offered = bare.periodKeys();
  const later = offered[offered.length - 3];
  assert.ok(later > bare.selectedKey(), 'the fixture includes a later period');
  const around = offered.slice(-4, -1);
  const next = around[2];
  const control = new Map(around.map(key => {
    assert.equal(bare.selectPeriod(key), key);
    const total = billsTotal(bare.blockHtml('cards'));
    assert.ok(Number.isFinite(total), 'no-fee total is known');
    return [key, total];
  }));
  for (const [due, owner] of [[day(later, 3), later], [later, later], [day(next, -1), later], [next, next]]) {
    const page = await render(bills => { flag(bills); dueOn(bills.find(row => row.id === FEE), due); });
    for (const key of around) {
      assert.equal(page.selectPeriod(key), key);
      const html = page.blockHtml('cards');
      const own = key === owner;
      noAnnualList(html);
      assert.equal(billsTotal(html), control.get(key) + (own ? AMOUNT : 0), due + ' is deducted only in ' + owner);
      assert.equal(occurrences(html), own ? 1 : 0, due + ' appears only in ' + owner);
      if (own) assert.ok(billsCard(html).includes('data-stack-sheet="bill:' + FEE + '@' + due + '"'));
    }
  }

  // A genuine posted issuer charge remains accessible on its Bills row.
  const postedOn = date(6), id = 74901, recurring = 74902, cents = AMOUNT * 100;
  const input = world(73, 8, [{ start: 6, rows: [{ id, key: 'card', when: 6, sync: 6, cents,
    payee: 'ANNUAL FEE', label: 'Other bank fees', raw: { recurring_id: recurring } }],
  entries: [{ id, key: 'card', day: 6, cents }] }]);
  input.data.plan.bills.push(dueOn({ id: FEE, label: 'Travel Visa annual fee', amount: AMOUNT,
    jointCash: false, payingAccount: 'travelvisa', frequency: 'yearly', savingsGoal: false, confidence: 'confirmed' }, postedOn));
  input.identity.rules.push({ eventId: FEE, direction: 'debit', atlasAccountId: 'travelvisa',
    payeePattern: 'ANNUAL FEE', lunchMoneyRecurringIds: [String(recurring)] });
  const { data } = Live.fromObservation(input);
  const page = await loadStackPage({ data });
  assert.equal(page.status(), 'rendered');
  const active = page.context().recommendation.payPeriodViews.find(row => row.timelineRole === 'current');
  const charged = active.bills.find(row => row.id === FEE);
  assert.deepEqual([charged.date, charged.actual, charged.remaining, charged.stackBillPaid], [postedOn, AMOUNT, 0, true]);
  const html = page.blockHtml('cards');
  noAnnualList(html);
  assert.equal(occurrences(html), 1);
  const sheet = page.sandbox.StackSheet.html(page.context(), 'bill:' + FEE + '@' + postedOn);
  assert.match(sheet, /Travel Visa annual fee/);
  assert.match(sheet, /\$149/);
}

module.exports = { proveStackUpcomingAnnualBills };
