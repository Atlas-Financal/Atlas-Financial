'use strict';

// Invented seed 37: two goals of 251.85 each, due on days 12 and 63. The tests supply
// their own expected results. This helper only builds observations and reads the served page.
const assert = require('node:assert/strict');
const Memory = require('../../scripts/server-observation-memory');
const { update, cardPurchase, SEED } = require('./savings-item-remaining-fixture');
const { build } = require('./habits');
const { loadStackPage } = require('../lib/budget-page-harness');
const { walk } = require('../lib/served-visibility');

function debit(day, cents, tag = 72101) {
  const event = build(SEED, 'savings-card', day);
  const purchase = event.purchases[0];
  for (const row of event.rows) if (purchase.ids.includes(row.id)) Object.assign(row, { key: 'pool', cents, tags: [tag] });
  for (const entry of event.entries) if (purchase.ids.includes(entry.id)) Object.assign(entry, { key: 'pool', cents });
  purchase.key = 'pool';
  for (const version of purchase.versions) version.cents = cents;
  return event;
}

async function reading({ day, opening = 29000, event = cardPurchase(), memory = Memory.create(), history = 120, edit }) {
  const data = await update(memory, event, day, opening, history, edit);
  const page = await loadStackPage({ data });
  assert.equal(page.status(), 'rendered');
  const current = page.context().recommendation.payPeriodViews.find(view => view.timelineRole === 'current');
  const { items, details, totals } = current.stackSummary.savings;
  const cards = page.blockHtml('cards');
  const completed = cards.match(/<details class="sc-completed">[\s\S]*?<\/details>/)?.[0] || '';
  function goal(id) {
    const key = 'commitment:' + id, target = 'savings:' + key;
    const matches = [...cards.matchAll(new RegExp('<li[^>]*data-stack-sheet="' + target + '"[\\s\\S]*?</li>', 'g'))];
    assert.equal(matches.length, 1, 'one served row for ' + id);
    const row = matches[0][0];
    const sheet = page.sandbox.StackSheet.html(page.context(), target);
    const terms = Object.fromEntries([...sheet.matchAll(/<dt[^>]*>([^<]+)<\/dt><dd[^>]*>([\s\S]*?)<\/dd>/g)]
      .map(([, label, value]) => [label, walk(value).text]));
    return { row, sheet, text: walk(row).text, terms, completed: completed.includes(row),
      item: items.find(item => item.id === key), detail: details.find(item => item.key === key) };
  }
  return { page, cards, items, totals, goal };
}

module.exports = { reading, debit };
