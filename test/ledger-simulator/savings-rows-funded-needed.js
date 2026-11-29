'use strict';

// #1808 (Dale, #821 7263574345): each Savings card row always shows funded / needed, with its bar on funding, and
// never switches to spent once a purchase is tagged. On the simulator household (seed 37) both goals are sinking
// funds and one of the household's own posted purchases carries loom's tag. Through the observer, the live overlay
// and the served Stack scripts, loom's row prints Forecast's published saved over needed, the same as it does with
// no tagged purchase at all, and its bar is saved over needed. Invented household only.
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
  assert.equal(walk(withTag.loomRow).text, `Invented loom | ${whole(item.saved)} | / ${whole(item.needed)}`,
    'the row is funded / needed, not spent');
  const width = Number((withTag.loomRow.match(/width:([\d.]+)%/) || [])[1]);
  assert.ok(Math.abs(width - Math.min(100, 100 * item.saved / item.needed)) < 1e-6, 'the bar follows funding');
  assert.ok(!withTag.loomRow.includes(whole(spend.amount) + '<'), 'the spent amount is not on the row');

  // The opened item: Funded (Forecast's saved), then Spent (its tagged tally), then the tagged purchase. No
  // Remaining in this change (lead ruling on #1808: a separate Forecast PR after #1804), and no Saved label.
  assert.ok(typeof withTag.sheet === 'string', 'loom opens');
  const terms = [...withTag.sheet.matchAll(/<dt[^>]*>([^<]*)<\/dt><dd[^>]*>([^<]*)<\/dd>/g)].map(m => [m[1], m[2]]);
  const cents = v => '$' + (Number.isInteger(Math.round(v * 100) / 100) ? v.toLocaleString('en-CA') : v.toLocaleString('en-CA', { minimumFractionDigits: 2, maximumFractionDigits: 2 }));
  assert.deepEqual(terms, [['Funded', cents(item.saved)], ['Spent', cents(spend.amount)]],
    'the opened item shows funded, then spent, from the published figures');
  assert.ok(!/Remaining|Saved/.test(walk(withTag.sheet).text), 'no remaining figure and no Saved label');
  assert.ok(withTag.sheet.indexOf('>Funded<') < withTag.sheet.indexOf('>Spent<')
    && withTag.sheet.indexOf('>Spent<') < withTag.sheet.indexOf('<li'), 'funded, then spent, then the purchase list');
  assert.equal((withTag.sheet.match(/<li/g) || []).length, spend.recon.length, 'one list row per tagged purchase');

  // Control: with no tagged purchase the row is the same shape, from that run's own published funded and needed.
  const without = await served(false);
  const plainItem = without.savings.items.find(i => i.id === LOOM);
  const plainRow = without.loomRow || (without.savings.items.length ? null : '');
  assert.ok(plainItem, 'loom is on the untagged card too');
  if (plainRow) {
    assert.equal(walk(plainRow).text, `Invented loom | ${whole(plainItem.saved)} | / ${whole(plainItem.needed)}`,
      'control: the untagged row is funded / needed as before');
  }
}

module.exports = { proveSavingsRowsFundedNeeded };

if (require.main === module) {
  proveSavingsRowsFundedNeeded().then(() => console.log('PASS Savings rows show funded / needed (#1808)'), error => {
    console.error(error);
    process.exitCode = 1;
  });
}
