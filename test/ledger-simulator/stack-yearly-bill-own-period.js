'use strict';
// A yearly bill is on the Bills card only in the pay period it is due in (owner, 2027-01-01: "it should only show up in the pay period in
// which it is due"). The card used to name it in every other period too, under "Upcoming annual bills" (#2093). Invented yearly card fee of
// 149, kept off the Savings list (savingsGoal: false), through the real Stack shell. By hand, in its own period: one row with its date and
// amount, and the Bills total is that period's own bills plus 149. In every other offered period: not named, and the Bills total is the same
// as with no fee in the plan. The due date also sits on each edge: the period's first day, its last day, the next period's first day.
const assert = require('node:assert/strict');
const { loadStackPage } = require('../lib/budget-page-harness');
const feeData = require('../fixtures/travel-visa-annual-fee-data');
const FEE = 'travelvisa-annual-fee-2027', NAME = /Travel Visa annual fee/g;
const day = (key, offset) => new Date(Date.parse(key + 'T00:00:00Z') + offset * 86400000).toISOString().slice(0, 10);
const short = date => new Intl.DateTimeFormat('en-CA', { month: 'short', day: 'numeric', timeZone: 'UTC' }).format(new Date(date + 'T12:00:00Z'));
const text = html => html.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();

async function open(edit) {
  const { data } = feeData('ready'), bills = data.plan.bills;
  edit(bills.find(bill => bill.id === FEE), bills);
  const page = await loadStackPage({ data });
  assert.equal(page.status(), 'rendered');
  return page;
}
const due = date => open(fee => Object.assign(fee, { savingsGoal: false, month: Number(date.slice(5, 7)), day: Number(date.slice(8)), firstDue: date }));
// The Bills card of one offered period: its total and the rows that name the fee. The fee is named nowhere else on the cards.
function billsOf(page, key) {
  assert.equal(page.selectPeriod(key), key);
  const html = page.blockHtml('cards'), card = (html.match(/<details[^>]*data-stack-card="bills"[\s\S]*?<\/details>/) || [])[0];
  assert.ok(card, key + ': the Bills card is there');
  assert.doesNotMatch(html, /Upcoming annual bills/, key + ': no list of later yearly bills');
  const rows = (card.match(/<li[\s\S]*?<\/li>/g) || []).map(text).filter(row => row.match(NAME));
  assert.equal((text(html).match(NAME) || []).length, rows.length, key + ': named on the Bills card only');
  const total = /\/\s*\$([\d,]+)/.exec(text(card.match(/[\s\S]*?<\/summary>/)[0]));
  return { total: total && Number(total[1].replace(/,/g, '')), rows };
}

async function proveStackYearlyBillOwnPeriod() {
  const none = await open((fee, bills) => bills.splice(bills.indexOf(fee), 1));
  const keys = none.periodKeys(), selected = none.selectedKey(), bare = new Map(keys.map(key => [key, billsOf(none, key)]));
  const later = keys[keys.length - 3], next = keys[keys.length - 2];
  assert.ok(later > selected, 'a later offered period');
  for (const key of [selected, keys[keys.length - 4], later, next]) assert.ok(bare.get(key).total >= 0, key + ': a printed Bills total to compare with');

  for (const [label, date, owner] of [['in the running period', day(selected, 12), selected], ['inside a later period', day(later, 3), later],
    ['its first day', later, later], ['its last day', day(next, -1), later], ['the next period\u2019s first day', next, next],
    ['after every offered period', '2027-10-06', null]]) {
    const page = await due(date);
    for (const key of keys) {
      const { total, rows } = billsOf(page, key), at = label + ': ' + key;
      if (key !== owner) { assert.deepEqual({ total, rows }, bare.get(key), at + ' does not name it and its total is unchanged'); continue; }
      assert.equal(total, bare.get(key).total + 149, at + ' counts it in its Bills total');
      assert.equal(rows.length, 1, at + ' lists it once');
      assert.ok(rows[0].includes(short(date)) && /\$149(?!\d|\.)/.test(rows[0]), at + ' with its date and amount: ' + rows[0]);
    }
  }
}
module.exports = { proveStackYearlyBillOwnPeriod };
