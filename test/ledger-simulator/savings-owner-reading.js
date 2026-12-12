'use strict';

// One invented observation through the provider, Forecast and the served Stack.
// Day 12 is the earlier item's due date. Both items have a 251.85 goal.
// The default card charge is 28.99 on day 1, paid from Savings on day 3.
const assert = require('node:assert/strict');
const { update, cardPurchase, SEED } = require('./savings-item-remaining-fixture');
const { build } = require('./habits');
const Memory = require('../../scripts/server-observation-memory');
const { loadStackPage } = require('../lib/budget-page-harness');
const { walk } = require('../lib/served-visibility');

// A purchase directly from the pot on day 1. The fixture's reported stock
// already incorporates the withdrawal on every subsequent reading.
function debit(cents) {
  const event = build(SEED, 'savings-card', 1);
  const purchase = event.purchases[0];
  for (const row of event.rows) if (purchase.ids.includes(row.id)) Object.assign(row, { key: 'pool', cents, tags: [72101] });
  for (const entry of event.entries) if (purchase.ids.includes(entry.id)) Object.assign(entry, { key: 'pool', cents });
  purchase.key = 'pool';
  for (const version of purchase.versions) version.cents = cents;
  return event;
}

async function read({ day = 1, opening = 29000, event = cardPurchase(), memory = Memory.create(), edit } = {}) {
  const data = await update(memory, event, day, opening, 120, edit);
  const page = await loadStackPage({ data });
  assert.equal(page.status(), 'rendered');
  const view = page.context().recommendation.payPeriodViews.find(period => period.timelineRole === 'current');
  const savings = view.stackSummary.savings;
  const html = page.blockHtml('cards');
  function item(id) {
    const key = 'commitment:' + id;
    const target = 'savings:' + key;
    const pattern = new RegExp('<li[^>]*data-stack-sheet="' + target + '"[\\s\\S]*?</li>');
    const row = html.match(pattern)?.[0];
    assert.ok(row, target + ' must still open');
    const sheet = walk(page.sandbox.StackSheet.html(page.context(), target)).text;
    const record = savings.items.find(entry => entry.id === key);
    return { text: walk(row).text, sheet, saved: record?.saved, needed: record?.needed };
  }
  return { first: item('kite'), later: item('loom'), totals: savings.totals, html };
}

module.exports = { read, debit };
