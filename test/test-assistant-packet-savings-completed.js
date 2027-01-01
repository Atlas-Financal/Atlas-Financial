'use strict';
/* The assistant's Savings answer carries the card's Completed fact, and nothing more (#2430, smaller version).
 * `node test/test-assistant-packet-savings-completed.js`
 *
 * Dale, 2026-12-10 21:54 UTC (#821 7601774220): "#2430: no to totals and planned amounts. The assistant gets the Completed fact
 * only, plus the funded and spent it already has." Dot's FINISH (#2307 7602278518): on a Savings row the packet already lists,
 * return only the page-qualified Completed fact at its existing trust; no planned amount (not even a null field), no totals, no
 * new rows, no trust upgrade; funded and spent unchanged. The later lead ruling requires the already-qualified Remaining from the completed sheet, not a new fund or an extra field.
 *
 * Each served world boots the real Stack page and builds the real packet on the same invented document, and compares the packet
 * with what the card prints. Before this change the packet had no Completed fact, so a goal the card badges Completed read like
 * any other goal. Invented data only (the Ledger simulator's savings fixture): day 12 is the earlier goal's due day, day 13 the
 * day after, day 70 after both goals finished in earlier pay periods: a listed one stays Completed (owner, 2027-01-01).
 */
const assert = require('node:assert/strict');
const { date } = require('./ledger-simulator/household');
const Memory = require('../scripts/server-observation-memory');
const { update, cardPurchase } = require('./ledger-simulator/savings-item-remaining-fixture');
const { loadStackPage } = require('./lib/budget-page-harness');
const { walk } = require('./lib/served-visibility');
const Packet = require('../scripts/assistant-packet');
const MCP = require('../scripts/assistant-mcp');

const ROW_KEYS = ['id', 'label', 'fundedAmount', 'fundedTrust', 'fundingBasis', 'spent', 'remaining', 'completed'];
// What Dale ruled out, anywhere in the two Savings blocks of the packet (savingsStatus and savingsItems).
const FORBIDDEN = ['totals', 'head', 'balance', 'saved', 'needed', 'unallocated', 'paid', 'linkedPaid', 'ownerPaid',
  'originalCost', 'commitmentCost', 'ownerConfirmation'];

async function world(data) {
  const page = await loadStackPage({ data });
  assert.equal(page.status(), 'rendered');
  const card = walk(page.blockHtml('cards')).text.replace(/\s+/g, ' ');
  const packet = Packet.buildPacket({ data, periods: null, env: {}, questionsMarkdown: '' });
  return { card, packet, items: packet.forecast.savingsItems, data, advice: page.context().recommendation };
}
// The same real view with chosen published facts edited, run through the packet's own Savings projection.
function edited(w, edit) {
  const advice = structuredClone(w.advice);
  edit(advice.payPeriodViews.find(view => view.timelineRole === 'current').stackSummary.savings, advice);
  return Packet.projectSavingsItems(w.data, advice);
}
const row = (items, label) => items.items.find(item => item.label === label);
const without = item => { const { completed, ...rest } = item; void completed; return rest; };
function keysIn(value, found = new Set()) {
  if (Array.isArray(value)) value.forEach(v => keysIn(v, found));
  else if (value && typeof value === 'object') for (const k of Object.keys(value)) { found.add(k); keysIn(value[k], found); }
  return found;
}

(async () => {
  const day = n => update(Memory.create(), cardPurchase(), n, 29000);
  let checks = 0;
  const ok = (cond, label) => { checks++; assert.ok(cond, label); console.log('  PASS  ' + label); };

  // 1. Unfinished: both goals open, the card badges nothing Completed and no row carries the fact.
  const open = await world(await day(12));
  assert.equal(open.items.status, 'ok');
  assert.ok(!open.card.includes('Completed'), 'open world: no Completed badge on the card');
  ok(open.items.items.length === 2 && open.items.items.every(item => item.completed === null),
    'unfinished goals: no Completed on the card, completed is null on every row');

  // 2. A date-finished goal the card badges Completed: the packet carries the fact at the published trust, with no amount.
  const finished = await world(await day(13));
  assert.ok(finished.card.includes('Invented kite | ✓ | Completed'), 'the card badges the finished goal Completed');
  assert.deepEqual(row(finished.items, 'Invented kite').completed, { trust: 'calculated' });
  ok(true, 'date-finished goal: the packet carries the Completed fact the card prints, at its published trust, no amount');
  assert.ok(finished.card.includes('Invented loom | Dec 11, 2026 | ✓ | Funded'));
  ok(row(finished.items, 'Invented loom').completed === null, 'the open goal beside it carries no Completed fact');

  // 3. Owner-closed goals: Completed on both rows, also when the completion publishes no goal amount.
  const closedInput = structuredClone(await day(13));
  closedInput.plan.commitments.forEach(c => { if (c.id === 'loom' || c.id === 'kite') c.settledOn = date(1); });
  const owner = await world(closedInput);
  for (const label of ['Invented kite', 'Invented loom']) {
    assert.ok(owner.card.includes(label + ' | ✓ | Completed'), label + ' is badged Completed on the card');
    assert.deepEqual(row(owner.items, label).completed, { trust: 'calculated' }, label);
  }
  const ownerNoGoal = edited(owner, savings => { savings.details.find(d => d.key === 'commitment:loom').completed.plannedCost = null; });
  assert.deepEqual(row(ownerNoGoal, 'Invented loom').completed, { trust: 'calculated' });
  ok(true, 'owner-closed goals: Completed on both rows as on the card; an owner-closed goal is Completed with or without a goal amount');

  // 4. No goal amount: the card still badges a date-finished completion Completed (a dash stands for the unknown amount; ruling of
  //    2026-12-21), so the packet carries the same fact at its published trust, still with no amount.
  for (const planned of [undefined, null, NaN, 'x', Infinity]) {
    const out = edited(finished, savings => { savings.details.find(d => d.key === 'commitment:kite').completed.plannedCost = planned; });
    assert.deepEqual(row(out, 'Invented kite').completed, { trust: 'calculated' }, 'completion without a goal amount (' + String(planned) + ')');
  }
  ok(true, 'no goal amount: a date-finished completion is the Completed fact the card badges, with no amount');

  // 5. Not already visible: no row is created for a completion the packet does not already list.
  const unlisted = edited(finished, savings => { savings.items = savings.items.filter(item => item.id !== 'commitment:kite'); });
  assert.deepEqual(unlisted.items.map(item => item.id), ['commitment:loom']);
  const later = await world(await day(70));
  // By hand: loom keeps its tagged 28.99 of its 251.85; the kite has no tally, so it left the card two weeks after its date.
  assert.ok(later.card.includes('Invented loom | ✓ | Completed | $28.99 spent of $251.85'), 'day 70: the goal finished in an earlier pay period stays Completed');
  assert.ok(!later.card.includes('Invented kite'), 'day 70: the kite is no longer on the card');
  assert.equal(later.items.status, 'ok');
  assert.deepEqual(later.items.items.map(item => [item.id, item.fundedAmount, item.spent.amount, item.remaining.amount, item.completed]),
    [['commitment:loom', null, 28.99, null, { trust: 'calculated' }]], 'day 70: the fact the card prints; the unproved Funded and Remaining stay withheld');
  ok(true, 'not already visible: an unlisted completion adds no row, and a listed goal finished in an earlier period keeps its fact');

  // 6. Withheld: a held period publishes no Savings items at all, so no Completed fact leaks.
  const held = edited(finished, (_savings, advice) => { advice.currentPeriodAction = { ...advice.currentPeriodAction, scheduledActionsOnly: true }; });
  assert.deepEqual(held, { status: 'unavailable', reason: 'scheduled-actions-only' });
  const noCard = edited(finished, savings => { savings.items = null; });
  assert.equal(noCard.status, 'unavailable');
  ok(!JSON.stringify(held).includes('completed') && !JSON.stringify(noCard).includes('completed'),
    'withheld: a held period or an unpublished card carries no Completed fact');

  // 7. Trust passes through exactly, never raised; a missing or malformed word is null, never calculated.
  for (const word of ['estimated', 'unavailable', 'unknown']) {
    const out = edited(finished, savings => { savings.details.find(d => d.key === 'commitment:kite').completed.trust = word; });
    assert.deepEqual(row(out, 'Invented kite').completed, { trust: word }, 'trust ' + word);
  }
  for (const bad of [undefined, null, 'Calculated!', 7]) {
    const out = edited(finished, savings => { savings.details.find(d => d.key === 'commitment:kite').completed.trust = bad; });
    assert.deepEqual(row(out, 'Invented kite').completed, { trust: null }, 'trust ' + String(bad));
  }
  ok(true, 'trust: estimated, unavailable and unknown pass through; a missing or malformed word is null, never calculated');

  // 8. Only the already-qualified Remaining on a completed sheet changes.
  //    Removing completion leaves row order, funded, spent and all other fields unchanged, and open rows retain their exact presentation.
  for (const w of [finished, owner]) {
    const bare = edited(w, savings => { for (const d of savings.details || []) delete d.completed; });
    const details = w.advice.payPeriodViews.find(view => view.timelineRole === 'current').stackSummary.savings.details;
    assert.deepEqual(bare.items.map(item => item.id), w.items.items.map(item => item.id));
    for (const [i, item] of w.items.items.entries()) {
      const original = bare.items[i];
      if (!item.completed) { assert.deepEqual(without(original), without(item)); continue; }
      const fact = details.find(d => d.key === item.id).completed;
      const { remaining: oldRemaining, ...oldRest } = without(original);
      const { remaining, ...rest } = without(item);
      assert.deepEqual(rest, oldRest);
      assert.deepEqual(remaining, {
        status: Number.isFinite(fact.remaining) ? 'known' : 'withheld',
        amount: Number.isFinite(fact.remaining) ? fact.remaining : null,
        trust: fact.remainingTrust
      });
    }
    assert.ok(bare.items.every(item => item.completed === null));
    assert.deepEqual(Object.keys(w.items), ['status', 'source', 'items']);
  }
  ok(true, 'unchanged funded, spent, row selection and order; Remaining mirrors the completed sheet only');

  // 9. The field set: each row gains exactly one key, and the fact holds exactly one key (no planned amount, not even null).
  for (const w of [open, finished, owner]) {
    for (const item of w.items.items) {
      assert.equal(JSON.stringify(Object.keys(item)), JSON.stringify(ROW_KEYS));
      if (item.completed) assert.deepEqual(Object.keys(item.completed), ['trust']);
    }
  }
  ok(true, 'field set: rows add only completed, and completed carries only its trust word');

  // 10. Both assistant surfaces carry the same packet (GET /assistant/current sends buildPacket's object as JSON; the MCP tool
  //     get_atlas_current returns it through packetResult), with no forbidden key in either Savings block and the same audience.
  for (const w of [finished, owner]) {
    const viaGet = JSON.parse(JSON.stringify(w.packet));
    const viaMcp = MCP.packetResult(w.packet);
    assert.equal(viaMcp.isError, false, 'the MCP tool still accepts the sanitized packet');
    assert.deepEqual(JSON.parse(viaMcp.content[0].text), viaGet);
    assert.equal(viaMcp.structuredContent, w.packet);
    assert.equal(Packet.looksSanitized(w.packet), true);
    for (const surface of [viaGet, viaMcp.structuredContent]) {
      const savingsKeys = keysIn([surface.forecast.savingsStatus, surface.forecast.savingsItems]);
      const hit = FORBIDDEN.filter(k => savingsKeys.has(k));
      assert.deepEqual(hit, [], 'no forbidden key in the Savings blocks');
      assert.ok(!keysIn(surface.forecast.savingsStatus).has('completed'), 'savingsStatus stays status-only');
      for (const item of surface.forecast.savingsItems.items) if (item.completed) assert.deepEqual(Object.keys(item.completed), ['trust']);
    }
  }
  assert.equal(MCP.TOOL_NAME, 'get_atlas_current');
  assert.deepEqual(MCP.toolDescriptor().inputSchema, { type: 'object', properties: {}, additionalProperties: false });
  ok(true, 'both assistant surfaces: same packet, no totals, amounts or private flags in the Savings blocks, same tool and audience');

  console.log(`\n${checks} checks, 0 failed`);
})().catch(error => { console.error(error); process.exit(1); });
