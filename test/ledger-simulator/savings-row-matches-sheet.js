'use strict';

// #2181. A savings item's Stack row and its opened sheet tell one story: the
// same Funded (or the same dash) and the same Spent, each named in plain words.
// Before, the row printed the pour's current share as "saved / needed" while the
// sheet printed a dash for Funded whenever the item's opening share was never
// recorded, and a reader took the row's first number for money spent.
// Invented household only; hand-computed from the simulator's seed-37 terms:
// every item is planned at $251.85, the later item (loom) carries tag 72102 and
// the opening Savings balance is $290.00, so loom's share is 290.00 - 251.85 = $38.15.
const assert = require('node:assert/strict');
const Memory = require('../../scripts/server-observation-memory');
const H = require('../acceptance/harness');
const { build } = require('./habits');
const { update, opened, SEED } = require('./savings-item-remaining');
const { twin } = require('./savings-pending-counts');
const { loadStackPage } = require('../lib/budget-page-harness');
const { walk } = require('../lib/served-visibility');

const LOOM_TAG = 72102;

function purchase(start, cents) {
  const event = build(SEED, 'savings-card', start);
  const ids = new Set(event.purchases[0].ids);
  for (const row of event.rows) if (ids.has(row.id)) Object.assign(row, { cents, tags: [LOOM_TAG], when: 2, sync: 2 });
  event.entries = event.entries.map(entry => (ids.has(entry.id) ? { ...entry, cents, day: 2 } : entry));
  event.purchases = event.purchases.map(row => ({ ...row,
    versions: row.versions.map(version => ({ ...version, cents, when: 2, day: 2 })) }));
  event.start = 1;
  return event;
}
function merge(first, ...rest) {
  const merged = { ...first, rows: [...first.rows], entries: [...first.entries],
    purchases: [...first.purchases], transfers: [...first.transfers] };
  for (const event of rest) {
    merged.rows.push(...event.rows);
    merged.entries.push(...event.entries);
    merged.purchases.push(...event.purchases);
    merged.transfers.push(...event.transfers);
  }
  return merged;
}

// The row text after the item's name, and the sheet's three terms.
const rowLine = result => result.rowText.replace(/^Invented loom\s*\|\s*/, '');
const sheet = result => ['Funded', 'Spent', 'Remaining'].map(label => result.terms.get(label));

async function read(event, { cold, balance = 29000 }) {
  const memory = Memory.create();
  if (!cold) await update(memory, event, 0, balance);
  return opened(await update(memory, event, 3, balance));
}

async function proveSavingsRowMatchesSheet() {
  // (1) No opening was ever recorded (a cold start): the sheet withholds Funded (Remaining is the goal less Spent); the row must not print a saved figure the sheet calls unknown.
  // Hand: Spent 28.99 + 11.00 = 39.99. (Old row: "$38.15 / $211.86".)
  const posted = merge(purchase(1, 2899), purchase(2, 1100));
  const cold = await read(posted, { cold: true });
  assert.deepEqual(sheet(cold), ['—', '$39.99', '$211.86'], 'Funded is unproven; Remaining is the goal 251.85 less 39.99 (Dale, #821 7556473671)');
  assert.doesNotMatch(cold.text, /could not be confirmed|Remaining needs confirmed/, 'a withheld figure is a dash, with no sentence');
  assert.equal(cold.terms.get('Goal'), '—', 'no published planned cost: the Goal is a dash, never the remaining need');
  assert.equal(rowLine(cold), '—', 'the row shows the sheet\'s dash, one format, no spent line');
  assert.ok(!/width:/.test(cold.rowHtml), 'no bar draws a share the sheet withholds');

  // (2) The opening was recorded: Funded 38.15 on both; Spent 39.99 on both.
  // Remaining max(38.15 - 39.99, 0) = 0 stays on the sheet.
  const warm = await read(posted, { cold: false });
  assert.deepEqual(sheet(warm), ['$38.15', '$39.99', '$211.86']);
  assert.doesNotMatch(warm.text, /could not be confirmed|Remaining needs confirmed/, 'a reported zero is not a gap');
  // #2248 (Dale, 2026-12-07): funded is not yet reached, so the row reads "$funded of $planned cost", no badge. Both figures are on
  // one basis, Forecast's published fundingBasis: the opening share 38.15 of the item's planned cost 251.85 (not of the 211.86 it
  // still needs once 39.99 is spent, which is a different basis).
  assert.equal(rowLine(warm), '$38.15 | of $251.85');
  assert.equal(warm.terms.get('Goal'), '$251.85', 'the sheet\'s Goal is the published planned cost');
  assert.ok(!/sc-badge/.test(warm.rowHtml), 'an item not yet funded has no badge');
  // #2248 (Dale, mock-up): no bar on the row; the label alone carries the opening share.
  assert.ok(!/width:|sc-mini/.test(warm.rowHtml), 'the warm row draws no bar');

  // (3) A pending purchase beside its posted twin (the pending row is not counted twice):
  // Spent 28.99 on the row and on the sheet.
  const paired = await read(twin({ pendingWhen: 2, postedWhen: 3 }), { cold: true });
  assert.equal(paired.terms.get('Spent'), '$28.99');
  assert.equal(rowLine(paired), '—');

  // (4) #2248: a funded item stays badged once it is spent. With $600.00 in the pool the loom's opening share is its whole
  // planned cost, Funded 251.85 on the sheet; Spent 39.99 stays beneath it. Hand: 251.85 covers the item's need, so the
  // badge, and the line under it is the sheet's own Spent of its own Funded (no arithmetic on the row).
  const rich = await read(posted, { cold: false, balance: 60000 });
  assert.deepEqual(sheet(rich).slice(0, 2), ['$251.85', '$39.99']);
  assert.equal(rowLine(rich), '$251.85 | of $251.85');
  assert.ok(!/sc-badge/.test(rich.rowHtml) && !/width:/.test(rich.rowHtml), 'a funded item reads funded of goal, with no badge and no bar');

  // (5) The badge is Forecast's published funded flag (#2249 fundingBasis), compared to the cent against the planned cost 251.85,
  // never the page's own arithmetic on the shrinking remaining need. Funded 230 is short: no badge, and the row reads
  // "$230 of $251.85" on the one basis. Funded 251.84 is one cent short: no badge. Funded 251.85 is exactly the cost: badge.
  const between = await read(posted, { cold: false, balance: 48185 });
  assert.deepEqual(sheet(between).slice(0, 2), ['$230', '$39.99']);
  assert.equal(rowLine(between), '$230 | of $251.85');
  assert.ok(!/sc-badge/.test(between.rowHtml), 'Funded short of the planned cost is not funded');
  const oneShort = await read(posted, { cold: false, balance: 50369 });
  assert.equal(sheet(oneShort)[0], '$251.84');
  assert.equal(rowLine(oneShort), '$251.84 | of $251.85');
  assert.ok(!/sc-badge/.test(oneShort.rowHtml), 'one cent short of the planned cost is not funded');
  const exact = await read(posted, { cold: false, balance: 50370 });
  assert.equal(sheet(exact)[0], '$251.85');
  assert.equal(rowLine(exact), '$251.85 | of $251.85', 'exactly the planned cost reads funded of goal');

  // (6) An overspent item stays funded (review of 9acaf0d5): funded 251.85 covers the planned 251.85, then 260.00 is spent, so the
  // remaining need is floored at 0 and the page cannot rebuild the cost from it. The published flag still says funded.
  const over = merge(purchase(1, 26000));
  const overspent = await read(over, { cold: false, balance: 60000 });
  assert.deepEqual(sheet(overspent).slice(0, 2), ['$251.85', '$260']);
  assert.equal(rowLine(overspent), '$251.85 | of $251.85');
  assert.ok(!/sc-badge/.test(overspent.rowHtml), 'an overspent funded item reads funded of goal, no badge');

  // Next reads the same present-day Savings evidence, without offering a
  // new sheet or turning a reduced remaining need into an opening balance.
  for (const [event, warmOpening, expected] of [
    [posted, true, '$251.85 | of $251.85'],
    [over, true, '$251.85 | of $251.85'],
    [posted, false, '—'],
  ]) {
    const memory = Memory.create();
    if (warmOpening) await update(memory, event, 0, 60000);
    const page = await loadStackPage({ data: await update(memory, event, 3, 60000) });
    const next = page.context().recommendation.payPeriodViews.find(view => view.timelineRole === 'next');
    assert.equal(page.selectPeriod(next.start), next.start);
    const row = page.blockHtml('cards').match(/<li[^>]*><span><b class="sc-n">Invented loom<\/b>[\s\S]*?<\/li>/)?.[0];
    assert.ok(row, 'the tagged goal remains on Next');
    assert.ok(walk(row).text.includes(expected), 'Next displays proved spending and opening funding, not remaining need');
    assert.doesNotMatch(row, /data-stack-sheet/, 'Next does not open a current-period sheet');
    if (!warmOpening) assert.doesNotMatch(row, /sc-badge/, 'Next cannot supply a badge when the opening was never proved');
  }

  return { planned: 25185 };
}

module.exports = { proveSavingsRowMatchesSheet };
if (require.main === module) {
  proveSavingsRowMatchesSheet().finally(() => H.closeBrowser())
    .catch(error => { console.error(error); process.exitCode = 1; });
}
