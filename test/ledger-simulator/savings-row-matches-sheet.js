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

async function read(event, { cold }) {
  const memory = Memory.create();
  if (!cold) await update(memory, event, 0, 29000);
  return opened(await update(memory, event, 3, 29000));
}

async function proveSavingsRowMatchesSheet() {
  // (1) No opening was ever recorded (a cold start): the sheet withholds Funded and
  // Remaining; the row must not print a saved figure the sheet calls unknown.
  // Hand: Spent 28.99 + 11.00 = 39.99. (Old row: "$38.15 / $211.86".)
  const posted = merge(purchase(1, 2899), purchase(2, 1100));
  const cold = await read(posted, { cold: true });
  assert.deepEqual(sheet(cold), ['—', '$39.99', '—']);
  assert.equal(rowLine(cold), '— saved · $39.99 spent', 'the row shows the sheet\'s dash and its Spent');
  assert.ok(!/width:/.test(cold.rowHtml), 'no bar draws a share the sheet withholds');

  // (2) The opening was recorded: Funded 38.15 on both; Spent 39.99 on both.
  // Remaining max(38.15 - 39.99, 0) = 0 stays on the sheet.
  const warm = await read(posted, { cold: false });
  assert.deepEqual(sheet(warm), ['$38.15', '$39.99', '$0']);
  assert.equal(rowLine(warm), '$38.15 saved · $39.99 spent');
  // The bar is drawn from the same opening share the label prints: 38.15 of the item's remaining need 211.86 (= 251.85 - 39.99).
  const width = Number(/width:([0-9.]+)%/.exec(warm.rowHtml)?.[1]);
  assert.ok(Math.abs(width - 3815 / 21186 * 100) < 0.01, 'the warm bar is the label Funded over the item need, got ' + width);

  // (3) A pending purchase beside its posted twin (the pending row is not counted twice):
  // Spent 28.99 on the row and on the sheet.
  const paired = await read(twin({ pendingWhen: 2, postedWhen: 3 }), { cold: true });
  assert.equal(paired.terms.get('Spent'), '$28.99');
  assert.equal(rowLine(paired), '— saved · $28.99 spent');

  return { planned: 25185 };
}

module.exports = { proveSavingsRowMatchesSheet };
if (require.main === module) {
  proveSavingsRowMatchesSheet().finally(() => H.closeBrowser())
    .catch(error => { console.error(error); process.exitCode = 1; });
}
