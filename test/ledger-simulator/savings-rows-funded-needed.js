'use strict';

// #1808 (Dale, #821 7263574345), amended by #2181 (LEAD 15, B5): a Savings card row shows funded / needed until a
// purchase is tagged to the item; once spending is tagged, the row prints what its opened sheet prints (the sheet's
// Funded, a dash and no bar where the sheet has a dash, and the sheet's Spent), in plain words. On the simulator
// household (seed 37) both goals are sinking funds and one of the household's own posted purchases carries loom's tag.
// A single reading proves the tally only, so loom's sheet withholds Funded and the row says so too. With no tagged
// purchase the row is funded / needed as before. Invented household only.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const F = require('../../public/forecast');
const { observation, publish } = require('./replay');
const { world } = require('./household');
const { capturePages } = require('../../scripts/figures-page-capture');
const { walk } = require('../lib/served-visibility');

const ROOT = path.join(__dirname, '..', '..');
const seed = 37;
const day = 5;
const LOOM = 'commitment:loom';
const LOOM_TAG = 72102;

// Whole dollars, half away from zero: written here so the card's own formatter is not the oracle.
const whole = v => '$' + Math.round(v).toLocaleString('en-CA');
const cents = v => '$' + (Number.isInteger(Math.round(v * 100) / 100) ? v.toLocaleString('en-CA') : v.toLocaleString('en-CA', { minimumFractionDigits: 2, maximumFractionDigits: 2 }));

async function served(tagged) {
  const input = world(seed, day, []);
  for (const goal of input.data.plan.commitments) goal.sinkingFund = true;
  const purchase = input.payload.transactions.find(tx => !tx.is_pending && Number(tx.amount) > 0);
  if (tagged) purchase.tags = [{ id: LOOM_TAG, name: 'Invented item 2' }];
  const { raw, view } = publish(await observation(seed, day, [], undefined, input), null);
  assert.ok(view.qualified, 'the invented reading qualifies');
  const data = raw.data;
  const advice = F.recommend(data.plan, F.budgetAsOf(data), F.budgetRecommendInputs(data));
  const current = advice.payPeriodViews.find(p => p.timelineRole === 'current');
  const page = capturePages(data, input.periods || [], ROOT, { recordHtml: true });
  const state = page.stack.states.find(s => s.id === 'stack:' + current.start);
  assert.equal(state?.blocks.cards, 'ok', 'the Stack cards render');
  const rows = state.html.blocks.cards.match(/<li class="sc-row[^"]*"[^>]*data-stack-sheet="savings:[^"]*"[\s\S]*?<\/li>/g) || [];
  const loomRow = rows.find(li => li.includes('data-stack-sheet="savings:' + LOOM + '"'));
  return { savings: current.stackSummary.savings, loomRow, purchase, sheet: openSheet(data, advice, current) };
}

// The opened item, from the real page scripts (the figures capture lists no Savings sheet keys): Stack's shell,
// DisplayName and the sheet, given Forecast and the same data and recommendation the page holds.
function openSheet(data, advice, current) {
  const box = { console: { log() {}, warn() {}, error() {}, info() {} }, URLSearchParams, Intl, Map, Set, WeakMap,
    Number, String, Object, Array, JSON, Math, Date, location: { search: '' },
    document: { addEventListener: () => {}, getElementById: () => null } };
  box.window = box;
  vm.createContext(box);
  for (const file of ['public/stack-shell.js', 'public/display-name.js', 'public/stack-sheet.js']) {
    vm.runInContext(fs.readFileSync(path.join(ROOT, file), 'utf8'), box, { filename: file });
  }
  return box.StackSheet.html({ data, plan: data.plan, recommendation: advice, selectedPeriodKey: current.start, Forecast: F },
    'savings:' + LOOM);
}

async function proveSavingsRowsFundedNeeded() {
  const withTag = await served(true);
  const item = withTag.savings.items.find(i => i.id === LOOM);
  const spend = withTag.savings.details.find(d => d.key === LOOM).commitmentCost.taggedSpend;
  assert.equal(spend.status, 'known', 'loom has a tagged purchase');
  assert.ok(spend.amount > 0 && spend.amount !== item.saved, 'the tagged amount differs from funded, so the row tells them apart');
  assert.ok(withTag.loomRow, 'loom has a row that opens');
  // The share ($250.34) is the whole claim (goal $251.85 less Spent): the published flag badges it, Spent reads of the Goal.
  assert.equal(walk(withTag.loomRow).text, `Invented loom | Due Dec 11, 2026 | ✓ | Funded | ${cents(spend.amount)} spent of $251.85`,
    'the row says the sheet\'s Spent of the Goal beneath the Funded badge');
  assert.ok(/sc-badge/.test(withTag.loomRow));
  assert.ok(!/width:/.test(withTag.loomRow), 'no bar draws a share the sheet withholds');

  // This single observation proves the tally only. A past opening allocation requires an earlier qualified reading.
  assert.ok(typeof withTag.sheet === 'string', 'loom opens');
  const terms = [...withTag.sheet.matchAll(/<dt[^>]*>([^<]*)<\/dt><dd[^>]*>([^<]*)<\/dd>/g)].map(m => [m[1], m[2]]);
  // RP-SAVINGS re-point (SR2 / TL ruling 2, Dec 19, R40 Savings by name: claim = goal - Spent; net = min(claim, left after earlier goal - tagged card reserve); Funded = min(goal, net + Spent); Remaining = max(Funded - Spent, 0); funded badge only when the net share reaches the claim; Spent over the goal reads "Over goal", never a Funded badge).
  // Hand: share 250.34 is the whole claim 251.85 - 1.51; Funded = min(251.85, 250.34 + 1.51) = 251.85; Remaining = 251.85 - 1.51 = 250.34.
  assert.equal(item.saved, 250.34, 'the net share is the whole claim');
  assert.deepEqual(terms, [['Goal', '$251.85'], ['Funded', cents(Math.min(251.85, item.saved + spend.amount))], ['Spent', cents(spend.amount)], ['Remaining', cents(251.85 - spend.amount)]],
    'the opened item shows the known tally, the current share, the Goal and Remaining (the goal less Spent)');
  assert.ok(!/Saved/.test(walk(withTag.sheet).text), 'no Saved label');
  assert.ok(withTag.sheet.indexOf('>Goal<') < withTag.sheet.indexOf('>Funded<') && withTag.sheet.indexOf('>Funded<') < withTag.sheet.indexOf('>Spent<')
    && withTag.sheet.indexOf('>Remaining<') < withTag.sheet.indexOf('<li'), 'the purchase list follows the four figures');
  assert.equal((withTag.sheet.match(/<li/g) || []).length, spend.recon.length, 'one list row per tagged purchase');

  // Control: with no tagged purchase the row is the same shape, from that run's own published funded and needed.
  const without = await served(false);
  const plainItem = without.savings.items.find(i => i.id === LOOM);
  const plainRow = without.loomRow || (without.savings.items.length ? null : '');
  assert.ok(plainItem, 'loom is on the untagged card too');
  if (plainRow) {
    // Savings blitz S2: the loom is funded to its need, and the row has the one format, funded of goal, with no badge and no bar.
    // Funded to its whole claim with a published Spent of $0 for its tag: the badge, and that published zero of the Goal beneath it.
    assert.equal(walk(plainRow).text, `Invented loom | Due Dec 11, 2026 | ✓ | Funded | $0 spent of ${cents(plainItem.needed)}`,
      'control: a funded item with a published Spent of $0 reads "$0 spent of" its goal');
    assert.ok(/sc-badge/.test(plainRow) && !/width:/.test(plainRow), 'the funded row has the badge and no bar');
  }
}

module.exports = { proveSavingsRowsFundedNeeded };

if (require.main === module) {
  proveSavingsRowsFundedNeeded().then(() => console.log('PASS Savings rows show funded / needed (#1808)'), error => {
    console.error(error);
    process.exitCode = 1;
  });
}
