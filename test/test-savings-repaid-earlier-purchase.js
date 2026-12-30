'use strict';
/* Money that leaves Bills lowers Surplus once (the owner's rule; the lead's decision of Dec 30 on #2787). A purchase on a card came off in its own period.
 * Savings repays the card, so that money never left Bills. What Bills later sends beyond everything the card is owed is that money first; only the rest is
 * new. By hand: pay 1,000, Budget 150: 100 from Weekly and 50 on the card in October, only the 100 in the next period. Bills then sends 100: 50 of them came
 * off in October, 50 are new. Running 1,000 - 150 - 50 = 800, finished 1,000 - 100 - 50 = 850. Taking the whole 100 off (750, 800) counts the 50 twice.
 * Not so for a gift: its goal paid it and no Budget took it off. And a purchase returned to another card is still owed whole on its own: paying it comes off.
 * Page running, page finished, the save of a refresh and the timer's. Invented households. `node test/test-savings-repaid-earlier-purchase.js` */
const assert = require('node:assert/strict');
const { test } = require('node:test');
const { food, gift, sent, figures, row, BILLS, SAVINGS, CARD } = require('./test-savings-gift-repaid-before-bills');
const OTHER = 'cashback';
const usual = { income: 1000, budget: 150, spent: 100 }, minimum = (amount, date) => ({ ...usual, minimum: { date, amount } });
const bought = food('2026-10-19'), repaid = sent('2026-10-21', 50, SAVINGS), pending = rows => rows.map(tx => ({ ...tx, pending: true }));
const shop = (date, amount, card = CARD) => row(date, card, amount, 'Invented shop', { category: 'Groceries' });
// 100 bought on this card, 40 of it back on another one: the ledger's group of the two, its parent holding the net 60 on no account.
const PARENT = 7001, pair = [[880001, CARD, 100, '2026-10-25'], [880002, OTHER, -40, '2026-10-26']];
const group = [...pair.map(([id, card, amount, date]) => ({ ...shop(date, amount, card), id, raw: { group_parent_id: PARENT } })),
  { ...shop('2026-10-26', 0), id: PARENT, raw: { amount: '60.00', is_group_parent: true, plaid_account_id: null, manual_account_id: null,
    children: pair.map(([id, card]) => ({ id, plaid_account_id: card === CARD ? 9101 : 9102, manual_account_id: null, group_parent_id: PARENT })) } }];
const all = (running, finished) => [running, finished, finished, finished];
const CASES = [
  // what, rows, options, period, [running, finished, refresh save, timer save]
  ['Savings repaid it before payday', [bought, ...repaid, ...sent('2026-10-24', 100, BILLS)], usual, 1, all(800, 850)],
  ['Savings repaid it in the new period, before Bills', [bought, ...sent('2026-10-23', 50, SAVINGS), ...sent('2026-10-24', 100, BILLS)], usual, 1, all(800, 850)],
  ['Savings repaid it in the new period, after Bills', [bought, ...sent('2026-10-24', 100, BILLS), ...sent('2026-10-26', 50, SAVINGS)], usual, 1, all(800, 850)],
  ['Savings repaid 20 of it', [bought, ...sent('2026-10-21', 20, SAVINGS), ...sent('2026-10-24', 100, BILLS)], usual, 1, all(800, 850)],
  ['the payment from Savings is pending', [bought, ...pending(repaid), ...sent('2026-10-24', 100, BILLS)], usual, 1, all(800, 850)],
  ['Savings sent 30 more than the purchase', [bought, ...sent('2026-10-21', 80, SAVINGS), ...sent('2026-10-24', 100, BILLS)], usual, 1, all(800, 850)],
  ['Bills sends 30, then 40', [bought, ...repaid, ...sent('2026-10-24', 30, BILLS), ...sent('2026-10-26', 40, BILLS)], usual, 1, all(830, 880)],
  ['Bills sends it two periods later', [bought, ...repaid, ...sent('2026-11-07', 100, BILLS)], usual, 2, all(800, 850)],
  // The 50 are used up by the first payment: the second is new, whole. 1,000 - 100 - 50.
  ['Bills sends 50 in each of the next two periods', [bought, ...repaid, ...sent('2026-10-24', 50, BILLS), ...sent('2026-11-07', 50, BILLS)], usual, 2, all(800, 850)],
  // The new purchase of 60 is repaid first: spent 160, and Bills sent 130, so 130 - 60 - 50 = 20 are new.
  ['a new purchase beside it', [bought, ...repaid, shop('2026-10-24', 60), ...sent('2026-10-26', 130, BILLS)], usual, 1, all(820, 820)],
  // A gift. Savings repaid it, Bills sends 100: all of it is new. 1,000 - 150 - 100 (A17 of #2520), finished 1,000 - 100 - 100.
  ['a gift, repaid by Savings', [gift('2026-10-19', 80), ...sent('2026-10-21', 80, SAVINGS), ...sent('2026-10-24', 100, BILLS)], usual, 1, all(750, 800)],
  ['the same, a minimum of 40 in the 100', [gift('2026-10-19', 80), ...sent('2026-10-21', 80, SAVINGS), ...sent('2026-10-24', 100, BILLS)], minimum(40, '2026-10-30'), 1, all(750, 800)],
  // A return on another card, in the ledger's own group: 100 bought, 40 back there, spent 60. The card is still owed the 100.
  // Bills sends exactly that: 40 beyond what the Budget holds, and they come off, though 50 of October never left Bills. 1,000 - 160 - 40.
  ['a return on another card, the card repaid whole', [bought, ...repaid, ...group, ...sent('2026-10-28', 100, BILLS)], usual, 1, all(800, 800)],
  // 170: 70 beyond the 100 still owed, 50 of them came off in October, 20 are new.
  ['the same, Bills sends 70 more', [bought, ...repaid, ...group, ...sent('2026-10-28', 170, BILLS)], usual, 1, all(780, 780)],
];

for (const [what, rows, options, period, right] of CASES) test(what, async () => {
  assert.deepEqual(await figures(rows, options, period), right, 'running page, finished page, refresh save, timer save');
});
