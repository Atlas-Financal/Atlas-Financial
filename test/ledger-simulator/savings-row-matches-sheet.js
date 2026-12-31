'use strict';

// #2181. A savings item's Stack row and its opened sheet tell one story: the
// same Funded (or the same dash) and the same Spent, each named in plain words.
// Before, the row printed the pour's current share as "saved / needed" while the
// sheet printed a dash for Funded whenever the item's opening share was never
// recorded, and a reader took the row's first number for money spent.
// Invented household only; hand-computed from the simulator's seed-37 terms:
// every item is planned at $251.85, the later item (loom) carries tag 72102 and
// the opening Savings balance is $290.00, so loom's share is 290.00 - 251.85 = $38.15.
//
// RE-POINT (MIG-W2f-A; tech lead ruling 2, Dec 19: R40 Savings by name, owner decision SR2 of 2026-12-16, plain goal tag = paid by
// Savings (amendment 3.5), the tagged-card reserve). The two purchases carry the loom tag, so they are Savings-paid card spending
// that the pot must still cover. Hand rules, used for every figure below:
//   claim      = goal - Spent                      (floored at 0)
//   net share  = min(claim, Savings left after the earlier goal - tagged-card reserve)   (floored at 0; reserve = tagged card Spent)
//   Funded     = min(goal, net share + Spent)      (SR2 gross: the money spent from the pot counts as funded)
//   Remaining  = max(Funded - Spent, 0)
//   funded badge only when the NET share reaches the claim; Spent at or over the goal reads "Over goal", never a badge.
// The untagged-twin case (3) keeps its original figures: with no tag there is no reserve and the old share rule is the whole story.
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
  // Hand: Spent 28.99 + 11.00 = 39.99. Earlier goal takes 251.85 of 290.00, leaving 38.15; the 39.99 reserve consumes it, net share 0.
  // SR2 Funded = min(251.85, 0 + 39.99) = 39.99; Remaining = max(39.99 - 39.99, 0) = 0. Row "$39.99 | of $251.85".
  // RE-POINT (was Funded $38.15 / Remaining $211.86 and row "$38.15 | of $251.85").
  const posted = merge(purchase(1, 2899), purchase(2, 1100));
  const cold = await read(posted, { cold: true });
  // Dot (#2307 7566070356): Funded is the current share on a cold read as on a warm one; no stored opening is needed.
  assert.deepEqual(sheet(cold), ['$39.99', '$39.99', '$0'], 'a cold read shows Funded (gross), Spent and Remaining');
  assert.doesNotMatch(cold.text, /could not be confirmed|Remaining needs confirmed/, 'a withheld figure is a dash, with no sentence');
  assert.equal(cold.terms.get('Goal'), '$251.85', 'the Goal is the published planned cost');
  assert.equal(rowLine(cold), 'Due Dec 11, 2026 | $39.99 | of $251.85', 'the row shows the same Funded, one format, no spent line');
  assert.ok(!/width:/.test(cold.rowHtml), 'no bar on the row');

  // (2) The opening was recorded: same hand as (1): Funded 39.99 on both; Spent 39.99 on both; Remaining max(39.99 - 39.99, 0) = 0.
  // (The opening share 38.15 is below the 39.99 spent: the overspend notice of 1.84 = 39.99 - 38.15 is the warm read's own line, asserted below.)
  // RE-POINT (was the sheet ['$38.15', '$39.99', '$211.86'] and the row "$38.15 | of $251.85").
  const warm = await read(posted, { cold: false });
  assert.deepEqual(sheet(warm), ['$39.99', '$39.99', '$0']);
  assert.doesNotMatch(warm.text, /could not be confirmed|Remaining needs confirmed/, 'a reported zero is not a gap');
  // #2248 (N1, 2026-12-07): funded is not yet reached, so the row reads "$funded of $planned cost", no badge. Both figures are on
  // one basis, Forecast's published fundingBasis: Funded 39.99 of the item's planned cost 251.85 (not of the 211.86 it
  // still needs once 39.99 is spent, which is a different basis).
  assert.equal(rowLine(warm), 'Due Dec 11, 2026 | $39.99 | of $251.85');
  assert.equal(warm.terms.get('Goal'), '$251.85', 'the sheet\'s Goal is the published planned cost');
  assert.ok(!/sc-badge/.test(warm.rowHtml), 'an item not yet funded has no badge');
  // #2248 (N1, mock-up): no bar on the row; the label alone carries the opening share.
  assert.ok(!/width:|sc-mini/.test(warm.rowHtml), 'the warm row draws no bar');

  // (3) A pending purchase beside its posted twin (the pending row is not counted twice):
  // Spent 28.99 on the row and on the sheet.
  const paired = await read(twin({ pendingWhen: 2, postedWhen: 3 }), { cold: true });
  assert.equal(paired.terms.get('Spent'), '$28.99');
  assert.equal(rowLine(paired), 'Due Dec 11, 2026 | $38.15 | of $251.85', 'the current share, once');

  // (4) #2248 and Dot (#2307 7566070356): with $600.00 in the pool the earlier goal takes 251.85, leaving 348.15; less the 39.99 reserve = 308.16,
  // which exceeds the loom's whole claim 251.85 - 39.99 = 211.86, so the net share is the claim 211.86 (the badge below).
  // SR2 Funded = min(251.85, 211.86 + 39.99) = 251.85 (the goal); Remaining = 251.85 - 39.99 = 211.86.
  // RE-POINT (was Funded $211.86, sheet slice ['$211.86', '$39.99']; Remaining is now asserted too).
  const rich = await read(posted, { cold: false, balance: 60000 });
  assert.deepEqual(sheet(rich), ['$251.85', '$39.99', '$211.86']);
  // Funded to what it still needs on Forecast's published claim: the dark badge, and Spent of the GOAL (never of Funded) beneath it.
  assert.equal(rowLine(rich), 'Due Dec 11, 2026 | ✓ | Funded | $39.99 spent of $251.85');
  assert.ok(/sc-badge/.test(rich.rowHtml) && !/width:/.test(rich.rowHtml), 'a goal funded to its remaining need shows the badge, no bar');

  // (5) The badge is Forecast's published funded flag (#2249 fundingBasis), compared to the cent against the PUBLISHED POSITIVE claim
  // (goal less Spent = 211.86), never the original goal. The earlier goal takes 251.85 first. A NET share short of the claim: no badge.
  // Hand (451.85): left 200.00; net share 200.00 - 39.99 = 160.01; Funded = 160.01 + 39.99 = 200.00; Remaining 200.00 - 39.99 = 160.01.
  // Hand (463.70): left 211.85; net 171.86; Funded 211.85; Remaining 171.86.
  // Hand (463.71, exactly the claim in gross): left 211.86; net 171.87; Funded 211.86;
  // Remaining 171.87. The badge threshold includes the 39.99 reserve and is 503.70.
  // RE-POINT: the exact-claim case was badged "Funded"; with the tagged-card reserve it is not. Remaining added to the sheet checks.
  const between = await read(posted, { cold: false, balance: 45185 });
  assert.deepEqual(sheet(between), ['$200', '$39.99', '$160.01']);
  assert.equal(rowLine(between), 'Due Dec 11, 2026 | $200 | of $251.85');
  assert.ok(!/sc-badge/.test(between.rowHtml), 'Funded short of the claim is not funded');
  const oneShort = await read(posted, { cold: false, balance: 46370 });
  assert.deepEqual(sheet(oneShort), ['$211.85', '$39.99', '$171.86']);
  assert.equal(rowLine(oneShort), 'Due Dec 11, 2026 | $211.85 | of $251.85');
  assert.ok(!/sc-badge/.test(oneShort.rowHtml), 'gross funding one cent short of the claim has no badge');
  const exact = await read(posted, { cold: false, balance: 46371 });
  assert.deepEqual(sheet(exact), ['$211.86', '$39.99', '$171.87']);
  assert.equal(rowLine(exact), 'Due Dec 11, 2026 | $211.86 | of $251.85', 'the claim is reached only in gross, the reserve is uncovered: no badge, funded of goal');
  assert.ok(!/sc-badge/.test(exact.rowHtml), 'the net share 171.87 is short of the claim 211.86: not funded');
  // Amendment 3.5 (AMENDMENTS-EXPORT.md:238) reserves the two tagged charges.
  // In cents, the positive net claim is 25185 - 3999 = 21186. The badge starts at
  // 25185 (earlier goal) + 3999 (reserve) + 21186 (net claim) = 50370.
  const boundaryMemory = Memory.create();
  await update(boundaryMemory, posted, 0, 50369);
  const belowThreshold = await opened(await update(boundaryMemory, posted, 3, 50369));
  assert.doesNotMatch(belowThreshold.rowHtml, /sc-badge/, 'one cent below the net funding boundary has no badge');
  assert.equal(rowLine(belowThreshold), 'Due Dec 11, 2026 | $251.84 | of $251.85');
  assert.deepEqual(sheet(belowThreshold), ['$251.84', '$39.99', '$211.85']);

  const atThreshold = await opened(await update(boundaryMemory, posted, 4, 50370));
  assert.match(atThreshold.rowHtml, /sc-badge/, 'the exact net funding boundary shows the badge');
  assert.equal(rowLine(atThreshold), 'Due Dec 11, 2026 | ✓ | Funded | $39.99 spent of $251.85');
  assert.deepEqual(sheet(atThreshold), ['$251.85', '$39.99', '$211.86']);

  const dropped = await opened(await update(boundaryMemory, posted, 5, 50369));
  assert.equal(rowLine(dropped), 'Due Dec 11, 2026 | $251.84 | of $251.85', 'a one-cent drop on the next reading removes the badge');
  assert.doesNotMatch(dropped.rowHtml, /sc-badge/);
  assert.deepEqual(sheet(dropped), ['$251.84', '$39.99', '$211.85']);

  // (6) An overspent open item has a zero claim: nothing is left to fund, so its net share is 0.
  // Hand (one 260.00 purchase, 600.00 in the pool): claim max(251.85 - 260, 0) = 0; net 0; SR2 Funded = min(251.85, 0 + 260.00) = 251.85;
  // Remaining = max(251.85 - 260.00, 0) = 0. Spent 260.00 exceeds the goal 251.85 by 8.15: the row reads "Over goal", never a funded badge
  // (MIG-B1 hand value H23).
  // RE-POINT (was sheet ['$0', '$260'], row "✓ | Funded | $260 spent of $251.85" and a funded badge).
  const over = merge(purchase(1, 26000));
  const overspent = await read(over, { cold: false, balance: 60000 });
  assert.deepEqual(sheet(overspent), ['$251.85', '$260', '$0']);
  assert.equal(rowLine(overspent), 'Due Dec 11, 2026 | Over goal | $260 spent of $251.85');
  assert.ok(!/sc-badge/.test(overspent.rowHtml), 'an open goal spent over its goal reads Over goal and is never badged Funded');

  // Next reads the same present-day Savings evidence, without offering a
  // new sheet or turning a reduced remaining need into an opening balance.
  for (const [event, warmOpening, expected] of [
    [posted, true, '✓ | Funded | $39.99 spent of $251.85'],
    // RE-POINT (was '$0 | of $251.85'): Next prints the same spent-goal label as the current page; hand 260.00 spent exceeds the 251.85 goal: "Over goal".
    [over, true, 'Over goal | $260 spent of $251.85'],
    [posted, false, '✓ | Funded | $39.99 spent of $251.85'],
  ]) {
    const memory = Memory.create();
    if (warmOpening) await update(memory, event, 0, 60000);
    const page = await loadStackPage({ data: await update(memory, event, 3, 60000) });
    const next = page.context().recommendation.payPeriodViews.find(view => view.timelineRole === 'next');
    assert.equal(page.selectPeriod(next.start), next.start);
    const row = page.blockHtml('cards').match(/<li[^>]*><span><b class="sc-n">Invented loom<\/b>[\s\S]*?<\/li>/)?.[0];
    assert.ok(row, 'the tagged goal remains on Next');
    assert.ok(walk(row).text.includes(expected), 'Next displays the current share of the planned cost, not remaining need: ' + expected + ' in ' + walk(row).text);
    assert.doesNotMatch(row, /data-stack-sheet/, 'Next does not open a current-period sheet');
    // Funded needs no stored opening (Dot #2307 7566070356): the published flag badges Next the same way.
  }

  return { planned: 25185 };
}

module.exports = { proveSavingsRowMatchesSheet };
if (require.main === module) {
  proveSavingsRowMatchesSheet().finally(() => H.closeBrowser())
    .catch(error => { console.error(error); process.exitCode = 1; });
}
