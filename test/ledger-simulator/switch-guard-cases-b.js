'use strict';
/* SWITCH2 guard set, part B: Bills, Budget, Surplus. Same invented household and rules as part A (see its header):
 * pay 1,400 a fortnight, Budget hold 400, Credit a known 0, so Surplus = 1400 - Bills - Budget. Hand arithmetic is written
 * beside each assertion; the page is the only thing read.
 */
const L = require('./switch-guard-lib');
const { assert, money, chips, waterfallRows, serve, world, bill, debit, H } = L;

const rowsOf = (page, key) => {
  const r = waterfallRows(page, key);
  return { ...r, n: { income: money(r.income), bills: money(r.bills), budget: money(r.budget), surplus: money(r.surplus) } };
};
const chip = (page, key) => chips(page)[key];
const cards = page => L.text(page.blockHtml('cards'));
const plain = (page, key) => { if (key) page.selectPeriod(key); return cards(page); };

// ---- Bills: the tick rule (owner ruling, 2026-11-20 #1465; OD-043, OD-050, OD-089) -----------------------------------------------------
// One good piece of evidence makes a bill paid in full at what the ledger shows; the row reads "Paid <date> $<amount> \u2713".
// Owner decision #2005 (OD-089, ruled final by the tech lead 2026-12-18): a sorted pending bill payment counts as paid, once, with no pending
// marker, so the bill TICKS while its payment is pending. SWITCH2d tech-lead rulings (2026-12-18) refine it:
//  - D84-3: a category-only pending payment leaves the bill Due. A unique match within tolerance can allocate the debit to the bill reserve.
//  - a payment posted OFF the plan amount with no "bill paid:" note does NOT tick; with the note it ticks at the real amount.
const withTol = (b, dollars = 5) => ({ ...b, rule: { ...b.rule, amountToleranceDollars: dollars } });
// A second plan bill in the same Lunch Money category as 'power' (Utilities, 104), due Oct 14.
const water = () => ({ ...bill('power', 90, 14), id: 'water', label: 'Invented water', payee: 'Invented water company',
  rule: { lunchMoneyItemNames: ['Invented water'], lunchMoneyCategoryIds: [{ id: 104, name: 'Utilities' }] } });
const billsCard = (page, key) => { const c = plain(page, key); return c.slice(0, c.indexOf('Budget spent')); };
async function proveTickPendingPayment() {
  // D84-3: the exact $90 pending debit has no recurring link, item note or qualifying history. The bill remains Due.
  // Income $1,400 less Budget $400 (3.7) and the single $90 bill reserve leaves Surplus $910.
  const power = withTol(bill('power', 90, 12));
  const { page, packet } = await serve(world({ bills: [power], txs: [debit('power', 90, '2026-10-12', { pending: true })] }));
  const c = plain(page, '2026-10-09');
  const bills = c.split('Budget spent')[0];
  const r = rowsOf(page, '2026-10-09');
  assert.deepEqual([r.n.bills, r.n.surplus], [90, 910], 'the pending 90 is counted once');
  assert.match(bills, /Invented power Due Oct 12 \$90\b/, 'an unlinked pending 90 leaves the bill due');
  assert.doesNotMatch(bills, /\bPaid\b|\u2713/, 'zero Paid marks on the Bills card');
  assert.ok(bills.includes('Bills $0 / $90'), 'zero paid, $90 planned');
  assert.equal((c.match(/Invented power (Paid|Due|\$)/g) || []).length, 1, 'one bill row');
  assert.doesNotMatch(c.split('Bills account')[0], /\bpending\b/i, 'no pending marker on the Bills card');
  const receipts = packet.representedActuals.filter(row => row.id === power.id);
  assert.deepEqual(receipts.map(row => [row.date, row.actual, row.pending, row.paidTie === true]),
    [['2026-10-12', 90, true, false]], 'one pending allocation, zero paid receipts');
}
async function proveNoTickSharedCategory() {
  // MUST NOT TICK: two plan bills (power due Oct 12, water due Oct 14, 90 each, both tolerance 5) share the Utilities category, so the pending
  // categorised-only 90 maps to two bills, not exactly one. Neither ticks. Bills = 90 + 90 = 180, Surplus 1400 - 180 - 400 = 820 (the 90 is
  // not counted a third time).
  const { page } = await serve(world({ bills: [withTol(bill('power', 90, 12)), withTol(water())], txs: [debit('power', 90, '2026-10-12', { pending: true })] }));
  const card = billsCard(page, '2026-10-09');
  const r = rowsOf(page, '2026-10-09');
  assert.doesNotMatch(card, /\u2713/, 'no bill ticks when two bills share the category');
  assert.match(card, /Invented power Due Oct 12/);
  assert.match(card, /Invented water Due Oct 14/);
  assert.deepEqual([r.n.bills, r.n.surplus], [180, 820], 'both bills still due, the pending 90 counted in neither twice');
}
async function proveNoTickNotDue() {
  // MUST NOT TICK: the only Utilities bill (power, tolerance 5) is due on Oct 28, in the NEXT pay period (Oct 23 - Nov 5). The pending 90 on Oct 12
  // maps to no bill due this period (Oct 9 - Oct 22). This period's Bills card has no power row and nothing ticks; Bills = 0.
  const { page } = await serve(world({ bills: [withTol(bill('power', 90, 28))], txs: [debit('power', 90, '2026-10-12', { pending: true })] }));
  const card = billsCard(page, '2026-10-09');
  const r = rowsOf(page, '2026-10-09');
  assert.doesNotMatch(card, /\u2713/, 'nothing ticks: the bill is not due this period');
  assert.doesNotMatch(card, /Invented power/, 'a bill due next period is not on this period\'s Bills card');
  assert.equal(r.n.bills, 0, 'no bill due this period');
}
async function proveNoTickOutsideTolerance() {
  // MUST NOT TICK: power 90 due Oct 12, tolerance 5. The pending categorised-only debit is 100, 10 above the plan, outside the tolerance of 5.
  // The row stays "Due Oct 12 $90" (the plan figure) and Bills stays 90.
  const { page } = await serve(world({ bills: [withTol(bill('power', 90, 12))], txs: [debit('power', 100, '2026-10-12', { pending: true })] }));
  const card = billsCard(page, '2026-10-09');
  const r = rowsOf(page, '2026-10-09');
  assert.doesNotMatch(card, /\u2713/, 'a payment outside the tolerance does not tick the bill');
  assert.match(card, /Invented power Due Oct 12 \$90/);
  assert.equal(r.n.bills, 90);
}
async function proveTickSortedPendingPayment() {
  // SORTED pending payment (SWITCH2c, lead note 2026-12-18): the pending debit of 90 on Oct 12 carries the owner's "bill paid:" note naming the bill,
  // so it is sorted in the candidate's sense. Owner decision #2005: a sorted pending payment ticks the bill. The candidate's row for it reads
  // "Invented power $90 \u2713" with no "Paid <date>" (the date is not shown for a pending payment), and never "Due". Counted once in Bills: 90;
  // Surplus 1400 - 90 - 400 = 910, never 820. The sibling guard covers the category-only debit that stays Due under D84-3.
  const { page } = await serve(world({ bills: [bill('power', 90, 12)],
    txs: [debit('power', 90, '2026-10-12', { pending: true, notes: 'bill paid: Invented power' })] }));
  const c = plain(page, '2026-10-09');
  const r = rowsOf(page, '2026-10-09');
  assert.deepEqual([r.n.bills, r.n.surplus], [90, 910], 'the sorted pending 90 is counted once');
  assert.match(c, /Invented power \$90 \u2713/, 'a sorted pending payment ticks the bill');
  assert.doesNotMatch(c, /Invented power Due/, 'the ticked bill is not still due');
  assert.equal((c.match(/Invented power (Paid|Due|\$)/g) || []).length, 1, 'one bill row');
  assert.doesNotMatch(c.split('Bills account')[0], /\bpending\b/i, 'no pending marker on the Bills card');
}
async function proveTickPostedOffPlan() {
  // The $95 debit has only category/payee evidence. Bills keep the $90 reserve. The $95 spends inside the $400 Budget hold.
  const { page } = await serve(world({ bills: [bill('power', 90, 12)], txs: [debit('power', 95, '2026-10-12')] }));
  const card = billsCard(page, '2026-10-09');
  const r = rowsOf(page, '2026-10-09');
  // $1,400 - $90 due - max($400, $95) = $910. D37: "a tick needs item name, note or ledger link" (TL-DECISIONS-OPEN.md:53).
  // 3.7: "the full budget is held" (AMENDMENTS-EXPORT.md:313). D70 TL ruling, re-pinned from Bills $95 / Surplus $905 (TL-DECISIONS-OPEN.md:276).
  assert.deepEqual([r.n.bills, r.n.surplus], [90, 910], 'the bill reserve and the Budget pot leave $910');
  // The planned $90 remains due Oct 12. D37: "a tick needs item name, note or ledger link" (TL-DECISIONS-OPEN.md:53).
  // 3.7: "the full budget is held" (AMENDMENTS-EXPORT.md:313). D70 TL ruling, re-pinned from Paid Oct 12 $95 with tick (TL-DECISIONS-OPEN.md:276).
  assert.match(card, /Invented power Due Oct 12 \$90(?= |$)/, 'the bill stays due at the planned amount');
  // Category/payee evidence leaves zero Paid rows. D37: "a tick needs item name, note or ledger link" (TL-DECISIONS-OPEN.md:53).
  // 3.7: "the full budget is held" (AMENDMENTS-EXPORT.md:313). D70 TL ruling, re-pinned from no Due row (TL-DECISIONS-OPEN.md:276).
  assert.doesNotMatch(card, /Invented power Paid/, 'the unlinked debit does not tick the bill');
  assert.equal((card.match(/Invented power (Paid|Due)/g) || []).length, 1, 'one bill row');
}
async function proveNoTickPostedBelowPlan() {
  // PATCH-TICK keeps no check on a payment the count does not take up: a posted payment BELOW the plan, which the plan still reserves.
  // Planned 90, the bank posted 85 on Oct 12 (category and payee only, no note): the row stays "Due Oct 12" with no tick, and the plan's 90 is still
  // reserved (cautious: Surplus is never high): Bills 90, Surplus 1400 - 90 - 400 = 910 (never 85, 905 or 815).
  const { page } = await serve(world({ bills: [bill('power', 90, 12)], txs: [debit('power', 85, '2026-10-12')] }));
  const card = billsCard(page, '2026-10-09');
  const r = rowsOf(page, '2026-10-09');
  assert.deepEqual([r.n.bills, r.n.surplus], [90, 910], 'the plan amount stays reserved below a short payment');
  assert.doesNotMatch(card, /\u2713/, 'a below-plan payment with no note does not tick the bill');
  assert.match(card, /Invented power Due Oct 12/, 'the bill is still shown as due');
  assert.equal((card.match(/Invented power (Paid|Due)/g) || []).length, 1, 'one bill row');
}
async function proveTickPostedOffPlanWithNote() {
  // The same posted 95 against the 90 plan, now carrying the owner's "bill paid:" note: the bill ticks at the real amount (not 90, not 185).
  // Bills 95; Surplus 1400 - 95 - 400 = 905.
  const { page } = await serve(world({ bills: [bill('power', 90, 12)], txs: [debit('power', 95, '2026-10-12', { notes: 'bill paid: Invented power' })] }));
  const c = plain(page, '2026-10-09');
  const r = rowsOf(page, '2026-10-09');
  assert.deepEqual([r.n.bills, r.n.surplus], [95, 905], 'the posted amount counts once');
  assert.match(c, /Invented power Paid Oct 12 \$95 \u2713/, 'a noted payment posted off the plan ticks the bill at the real amount');
  assert.equal((c.match(/Invented power (Paid|Due)/g) || []).length, 1, 'one bill row');
}
async function proveTickPostedOffDate() {
  // Oct 10 spending is $90 inside the $400 hold. The $90 bill remains due Oct 12, so Surplus is $910.
  const { page } = await serve(world({ bills: [bill('power', 90, 12)], txs: [debit('power', 90, '2026-10-10')] }));
  const c = plain(page, '2026-10-09');
  // A two-day-early unlinked debit leaves $90 due Oct 12. D37: "a tick needs item name, note or ledger link" (TL-DECISIONS-OPEN.md:53).
  // 3.7: "the full budget is held" (AMENDMENTS-EXPORT.md:313). D70 TL ruling, re-pinned from Paid Oct 10 $90 with tick (TL-DECISIONS-OPEN.md:276).
  assert.match(c, /Invented power Due Oct 12 \$90(?= |$)/, 'the unlinked debit leaves the bill due on the planned date');
  const r = rowsOf(page, '2026-10-09');
  assert.deepEqual([r.n.bills, r.n.surplus], [90, 910]);
}
async function proveBillCountsInOnePeriod() {
  // Power (monthly, the 12th) lands in the Oct 9 and Nov 6 periods only; internet (the 26th) in Oct 23 and Nov 20 only.
  // Bills by period: 90, 40, 90, 40. Summed over the four: 260. Each name is on its own periods' Bills card and no other.
  const { page } = await serve(world({ bills: [bill('power', 90, 12), bill('net', 40, 26)], txs: [debit('power', 90, '2026-10-12')] }));
  const want = { '2026-10-09': [90, true, false], '2026-10-23': [40, false, true], '2026-11-06': [90, true, false], '2026-11-20': [40, false, true] };
  let total = 0;
  for (const [key, [bills, hasPower, hasNet]] of Object.entries(want)) {
    const c = plain(page, key);
    assert.equal(rowsOf(page, key).n.bills, bills, key + ' Bills');
    assert.equal(/Invented power/.test(c), hasPower, key + ' lists the power bill only in its own periods');
    assert.equal(/Invented net/.test(c), hasNet, key + ' lists the internet bill only in its own periods');
    total += bills;
  }
  assert.equal(total, 260, '90 + 40 + 90 + 40');
}

// ---- Budget -------------------------------------------------------------------------------------------------------------------
// Target precedence: the three cases that already pass stay, run here as one guard (a Lunch Money target wins, a never-set target
// is the Atlas one, a missing group is unavailable and not zero).
async function proveBudgetTargetPrecedence() {
  await require('./atlas-budget-never-set').proveAtlasBudgetNeverSet();
  await require('./ledger-budget-target-states').proveLedgerBudgetTargetStates();
  await require('./category-never-set-not-period-blank').proveCategoryNeverSetNotPeriodBlank();
}
async function proveOtherSpendingCatchAll() {
  // Groceries 60 (a budget category), Gifts 30 and an uncategorised 25 (neither is in the Budget list): the 55 is Other spending.
  // Groceries $60 of $300; Other spending $55; Budget still reserves 300 + 100 = 400, so Surplus 1400 - 0 - 400 = 1000.
  const tx = (cat, amount, date) => H.lm({ date, amount, category: cat, account: 'chequing-b', payee: 'Invented ' + cat });
  const { page } = await serve(world({ txs: [tx('Groceries', 60, '2026-10-11'), tx('Gifts', 30, '2026-10-12'), tx('Uncategorised', 25, '2026-10-13')] }));
  const c = plain(page, '2026-10-09');
  assert.match(c, /Groceries \$60 \/ \$300/, 'Groceries is its own line');
  assert.match(c, /Other spending \$55(?![\d,])/, 'what no line claims is Other spending: 30 + 25');
  assert.equal(rowsOf(page, '2026-10-09').n.surplus, 1000);
}

// ---- Surplus ------------------------------------------------------------------------------------------------------------------
async function provePayOverdue() {
  // Pay landed three days late (Oct 12): income 1400 counts once it lands, so Surplus 1400 - 0 - 400 = 1000. The chip repeats it.
  // (Pay that has NOT landed is the open-faults probe: the candidate prints a figure there.)
  const late = await serve(world({ txs: [H.lm({ date: '2026-10-12', amount: -1400, category: 'Payroll', account: 'chequing-a', payee: 'Invented employer' })], withPayroll: false }));
  const r = rowsOf(late.page, '2026-10-09');
  assert.deepEqual([r.n.income, r.n.surplus], [1400, 1000], 'a late deposit counts once it lands');
  assert.equal(chip(late.page, '2026-10-09'), '+$1,000');
  // And on the day before the next payday, with this one still missing, nothing else moves: the next period is untouched, 1400 - 0 - 400.
  assert.equal(rowsOf(late.page, '2026-10-23').n.surplus, 1000);
}
async function proveIncomeReceiptOnce() {
  // The pay arrives as a pending row Oct 8 and its posted twin Oct 9 (the posted row names the pending one): one 1400.
  // Income 1400 (not 2800); Surplus 1400 - 0 - 400 = 1000.
  const pay = (date, extra, raw) => H.lm({ date, amount: -1400, category: 'Payroll', account: 'chequing-a', payee: 'Invented employer', ...extra, raw });
  const pend = pay('2026-10-08', { pending: true }, { plaid_metadata: { transaction_id: 'inv-pay-pend' } });
  const post = pay('2026-10-09', {}, { plaid_metadata: { transaction_id: 'inv-pay-post', pending_transaction_id: 'inv-pay-pend' } });
  const { page } = await serve(world({ withPayroll: false, txs: [pend, post] }));
  const r = rowsOf(page, '2026-10-09');
  assert.deepEqual([r.n.income, r.n.surplus], [1400, 1000]);
}
async function provePastPeriodNotRedrawn() {
  // As of Oct 23 the Oct 9 period is over. No close was saved for it (the simulator has no capture to give). Today's plan would
  // redraw it as 1400 - 90 - 400 = 910. What the ledger shows happened is 1400 pay, 90 power, nothing in Groceries or Eating out, so
  // the closed period's figure is 1400 - 90 - 0 = 1310 if the page shows one at all, otherwise the dash. Never 910.
  // The 90 debit carries its "bill paid:" note: a tick needs an item name, a note or a ledger link (D37, D70). On category and payee
  // alone the closed period keeps the bill unpaid and wholly off and counts the debit as spending too: it reads 1,220, 90 low (Amendments
  // 3.3, 3.7: Surplus may read low, never high).
  const w = world({ asOf: '2026-10-23', bills: [bill('power', 90, 12)], txs: [debit('power', 90, '2026-10-12', { notes: 'bill paid: Invented power' }),
    H.lm({ date: '2026-10-23', amount: -1400, category: 'Payroll', account: 'chequing-a', payee: 'Invented employer' })] });
  const { page } = await serve(w);
  const r = rowsOf(page, '2026-10-09');
  assert.notEqual(r.n.surplus, 910, 'a past period is not redrawn from the current plan');
  assert.ok(r.n.surplus === null || r.n.surplus === 1310, 'a past period shows what happened (1310) or the dash, got ' + r.surplus);
  assert.equal(chip(page, '2026-10-09'), r.surplus === '\u2014' ? '\u2014' : '+$1,310', 'the chip repeats the row');
  assert.ok(r.n.budget === 0 || r.n.budget === null, 'the closed Budget line is what was spent (0) or the dash, not the 400 plan: ' + r.budget);
}
async function provePaydayRollover() {
  // The day the next pay lands (Oct 23) the new period is the current one. Internet 40 falls on the 26th, in this period.
  // Surplus 1400 - 40 - 400 = 960; chip +$960; the Oct 23 chip is the one selected.
  const w = world({ asOf: '2026-10-23', bills: [bill('power', 90, 12), bill('net', 40, 26)], txs: [debit('power', 90, '2026-10-12'),
    H.lm({ date: '2026-10-23', amount: -1400, category: 'Payroll', account: 'chequing-a', payee: 'Invented employer' })] });
  const { page } = await serve(w);
  assert.equal(page.selectedKey(), '2026-10-23', 'the new pay period is the one on show');
  const r = rowsOf(page, '2026-10-23');
  assert.deepEqual([r.n.income, r.n.bills, r.n.budget, r.n.surplus], [1400, 40, 400, 960]);
  assert.equal(chip(page, '2026-10-23'), '+$960');
}

module.exports = { proveTickPendingPayment, proveNoTickSharedCategory, proveNoTickNotDue, proveNoTickOutsideTolerance, proveTickSortedPendingPayment, proveTickPostedOffPlan, proveNoTickPostedBelowPlan, proveTickPostedOffPlanWithNote, proveTickPostedOffDate, proveBillCountsInOnePeriod,
  proveBudgetTargetPrecedence, proveOtherSpendingCatchAll, provePayOverdue, proveIncomeReceiptOnce, provePastPeriodNotRedrawn,
  provePaydayRollover };
