'use strict';
/* LEDGER A item 3 (Grok Bot, rule 17; lead option A, 2026-11-16): a refund nets
 * against its purchase's category only when the ledger links them. Lunch Money
 * groups the purchase and refund under a parent. Proved posted members count
 * once; a positive parent-only net keeps the #2048 reading, but a negative
 * parent-only net cannot prove an original purchase (#2374).
 * A standalone refund is unlinked: it never nets into its category or
 * into Other spending, and it is listed on its own ("Refunds not linked").
 * A refund in a hidden category stays hidden with its category, a pending
 * refund is not listed, and an unlinked refund still never settles expected
 * income (#927).
 *
 * Path: invented raw Lunch Money payload -> scripts/live-plan.js (acceptance
 * harness) -> packet -> selected Stack period and category sheet.
 * The old page's printed standalone line (C1 OPEN item) went with that page; the Stack page prints no such line, so
 * the published standalone total, count and members are asserted here on Forecast's own figure.
 * Every expected value is hand-written. Invented numbers only.
 *
 * `node test/test-refund-unlinked-own-line.js`
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const { loadRefundPeriod, assertRefundCategory } = require('./lib/stack-refund-period');
const H = require('./acceptance/harness.js');

const ok = (condition, label, detail = '') => assert.ok(condition, label + (detail ? ' — ' + detail : ''));
const near = (a, b) => typeof a === 'number' && Math.abs(a - b) < 0.005;

const payroll = () => H.lm({ date: '2026-10-09', amount: -1400, category: 'Payroll', account: 'chequing-a', payee: 'Invented employer' });
async function run(txs) {
  const w = H.baseWorld();
  w.categories.push({ id: 120, name: 'Hidden things', exclude_from_budget: true });
  w.transactions = [payroll(), ...txs];
  H.resetCaptures();
  const r = H.dataOf(w);
  if (r.error) throw r.error;
  const stack = await loadRefundPeriod(r.data);
  return { ...stack, packet: r.packet };
}
const buy = (amount, category = 'Restaurants') => H.lm({ date: '2026-10-10', amount, category, payee: 'Invented diner' });
const refund = (amount, category = 'Restaurants', raw) => H.lm({ date: '2026-10-12', amount: -amount, category, payee: 'Invented diner', raw });
let nextGroup = 880300;
const linkedPair = (purchase, credit, category = 'Restaurants') => {
  const id = nextGroup++;
  return [
    H.lm({ date: '2026-10-12', amount: purchase - credit, category, raw: { id, is_group_parent: true } }),
    H.lm({ date: '2026-10-10', amount: purchase, category, payee: 'Invented diner', raw: { parent_id: id } }),
    refund(credit, category, { parent_id: id }),
  ];
};

test('A standalone refund nets into its category and raises Surplus', async () => {
  // RE-POINT: ruling Dec 19 (not a fault: under the Dec 17 ruling a refund raises Surplus);
  // M1: it raises Surplus by its amount. This pinned 60 (no netting) before. Hand: 60 - 25 = 35.
  const s = await run([buy(60), refund(25)]);
  ok(s.category('restaurants') && near(s.category('restaurants').spent, 35), 'Restaurants spent nets to 60 - 25 = 35',
    String(s.category('restaurants') && s.category('restaurants').spent));
  assertRefundCategory(s, 'restaurants', {
    spent: 35, headline: '$35', transactions: [['Invented diner', '−$25'], ['Invented diner', '$60']],
  });
  const other = (s.period.householdBudget || []).find(b => b && b.otherSpending);
  ok(!other || !(other.recon || []).some(t => t.amount === -25), 'the refund is not in Other spending');
  ok(!s.period.unlinkedRefunds, 'nothing is listed as a separate unlinked refund any more');
  // The category's own list of lines (hand): the 60 purchase and the -25 refund, nothing else, and the other category is untouched.
  assert.deepEqual(Array.from(s.category('restaurants').recon || [], t => t.amount).sort((a, b) => a - b), [-25, 60], 'the Restaurants list holds exactly the refund and the purchase');
  ok(s.category('groceries') && s.category('groceries').spent === 0, 'Groceries is untouched');
});

test('A standalone refund larger than the category spending never pushes Spent below zero or raises Surplus', async () => {
  // Floor: public/forecast-ledger-reading.js:1316. Hand: Restaurants 20 spent, a standalone refund of 50 can return only the 20 that was
  // spent, so Spent = max(0, 20 - 50) = 0 (never -30). Surplus must equal the world where the refund is exactly 20, and must not be
  // above the world with no purchase and no refund at all: a refund raises Surplus by what it undoes, never more.
  const big = await run([buy(20), refund(50)]);
  const exact = await run([buy(20), refund(20)]);
  const none = await run([]);
  ok(big.category('restaurants') && big.category('restaurants').spent === 0, 'Restaurants spent is 0, not below zero',
    String(big.category('restaurants') && big.category('restaurants').spent));
  ok(exact.category('restaurants') && exact.category('restaurants').spent === 0, 'control: a refund of exactly the 20 also leaves 0');
  const surplus = x => x.period.stackSummary.surplus.amount;
  ok(typeof surplus(none) === 'number', 'control: the no-spending world publishes a Surplus number');
  ok(surplus(big) === surplus(exact) && surplus(big) <= surplus(none), 'Surplus is the same as the exact-refund world and not above the no-spending world',
    JSON.stringify([surplus(big), surplus(exact), surplus(none)]));
  // The sheet lists the 20 purchase and only the 20 of the refund that undoes it (the lines sum to the printed 0).
  assertRefundCategory(big, 'restaurants', { spent: 0, headline: '$0', transactions: [['Invented diner', '−$20'], ['Invented diner', '$20']] });
});

test('A ledger-linked refund with a proved original nets as before', async () => {
  const s = await run(linkedPair(60, 25));
  ok(s.category('restaurants') && near(s.category('restaurants').spent, 35), 'Restaurants spent 60 − 25 = 35',
    String(s.category('restaurants') && s.category('restaurants').spent));
  assertRefundCategory(s, 'restaurants', {
    spent: 35, headline: '$35', transactions: [['Invented diner', '−$25'], ['Invented diner', '$60']],
  });
  ok(!s.period.unlinkedRefunds, 'nothing is listed as unlinked');

  const cents = await run(linkedPair(60.49, 25.19));
  assertRefundCategory(cents, 'restaurants', {
    spent: 35.30, headline: '$35', transactions: [['Invented diner', '−$25.19'], ['Invented diner', '$60.49']],
  });
});

test('A grouped pair counts once, as the group-parent row, never parent plus child (Grok Bot condition 1)', async () => {
  // #2374: an unsupported negative parent-only net cannot reduce known spend.
  const parentOnly = await run([buy(60), refund(25, 'Restaurants', { is_group_parent: true, id: 880100 })]);
  assert.equal(parentOnly.category('restaurants').spent, 60);
  assert.equal(parentOnly.period.unlinkedRefunds.total, 25);
  assert.equal(parentOnly.category('restaurants').groupsToConfirm.length, 1);
  // With the members present, never count the parent alongside them.
  const both = await run([H.lm({ date: '2026-10-12', amount: 35, category: 'Restaurants', payee: 'Invented diner', raw: { is_group_parent: true, id: 880200 } }),
    H.lm({ date: '2026-10-12', amount: 60, category: 'Restaurants', payee: 'Invented diner', raw: { id: 880201, parent_id: 880200 } }),
    H.lm({ date: '2026-10-12', amount: -25, category: 'Restaurants', payee: 'Invented diner', raw: { id: 880202, parent_id: 880200 } })]);
  ok(both.packet.transactionCoverage === 'complete', 'positive control: a consistent parent and members keep coverage complete');
  ok(near(both.category('restaurants') && both.category('restaurants').spent, 35)
    && !both.period.unlinkedRefunds,
  'parent plus members: the parent (35) is not counted; the members count once, net 35, and the refund member is not listed as unlinked',
  JSON.stringify({ spent: both.category('restaurants') && both.category('restaurants').spent, unlinked: both.period.unlinkedRefunds && both.period.unlinkedRefunds.total }));
});

test('A hidden unbudgeted category, pending and unidentified refunds are not listed', async () => {
  // H.lm resolves names against the base catalog. Use the id for this additional category.
  const hidden = await run([refund(9, 120)]);
  ok(hidden.packet.transactions.some(row => row.amount === -9 && row.categoryLabel === 'Hidden things' && row.excludeFromBudget),
    'the observer recognized the hidden, unbudgeted category');
  ok(!hidden.period.unlinkedRefunds, 'the refund in this hidden, unbudgeted category stays out of the total');
  const pending = await run([buy(60), H.lm({ date: '2026-10-12', amount: -25, category: 'Restaurants', payee: 'Invented diner', pending: true })]);
  ok(!pending.period.unlinkedRefunds && near(pending.category('restaurants').spent, 60), 'a pending refund is neither listed nor netted');
  const none = await run([buy(60), H.lm({ date: '2026-10-12', amount: -25, payee: 'Invented diner' })]);
  ok(!none.period.unlinkedRefunds, 'an uncategorised credit is not a category refund, as on main');
  // Amendment 3.3 item 2: a refund with no category is ignored until it is identified, so it nets nowhere.
  ok(near(none.category('restaurants').spent, 60), 'a refund without a category leaves Restaurants spent at 60',
    String(none.category('restaurants').spent));
});

test('Two standalone refunds each net into their own category; the same figures as two linked pairs', async () => {
  // RE-POINT (same ruling as above). Hand: Restaurants 60 - 25 = 35, Groceries 40 - 7 = 33; no separate unlinked total.
  const s = await run([buy(60), buy(40, 'Groceries'), refund(25), refund(7, 'Groceries')]);
  ok(!s.period.unlinkedRefunds, 'no separate unlinked total: both refunds are netted');
  ok(near(s.category('restaurants').spent, 35) && near(s.category('groceries').spent, 33), 'each category nets its own refund: 35 and 33');
  const linked = await run([...linkedPair(60, 25), ...linkedPair(40, 7, 'Groceries')]);
  assertRefundCategory(linked, 'restaurants', {
    spent: 35, headline: '$35', transactions: [['Invented diner', '−$25'], ['Invented diner', '$60']],
  });
  assertRefundCategory(linked, 'groceries', {
    spent: 33, headline: '$33', transactions: [['Invented diner', '−$7'], ['Invented diner', '$40']],
  });
  const hold = p => (p.householdBudget || []).reduce((sum, b) => sum + (Number(b && b.hold) || 0), 0);
  ok(hold(s.period) === hold(linked.period), 'netted standalone and linked refunds give the same household hold',
    `${hold(s.period)} vs ${hold(linked.period)}`);
});
