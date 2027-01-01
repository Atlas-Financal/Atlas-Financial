'use strict';

// #2414 (Dot's FINISH, #2307 7600690715). When every goal on the Current Savings roster is explicitly owner-closed, with exactly one
// matching owner-paid detail each and nothing unpaid, the card shows its existing Balance (same reported stock, same date context,
// same trust word) and nothing more. Unallocated, saved and needed stay unpublished, the broader all-due state is not set, and the
// assistant packet, Next, history and allocation do not move. Only the cards of later periods carry a balance of their own (amendment
// 3.31). Invented data only; the expected Balance is the invented reported Savings stock (261.01 on the invented opening), not computed
// by the code under test.
const assert = require('node:assert/strict');
const Memory = require('../../scripts/server-observation-memory');
const Packet = require('../../scripts/assistant-packet');
const { loadStackPage } = require('../lib/budget-page-harness');
const { walk } = require('../lib/served-visibility');
const { build } = require('./habits');
const { providerId, date } = require('./household');
const { update } = require('./savings-item-remaining');
const { cardPurchase } = require('./savings-item-remaining-fixture');

const REPORTED_STOCK = 261.01;
const close = ids => input => { input.data.plan.commitments.forEach(c => { if (ids.includes(c.id)) c.settledOn = date(1); }); };
const closeBoth = close(['kite', 'loom']);
const noGoals = input => { input.data.plan.commitments.forEach(c => { c.sinkingFund = false; }); };
const unpool = input => { for (const pool of input.data.plan.savingsEarmarks.pools) pool.goalRefs = []; };
const markPending = input => { for (const row of input.payload.transactions) if ((row.tag_ids || []).includes(72101)) row.is_pending = true; };
const omitCoverageRule = input => { delete input.data.plan.cardPurchaseCoverage; };
const reportedAt = (day, value) => input => {
  const pool = input.payload.plaid_accounts.find(row => row.id === providerId('pool'));
  pool.balance = value.toFixed(2);
  for (const row of input.data.plan.savingsPoolObservation.accounts) row.value = row.accountId === 'savings' ? value : 0;
  input.data.plan.savingsPoolObservation.asOf = date(day);
  for (const key of ['balance_last_update', 'last_update', 'balance_as_of']) if (pool[key] !== undefined) pool[key] = date(day) + 'T12:00:00Z';
};
function debit(day, cents) {
  const event = build(37, 'savings-card', day), ids = new Set(event.purchases[0].ids);
  for (const row of event.rows) if (ids.has(row.id)) Object.assign(row, { key: 'pool', cents, tags: [72101] });
  event.entries = event.entries.map(entry => ids.has(entry.id) ? { ...entry, key: 'pool', cents } : entry);
  event.purchases = event.purchases.map(row => ({ ...row, versions: row.versions.map(v => ({ ...v, cents })) }));
  return event;
}

async function read(event, day, ...edits) {
  const data = await update(Memory.create(), event, day, 29000, 120, input => edits.forEach(edit => edit(input)));
  return page(data);
}
async function page(data) {
  const p = await loadStackPage({ data });
  assert.equal(p.status(), 'rendered');
  const views = p.context().recommendation.payPeriodViews;
  const current = views.find(v => v.timelineRole === 'current').stackSummary.savings;
  const text = walk(p.blockHtml('cards')).text.replace(/\s+/g, ' ');
  return { data, p, views, current, totals: current.totals, text, savingsText: (text.match(/Savings.*?(Bills account|$)/) || [''])[0] };
}
const noAmounts = (r, why) => {
  assert.equal(r.totals.saved, null, why + ': saved stays unpublished');
  assert.equal(r.totals.needed, null, why + ': needed stays unpublished');
  assert.equal(r.totals.unallocated, null, why + ': Unallocated stays unpublished');
  assert.equal(r.totals.trust, 'unavailable', why + ': the funding total stays unavailable');
  assert.doesNotMatch(r.savingsText, /Unallocated/, why + ': no Unallocated row on the card: ' + r.savingsText);
};

async function proveSavingsBalanceOwnerClosed() {
  // 1. Both goals owner-closed: the Balance head prints with the reported stock's own trust; nothing else is published.
  const both = await read(cardPurchase(), 13, closeBoth);
  assert.equal(both.current.items.length, 0, 'nothing is left to pour');
  assert.equal(both.current.details.filter(d => d.ownerPaid).length, 2, 'two owner-paid details');
  assert.equal(both.totals.balance, REPORTED_STOCK, 'the invented reported Savings stock');
  assert.equal(both.totals.balanceHeadTrust, 'calculated', 'a current reading is calculated');
  noAmounts(both, 'both closed');
  assert.match(both.savingsText, /Savings \| Balance \| \$261\b/, 'the card prints the Balance head: ' + both.savingsText);
  assert.deepEqual(both.totals.reasons, both.totals.reasons.filter(r => typeof r === 'string'));
  // The same stock the existing path publishes: one goal owner-closed, the other finished by its date (the existing all-due state).
  const mixed = await read(cardPurchase(), 13, close(['loom']));
  assert.equal(mixed.totals.balance, both.totals.balance, 'same independently qualified Balance as the existing path');

  // 2. A dated reading keeps its date context: the trust word is estimated and Unallocated stays unpublished.
  const dated = await read(cardPurchase(), 13, closeBoth, reportedAt(9, 290));
  assert.equal(dated.totals.balance, 290, 'invented older reading');
  assert.equal(dated.totals.balanceHeadTrust, 'estimated', 'a dated reading is estimated, never promoted');
  noAmounts(dated, 'dated reading');

  // 3. Not every goal closed: nothing new is published (one closed + one open; none closed; empty roster).
  const oneOpen = await read(cardPurchase(), 13, close(['kite']));
  assert.equal(oneOpen.totals.balanceHeadTrust, undefined, 'one open goal: no Balance head');
  assert.notEqual(oneOpen.totals.saved, null, 'one open goal: the usual saved / needed head is unchanged');
  const none = await read(cardPurchase(), 13);
  assert.equal(none.totals.balanceHeadTrust, undefined, 'no closed goal: no Balance head');
  const empty = await read(cardPurchase(), 13, noGoals);
  assert.equal(empty.totals.balanceHeadTrust, undefined, 'empty roster: no Balance head');
  assert.doesNotMatch(empty.savingsText, /Balance \| \$/, 'empty roster prints no Balance');

  // 4. The reported stock is unavailable: no Balance head and no number.
  const dataNoStock = await update(Memory.create(), cardPurchase(), 13, 29000, 120, input => closeBoth(input));
  delete dataNoStock.plan.savingsPoolObservation;
  const unavailable = await page(dataNoStock);
  assert.equal(unavailable.totals.balance, null, 'unavailable stock: no Balance');
  assert.equal(unavailable.totals.balanceHeadTrust, undefined, 'unavailable stock: no Balance head');
  assert.doesNotMatch(unavailable.savingsText, /Balance \| \$/, 'unavailable stock prints no Balance number');

  // 5. Next and the captured history do not get the head. A later period's card (amendment 3.31) stands on what Savings holds on its
  // first day: the reported 261.01 and each Surplus until then. No goal is left to fund, so all of it is Unallocated.
  //   261.01 + 1,350.56 (Oct 9) + 1,529.51 (Oct 23) = 3,141.08; + 1,319.45 = 4,460.53; + 1,529.51 = 5,990.04; + 1,450.42 = 7,440.46
  for (const view of both.views.filter(v => v.timelineRole === 'next' || v.timelineRole === 'past')) {
    assert.equal(view.stackSummary?.savings?.totals?.balanceHeadTrust, undefined, 'Next / history: no Balance head');
  }
  const ahead = Array.from(both.views).filter(v => v.timelineRole === 'future');
  assert.deepEqual(Array.from(both.views).filter(v => v.timelineRole !== 'past').map(v => v.stackSummary.surplus.amount),
    [1350.56, 1529.51, 1319.45, 1529.51, 1450.42, 1398.54], 'the Surplus of each period from the current one on');
  assert.deepEqual(ahead.map(v => { const { items, totals } = v.stackSummary.savings;
    return [v.start, items.length, totals.balance, totals.unallocated, totals.balanceHeadTrust]; }), [
    ['2026-11-06', 0, 3141.08, 3141.08, 'estimated'], ['2026-11-20', 0, 4460.53, 4460.53, 'estimated'],
    ['2026-12-04', 0, 5990.04, 5990.04, 'estimated'], ['2026-12-18', 0, 7440.46, 7440.46, 'estimated'],
  ], 'later periods: the projected balance, all of it unallocated');

  // 6. A roster row paid by a linked settlement, not owner-closed, never qualifies.
  const settled = await settlementPaid();
  assert.equal(settled.totals.balance, 119, 'invented balance on the settlement fixture');
  assert.equal(settled.totals.balanceHeadTrust, undefined, 'a settlement-paid roster is not owner-closed: no Balance head');

  // 7. The six debit shapes: with both goals closed, Unallocated is unpublished in the totals and absent from the rendered card.
  const shapes = [
    ['card purchase paid after the reading', cardPurchase(), 5, reportedAt(2, 290)],
    ['same-day card payment', cardPurchase(), 5, reportedAt(3, 290), unpool],
    ['tagged debit after the reading', debit(5, 8000), 6, reportedAt(4, 290), unpool],
    ['tagged debit already in the reading', debit(5, 8000), 8, reportedAt(7, 290), unpool],
    ['pending tagged debit', debit(5, 8000), 6, reportedAt(4, 290), unpool, markPending],
    ['missing allocations (coverage rule omitted)', cardPurchase(), 5, reportedAt(2, 290), unpool, omitCoverageRule],
  ];
  for (const [name, event, day, ...edits] of shapes) {
    const r = await read(event, day, closeBoth, ...edits);
    noAmounts(r, name);
  }

  // 8. The assistant packet publishes none of it.
  const packet = Packet.buildPacket({ data: both.data, periods: null, env: {}, questionsMarkdown: '' }).forecast;
  assert.doesNotMatch(JSON.stringify({ s: packet.savingsStatus, i: packet.savingsItems }), /balanceHeadTrust/, 'the packet has no Balance-head field');
}

// One roster row is paid by a linked settlement (not owner-closed): the gate refuses although nothing is unpaid and a Balance exists.
async function settlementPaid() {
  const fx = require('../fixtures/savings-daily-allocation-contract');
  const { policy } = require('../fixtures/chronological-savings-data');
  const day = '2026-10-07';
  const x = policy(fx.advance(fx.fixture(), day));
  x.plan.savingsEarmarks.pools[0].goalRefs = [{ kind: 'commitment', id: 'near' }];
  x.plan.commitments[1].date = '2026-11-10';
  x.plan.bills = x.plan.bills.filter(b => b.id !== 'home-cost');
  x.plan.savingsEarmarks.pools[1].goalRefs = [];
  x.plan.commitments.forEach(c => { if (c.id !== 'near') c.settledOn = '2026-10-02'; });
  const eff = { commitments: [{ goalId: 'commitment:near', links: [{ operationId: 'operation-' + '1'.repeat(32), txRef: 'tx-' + '1'.repeat(32),
    evidenceDigest: 'a'.repeat(64), effectiveDate: day, asOf: day, assignedCents: 6000, reversals: [] }] }] };
  const data = { plan: x.plan, debts: [], meta: { asOf: day }, settlementEvidenceStatus: { status: 'qualified' }, settlementEvidence: eff };
  data.periodHistory = [{ schema: 'atlas-private-period-history-projection/v1', capturedAt: '2026-10-04T18:00:00Z',
    content: { kind: 'closing', period: { start: '2026-09-18', end: '2026-10-01', timezone: 'America/Vancouver' },
      publication: { balanceAfterDeductions: 42, balanceAfterDeductionsTrust: 'calculated' } } }];
  const p = await loadStackPage({ data, periods: { periods: {} } });
  assert.equal(p.status(), 'rendered');
  const funding = p.context().recommendation.savingsFunding;
  assert.ok(funding.rows.length > 0 && funding.rows.every(row => row.paymentStatus === 'paid'), 'every roster row is paid');
  assert.ok(funding.rows.some(row => row.paymentSource !== 'owner-confirmed'), 'one is not owner-confirmed');
  const sv = p.context().recommendation.payPeriodViews.find(v => v.timelineRole === 'current').stackSummary.savings;
  assert.equal(sv.items.length, 0, 'nothing unpaid is left');
  return { totals: sv.totals };
}

module.exports = { proveSavingsBalanceOwnerClosed };
if (require.main === module) proveSavingsBalanceOwnerClosed().then(() => console.log('PASS owner-closed Savings roster shows Balance only'), error => { console.error(error); process.exitCode = 1; });
