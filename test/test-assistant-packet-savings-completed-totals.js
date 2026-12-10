'use strict';
/* The assistant's Savings answer carries the card's Completed fact and its printed head and Unallocated row (#2256, #2413).
 * `node test/test-assistant-packet-savings-completed-totals.js`
 *
 * Each served world boots the real Stack page and builds the real packet on the same document. Every packet fact is compared with what
 * the card prints: Completed for a date-finished and an owner-closed goal, the saved / needed head, the Balance head, a withheld head,
 * and the Unallocated row. Before this change the packet carried none of these, so a finished goal read as "unknown" and the card totals
 * were missing. The packet copies published values as they are (no arithmetic); an amount the card does not print is not carried.
 * Invented data only. Hand figures from the invented seed: two goals of 251.85, a 290 Savings balance, a 28.99 purchase on the
 * later goal; day 12 is the earlier goal's due day, day 13 the day after, day 70 after both are past.
 */
const assert = require('node:assert/strict');
const { date } = require('./ledger-simulator/household');
const Memory = require('../scripts/server-observation-memory');
const { update, cardPurchase } = require('./ledger-simulator/savings-item-remaining-fixture');
const { loadStackPage } = require('./lib/budget-page-harness');
const { walk } = require('./lib/served-visibility');
const Packet = require('../scripts/assistant-packet');

const whole = value => '$' + Math.round(value);
const cents = value => '$' + value.toFixed(2);

async function world(data) {
  const page = await loadStackPage({ data });
  assert.equal(page.status(), 'rendered');
  const card = walk(page.blockHtml('cards')).text.replace(/\s+/g, ' ');
  const { forecast } = Packet.buildPacket({ data, periods: null, env: {}, questionsMarkdown: '' });
  return { card, packet: forecast.savingsItems, data, advice: page.context().recommendation };
}
// The same real view with chosen published facts edited, run through the packet's own Savings projection: the rule controls below.
function edited(w, edit) {
  const advice = structuredClone(w.advice);
  const savings = advice.payPeriodViews.find(view => view.timelineRole === 'current').stackSummary.savings;
  edit(savings);
  return Packet.projectSavingsItems(w.data, advice);
}
const row = (packet, label) => packet.items.find(item => item.label === label);

(async () => {
  const day = async n => update(Memory.create(), cardPurchase(), n, 29000);
  let checks = 0;
  const ok = (cond, label) => { checks++; assert.ok(cond, label); console.log('  PASS  ' + label); };

  // 1. Saved / needed head, nothing unallocated (the earlier goal is due today, both goals open).
  const open = await world(await day(12));
  ok(open.packet.status === 'ok' && open.packet.totals.status === 'ok', 'open goals: the packet carries the card totals');
  assert.deepEqual(open.packet.totals.head, { variant: 'saved-needed', saved: 261.01, needed: 474.71, trust: 'calculated' });
  ok(open.card.includes('Savings | ' + whole(261.01) + ' | / ' + whole(474.71)), 'open goals: the card prints the same saved / needed head: ' + open.card.slice(open.card.indexOf('Savings'), 120 + open.card.indexOf('Savings')));
  assert.equal(open.packet.totals.unallocated, null);
  ok(!open.card.includes('Unallocated'), 'open goals: no Unallocated row on the card and none in the packet');
  ok(open.packet.items.every(item => item.completed === null), 'open goals: no Completed fact on either side');

  // 2. A date-finished goal and Unallocated: the card badges the earlier goal Completed; the later goal stays Funded.
  const finished = await world(await day(13));
  assert.deepEqual(row(finished.packet, 'Invented kite').completed, { plannedCost: 251.85, trust: 'calculated' });
  ok(finished.card.includes('Invented kite | ✓ | Completed'), 'date-finished goal: the card badges it Completed and the packet carries the published fact');
  assert.equal(row(finished.packet, 'Invented loom').completed, null);
  ok(finished.card.includes('Invented loom | ✓ | Funded'), 'date-finished world: the open goal carries no Completed fact');
  assert.deepEqual(finished.packet.totals.head, { variant: 'saved-needed', saved: 222.86, needed: 222.86, trust: 'calculated' });
  ok(finished.card.includes('Savings | ' + whole(222.86) + ' | / ' + whole(222.86)), 'date-finished world: the head matches');
  assert.deepEqual(finished.packet.totals.unallocated, { amount: 38.15, trust: 'calculated' });
  ok(finished.card.includes('Unallocated | ' + whole(38.15)), 'date-finished world: the Unallocated row matches');

  // 3. Owner-closed goals: Completed on the packet rows the card badges, and a withheld head prints a dash on both sides.
  const closed = structuredClone(await day(13));
  closed.plan.commitments.forEach(c => { if (c.id === 'loom' || c.id === 'kite') c.settledOn = date(1); });
  const owner = await world(closed);
  for (const label of ['Invented kite', 'Invented loom']) {
    assert.deepEqual(row(owner.packet, label).completed, { plannedCost: 251.85, trust: 'calculated' }, label);
    ok(owner.card.includes(label + ' | ✓ | Completed'), 'owner-closed goal (' + label.split(' ')[1] + '): Completed on the card and in the packet');
  }
  assert.deepEqual(owner.packet.totals.head, { variant: 'saved-needed', saved: null, needed: null, trust: null });
  ok(/Savings \| — \| Invented kite/.test(owner.card), 'withheld head: the card prints a dash, the packet carries nulls and no trust');
  assert.equal(owner.packet.totals.unallocated, null);
  ok(!owner.card.includes('Unallocated'), 'withheld head: no Unallocated row printed, none carried');

  // 4. The Balance head (no goal left in the pour): the packet carries the published balance and its own trust, and Unallocated.
  const balance = await world(await day(70));
  assert.deepEqual(balance.packet.totals.head, { variant: 'balance', balance: 261.01, trust: 'calculated' });
  ok(/Savings \| Balance \| \$261 /.test(balance.card), 'balance head: the card prints Balance and the packet carries the same variant: ' + balance.card.slice(balance.card.indexOf('Savings'), 60 + balance.card.indexOf('Savings')));
  assert.deepEqual(balance.packet.totals.unallocated, { amount: 261.01, trust: 'calculated' });
  ok(balance.card.includes('Unallocated | ' + whole(261.01)), 'balance head: the Unallocated row matches');

  // 5. Rule controls on the real served view with one published fact edited (each pins a line of the projection; a mutant of it fails here).
  const kiteOf = savings => savings.details.find(row => row.key === 'commitment:kite');
  const loomOf = savings => savings.details.find(row => row.key === 'commitment:loom');
  // 5a. Trust passes through exactly: an estimated or unavailable completion is never printed as calculated, and a missing or malformed
  //     word is null (never defaulted to calculated).
  for (const word of ['estimated', 'unavailable', 'unknown']) {
    const out = edited(finished, savings => { kiteOf(savings).completed.trust = word; });
    assert.deepEqual(row(out, 'Invented kite').completed, { plannedCost: 251.85, trust: word }, 'completed trust ' + word);
  }
  for (const bad of [undefined, null, 'Calculated!', 7]) {
    const out = edited(finished, savings => { kiteOf(savings).completed.trust = bad; });
    assert.deepEqual(row(out, 'Invented kite').completed, { plannedCost: 251.85, trust: null }, 'completed trust ' + String(bad));
  }
  ok(true, 'completed trust: estimated, unavailable and unknown pass through exactly; a missing or malformed word is null, never calculated');
  // 5b. A goal the card does not badge stays unbadged: a published completion with no goal amount (and not owner-closed) is not a
  //     Completed fact, while an owner-closed goal is Completed with or without one.
  for (const planned of [undefined, null, NaN, 'x']) {
    const out = edited(finished, savings => { kiteOf(savings).completed.plannedCost = planned; });
    assert.equal(row(out, 'Invented kite').completed, null, 'no goal amount (' + String(planned) + ') is not a Completed fact for a date-finished goal');
  }
  const ownerNoGoal = edited(owner, savings => { loomOf(savings).completed.plannedCost = null; });
  assert.deepEqual(row(ownerNoGoal, 'Invented loom').completed, { plannedCost: null, trust: 'calculated' });
  ok(true, 'no-goal guard: a date-finished goal without a published goal amount is not Completed; an owner-closed one still is, with a null amount');
  // 5c. Head and Unallocated trust pass through; a withheld head carries no trust; the Balance head carries its own trust word.
  const lower = edited(finished, savings => { savings.totals.trust = 'estimated'; });
  assert.deepEqual(lower.totals.head, { variant: 'saved-needed', saved: 222.86, needed: 222.86, trust: 'estimated' });
  assert.deepEqual(lower.totals.unallocated, { amount: 38.15, trust: 'estimated' });
  const lowerBalance = edited(balance, savings => { savings.totals.balanceHeadTrust = 'estimated'; savings.totals.trust = 'unavailable'; });
  assert.deepEqual(lowerBalance.totals.head, { variant: 'balance', balance: 261.01, trust: 'estimated' });
  assert.deepEqual(lowerBalance.totals.unallocated, { amount: 261.01, trust: 'unavailable' });
  const withheld = edited(finished, savings => { savings.totals.saved = null; savings.totals.trust = 'unavailable'; });
  assert.deepEqual(withheld.totals.head, { variant: 'saved-needed', saved: null, needed: null, trust: null });
  assert.equal(withheld.totals.unallocated, null, 'a withheld head prints no Unallocated row');
  const noAmount = edited(balance, savings => { savings.totals.unallocated = null; });
  assert.equal(noAmount.totals.unallocated, null, 'a goal is still listed and no Unallocated amount is published: the card prints no row');
  const dash = edited(balance, savings => { savings.items = []; savings.details = []; savings.totals.unallocated = null; });
  assert.deepEqual(dash.totals.unallocated, { amount: null, trust: null }, 'no goal listed and no Unallocated amount: the card prints a dash, the packet an empty fact with no trust');
  const none = edited(balance, savings => { savings.items = []; savings.details = []; delete savings.totals.balanceHeadTrust; });
  assert.deepEqual(none.totals, { status: 'unpublished' }, 'nothing printed on the card: nothing carried');
  ok(true, 'totals: published trust words pass through exactly; withheld and missing figures carry no trust and no amount');
  // 5d. Row selection and the row's field set are unchanged: the same rows the packet listed before, and no new field beyond completed.
  assert.deepEqual(finished.packet.items.map(item => item.id), ['commitment:kite', 'commitment:loom']);
  assert.deepEqual(owner.packet.items.map(item => item.id).sort(), ['commitment:kite', 'commitment:loom']);
  assert.equal(JSON.stringify(Object.keys(finished.packet.items[0])),
    JSON.stringify(['id', 'label', 'fundedAmount', 'fundedTrust', 'fundingBasis', 'spent', 'completed', 'remaining']));
  assert.equal(edited(finished, savings => { savings.items = savings.items.slice(0, 1); }).items.length, 1, 'a listed goal is a row; an unlisted, not owner-closed goal is not');
  assert.equal(owner.packet.items.length, 2, 'owner-closed goals are rows even when the card lists no pour row for them');
  ok(true, 'row selection and the row field set are unchanged apart from completed');

  // 6. Nothing carries a new audience or private fact: the added fields are statuses, trust words and published amounts only.
  const keys = value => JSON.stringify(Object.keys(value).sort());
  assert.equal(keys(finished.packet.totals), keys({ status: 0, source: 0, head: 0, unallocated: 0 }));
  assert.equal(keys(row(finished.packet, 'Invented kite').completed), keys({ plannedCost: 0, trust: 0 }));
  ok(!/ledger|note|receipt|payee|account/i.test(JSON.stringify(finished.packet.totals)), 'the totals block carries no identity, ledger or receipt field');
  void cents;
  console.log(`\n${checks} checks, 0 failed`);
})().catch(error => { console.error(error); process.exit(1); });
