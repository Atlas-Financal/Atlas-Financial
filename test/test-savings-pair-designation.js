'use strict';
// #1798: the private-settings designation for the two approved Savings pairs.
// All identities, dates and amounts are invented. The shape: a tag link may carry
// `savingsPair: true`; nothing else may. The Bills-side proof (six invented cases) lives in
// test/ledger-simulator/savings-pair-designation.js; this suite proves the settings
// shape, the effective window, the exact-ID rule and that the flag never reaches the packet.
const assert = require('node:assert/strict');
const O = require('../scripts/provider-observe');
const H = require('./acceptance/harness');
const { fixture, observe, link } = require('./test-savings-link-foundation');
const { proveSavingsPairDesignation } = require('./ledger-simulator/savings-pair-designation');

function invalid(mutate) {
  const x = fixture();
  mutate(x.map.savingsLinks.links);
  assert.throws(() => observe(x), error => /savings-links-invalid/.test(String(error && error.message || error)));
}

// Shape: only the literal true, only on an exact-tag link.
{
  const x = fixture();
  x.map.savingsLinks.links = [{ ...link('tag'), savingsPair: true }];
  const packet = observe(x);
  assert.equal(packet.savingsLinks.links.length, 1, 'a designated tag link is an ordinary link');
  assert.doesNotMatch(JSON.stringify(packet), /savingsPair/, 'the designation never reaches the sanitized packet');
  assert(O.currentPeriodActualsLooksSanitized(packet));
  assert.equal(packet.savingsLinks.evidence.length, 1, 'with no Bills overlap the payment is ordinary Savings evidence');
  assert.equal(packet.savingsLinks.evidence[0].state, 'posted');
}
invalid(links => { links[0] = { ...link('category'), savingsPair: true }; });
for (const bad of [false, 'true', 1, null, {}]) invalid(links => { links[1] = { ...link('tag'), savingsPair: bad }; });
invalid(links => { links[1] = { ...link('tag'), savingsPair: true, designated: true }; });

// Exact ID and window: a payment before the link's window, or on a different tag ID, keeps its Bills settlement.
function overlap(txDate, tagIds) {
  H.resetCaptures();
  const w = H.baseWorld('2026-10-14');
  w.savingsPool = true;
  w.tags = [{ id: 72101, name: 'Invented item' }, { id: 72199, name: 'Invented item' }];
  w.commitments = [{ id: 'kite', date: '2026-11-20', label: 'Invented kite', amount: 300, confidence: 'confirmed', sinkingFund: true }];
  w.links = [{ tagId: 72101, goalRef: { kind: 'commitment', id: 'kite' }, occurrenceDate: '2026-11-20',
    effectiveFrom: '2026-10-10', effectiveThrough: '2026-12-31', savingsPair: true }];
  w.bills = [{ id: 'kiln', label: 'Invented kiln', payee: 'Invented kiln', amount: 31.25, frequency: 'monthly', day: 12,
    confidence: 'confirmed', rule: { postingDateRule: 'due-or-up-to-two-days-after' } }];
  w.transactions = [
    H.lm({ date: '2026-10-09', amount: -1400, category: 'Payroll', account: 'chequing-a', payee: 'Invented employer' }),
    H.lm({ date: txDate, amount: 31.25, category: 'Utilities', account: 'chequing-a', payee: 'Invented kiln', tagIds }),
  ];
  w.amountHistory = { transactions: w.transactions };
  const result = H.dataOf(w);
  assert.ifError(result.error);
  return result.packet;
}
const billSettled = packet => packet.representedActuals.some(row => row.id === 'kiln');
assert.equal(billSettled(overlap('2026-10-12', [72101])), false, 'inside the window with the exact tag: kept out of Bills');
assert.equal(billSettled(overlap('2026-10-12', [72199])), true, 'the same name on a different tag ID stays in Bills');
assert.equal(billSettled(overlap('2026-10-12', [])), true, 'no tag stays in Bills');
{
  const early = overlap('2026-10-09', [72101]);
  assert.equal(early.savingsLinks.evidence.every(row => row.state !== 'posted'), true, 'before the window: no Savings evidence');
}

proveSavingsPairDesignation().then(() => console.log('savings pair designation: ok'), error => {
  console.error(error);
  process.exit(1);
});
