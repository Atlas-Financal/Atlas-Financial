'use strict';
/* CROSS-1 (REL-01, CARD-08; Amendments 3.1-1, 3.3, 3.8): a card whose feed says nothing today reads as it would on a working day with the
 * same known rows. It holds the larger of its known charges and its known minimum, never both and never its whole balance, and it
 * blanks no other figure. By hand: 1,000 - 150 (Budget) - 25 (Travel Visa minimum) = 825; cash paid beyond the purchases lowers it (3.11).
 * `node test/test-silent-card-reads-as-working.js`
 */
const assert = require('node:assert/strict');
const { figures } = require('./lib/silent-card-world');
let checks = 0;
const eq = (got, want, label) => { assert.deepEqual(got, want, label); checks++; console.log('  PASS  ' + label); };
const D = '2026-09-19', FIRST = '2026-09-18', TFR = { payee: 'AB123 TFR-TO C/C' };
const NAMED = { ...TFR, notes: 'card payment: TD Cash Back Visa' }, RECEIPT = { payee: 'PAYMENT - THANK YOU' };
const buy = (amount, more) => ['card2', amount, FIRST, 'purchase', more || {}];
const paid = (amount, date = D) => [['bills', amount, date, 'cash', NAMED], ['card2', -amount, date, 'credit', RECEIPT]];
const BACK = { payee: 'PAYMENT REVERSED', original_name: 'PAYMENT REVERSED' };
const sentBack = more => [...paid(40, FIRST), ['bills', -40, D, 'cash', { payee: 'PAYMENT REVERSED' }], ['card2', 40, D, 'credit', more]];
const INTEREST = { payee: 'INTEREST CHARGES', category_name: 'Interest' };

// name, world, [Surplus, Balance After Deductions, what the card holds]. Cash paid beyond the purchases and minimum shows on that card (3.11).
for (const [name, spec, want] of [
  ['nothing on the card, 380 carried', {}, [825, 825, 0]],
  ['30 bought, inside the Budget', { rows: [buy(30)] }, [825, 825, 0]],
  ['200 bought, 50 over the Budget', { rows: [buy(90), buy(110)] }, [775, 775, 0]],
  ['interest 12, in no Budget line', { rows: [buy(12, INTEREST)] }, [813, 813, 12]],
  ['minimum 25', { minimum: 25 }, [800, 800, 25]],
  ['minimum 25, 10 bought: the other 15', { minimum: 25, rows: [buy(10)] }, [810, 810, 15]],
  ['minimum 25, 30 bought: the larger, never both', { minimum: 25, rows: [buy(30)] }, [825, 825, 0]],
  ['minimum 25, 30 bought, 10 given back', { minimum: 25, rows: [buy(30), ['card2', -10, D, 'refund', {}]] }, [820, 820, 5]],
  ['50 over its limit', { balance: 1050, limit: 1000 }, [775, 775, 50]],
  ['40 paid, nothing bought: the cash has left Bills', { rows: paid(40) }, [785, 785, 40]],
  ['40 paid, seen on the paying side only', { rows: [['bills', 40, D, 'cash', NAMED]] }, [785, 785, 40]],
  ['30 bought, 40 paid: 10 beyond the purchase', { rows: [buy(30), ...paid(40)] }, [815, 815, 10]],
  ['30 bought, 20 paid', { rows: [buy(30), ...paid(20)] }, [825, 825, 0]],
  ['nobody ever read its balance, 30 bought', { balance: null, rows: [buy(30)] }, [825, 825, 0]],
  ['40 paid and sent back, in the bank\'s own words', { rows: sentBack(BACK) }, [825, 825, 0]],
  ['40 paid and sent back, only the card\'s own row is in conflict: the 40 is back in Bills', { rows: sentBack({ ...BACK, parent_id: 777 }) }, [825, 825, 0]],
  ['a card with no feed at all, 2,100 carried', { id: 'triangle', balance: 2100 }, [825, 825, 0]],
]) {
  const working = figures(spec, 'working');
  eq([working.surplus, working.balance, working.hold], want, name + ': the working day');
  for (const feed of ['missing', 'failed']) {
    const { trust, ...silent } = figures(spec, feed), { trust: _, ...same } = working;
    eq(silent, same, name + ': the same figures with the feed ' + feed);
    eq(trust, 'estimated', name + ': an estimate while the feed is ' + feed);
  }
}

// P3 (Amendment 3.3, decision 4): 40 left Savings for a card and nobody named which. On a silent day nothing says what may be spent.
const unnamed = { rows: [['savings', 40, D, 'cash', TFR], ['card2', -40, D, 'credit', RECEIPT]] };
eq([figures(unnamed, 'working').now], [325], 'a payment nobody named, every feed working: as before');
for (const feed of ['missing', 'failed']) {
  const f = figures(unnamed, feed);
  eq([f.surplus, f.balance, f.now, f.weeklyCap], [825, 825, null, null], 'a payment nobody named, feed ' + feed + ': the plan stands, available now is withheld');
}
console.log(`\n${checks} checks passed`);
