'use strict';
/* SWITCH2 guard set, part A: whole page, Bills, Budget, Surplus. Invented data only; every figure below is hand-worked in the
 * comment above the assertion that pins it. Read through the served page (switch-guard-lib). No Atlas code computes an expectation.
 *
 * The invented household: pay 1,400 a fortnight (Fri Oct 9, Oct 23, Nov 6, Nov 20), Budget hold 300 + 100 = 400 a period,
 * no mortgage, five invented zero-balance cards (so Credit is a known 0). Surplus = pay - Bills - Budget - Mortgage - Credit.
 */
const L = require('./switch-guard-lib');
const { assert, money, chips, waterfallRows, serve, world, bill, debit, H } = L;

const KEYS = ['2026-10-09', '2026-10-23', '2026-11-06', '2026-11-20'];
const rowsOf = (page, key) => {
  const r = waterfallRows(page, key);
  return { ...r, n: { income: money(r.income), bills: money(r.bills), budget: money(r.budget), mortgage: money(r.mortgage),
    credit: money(r.credit), surplus: money(r.surplus) } };
};
const chip = (page, key) => chips(page)[key];
const text = (page, name) => L.text(page.blockHtml(name));

// ---- Whole page -------------------------------------------------------------------------------------------------------------
// W1. Printed rows add up to the printed Surplus in every period; the chip equals the Surplus row.
async function proveRowsAddUpChipEqualsSurplus() {
  // Power 90 due the 12th, internet 40 due the 26th, each month; power paid Oct 12 (the ledger debit).
  // Oct 9-22 holds the 12th: 1400 - 90 - 400 - 0 - 0 = 910.   Oct 23-Nov 5 holds the 26th: 1400 - 40 - 400 = 960.
  // Nov 6-19 holds Nov 12: 910.                                Nov 20-Dec 3 holds Nov 26: 960.
  const { page } = await serve(world({ bills: [bill('power', 90, 12), bill('net', 40, 26)], txs: [debit('power', 90, '2026-10-12')] }));
  const want = { '2026-10-09': [90, 910], '2026-10-23': [40, 960], '2026-11-06': [90, 910], '2026-11-20': [40, 960] };
  for (const key of KEYS) {
    const r = rowsOf(page, key);
    const [bills, surplus] = want[key];
    assert.deepEqual([r.n.income, r.n.bills, r.n.budget, r.n.mortgage, r.n.credit, r.n.surplus], [1400, bills, 400, 0, 0, surplus], key + ' prints the hand-worked rows');
    assert.equal(r.n.income - r.n.bills - r.n.budget - r.n.mortgage - r.n.credit, r.n.surplus, key + ': the printed rows add up to the printed Surplus');
    assert.equal(chip(page, key), '+$' + surplus, key + ': the chip equals the Surplus row');
  }
}

// W2. A withheld figure is a dash, never zero. Every period the page offers, past ones included: July to September lie before any saved
// close, so their Surplus cannot be known. Each must print the dash on the row AND on the chip, and never "$0" / "+$0".
// Known periods keep their hand-worked figure (Oct 9: 910); the dash is only for what is not known.
async function proveWithheldIsDashNotZero() {
  const { page } = await serve(world({ bills: [bill('power', 90, 12)], txs: [debit('power', 90, '2026-10-12')] }));
  const keys = page.periodKeys();
  assert.ok(keys.length >= 10, 'the page offers past and future periods');
  let dashes = 0;
  for (const key of keys) {
    const r = rowsOf(page, key);
    const c = chip(page, key);
    assert.ok(r.surplus === '\u2014' || Number.isFinite(r.n.surplus), key + ': Surplus is a figure or the dash, got ' + r.surplus);
    assert.equal(c, r.surplus, key + ': the chip repeats the row, dash for dash');
    if (r.surplus === '\u2014') {
      dashes++;
      assert.doesNotMatch(c, /\$0(?![\d,])/, key + ': a withheld chip is never zero');
      assert.doesNotMatch(r.text, /Surplus after deductions [+\u2212-]?\$0(?![\d,])/, key + ': a withheld Surplus is never zero');
    }
  }
  assert.ok(dashes >= 4, 'the periods before any close print the dash');
  assert.equal(rowsOf(page, '2026-10-09').n.surplus, 910, 'a known period still prints its hand-worked 1400 - 90 - 400');
}

// W3. A pending row and its posted twin count once.
async function provePendingAndPostedCountOnce() {
  // The Oct 12 posted debit replaces the Oct 11 pending debit (AMENDMENTS-EXPORT.md:105).
  // The single unlinked $90 debit leaves the $90 bill due. The $400 Budget hold leaves Surplus of $910.
  const pend = debit('power', 90, '2026-10-11', { pending: true, raw: { plaid_metadata: { transaction_id: 'inv-pend-1' } } });
  const post = debit('power', 90, '2026-10-12', { raw: { plaid_metadata: { transaction_id: 'inv-post-1', pending_transaction_id: 'inv-pend-1' } } });
  const { page } = await serve(world({ bills: [bill('power', 90, 12)], txs: [pend, post] }));
  const r = rowsOf(page, '2026-10-09');
  assert.deepEqual([r.n.bills, r.n.surplus], [90, 910], 'the twin pair is one 90, not two');
  assert.match(text(page, 'cards'), /Other spending \$0(?![\d,])/, 'the twin is not also Other spending');
  const card = text(page, 'cards');
  // One $90 debit replaces the pending twin (AMENDMENTS-EXPORT.md:105). D37: "a tick needs item name, note or ledger link" (TL-DECISIONS-OPEN.md:53).
  // 3.7: "the full budget is held" (AMENDMENTS-EXPORT.md:313). D70 TL ruling, re-pinned from one Paid row (TL-DECISIONS-OPEN.md:276).
  assert.deepEqual(card.match(/Invented power (?:Paid|Due)(?: Oct \d+ \$[\d,.]+(?: \u2713)?)?/g), ['Invented power Due Oct 12 $90'],
    'one due bill at the planned date and amount');
}

// W4. Own-account transfers count as nothing.
async function proveOwnAccountTransfersCountNothing() {
  // 300 moves from the invented Bills account to the invented Savings account (two legs). A 41 pair a month earlier, worded the same,
  // is how the ledger learns the pair is the household's own. Nothing spent, nothing earned.
  // Surplus stays 1400 - 0 - 400 = 1000; Other spending 0; income 1400.
  const leg = (date, amount, account, name) => H.lm({ date, amount, category: 'Transfer', account, payee: name, originalName: name });
  const pair = (date, n) => [leg(date, n, 'chequing-a', 'AA101 TFR-TO INVENTED-SAV'), leg(date, -n, 'savings', 'AA101 TFR-FR INVENTED-BILLS')];
  const { page } = await serve(world({ txs: [...pair('2026-09-14', 41), ...pair('2026-10-12', 300)] }));
  const r = rowsOf(page, '2026-10-09');
  assert.deepEqual([r.n.income, r.n.bills, r.n.budget, r.n.surplus], [1400, 0, 400, 1000], 'both legs are outside the figures');
  assert.match(text(page, 'cards'), /Other spending \$0(?![\d,])/);
  assert.equal(chip(page, '2026-10-09'), '+$1,000');
}

// W5. One allow-list of visible words. TL ruling 2026-12-18 (candidate pinned = WIP-31): the standard is the page the owner walks, so this list is the
// vocabulary of the pinned page for the invented household, frozen as it is. The five phrases below are not on the pinned page (M1 removed them, owner
// #2005 'no label and no descriptor'); they stay out as a regression guard. No owner question: the guard forces no wording change.
const ABSENT_FROM_PINNED_PAGE = ['Projected', 'est.', 'Includes pending', 'Payment pending', 'Provisional'];
const DATA_WORDS = ['Invented', 'power', 'net', 'company', 'employer', 'salary', 'bills', 'spending', 'savings', 'reserve'];
async function proveVisibleWordAllowList() {
  const { page } = await serve(world({ bills: [bill('power', 90, 12)], txs: [debit('power', 90, '2026-10-12')] }));
  const shown = ['waterfall', 'cards', 'credit', 'timeline'].map(n => text(page, n)).join(' \n ');
  assert.ok(shown.replace(/\s+/g, '').length > 200, 'the page printed text (an empty page has no unknown words)');
  for (const phrase of ABSENT_FROM_PINNED_PAGE) assert.ok(!shown.includes(phrase), 'wording the pinned page does not carry is not on the page: ' + phrase);
  assert.doesNotMatch(shown, /Budget \u00b7/, 'the Budget row is plain "Budget" (OD-095)');
  const words = new Set(shown.replace(/[=$+\u2212\-\u2014\u2713\/()%,.:\d]/g, ' ').split(/\s+/).filter(Boolean));
  const unknown = [...words].filter(x => !L.ALLOWED_WORDS.has(x.toLowerCase()) && !DATA_WORDS.map(d => d.toLowerCase()).includes(x.toLowerCase()));
  assert.deepEqual(unknown, [], 'every visible word is on the allow-list');
}

module.exports = { proveRowsAddUpChipEqualsSurplus, proveWithheldIsDashNotZero, provePendingAndPostedCountOnce,
  proveOwnAccountTransfersCountNothing, proveVisibleWordAllowList };
