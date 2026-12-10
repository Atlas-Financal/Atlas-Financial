'use strict';

// Dot (#2307 7585636653), narrowed by Dot's #2422 ruling: an OPEN goal whose exact roster has qualified, settled tagged Spent at or above its
// positive published Goal, with its own published remaining claim ZERO, reads Funded with Spent of Goal on the CURRENT page only. This is a
// separate display fact (spentGoal): the shared fundingBasis.funded (read by the assistant packet and Next) is unchanged, as are the sheet,
// allocations and totals. Invented figures: kite and loom 251.85; loom is tagged 72102; a tagged Savings debit to loom is read before it is due.
const assert = require('node:assert/strict');
const Memory = require('../../scripts/server-observation-memory');
const { update } = require('./savings-item-remaining');
const { build } = require('./habits');
const { providerId, date } = require('./household');
const { loadStackPage } = require('../lib/budget-page-harness');
const { walk } = require('../lib/served-visibility');
const LOOM = 'commitment:loom';
const reportedAt = (day, value) => input => {
  const pool = input.payload.plaid_accounts.find(row => row.id === providerId('pool'));
  pool.balance = value.toFixed(2);
  for (const row of input.data.plan.savingsPoolObservation.accounts) row.value = row.accountId === 'savings' ? value : 0;
  input.data.plan.savingsPoolObservation.asOf = date(day);
  for (const key of ['balance_last_update', 'last_update', 'balance_as_of']) if (pool[key] !== undefined) pool[key] = date(day) + 'T12:00:00Z';
};
const markPending = input => { for (const row of input.payload.transactions) if ((row.tag_ids || []).includes(72102)) row.is_pending = true; };
function debit(day, cents) {
  const event = build(37, 'savings-card', day), ids = new Set(event.purchases[0].ids);
  for (const row of event.rows) if (ids.has(row.id)) Object.assign(row, { key: 'pool', cents, tags: [72102] });
  event.entries = event.entries.map(entry => ids.has(entry.id) ? { ...entry, key: 'pool', cents } : entry);
  event.purchases = event.purchases.map(row => ({ ...row, key: 'pool', versions: row.versions.map(v => ({ ...v, cents })) }));
  return event;
}
async function loom(start, cents, day, ...edits) {
  const data = await update(Memory.create(), debit(start, cents), day, 29000, 120, input => edits.forEach(edit => edit(input)));
  const page = await loadStackPage({ data });
  const view = page.context().recommendation.payPeriodViews.find(period => period.timelineRole === 'current');
  const savings = view.stackSummary.savings;
  const detail = (savings.details || []).find(row => row.key === LOOM);
  const rowHtml = (page.blockHtml('cards').match(new RegExp('<li[^>]*data-stack-sheet="savings:' + LOOM + '"[\\s\\S]*?</li>')) || [''])[0];
  const terms = new Map([...walk(page.sandbox.StackSheet.html(page.context(), 'savings:' + LOOM)).text.matchAll(/(Goal|Funded|Spent|Remaining) \| ([^|]+?)(?= \||$)/g)]
    .map(([, k, v]) => [k, v.trim()]));
  const packet = require('../../scripts/assistant-packet').buildPacket({ data, periods: null, env: {}, questionsMarkdown: '' }).forecast.savingsItems.items
    .find(item => item.id === LOOM);
  return { rowText: walk(rowHtml).text.replace(/^Invented loom\s*\|\s*/, ''), badge: /sc-badge/.test(rowHtml), detail, terms, packet,
    item: savings.items.find(row => row.id === LOOM), total: savings.totals };
}
async function proveSavingsOpenGoalSpentBadge() {
  for (const [label, cents, spent] of [['exactly the goal', 25185, '$251.85'], ['over the goal', 26000, '$260']]) {
    const r = await loom(1, cents, 3, reportedAt(2, 290));
    assert.equal(r.rowText, `✓ | Funded | ${spent} spent of $251.85`, `${label}: the current card row reads Funded with Spent of Goal`);
    assert.ok(r.badge, `${label}: badge rendered`);
    assert.equal(r.detail.fundingBasis.funded, false, `${label}: the shared funded flag is unchanged`);
    assert.equal(r.detail.spentGoal.plannedCost, 251.85, `${label}: the separate display fact carries the Goal`);
    assert.equal(r.terms.get('Funded'), '$0', `${label}: the sheet's Funded is unchanged`);
    assert.equal(r.terms.get('Spent'), spent, `${label}: the sheet's Spent is unchanged`);
    assert.deepEqual([r.item.saved, r.item.needed], [0, 0], `${label}: allocation unchanged`);
    assert.equal(r.packet?.fundingBasis?.funded, false, `${label}: the assistant packet keeps the shared flag`);
  }
  // Pending spend is not settled: no badge, no fact.
  const pending = await loom(1, 25185, 3, reportedAt(2, 290), markPending);
  assert.ok(!pending.badge && !pending.detail?.spentGoal, 'pending spend at the goal is not badged');
  // Below the goal there is still a claim: the display fact is absent and the shared rule alone decides.
  const below = await loom(1, 8000, 3, reportedAt(2, 290));
  assert.ok(!below.detail?.spentGoal, 'below the goal: no spent-goal fact (zero claim for any other reason carries none)');
  // Each required fact absent turns the fact off. A qualified zero claim WITHOUT settled Spent at the Goal cannot be produced for an open goal:
  // its published claim is the Goal less its tagged Spent, so zero means spent at or above the Goal (an empty pot leaves the claim positive).
  const emptyPot = await loom(1, 8000, 3, reportedAt(2, 0));
  assert.ok(!emptyPot.detail?.spentGoal && !emptyPot.badge && emptyPot.item.needed > 0, 'an empty pot leaves a positive claim: no fact');
  // Open is required: an owner-closed goal is not an open goal (no row, no fact).
  const closed = await loom(1, 25185, 3, reportedAt(2, 290), input => { input.data.plan.commitments.find(row => row.id === 'loom').settledOn = date(2); });
  assert.ok(!closed.detail?.spentGoal && !/Funded/.test(closed.rowText), 'an owner-closed goal carries no spent-goal fact and no Funded row (its own Completed state is separate)');
  // The current page only: the Next period keeps the shared flag (no fact, original row).
  const nextRow = await (async () => {
    const memory = Memory.create();
    await update(memory, debit(1, 25185), 0, 29000);
    const page = await loadStackPage({ data: await update(memory, debit(1, 25185), 3, 29000, 120, reportedAt(2, 290)) });
    const next = page.context().recommendation.payPeriodViews.find(period => period.timelineRole === 'next');
    assert.equal(page.selectPeriod(next.start), next.start);
    const html = (page.blockHtml('cards').match(/<li[^>]*><span><b class="sc-n">Invented loom<\/b>[\s\S]*?<\/li>/) || [''])[0];
    return { present: html.length > 0, text: walk(html).text, badge: /sc-badge/.test(html) };
  })();
  assert.ok(nextRow.present, 'the Next row for the goal is rendered (the control is not vacuous)');
  assert.ok(!nextRow.badge && !/Funded/.test(nextRow.text), 'the Next period keeps the shared flag: no spent-goal badge: ' + nextRow.text);
  // Spend dated on the reading day is held by the card: nothing is badged.
  const held = await loom(2, 25185, 2, reportedAt(2, 290));
  assert.ok(!held.badge && !held.detail?.spentGoal, 'held evidence is not badged');
}
module.exports = { proveSavingsOpenGoalSpentBadge };
if (require.main === module) proveSavingsOpenGoalSpentBadge().then(() => console.log('ok'), error => { console.error(error); process.exit(1); });
