'use strict';
// Savings lens items publish their true trust word (owner decision, Dale,
// 2026-11-08: "Yes, fix both"). Forecast's savings lenses ('today' and
// 'payday') used to relabel a calculated backing requirement as 'confirmed',
// so a calculated figure reached the page as owner-confirmed. The published
// lens confidence is now the backing item's trust, verbatim. (The previous
// page's payday and today panels, which printed that cost without a trust
// label, were removed with that page, C1 S7.)
// Ledger and amounts are the invented savings-future-closing fixture.
const test = require('node:test'), assert = require('node:assert/strict');
const path = require('node:path');
const root = process.env.ATLAS_TEST_APP_ROOT || path.resolve(__dirname, '..');
const F = require(path.join(root, 'public/forecast'));
const input = require('./fixtures/savings-future-closing-data');

const TRUST = ['calculated', 'estimated', 'unknown'];

function advice(mutate) {
  const x = input();
  x.plan.income.push({ id: 'p0', label: 'Invented current receipt', frequency: 'once',
    date: '2026-10-09', amount: 400, confidence: 'confirmed' });
  if (mutate) mutate(x);
  return { x, a: F.recommend(x.plan, x.asOf, { ...x.opts, weeklyVariable: 0, debts: [] }) };
}

// Every lens row Forecast publishes, on the sealed packet and on each period
// publication the page can select.
function lensRows(a) {
  const packets = [a.savingsFunding, ...(a.savingsFunding.periodViews || []).map(view =>
    F.savingsFundingPublication(a.savingsFunding, { asOf: a.savingsFunding.asOf, advice: a, periodId: view.id }))];
  const rows = [];
  for (const packet of packets.filter(Boolean)) for (const lens of packet.lenses || []) {
    for (const item of lens.items || []) rows.push({ lens: lens.key, kind: 'item', item, backing: packet.backing });
    for (const item of lens.unscheduled || []) rows.push({ lens: lens.key, kind: 'unscheduled', item, backing: packet.backing });
  }
  return rows;
}

test('a calculated backing requirement publishes confidence "calculated" in both lenses', () => {
  const { a } = advice();
  const calculated = a.savingsFunding.backing.items.filter(item => item.trust === 'calculated');
  assert.ok(calculated.length >= 1, 'fixture: at least one calculated backing requirement');
  for (const key of ['today', 'payday']) {
    const lens = a.savingsFunding.lenses.find(row => row.key === key);
    assert.ok(lens, `${key} lens is published`);
    for (const source of calculated) {
      const item = lens.items.find(row => row.id === source.key);
      assert.ok(item, `${key}: ${source.key} is published once`);
      assert.equal(item.confidence, 'calculated', `${key}: ${source.key} keeps its calculated trust word`);
    }
  }
});

test('no savings-lens path emits "confirmed"; every lens row carries its backing trust verbatim', () => {
  for (const [label, mutate] of [
    ['as published', null],
    ['estimated source', x => { for (const c of x.plan.commitments || []) c.confidence = 'estimated'; }],
  ]) {
    const { a } = advice(mutate);
    const rows = lensRows(a);
    assert.ok(rows.length >= 2, `${label}: fixture publishes lens rows`);
    for (const { lens, kind, item, backing } of rows) {
      assert.notEqual(item.confidence, 'confirmed', `${label} ${lens} ${kind} ${item.id}: never relabelled owner-confirmed`);
      assert.ok(TRUST.includes(item.confidence), `${label} ${lens} ${kind} ${item.id}: closed trust word (${item.confidence})`);
      if (kind === 'item') {
        const source = backing.items.find(row => row.key === item.id);
        assert.ok(source, `${label} ${lens} ${item.id}: backed by a published requirement`);
        assert.equal(item.confidence, source.trust, `${label} ${lens} ${item.id}: verbatim backing trust`);
      }
    }
    if (label === 'estimated source')
      assert.ok(rows.some(row => row.item.confidence === 'estimated'), 'estimated source stays estimated in the lens');
  }
});
