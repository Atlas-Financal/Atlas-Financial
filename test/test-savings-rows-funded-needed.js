'use strict';
const { grouped, nativeRefundGroup } = require('./ledger-simulator/savings-refund-posting');


// #1808 (Dale, #821 7263574345): on the Stack Savings card each item row always shows funded / needed, with its bar
// on funding, and never switches to spent once a purchase is tagged. The card and opened item read Forecast’s publications. These single
// readings have no proven opening allocation. The sheet shows Spent and its rows; Funded and Remaining are dashes.
//
// Invented household (test/acceptance/harness.js): one sinking-fund goal of 100 due Nov 12, a tag linked to it and
// a 35 purchase carrying that tag, through the observer and the served Stack scripts. Controls: a refund leaves the
// row on funded / needed, and the opened view lists every tagged row.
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
  check(`${name}: the row is funded / needed, with its bar on funding`, () => {
    assert.ok(s.row, 'the item has a row that opens');
    assert.equal(walk(s.row).text, `Invented savings goal | ${whole(item.saved)} | / ${whole(item.needed)}`);
    const width = Number((s.row.match(/width:([\d.]+)%/) || [])[1]);
    assert.ok(Math.abs(width - Math.min(100, 100 * item.saved / item.needed)) < 1e-6);
  });
  check(`${name}: the opened item shows its tally and purchases with dashes for unproven amounts`, () => {
    assert.deepEqual(terms(s.sheet), [['Funded', '—'], ['Spent', cents(spend.amount)], ['Remaining', '—']]);
    assert.ok(s.sheet.indexOf('>Remaining<') < s.sheet.indexOf('<li'));
    assert.equal((s.sheet.match(/<li/g) || []).length, rows.length, 'one row per tagged transaction');
    assert.ok(!/Saved/.test(walk(s.sheet).text), 'no Saved label');
  });
}

console.log(`\n${checks} checks passed (#1808)`);
