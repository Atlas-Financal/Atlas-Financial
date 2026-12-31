'use strict';
/* SWITCH2 guard set, part D: Savings, and the Budget rule for savings-tagged purchases. Same invented savings household the
 * simulator already uses (seed 37): every Savings item is planned at 251.85, the earlier item is poured first, the later item
 * (the loom, tag 72102) gets what is left of the pool, and the pool opens at 290.00. All figures below are hand-worked from
 * those three facts and the purchase amounts each case sets. Read from the served page: the Stack row and the opened sheet.
 */
const assert = require('node:assert/strict');
const Memory = require('../../scripts/server-observation-memory');
const { build } = require('./habits');
const { update, opened, SEED, ITEM } = require('./savings-item-remaining');
const { cardPurchase } = require('./savings-item-remaining-fixture');
const { loadStackPage, stripMarkup } = require('../lib/budget-page-harness');

const LOOM_TAG = 72102;
const PLANNED = 251.85;

// One tagged card purchase of `cents` on day `start` (the simulator's savings-card event, resized).
function purchase(start, cents, tag = LOOM_TAG, on = 2) {
  const event = build(SEED, 'savings-card', start);
  const ids = new Set(event.purchases[0].ids);
  for (const row of event.rows) if (ids.has(row.id)) Object.assign(row, { cents, tags: [tag], when: on, sync: on });
  event.entries = event.entries.map(entry => (ids.has(entry.id) ? { ...entry, cents, day: on } : entry));
  event.purchases = event.purchases.map(row => ({ ...row, versions: row.versions.map(version => ({ ...version, cents, when: on, day: on })) }));
  event.start = Math.min(1, on);
  return event;
}
function merge(first, ...rest) {
  const merged = { ...first, rows: [...first.rows], entries: [...first.entries], purchases: [...first.purchases], transfers: [...first.transfers] };
  for (const event of rest) for (const k of ['rows', 'entries', 'purchases', 'transfers']) merged[k].push(...event[k]);
  return merged;
}
const rowLine = r => r.rowText.replace(/^Invented loom\s*\|\s*/, '');
const sheet = r => ['Funded', 'Spent', 'Remaining'].map(label => r.terms.get(label));
async function read(event, balanceCents = 29000) {
  const memory = Memory.create();
  await update(memory, event, 0, balanceCents);
  return opened(await update(memory, event, 3, balanceCents));
}

async function proveSavingsRowAgreesWithItem() {
  // Spent 15.50 + 4.25 = 19.75. Pool 290.00, the earlier item takes 251.85, so the loom share is 290.00 - 251.85 = 38.15 of 251.85.
  // The row and the opened item print the same Funded and the same goal. (Remaining: tech lead ruled the candidate stands, SWITCH2b.)
  const r = await read(merge(purchase(1, 1550), purchase(2, 425)));
  const [funded, spent] = sheet(r);
  assert.deepEqual([funded, spent, r.terms.get('Goal')], ['$38.15', '$19.75', '$251.85'], 'the opened item');
  assert.equal(rowLine(r), 'Due Dec 11, 2026 | $38.15 | of $251.85', 'the row prints the same Funded, of the same goal');
}
async function proveSavingsPourOrder() {
  // The earlier item is poured first, in full (251.85); the loom takes only what is left of the pool.
  // (The purchase carries a tag no item owns, so nothing is spent against the loom.)
  // Pool 251.85 -> loom 0.  Pool 311.85 -> loom 311.85 - 251.85 = 60.   Pool 100.00 -> the earlier item is short, loom 0.
  for (const [pool, funded] of [[25185, '$0'], [31185, '$60'], [10000, '$0']]) {
    const r = await read(purchase(1, 1550, 99999), pool);
    assert.equal(r.terms.get('Funded'), funded, 'pool ' + pool / 100 + ': the loom is funded after the earlier item');
  }
}
async function proveSavingsFinishedGoalRow() {
  // Spent 270.00 against a goal of 251.85: the goal is finished (claim 0). The opened item and the row say the same: Spent $270,
  // and the row ends "$270 spent of $251.85". (The label word is the candidate's; ruled to stand, SWITCH2b.)
  const r = await read(purchase(1, 27000), 60000);
  assert.equal(r.terms.get('Spent'), '$270');
  assert.equal(r.terms.get('Remaining'), '$0', 'a finished goal has nothing left to fund');
  assert.ok(rowLine(r).endsWith('$270 spent of $251.85'), 'the row reads Spent of the goal: ' + rowLine(r));
}
async function proveSavingsTallyWindow() {
  // The link counts spending from 40 days before the as-of. A tagged purchase dated 45 days back is outside the window and is not
  // in Spent: 0, so Remaining is the whole goal, 251.85. One inside the window (day 1, 12.00) is: Spent 12.00, Remaining 239.85.
  const inside = await read(purchase(1, 1200));
  assert.equal(inside.terms.get('Spent'), '$12', 'inside the window: tallied');
  const old = purchase(1, 1200, LOOM_TAG, -45);
  const outside = await read(old);
  assert.equal(outside.terms.get('Spent'), '$0', 'a purchase before the window is not tallied');
}
async function proveSavingsProvedWithdrawal() {
  // Savings paid the card for the tagged 28.99 purchase (a proved pool-to-card payment, day 4; the purchase posts day 1). Spent is
  // 28.99 once, before and after the payment (the withdrawal is not a second spend, nor does it erase the first). The row and the
  // opened item agree on Funded on both days. (What Funded and Remaining read after the payment: ruled to stand, SWITCH2b.)
  for (const day of [1, 4]) {
    const memory = Memory.create();
    await update(memory, cardPurchase(), 0, 29000);
    const r = await opened(await update(memory, cardPurchase(), day, 29000));
    assert.equal(r.terms.get('Spent'), '$28.99', 'day ' + day + ': Spent once');
    assert.deepEqual(rowLine(r).split(' | ').slice(0, 2), ['Due Dec 11, 2026', r.terms.get('Funded')], 'day ' + day + ': row and sheet agree on Funded');
  }
}

// Budget: a purchase tagged to a Savings item leaves Budget. The same invented household read with and without the tagged 28.99:
// Budget spent and Other spending print the same either way.
async function proveSavingsTaggedLeavesBudget() {
  const text = async event => {
    const memory = Memory.create();
    await update(memory, event, 0, 29000);
    const data = await update(memory, event, 3, 29000);
    const page = await loadStackPage({ data });
    assert.equal(page.status(), 'rendered');
    const t = stripMarkup(page.blockHtml('cards'));
    return { budget: /Budget spent \/ budget (\$[\d,.]+) \/ (\$[\d,.]+)/.exec(t), other: /Other spending (\$[\d,.]+)/.exec(t) };
  };
  const without = await text(purchase(1, 1));      // a one-cent tagged purchase is the smallest the fixture builds
  const withIt = await text(purchase(1, 2899));
  assert.ok(withIt.budget && without.budget, 'the Budget card prints');
  assert.deepEqual(withIt.budget.slice(1), without.budget.slice(1), 'the tagged 28.99 is not Budget spent (nor part of the Budget)');
  assert.equal(withIt.other && withIt.other[1], without.other && without.other[1], 'nor Other spending');
}

module.exports = { read, purchase, merge, sheet, proveSavingsRowAgreesWithItem, proveSavingsPourOrder, proveSavingsFinishedGoalRow, proveSavingsTallyWindow,
  proveSavingsProvedWithdrawal, proveSavingsTaggedLeavesBudget };
