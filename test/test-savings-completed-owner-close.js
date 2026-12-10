'use strict';
// Owner-closed Savings goal (owner routing on #2307, 02:59 UTC): the Completed badge replaces its "Paid $X" row, with Spent of the goal's
// published planned cost beneath, in the period holding the close. Invented figures only; the served Stack page and the real publication.
const assert = require('node:assert/strict');
const H = require('./acceptance/harness');
const { loadStackPage } = require('./lib/budget-page-harness');
const { walk } = require('./lib/served-visibility');
async function row(settledOn, date, spend) {
  const world = H.baseWorld();
  world.accounts.find(a => a.id === 'savings').value = 200; world.savingsPool = {};
  world.commitments = [{ id: 'settled', label: 'Invented settled goal', date, amount: 100, confidence: 'confirmed', sinkingFund: true, settledOn }];
  world.tags = [{ id: 701, name: 'Invented goal tag' }];
  world.links = [{ tagId: 701, goalRef: { kind: 'commitment', id: 'settled' }, occurrenceDate: date, effectiveFrom: '2026-09-01', effectiveThrough: '2026-12-31' }];
  if (spend != null) world.transactions.push(H.lm({ date: '2026-10-12', amount: spend, category: 'Trip', tagIds: [701], account: 'savings', payee: 'Invented shop' }));
  const { data, error } = H.dataOf(world); assert.ifError(error);
  const html = (await loadStackPage({ data })).blockHtml('cards').match(/<li[^>]*savings:commitment:settled[\s\S]*?<\/li>/)?.[0] || '';
  return { html, text: walk(html).text };
}
(async () => {
  // close BEFORE the goal's date, spent equal to the goal
  const before = await row('2026-10-12', '2026-11-20', 100);
  assert.equal(before.text, 'Invented settled goal | ✓ | Completed | $100 spent of $100');
  assert.ok(/sc-badge/.test(before.html) && !/Paid/.test(before.text), 'Completed replaces the Paid row');
  // close AFTER the goal's date (date earlier in the same period)
  const after = await row('2026-10-12', '2026-10-05', 100);
  assert.equal(after.text, 'Invented settled goal | ✓ | Completed | $100 spent of $100');
  // over the goal amount: printed as published, never clamped
  const over = await row('2026-10-12', '2026-11-20', 150);
  assert.equal(over.text, 'Invented settled goal | ✓ | Completed | $150 spent of $100');
  // (no published Spent on an owner-closed goal: see test-savings-completed-row.js; without a tagged tally the goal publishes no row at all)
  process.stdout.write('PASS owner-closed Savings goal shows Completed\n');
})().catch(error => { console.error(error); process.exitCode = 1; });
