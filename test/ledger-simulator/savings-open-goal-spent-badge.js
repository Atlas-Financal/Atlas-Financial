'use strict';

// Dot (#2307 7585636653), narrowed by Dot's #2422 ruling: an OPEN goal whose exact roster has qualified, settled tagged Spent at or above its
// positive published Goal, with its own published remaining claim ZERO, reads Spent of Goal on the CURRENT page only; spent above the Goal
// it reads "Over goal", never Funded. This is a separate display fact (spentGoal): the shared fundingBasis.funded (read by the assistant
// packet and Next) is unchanged, as are the allocations and totals. The sheet's Funded is share + spent, at most the goal (SR2). Invented figures: kite and loom 251.85; loom is tagged 72102; a tagged Savings debit to loom is read before it is due.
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
  return readGoal(data);
}
async function readGoal(data, key = LOOM) {
  const page = await loadStackPage({ data });
  assert.equal(page.status(), 'rendered');
  const view = page.context().recommendation.payPeriodViews.find(period => period.timelineRole === 'current');
  const savings = view.stackSummary.savings;
  const detail = (savings.details || []).find(row => row.key === key);
  const rowHtml = (page.blockHtml('cards').match(new RegExp('<li[^>]*data-stack-sheet="savings:' + key + '"[\\s\\S]*?</li>')) || [''])[0];
  const terms = new Map([...walk(page.sandbox.StackSheet.html(page.context(), 'savings:' + key)).text.matchAll(/(Goal|Funded|Spent|Remaining) \| ([^|]+?)(?= \||$)/g)]
    .map(([, k, v]) => [k, v.trim()]));
  const packet = require('../../scripts/assistant-packet').buildPacket({ data, periods: null, env: {}, questionsMarkdown: '' }).forecast.savingsItems.items
    .find(item => item.id === key);
  return { rowText: walk(rowHtml).text.replace(/^[^|]+\|\s*/, ''), badge: /sc-badge/.test(rowHtml), detail, terms, packet,
    item: savings.items.find(row => row.id === key), items: savings.items, total: savings.totals };
}

// Two different purchases. Only the second is pending, then it can disappear or post.
const extra = (amount, pending = true) => input => {
  const first = input.payload.transactions.find(tx => tx.tag_ids?.includes(72102));
  input.payload.transactions.push({ ...first, id: pending ? 917016 : 917017, payee: 'Invented extra', amount, is_pending: pending });
};
async function provePendingCaption() {
  const memory = Memory.create();
  const read = (cents, day, edits, key = LOOM, history = 120) => update(memory, debit(1, cents), day, 29000, history, input => {
    reportedAt(day - 1, 245)(input);
    edits.forEach(edit => edit(input));
  }).then(data => readGoal(data, key));
  // Earlier goal already over on posted spend alone. The 245 reading less the pending 5 leaves 240 for the later goal.
  const earlier = await read(26000, 3, [extra('5.00'), input => {
    for (const tx of input.payload.transactions) if (tx.tag_ids?.includes(72102)) tx.tag_ids = [72101];
  }], 'commitment:kite');
  assert.equal(earlier.items.find(item => item.id === LOOM).saved, 240);
  const exact = await read(24685, 3, [extra('5.00')]);
  const over = await read(24685, 3, [extra('6.00')]);
  // By hand (SR2): share 0, so Funded = min(251.85, 0 + spent) = 251.85 in all three, and nothing is left. Only spending above the goal is named.
  for (const [r, spent, above, due] of [[earlier, '$265', true, 'Oct 21, 2026'], [exact, '$251.85', false, 'Dec 11, 2026'], [over, '$252.85', true, 'Dec 11, 2026']]) {
    assert.deepEqual(['Goal', 'Funded', 'Spent', 'Remaining'].map(k => r.terms.get(k)), ['$251.85', '$251.85', spent, '$0']);
    assert.equal(r.rowText, 'Due ' + due + ' | ' + (above ? 'Over goal | ' : '') + spent + ' spent of $251.85', 'same pair as the sheet, and "Over goal" only above the goal');
    assert.equal(r.badge, above, 'no badge but "Over goal"');
    assert.ok(!r.detail.spentGoal && !r.detail.fundingBasis.funded);
    assert.deepEqual([r.item.saved, r.item.needed, r.total.unallocated], [0, 0, 0]);
    assert.deepEqual(r.packet.fundingBasis, { plannedCost: 251.85, funded: false });
    assert.ok(!Object.hasOwn(r.packet, 'showSpentOfGoal'));
  }
  const dropped = await read(24685, 4, []);
  assert.equal(dropped.terms.get('Spent'), '$246.85');
  assert.equal(dropped.rowText, 'Due Dec 11, 2026 | $246.85 | of $251.85', 'below plan with no share returns to funding: Funded 0 + 246.85 (SR2)');
  const posted = await read(24685, 5, [extra('6.00', false)]);
  assert.equal(posted.rowText, 'Due Dec 11, 2026 | Over goal | $252.85 spent of $251.85', 'posted replacement counts once');

  const retained = await read(24685, 6, [extra('6.00', false)], LOOM, 30);
  assert.match(retained.terms.get('Spent'), /\$252\.85.*as of/);
  assert.equal(retained.rowText, 'Due Dec 11, 2026 | —', 'a dated prior tally is not current');
  const mixed = await read(51000, 14, [extra('5.00'), input => {
    input.data.plan.groups = [{ id: 'invented-project', label: 'Invented project' }];
    for (const goal of input.data.plan.commitments) goal.group = 'invented-project';
  }], 'group:invented-project');
  assert.equal(mixed.detail.goalDisplay.sameRoster, false);
  assert.deepEqual([mixed.item.needed, mixed.terms.get('Spent'), mixed.terms.get('Goal')], [0, '$515', '$251.85']);
  assert.equal(mixed.rowText, 'Due Dec 11, 2026 | $251.85 | of $251.85', 'the open member is Funded min(251.85, 0 + spent) (SR2); never pair a wider tally with the open members alone');
}
async function proveSavingsOpenGoalSpentBadge() {
  for (const [label, cents, spent] of [['exactly the goal', 25185, '$251.85'], ['over the goal', 26000, '$260']]) {
    const r = await loom(1, cents, 3, reportedAt(2, 290));
    if (cents > 25185) {
      assert.equal(r.rowText, `Due Dec 11, 2026 | Over goal | ${spent} spent of $251.85`, `${label}: the current card row reads Over goal with Spent of Goal`);
      assert.doesNotMatch(r.rowText, /✓|Funded/, `${label}: never a funded badge`);
    } else {
      // Spent to the cent, 251.85 of 251.85: nothing is left to fund, so the row says "Spent", without a tick.
      assert.equal(r.rowText, `Due Dec 11, 2026 | Spent | ${spent} spent of $251.85`, `${label}: the current card row reads Spent with Spent of Goal`);
      assert.ok(!r.badge, `${label}: no funded badge`);
      assert.doesNotMatch(r.rowText, /✓|Funded/, `${label}: never a tick`);
    }
    assert.equal(r.detail.fundingBasis.funded, false, `${label}: the shared funded flag is unchanged`);
    assert.equal(r.detail.spentGoal.plannedCost, 251.85, `${label}: the separate display fact carries the Goal`);
    assert.equal(r.terms.get('Funded'), '$251.85', `${label}: the sheet's Funded is share 0 + spent, at most the goal (SR2)`);
    assert.equal(r.terms.get('Spent'), spent, `${label}: the sheet's Spent is unchanged`);
    assert.deepEqual([r.item.saved, r.item.needed], [0, 0], `${label}: allocation unchanged`);
    assert.equal(r.packet?.fundingBasis?.funded, false, `${label}: the assistant packet keeps the shared flag`);
  }
  await provePendingCaption();
  // Pending spend is not settled: caption only, no badge.
  const pending = await loom(1, 25185, 3, reportedAt(2, 290), markPending);
  assert.equal(pending.rowText, 'Due Dec 11, 2026 | $251.85 spent of $251.85');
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
