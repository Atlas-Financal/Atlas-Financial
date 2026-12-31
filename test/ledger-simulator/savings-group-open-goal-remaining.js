'use strict';

// #2409 (Dot FINISH, #2307 7593658661; owner rule #821 7563782364): a GROUP row's displayed Goal and Remaining come from its OPEN members.
// A finished sibling supplies no Goal and no Remaining, and each open member's own Remaining is floored before summing, so one member's
// overspend never offsets another's. Display only: Funded, the badge, the allocation, Unallocated and the shared funding-basis flag keep
// reading the whole-group claim. Invented figures: kite and loom are 251.85 each, in one group, Savings holds 261.01.
const assert = require('node:assert/strict');
const Memory = require('../../scripts/server-observation-memory');
const { update } = require('./savings-item-remaining');
const { build } = require('./habits');
const { providerId, date } = require('./household');
const { loadStackPage } = require('../lib/budget-page-harness');
const { walk } = require('../lib/served-visibility');
const GROUP = 'group:invented-project';
const reportedAt = (day, value) => input => {
  const pool = input.payload.plaid_accounts.find(row => row.id === providerId('pool'));
  pool.balance = value.toFixed(2);
  for (const row of input.data.plan.savingsPoolObservation.accounts) row.value = row.accountId === 'savings' ? value : 0;
  input.data.plan.savingsPoolObservation.asOf = date(day);
  for (const key of ['balance_last_update', 'last_update', 'balance_as_of']) if (pool[key] !== undefined) pool[key] = date(day) + 'T12:00:00Z';
};
const grouped = input => {
  const plan = input.data.plan;
  plan.groups = [{ id: 'invented-project', label: 'Invented project' }];
  for (const commitment of plan.commitments.filter(item => item.id === 'kite' || item.id === 'loom')) commitment.group = 'invented-project';
};
function purchase(day, cents, tag) {
  const tags = Array.isArray(tag) ? tag : [tag];
  const event = build(37, 'savings-card', day), ids = new Set(event.purchases[0].ids);
  for (const row of event.rows) if (ids.has(row.id)) Object.assign(row, { key: 'pool', cents, tags });
  event.entries = event.entries.map(entry => ids.has(entry.id) ? { ...entry, key: 'pool', cents } : entry);
  event.purchases = event.purchases.map(row => ({ ...row, key: 'pool', versions: row.versions.map(v => ({ ...v, cents })) }));
  return event;
}
async function show({ day, cents, tag, read, balance = 261.01, group = true, edits = [] }) {
  const data = await update(Memory.create(), purchase(1, cents, tag), day, 29000, 120, input => {
    if (group) grouped(input);
    reportedAt(read, balance)(input);
    edits.forEach(edit => edit(input));
  });
  const page = await loadStackPage({ data });
  const view = page.context().recommendation.payPeriodViews.find(period => period.timelineRole === 'current');
  const savings = view.stackSummary.savings;
  const key = group ? GROUP : 'commitment:loom';
  const item = savings.items.find(row => row.id === key);
  const rowHtml = (page.blockHtml('cards').match(new RegExp('<li[^>]*data-stack-sheet="savings:' + key + '"[\\s\\S]*?</li>')) || [''])[0];
  const terms = new Map([...walk(page.sandbox.StackSheet.html(page.context(), 'savings:' + key)).text.matchAll(/(Goal|Funded|Spent|Remaining) \| ([^|]+?)(?= \||$)/g)]
    .map(([, k, v]) => [k, v.trim()]));
  const packet = require('../../scripts/assistant-packet').buildPacket({ data, periods: null, env: {}, questionsMarkdown: '' }).forecast.savingsItems.items
    .find(row => row.id === key);
  return { claim: item && [item.saved, item.needed], unallocated: savings.totals.unallocated, row: walk(rowHtml).text, terms, packet };
}

async function proveSavingsGroupOpenGoalRemaining() {
  // Case 1: kite is finished (its own date passed); the open member loom has 1.00 tagged. The card claim is loom's alone and stays. Goal
  // and Remaining read the open member only; the finished sibling is not counted.
  const finished = await show({ day: 14, cents: 100, tag: 72102, read: 13 });
  assert.deepEqual(finished.claim, [250.85, 250.85], 'the card claim is the open member alone (unchanged)');
  assert.equal(finished.unallocated, 10.16, 'Unallocated is unchanged');
  assert.deepEqual([finished.terms.get('Goal'), finished.terms.get('Spent'), finished.terms.get('Remaining')], ['$251.85', '$1', '$250.85'],
    'a finished sibling is not in the displayed Goal or Remaining');
  assert.doesNotMatch(finished.row, /spent of/, 'the row never pairs the whole-group Spent with the narrower open Goal');
  // The assistant packet names the Goal the sheet prints: the open member's alone. By hand: 251.85 + 251.85 = 503.70 for the group, less the
  // finished 251.85, is 251.85. Its Remaining carries the same per-open-member figure as the sheet.
  assert.deepEqual(finished.packet.fundingBasis, { plannedCost: 251.85, funded: true }, 'the packet names the open goal, as the sheet does');
  assert.equal(finished.packet.remaining.amount, 250.85, 'the existing packet Remaining reads the corrected open-member figure');

  // Case 2: both open, one member spent past its own goal. Remaining floors per member (0 + 251.85), not 503.70 less 300.
  const over = await show({ day: 3, cents: 30000, tag: 72101, read: 2 });
  assert.deepEqual(over.claim, [251.85, 251.85], 'the card claim floors the overspent member (unchanged)');
  assert.deepEqual([over.terms.get('Goal'), over.terms.get('Funded'), over.terms.get('Spent'), over.terms.get('Remaining')],
    // By hand per member (SR2): kite share 0, Funded min(251.85, 0 + 300) = 251.85, left 0; loom 251.85 and nothing spent. Together 503.70 and 251.85.
    ['$503.70', '$503.70', '$300', '$251.85'], 'an overspent member does not offset the other member\'s Remaining');
  assert.deepEqual([over.packet.fundingBasis, over.packet.remaining.amount], [{ plannedCost: 503.7, funded: true }, 251.85],
    'both members open: 251.85 + 251.85 = 503.70, and the packet Remaining is in parity');
  assert.match(over.row, /\$300 spent of \$503\.70/, 'a same-roster caption (both members open) is unchanged');

  // Control: both open, spend below the member's own goal. Remaining is what is still in the pot for them (SR2). By hand: kite needs
  // 251.85 - 100 = 151.85 and gets it; loom gets 261.01 - 151.85 = 109.16; together 261.01.
  const below = await show({ day: 3, cents: 10000, tag: 72101, read: 2 });
  assert.deepEqual([below.terms.get('Goal'), below.terms.get('Spent'), below.terms.get('Remaining')], ['$503.70', '$100', '$261.01'], 'below its own goal: the shares of both members');

  // Control: a finished member's own Spent stays readable in Spent, while Goal and Remaining read the open member.
  const finishedSpent = await show({ day: 14, cents: 5000, tag: 72101, read: 13 });
  assert.deepEqual([finishedSpent.terms.get('Goal'), finishedSpent.terms.get('Spent'), finishedSpent.terms.get('Remaining')],
    ['$251.85', '$50', '$251.85'], 'a finished member\'s Spent stays; Goal and Remaining are the open member\'s');
  assert.doesNotMatch(finishedSpent.row, /\$50 spent of/, 'the Funded caption omits the mixed-roster pair (whole-group Spent with the open Goal)');
  assert.match(finishedSpent.row, /Funded/, 'the Funded badge decision itself is unchanged');
  // The finished member's 50 spent changes nothing here: 503.70 - 251.85 = 251.85.
  assert.deepEqual(finishedSpent.packet.fundingBasis, { plannedCost: 251.85, funded: true }, 'the packet names the open goal, as the sheet does');

  // Control: every member finished: no open Goal and no Remaining; the card claim is withheld as before.
  const all = await show({ day: 70, cents: 5000, tag: 72101, read: 69 });
  assert.deepEqual([all.terms.get('Goal'), all.terms.get('Remaining')], ['—', '—'], 'all finished: no Goal and no Remaining');

  // Control: an unknown open-member Goal never becomes exact: Goal and Remaining stay dashes (as on main).
  const unknown = await show({ day: 3, cents: 30000, tag: 72101, read: 2,
    edits: [input => { input.data.plan.commitments.find(item => item.id === 'kite').amount = null; }] });
  assert.deepEqual(unknown.packet.remaining.status, 'withheld', 'an unknown member Goal leaves Remaining withheld');
  assert.equal(unknown.terms.get('Remaining'), '—', 'and a dash on the sheet');

  // Control (Ember M02): an inactive but UNFINISHED sibling (closed by its owner before its date) is not an open member: Goal and Remaining read
  // the other member only. Removing the inactive half of the open-member filter would add the closed member's goal.
  const closed = await show({ day: 3, cents: 10000, tag: 72102, read: 2,
    edits: [input => { input.data.plan.commitments.find(item => item.id === 'kite').settledOn = '2026-10-10'; }] });
  assert.deepEqual([closed.terms.get('Goal'), closed.terms.get('Spent'), closed.terms.get('Remaining')], ['$251.85', '$100', '$151.85'],
    'an owner-closed sibling that has not finished is not in the displayed Goal or Remaining');

  // Control (Ember M10): the open members' Remaining is no stronger than its weakest Goal: an estimated member makes the packet's Remaining estimated.
  const estimated = await show({ day: 3, cents: 10000, tag: 72101, read: 2,
    edits: [input => { input.data.plan.commitments.find(item => item.id === 'loom').confidence = 'estimated'; }] });
  assert.deepEqual([estimated.terms.get('Remaining'), estimated.packet.remaining.amount, estimated.packet.remaining.trust], ['$261.01', 261.01, 'estimated'],
    'an estimated member Goal keeps the group Remaining estimated, never calculated');
  // Remaining is a share of the pot (SR2), so it is also no stronger than the pot's reading: the reading above is a day old, which is estimated.
  // With a reading of the same day confirmed members keep it calculated, and one estimated member alone makes it estimated.
  assert.equal(finished.packet.remaining.trust, 'estimated', 'a reading of the day before is an estimate');
  const today = await show({ day: 3, cents: 10000, tag: 72101, read: 3 });
  assert.equal(today.packet.remaining.trust, 'calculated', 'confirmed members keep it calculated');
  const todayEstimated = await show({ day: 3, cents: 10000, tag: 72101, read: 3,
    edits: [input => { input.data.plan.commitments.find(item => item.id === 'loom').confidence = 'estimated'; }] });
  assert.equal(todayEstimated.packet.remaining.trust, 'estimated', 'one estimated member makes it estimated');

  // Control (Ember M14): a mixed-roster group that is NOT fully funded prints the open Goal on the card ("of" the open-member Goal, never the whole group).
  const short = await show({ day: 14, cents: 100, tag: 72102, read: 13, balance: 100 });
  // By hand: the pot of 100 is loom's share, and 1 is spent: Funded 101 (SR2).
  assert.equal(short.row, 'Invented project | Due Dec 11, 2026 | $101 | of $251.85', 'a not-funded mixed-roster row reads of the open-member Goal');
  assert.equal(short.terms.get('Goal'), '$251.85', 'and the sheet Goal is the open-member Goal');
  // 503.70 - 251.85 = 251.85; the pot of 100 does not fund it.
  assert.deepEqual(short.packet.fundingBasis, { plannedCost: 251.85, funded: false }, 'the packet names the open goal, as the sheet does');

  // Control (Haiku 1 blocker 1, M4): one purchase carrying BOTH members' tags makes every member's tagged Spent unknown. No partial sum: the
  // group's Goal and Remaining are dashes on the sheet, the packet's Remaining is withheld with no amount, and the card claim stays withheld.
  const ambiguous = await show({ day: 3, cents: 10000, tag: [72101, 72102], read: 2 });
  assert.deepEqual([ambiguous.terms.get('Goal'), ambiguous.terms.get('Remaining')], ['\u2014', '\u2014'], 'unknown member Spent: no Goal and no Remaining on the sheet');
  assert.deepEqual([ambiguous.packet.remaining.status, ambiguous.packet.remaining.amount, ambiguous.packet.fundingBasis ?? null], ['withheld', null, null],
    'unknown member Spent: the packet Remaining is withheld with no amount and the shared funding basis is absent, as on main');
  assert.deepEqual(ambiguous.claim, [null, null], 'and the card claim stays withheld');

  // Control: an ungrouped open goal. By hand: 261.01 less the earlier goal's 251.85 leaves 9.16, and that is what is left of its Funded (SR2).
  const single = await show({ day: 3, cents: 10000, tag: 72102, read: 2, group: false });
  assert.deepEqual([single.terms.get('Goal'), single.terms.get('Remaining')], ['$251.85', '$9.16'], 'an open single goal shows its own share');
}

// Guards the case does NOT pin, because no served input reaches them: each sits behind a gate that already decides the same outcome
// (Ember's mutants M02-inactive half, M06/M20-no open member, M08-unknown open Goal, M09-unknown open Spent; the ambiguous-tag control above
// shows the served result for unknown Spent). An inactive member publishes no taggedSpend (so the roster-length checks at openMembers and
// fundingBasis fail), an all-finished roster has no published share, and an unknown member Goal or Spent leaves the funding basis unpublished,
// so the group display is never read in those states. Replaying each mutant over seven invented scenarios (closed sibling, all finished in one period,
// unknown Goal on either member, unknown Goal on a finished member, estimated member, short balance) printed output identical to the unmutated head.
module.exports = { proveSavingsGroupOpenGoalRemaining };
if (require.main === module) proveSavingsGroupOpenGoalRemaining().then(() => console.log('ok'), error => { console.error(error); process.exitCode = 1; });
