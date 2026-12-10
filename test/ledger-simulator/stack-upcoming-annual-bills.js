'use strict';
// #2093 (lead ruling B5, display only). The Stack Bills card prints a yearly card-paid bill that is NOT on the Savings
// list (marked savingsGoal: false, Dale 2026-11-21) when it falls in a later period: label, date and amount, once, as a
// plain row (no sheet, no estimate marker), the way the old page printed the Travel Visa annual fee. Invented ledger
// through the real Stack shell; each state is its own world so a wrong amount, a wrong date or a double print fails a
// literal assertion.
const assert = require('node:assert/strict');
const { loadStackPage } = require('../lib/budget-page-harness');
const feeData = require('../fixtures/travel-visa-annual-fee-data');
const FEE = 'travelvisa-annual-fee-2027';
async function cards(edit, select = null) {
  const { data } = feeData('ready');
  edit(data.plan.bills, data.plan);
  const page = await loadStackPage({ data });
  assert.equal(page.status(), 'rendered');
  if (select) assert.equal(page.selectPeriod(select), select);
  return { html: page.blockHtml('cards'), keys: page.periodKeys(), selected: page.selectedKey() };
}
const entries = html => [...html.matchAll(/data-stack-annual-bill="([^"]+)"/g)].map(match => match[1]);
const billsHead = html => (html.match(/data-stack-card="bills"[\s\S]*?<\/summary>/) || [''])[0].replace(/<[^>]+>/g, '');
const flag = bills => { bills.find(bill => bill.id === FEE).savingsGoal = false; };
async function proveStackUpcomingAnnualBills() {
  // 1. The Bills-only fee, a later period: one plain row with the published label, date and amount.
  const shown = await cards(flag);
  assert.deepEqual(entries(shown.html), [FEE], 'printed once');
  const row = shown.html.match(/<li class="sc-row sc-annual"[^>]*data-stack-annual-bill="travelvisa-annual-fee-2027">[\s\S]*?<\/li>/)[0];
  assert.match(row, /Travel Visa annual fee/);
  assert.match(row, />\$149</, 'the published amount');
  assert.match(row, />October 6, 2027</, 'the published date');
  assert.doesNotMatch(row, /data-stack-sheet|role="button"|sc-soft|estimate/i, 'plain: not clickable, no estimate marker');
  assert.match(shown.html, /Upcoming annual bills<\/li>/);
  // It carries no period figure: the Bills head (paid / total) is the same with or without the fee in the plan.
  const without = await cards(bills => bills.splice(bills.findIndex(bill => bill.id === FEE), 1));
  assert.equal(billsHead(shown.html), billsHead(without.html), 'the entry never enters the card paid / total');
  assert.deepEqual(entries(without.html), [], 'no fee in the plan: nothing printed');
  assert.doesNotMatch(without.html, /Upcoming annual bills/);

  // 2. A yearly card-paid bill that IS on the Savings list is not repeated under Bills.
  const onSavings = await cards(() => {});
  assert.deepEqual(entries(onSavings.html), [], 'an unflagged yearly bill stays on Savings only');

  // 3. An occurrence inside the selected period already prints once in its native Bills rows: the entry steps aside.
  const inPeriod = await cards(bills => { flag(bills); const fee = bills.find(bill => bill.id === FEE);
    Object.assign(fee, { month: 10, day: 14, firstDue: '2026-10-14' }); });
  assert.equal(inPeriod.selected, '2026-10-02');
  assert.deepEqual(entries(inPeriod.html), [], 'inside the selected period: no upcoming entry');
  assert.equal((inPeriod.html.match(/Travel Visa annual fee/g) || []).length, 1, 'printed once, in the native Bills rows');

  // 4. A duplicated identity fails closed: one unresolved entry, no picked occurrence, no figure.
  const duplicated = await cards(bills => { flag(bills); bills.push({ ...bills.find(bill => bill.id === FEE), firstDue: '2027-10-07', day: 7 }); });
  assert.deepEqual(entries(duplicated.html), [FEE]);
  const duplicateRow = duplicated.html.match(/data-stack-annual-bill="travelvisa-annual-fee-2027">[\s\S]*?<\/li>/)[0];
  assert.match(duplicateRow, />Date unavailable</);
  assert.doesNotMatch(duplicateRow, /\$\d/, 'no amount is invented');

  // 5. A completed period prints nothing.
  const past = shown.keys.find(key => key < '2026-10-02');
  const completed = await cards(flag, past);
  assert.deepEqual(entries(completed.html), [], 'a completed period: nothing');

  // 6. A LATER offered period (not the selected one) that contains the fee's due date: the fee is one native Bills row in
  //    that period's own aggregate (its Bills total is its own bills plus the fee), and the periods on either side are
  //    unchanged (no native row, same Bills total as without the fee, the fee still shown once in the upcoming list).
  //    The due date sits on each uncovered edge too: the period's first day, its last day, and the first day of the next
  //    period (which belongs to the next period, not this one). Dates are read from the offered period starts, not typed.
  const billsTotal = html => Number((billsHead(html).match(/\/\s*\$([\d,]+)/) || [])[1]?.replace(/,/g, ''));
  const day = (key, offset) => new Date(Date.parse(key + 'T00:00:00Z') + offset * 86400000).toISOString().slice(0, 10);
  const place = async date => {
    const { data } = feeData('ready');
    const fee = data.plan.bills.find(bill => bill.id === FEE); fee.savingsGoal = false;
    Object.assign(fee, { month: Number(date.slice(5, 7)), day: Number(date.slice(8)), firstDue: date });
    return loadStackPage({ data });
  };
  const bare = await (async () => { const { data } = feeData('ready'); const bills = data.plan.bills; bills.splice(bills.findIndex(bill => bill.id === FEE), 1); return loadStackPage({ data }); })();
  const offered = bare.periodKeys();
  const later = offered[offered.length - 3];                // an offered period that is neither the selected one nor the last
  assert.ok(later > bare.selectedKey(), 'a later offered period');
  const around = [offered[offered.length - 4], later, offered[offered.length - 2]];
  const bareTotal = {};
  for (const key of around) { assert.equal(bare.selectPeriod(key), key); bareTotal[key] = billsTotal(bare.blockHtml('cards')); assert.ok(bareTotal[key] >= 0); }
  const nextStart = offered[offered.length - 2];
  const cases = [['inside the period', day(later, 3), later], ['its first day', later, later],
    ['its last day', day(nextStart, -1), later], ['the next period\'s first day', nextStart, nextStart]];
  for (const [label, due, owner] of cases) {
    const page = await place(due);
    for (const key of around) {
      assert.equal(page.selectPeriod(key), key);
      const html = page.blockHtml('cards');
      const mine = key === owner;
      assert.equal(billsTotal(html), bareTotal[key] + (mine ? 149 : 0), label + ': ' + key + ' Bills total ' + (mine ? 'is its own bills plus the fee' : 'is unchanged'));
      assert.equal((html.match(/Travel Visa annual fee/g) || []).length, 1, label + ': ' + key + ' prints the fee once');
      assert.deepEqual(entries(html), mine ? [] : [FEE], label + ': ' + key + (mine ? ' prints it as a native Bills row only' : ' lists it in the upcoming list'));
    }
  }
}
module.exports = { proveStackUpcomingAnnualBills };
