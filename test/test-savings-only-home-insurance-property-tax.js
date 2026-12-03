'use strict';
// Home insurance and property tax are savings items only (owner direction,
// Dale, relayed by the lead on #1965 7360208851: treating them as Bills is a
// legacy of old Atlas). Both stay fully intact as Savings items; neither is a
// Bills occurrence in any pay-period or week view.
// `node test/test-savings-only-home-insurance-property-tax.js`
//
// Failure it detects: a savings-funded yearly home-insurance cost still listed
// as a Bills row (and charged inside the Bills total / After Bills) in the next
// pay-period view or a week view, or a property-tax reserve lump listed in any
// Bills list; and any change to either item's Savings behaviour (target, saved
// intent, dated cash event, funding-sequence row). Release decision: any
// failure blocks.
//
// Invented input only. Every expected number below is hand arithmetic or a
// literal chosen here, never read back from Forecast.
const assert = require('node:assert/strict');
const F = require('../public/forecast');

let checks = 0;
const ok = (cond, label, detail = '') => {
  assert.ok(cond, label + (detail ? ' — ' + detail : ''));
  checks++;
  console.log('  PASS  ' + label);
};
const clone = v => JSON.parse(JSON.stringify(v));
const cents = v => Math.round(Number(v) * 100);

const AS_OF = '2026-10-21';
const INSURANCE = 'annual-home';
const TAX = 'invented-property-tax';
const SAVINGS_IDS = new Set([INSURANCE, TAX]);

// Payroll every other Friday from 2026-10-09 (2,000 each): paydays 10-23, 11-06.
// Home insurance: 600 yearly on 10-28, paid by card, assigned to the home
// savings pool. Property tax: a 900 reserve lump planned for 10-30, assigned
// to the same pool. The control bill (40, monthly on the 28th, joint cash) is
// the one real Bills row that must keep printing and counting.
function plan() {
  return {
    opening: { asOf: AS_OF, paydaySnapshot: { periodStart: '2026-10-09', asOf: '2026-10-09', opening: 1500 } },
    startingCash: { asOf: AS_OF, breakdown: [
      { id: 'chequing-a', value: 1500, confidence: 'confirmed', evidenceDate: AS_OF },
      { id: 'chequing-b', value: 0, confidence: 'confirmed', evidenceDate: AS_OF },
      { id: 'savings', value: 130, confidence: 'confirmed', evidenceDate: AS_OF },
    ], heldElsewhere: [{ id: 'savings-dont-touch', value: 700, class: 'purpose-reserve' }] },
    income: [{ id: 'payroll', label: 'Payroll — Seaspan', frequency: 'biweekly', anchor: '2026-10-09', amount: 2000, confidence: 'confirmed' }],
    obligations: [],
    bills: [
      { id: INSURANCE, label: 'Invented home insurance', frequency: 'yearly', month: 10, day: 28,
        firstDue: '2026-10-28', amount: 600, jointCash: false, confidence: 'estimated' },
      { id: 'control-bill', label: 'Invented control bill', frequency: 'monthly', day: 28, amount: 40, confidence: 'confirmed' },
    ],
    commitments: [{ id: 'trip-a', label: 'Invented trip', date: '2026-11-20', amount: 200, confidence: 'confirmed', adjustable: false }],
    groups: [],
    budget: { categories: [{ id: TAX, label: 'Invented property tax', class: 'reserve',
      plannedAmount: 900, planningDate: '2026-10-30', confidence: 'estimated' }] },
    savingsEarmarks: { version: 1, currency: 'CAD', pools: [
      { id: 'club', accountId: 'savings', label: 'Invented club reserve', role: 'purpose-reserve',
        purpose: 'Invented club', goalRefs: [{ kind: 'commitment', id: 'trip-a' }] },
      { id: 'home', accountId: 'savings-dont-touch', label: 'Invented home reserve', role: 'purpose-reserve',
        purpose: 'Invented tax and insurance', reconciledOn: AS_OF,
        goalRefs: [{ kind: 'budget-reserve', id: TAX }, { kind: 'yearly-bill', id: INSURANCE }] },
    ], history: [{ revision: 1, confirmedAt: '2026-10-01', source: 'Invented owner confirmation', pools: [
      { poolId: 'club', allocations: [{ goalRef: { kind: 'commitment', id: 'trip-a' }, amount: 120 }] },
      { poolId: 'home', allocations: [
        { goalRef: { kind: 'budget-reserve', id: TAX }, amount: 300 },
        { goalRef: { kind: 'yearly-bill', id: INSURANCE }, amount: 150 },
      ] },
    ] }] },
    savingsPoolObservation: { asOf: AS_OF, accounts: [
      { accountId: 'savings', value: 130, currency: 'CAD', evidenceDate: AS_OF, pendingState: 'clear', source: 'provider-observe:lunchmoney' },
      { accountId: 'savings-dont-touch', value: 700, currency: 'CAD', evidenceDate: AS_OF, pendingState: 'clear', source: 'provider-observe:lunchmoney' },
    ] },
  };
}
const run = (p, asOf = AS_OF) => F.recommend(p, asOf, { weeklyVariable: 0 });

// Every row that any Bills list can hold: rows of an array named bills, the
// undated bills, and every bill section's rows, anywhere in the publication.
function billsRows(root) {
  const rows = [], seen = new Set();
  (function walk(node, inBills) {
    if (!node || typeof node !== 'object' || seen.has(node)) return;
    seen.add(node);
    if (Array.isArray(node)) {
      for (const item of node) {
        if (inBills && item && typeof item === 'object' && !Array.isArray(item)) rows.push(item);
        walk(item, inBills);
      }
      return;
    }
    for (const key of Object.keys(node)) {
      walk(node[key], /^(bills|undatedBills|billRows|billSections)$/.test(key)
        ? true : (key === 'rows' && inBills));
    }
  })(root, false);
  return rows;
}

console.log('=== neither item is a Bills row in any period or week ===');
{
  const input = plan(), before = JSON.stringify(input);
  let controlRows = 0, scanned = 0;
  const start = new Date('2026-10-14T00:00:00Z');
  for (let day = 0; day < 45; day++) {
    const asOf = new Date(start.getTime() + day * 86400000).toISOString().slice(0, 10);
    const rows = billsRows(run(input, asOf));
    scanned++;
    const leaked = rows.filter(r => SAVINGS_IDS.has(r.id));
    assert.equal(leaked.length, 0, `Bills rows for savings items as of ${asOf}: ${leaked.map(r => r.id).join(',')}`);
    controlRows += rows.filter(r => r.id === 'control-bill').length;
  }
  ok(scanned === 45, 'scanned 45 consecutive opening dates across every pay-period and week view');
  ok(controlRows > 0, 'the real control bill still prints as a Bills row', String(controlRows));
  ok(JSON.stringify(input) === before, 'the input plan is not mutated');
}

console.log('\n=== next pay period: Bills list and After Bills exclude both items ===');
{
  const view = run(plan()).nextPeriodView;
  const out = view.bills.filter(r => r.kind !== 'income').map(r => [r.id, r.planned]);
  ok(JSON.stringify(out) === JSON.stringify([['control-bill', 40]]),
    'next pay period (10-23 to 11-05) lists only the 40 control bill', JSON.stringify(out));
  // Hand arithmetic: with no Household Budget, After Bills is Current Balance
  // less the Bills total. The Bills total is the 40 control bill alone: not
  // the 600 premium (savings-funded) and not the 900 property-tax reserve lump.
  ok(cents(view.afterBills) === cents(view.currentBalance) - 4000,
    'After Bills is Current Balance minus the 40 control bill only',
    `${view.currentBalance} -> ${view.afterBills}`);
}

console.log('\n=== the week holding both dates: no savings row, only the control bill leaves ===');
{
  const weeks = run(plan()).weekViews;
  const week = weeks.find(w => w.periodStart <= '2026-10-28' && w.periodEnd >= '2026-10-28');
  ok(!!week, 'a week view covers 2026-10-28');
  const out = week.bills.filter(r => r.kind !== 'income').map(r => [r.id, r.planned]);
  ok(JSON.stringify(out) === JSON.stringify([['control-bill', 40]]),
    'week of 10-28 lists only the 40 control bill', JSON.stringify(out));
  ok(cents(week.afterBills) === cents(week.currentBalance - 40),
    'week After Bills is the week opening minus 40 only', `${week.currentBalance} -> ${week.afterBills}`);
  const taxWeek = weeks.find(w => w.periodStart <= '2026-10-30' && w.periodEnd >= '2026-10-30');
  ok(!taxWeek.bills.some(r => r.id === TAX), 'no week lists the property-tax reserve as a bill');
}

console.log('\n=== both Savings items are exactly as before ===');
{
  const input = plan(), a = run(input);
  const inv = F.savingsInventory(input, AS_OF);
  ok(inv.status === 'ready', 'savings inventory is ready', inv.status + ' ' + (inv.reason || ''));
  const goals = Object.fromEntries(inv.goals.map(g => [g.key, g]));
  const tax = goals['budget-reserve:' + TAX], ins = goals['yearly-bill:' + INSURANCE];
  ok(tax && ins, 'both items are Savings goals', Object.keys(goals).join(','));
  // Literals: targets are the planned 900 and 600; intents are the 300 and 150
  // confirmed for them; the home pool holds 700 = 300 + 150 + 250 unassigned.
  ok(tax.label === 'Invented property tax' && tax.target === 900 && tax.intent === 300 && tax.backed === 300,
    'property tax: target 900, intent 300, backed 300', JSON.stringify([tax.target, tax.intent, tax.backed]));
  ok(ins.label === 'Invented home insurance' && ins.target === 600 && ins.intent === 150 && ins.backed === 150,
    'home insurance: target 600, intent 150, backed 150', JSON.stringify([ins.target, ins.intent, ins.backed]));
  const pool = inv.pools.find(p => p.id === 'home');
  ok(pool.intent === 450 && pool.observedCash === 700 && pool.unallocated === 250,
    'home pool: intent 450, observed 700, unassigned 250', JSON.stringify([pool.intent, pool.observedCash, pool.unallocated]));

  const events = F.expandEvents(input, AS_OF, '2026-11-10').filter(e => SAVINGS_IDS.has(e.id));
  const byId = Object.fromEntries(events.map(e => [e.id, e]));
  ok(events.length === 2, 'exactly one dated cash event each', String(events.length));
  ok(byId[INSURANCE].date === '2026-10-28' && byId[INSURANCE].amount === -600
      && byId[INSURANCE].kind === 'bill' && byId[INSURANCE].cardPaid === true && byId[INSURANCE].confidence === 'estimated',
    'home insurance: one estimated 600 card-paid event on 2026-10-28 (still the native expense)');
  ok(byId[TAX].date === '2026-10-30' && byId[TAX].amount === -900
      && byId[TAX].kind === 'reserve' && byId[TAX].planningLump === true && byId[TAX].confidence === 'estimated',
    'property tax: one estimated 900 reserve event on 2026-10-30');
  const seq = Object.fromEntries(a.fundingSequence.filter(r => SAVINGS_IDS.has(r.id)).map(r => [r.id, r]));
  ok(seq[INSURANCE] && seq[INSURANCE].date === '2026-10-28' && seq[INSURANCE].need === 600,
    'funding sequence keeps home insurance: 600 on 2026-10-28');
  ok(seq[TAX] && seq[TAX].date === '2026-10-30' && seq[TAX].need === 900,
    'funding sequence keeps property tax: 900 on 2026-10-30');
}

console.log(`\n${checks} checks passed`);
