'use strict';
const { grouped, nativeRefundGroup } = require('./ledger-simulator/savings-refund-posting');


// #1808 (owner name N1, #821 7263574345), amended by #2181 (LEAD 15, B5): on the Stack Savings card an item row is funded / needed
// until a purchase is tagged to it. Once spending is tagged, the row prints what its opened sheet prints, in plain words:
// the sheet's Funded (a dash, and no bar, where the sheet has a dash) and the sheet's Spent. These single readings have no
// proven opening allocation, so the sheet shows Spent and its rows with Funded and Remaining as dashes, and so does the row.
//
// Invented household (test/acceptance/harness.js): one sinking-fund goal of 100 due Nov 12, a tag linked to it and
// a 35 purchase carrying that tag, through the observer and the served Stack scripts. Controls: a refund nets into the sheet's
// Spent and the row follows it, and the opened view lists every tagged row.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const F = require('../public/forecast');
const H = require('./acceptance/harness');
const { capturePages } = require('../scripts/figures-page-capture');
const { walk } = require('./lib/served-visibility');

const ROOT = path.join(__dirname, '..');
const DATE = '2026-11-12';
const TAG = 731;
const GOAL = 'commitment:sample-savings';
let checks = 0;
const check = (label, fn) => { fn(); checks++; console.log('  PASS  ' + label); };

const whole = v => '$' + Math.round(v).toLocaleString('en-CA');
const cents = v => '$' + (Number.isInteger(Math.round(v * 100) / 100) ? v.toLocaleString('en-CA') : v.toLocaleString('en-CA', { minimumFractionDigits: 2, maximumFractionDigits: 2 }));

function served(rows) {
  H.resetCaptures();
  const w = H.baseWorld('2026-10-14');
  w.savingsPool = true;
  w.commitments = [{ id: 'sample-savings', label: 'Invented savings goal', date: DATE,
    amount: 100, confidence: 'confirmed', flexibility: 'required', sinkingFund: true }];
  w.tags = [{ id: TAG, name: 'Invented private tag' }];
  w.links = [{ goalRef: { kind: 'commitment', id: 'sample-savings' }, tagId: String(TAG), occurrenceDate: DATE,
    effectiveFrom: '2026-10-01', effectiveThrough: '2026-11-15' }];
  w.transactions = [
    H.lm({ date: '2026-10-09', amount: -1400, category: 'Payroll', account: 'chequing-a', payee: 'Invented employer' }),
    ...rows.map(([date, amount]) => H.lm({ date, amount, payee: 'Invented merchant', tags: [TAG] })),
  ];
  if (rows.length === 2) w.transactions.push(nativeRefundGroup(w.transactions.slice(1)));
  const observation = H.dataOf(w);
  assert.ifError(observation.error);
  const data = observation.data;
  const advice = F.recommend(data.plan, F.budgetAsOf(data), F.budgetRecommendInputs(data));
  const current = advice.payPeriodViews.find(p => p.timelineRole === 'current');
  const savings = current.stackSummary.savings;
  const page = capturePages(data, [], ROOT, { recordHtml: true });
  const state = page.stack.states.find(s => s.id === 'stack:' + current.start);
  assert.equal(state?.blocks.cards, 'ok');
  const row = (state.html.blocks.cards.match(/<li class="sc-row[^"]*"[^>]*data-stack-sheet="savings:[^"]*"[\s\S]*?<\/li>/g) || [])
    .find(li => li.includes(`savings:${GOAL}"`));
  return { savings, row, sheet: open(data, advice, current) };
}

// The figures capture lists no Savings sheet keys, so the opened item comes from the real page scripts directly.
function open(data, advice, current) {
  const box = { console: { log() {}, warn() {}, error() {}, info() {} }, URLSearchParams, Intl, Map, Set, WeakMap,
    Number, String, Object, Array, JSON, Math, Date, location: { search: '' },
    document: { addEventListener: () => {}, getElementById: () => null } };
  box.window = box;
  vm.createContext(box);
  for (const file of ['public/stack-shell.js', 'public/display-name.js', 'public/stack-sheet.js']) {
    vm.runInContext(fs.readFileSync(path.join(ROOT, file), 'utf8'), box, { filename: file });
  }
  return box.StackSheet.html({ data, plan: data.plan, recommendation: advice, selectedPeriodKey: current.start, Forecast: F },
    'savings:' + GOAL);
}
const terms = html => [...html.matchAll(/<dt[^>]*>([^<]*)<\/dt><dd[^>]*>([^<]*)<\/dd>/g)].map(m => [m[1], m[2]]);

for (const [name, rows] of [['one purchase', [['2026-10-12', 35]]], ['a purchase and a refund', [['2026-10-12', 35], ['2026-10-13', -10]]]]) {
  const s = served(rows);
  const item = s.savings.items.find(i => i.id === GOAL);
  const spend = s.savings.details.find(d => d.key === GOAL).commitmentCost.taggedSpend;
  check(`${name}: the tagged tally is published and differs from funded`, () => {
    assert.equal(spend.status, 'known');
    assert.equal(spend.amount, rows.reduce((t, r) => t + r[1], 0));
    assert.notEqual(spend.amount, item.saved);
  });
  // Dot (#2307 7566070356): Funded is the current published share on the card, the row and the sheet, with no stored opening to prove it.
  check(`${name}: the row shows the same current share the pour publishes`, () => {
    assert.ok(s.row, 'the item has a row that opens');
    // The share is the whole claim ($100 less Spent), so the published flag badges the row with Spent of the Goal beneath.
    assert.equal(walk(s.row).text, `Invented savings goal | Due Nov 12, 2026 | ✓ | Funded | ${cents(spend.amount)} spent of $100`);
    assert.ok(item.saved > 0);
  });
  check(`${name}: the opened item shows its tally and purchases and the current share, with no stored opening`, () => {
    // RP-SAVINGS re-point (SR2 / TL ruling 2, Dec 19, R40 Savings by name): Funded = min(goal, net share + Spent). Hand: one purchase, share =
    // claim 100 - 35 = 65, Funded min(100, 65 + 35) = 100; purchase and refund, Spent 25, share 75, Funded min(100, 75 + 25) = 100. Remaining = Funded - Spent.
    assert.equal(item.saved, 100 - spend.amount, 'the net share is the whole claim');
    assert.deepEqual(terms(s.sheet), [['Goal', '$100'], ['Funded', cents(Math.min(100, item.saved + spend.amount))], ['Spent', cents(spend.amount)], ['Remaining', cents(100 - spend.amount)]]);
    assert.equal(s.sheet.match(/<small class="stack-sheet-kicker">([^<]+)<\/small>/)?.[1], 'Savings');
    assert.equal(s.sheet.match(/<small class="stack-sheet-due">([^<]+)<\/small>/)?.[1], 'Due Nov 12, 2026');
    assert.ok(s.sheet.indexOf('>Remaining<') < s.sheet.indexOf('<li'));
    assert.equal((s.sheet.match(/<li/g) || []).length, rows.length, 'one row per tagged transaction');
    assert.ok(!/Saved/.test(walk(s.sheet).text), 'no Saved label');
  });
}

console.log(`\n${checks} checks passed (#1808)`);
