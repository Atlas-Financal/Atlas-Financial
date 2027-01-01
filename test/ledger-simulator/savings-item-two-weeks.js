'use strict';

const assert = require('node:assert/strict');
const { date, terms, world } = require('./household');
const { build } = require('./habits');
const { observation } = require('./replay');
const { loadStackPage } = require('../lib/budget-page-harness');

// #1802 (OD-062). On the invented simulator household, the kite savings item is dated 2026-10-21, in the middle of
// the 10-09 to 10-22 pay period, and carries one tagged purchase. Read through the served Stack page, it stays on the
// Savings card, with its tally and list, two weeks after its date (11-04) and later: a finished goal with a known tally above zero stays,
// whatever its age (later owner rule). Without tagged spending it leaves the day after its two weeks. In its own period it
// keeps its share (funded / needed on the row, the tally in the opened item); once it is dated before the current period it takes no share, as the
// balance already reflects the spend (the #1505 money ruling), and its row stays Completed, Spent of Goal (owner, 2027-01-01). Before #1802 it left the card from 10-09.
const SEED = 73, PURCHASE_DAY = 5;
const KITE = 'commitment:kite';
const money = cents => '$' + Math.round(cents / 100).toLocaleString('en-US');
const cents = value => '$' + (value / 100).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });

async function readCard(day, event) {
  const input = world(SEED, day, [event]);
  // The invented items are savings goals here (sinking funds), so the card pours into them.
  for (const item of input.data.plan.commitments) item.sinkingFund = true;
  const reading = await observation(SEED, day, [event], null, input);
  assert.ok(reading.qualified, 'the savings card case needs a qualified simulator observation');
  const page = await loadStackPage({ data: reading.data });
  assert.equal(page.status(), 'rendered');
  const view = page.context().recommendation.payPeriodViews.find(v => v.timelineRole === 'current');
  const html = page.blockHtml('cards');
  const row = (html.match(/<li[^>]*savings:commitment:kite[\s\S]*?<\/li>/) || [null])[0];
  return { view, savings: view.stackSummary.savings, html, row: row && row.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim() };
}

async function proveSavingsItemTwoWeeks() {
  const event = build(SEED, 'savings-purchase', PURCHASE_DAY);
  const [purchase] = event.entries;
  assert.ok(purchase && purchase.cents > 0, 'the simulator must have one tagged kite purchase');
  const goal = terms(SEED).goal, need = goal - purchase.cents;
  assert.equal(world(SEED, 13, []).data.plan.commitments.find(c => c.id === 'kite').date, '2026-10-21');

  // Its own period, on its date (10-21): still open, so it keeps its share (goal less the tagged purchase).
  const onDate = await readCard(12, event);
  const dateItem = onDate.savings.items.find(item => item.id === KITE);
  assert.ok(dateItem, '#1802: the item is on the card on its own date');
  assert.deepEqual([dateItem.saved, dateItem.needed], [need / 100, need / 100]);

  // Its own period, on the period's last day (the day after its date): on the card as a finished goal (Dale's rule,
  // #821 7563782364): display-only, no share and no claim, with its tally and list kept as record.
  const own = await readCard(13, event);
  assert.equal(own.view.start, date(0));
  const ownItem = own.savings.items.find(item => item.id === KITE);
  assert.ok(ownItem, '#1802: the item stays on the card in the pay period that holds its date');
  assert.deepEqual([ownItem.saved, ownItem.needed], [null, null], 'finished the day after its date: no share, no claim');
  assert.equal(own.savings.details.find(d => d.key === KITE).commitmentCost.taggedSpend.amount, purchase.cents / 100);
  // #1808, amended by #2181: with spending tagged, the row prints what its opened sheet prints, to the cent. This single
  // reading records no opening share, so the sheet's Funded is a dash and so is the row's.
  // Completed (owner, #2307 7572227547): the kite finished in this pay period, so its row is the Completed badge with Spent of its Goal.
  assert.equal(own.row, `Invented kite ✓ Completed ${cents(purchase.cents)} spent of $254.82`, 'the goal finished this pay period reads Completed, Spent of Goal');

  // The following period, on the last day of its two weeks (11-04): tally only, outside the card's totals.
  const after = await readCard(26, event);
  assert.equal(after.view.start, date(14));
  const afterItem = after.savings.items.find(item => item.id === KITE);
  assert.ok(afterItem, '#1802: the item stays on the card until two weeks after its date');
  assert.deepEqual([afterItem.saved, afterItem.needed], [null, null], 'dated before the period: gone from the pour');
  assert.equal(after.savings.details.find(d => d.key === KITE).commitmentCost.taggedSpend.amount, purchase.cents / 100,
    'its tally and list stay');
  assert.equal(after.row, own.row, 'in the next pay period it is still the Completed row (owner, 2027-01-01)');
  const loom = after.savings.items.find(item => item.id === 'commitment:loom');
  assert.equal(after.savings.totals.needed, loom.needed, 'the tally-only row is outside the card totals');

  // The day after (11-05): with its tally it stays, as the same record outside the totals.
  const kept = await readCard(27, event);
  const keptItem = kept.savings.items.find(item => item.id === KITE);
  assert.ok(keptItem, 'a finished goal with a tally stays after its two weeks');
  assert.deepEqual([keptItem.saved, keptItem.needed], [null, null], 'still no share and no claim');
  assert.equal(kept.savings.details.find(d => d.key === KITE).commitmentCost.taggedSpend.amount, purchase.cents / 100, 'and the same tally');
  assert.equal(kept.row, own.row);
  assert.equal(kept.savings.totals.reasons.includes('items-two-weeks-after-date-left'), false, 'nothing left the card');

  // The same goal without a tagged purchase: on the card on the last day of its two weeks, gone the day after.
  const untagged = { ...event, rows: event.rows.map(row => ({ ...row, tags: [] })) };
  const last = await readCard(26, untagged);
  assert.ok(last.savings.items.some(item => item.id === KITE), 'no tally: still on the card on 11-04');
  const gone = await readCard(27, untagged);
  assert.equal(gone.savings.items.some(item => item.id === KITE), false, 'no tally: the item leaves the card the day after its two weeks');
  assert.equal(gone.row, null);
  assert.ok(gone.savings.totals.reasons.includes('items-two-weeks-after-date-left'));
}

module.exports = { proveSavingsItemTwoWeeks };
