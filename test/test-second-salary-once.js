'use strict';

// Duet, #2488. Two pay calendars and a separate, hand-counted bank balance.
// The employer can establish a possible duplicate without settling a payday.
const assert = require('node:assert/strict');
const H = require('./acceptance/harness');
const { loadStackPage } = require('./lib/budget-page-harness');

const salary = 'Example second payer';
const credit = (date, amount, payee = salary, extra = {}) =>
  H.lm({ date, amount: -amount, category: 'Payroll', account: 'chequing-a', payee, ...extra });
const paid = credit('2027-01-15', 2150, 'Invented employer');

async function read(txs, { asOf = '2027-01-20', anchor = '2027-01-15', near = false, replay = false } = {}) {
  if (!replay) H.resetCaptures();
  const w = H.baseWorld(asOf);
  w.categories.push({ id: 111, name: 'Reimbursement', is_income: true });
  w.windowStart = '2026-10-01';
  Object.assign(w.income[0], { anchor, amount: 2150 });
  for (const [id, day, amount] of [['amandaSalary15', 15, 700], ['amandaSalaryMonthEnd', 31, 900]]) {
    w.income.push({ id, label: 'Invented second pay', frequency: 'monthly', day, firstDue: '2026-10-01',
      amount, confidence: 'confirmed' });
    w.identityRules.push({ eventId: id, atlasAccountId: 'chequing-a', direction: 'credit',
      ...(near ? { settlesWhen: 'near-scheduled-amount-and-payday', postingBusinessDays: 3,
        amountToleranceDollars: 5, salaryReceiptPayeePatterns: [salary] } : { payeePattern: salary }) });
  }
  w.bills = [{ id: 'rent', label: 'Invented rent', frequency: 'monthly', day: 21, amount: 2750,
    confidence: 'confirmed', payee: 'Invented landlord' }];
  w.transactions = txs;
  for (const tx of txs) {
    const account = w.accounts.find(a => a.providerId === tx.plaid_account_id);
    if (tx.is_pending === false) account.value -= Number(tx.amount);
  }
  // The harness uses today's balances as canonical cash. Supply a
  // separate payday reading so the close never seeds from today's cash.
  if (anchor === '2027-01-15') {
    const beforePayday = txs.filter(t => t.date < anchor && t.is_pending === false);
    const opening = beforePayday.reduce((n, t) => n - Number(t.amount), 2500);
    w.planPatch = plan => { plan.opening.paydaySnapshot = { periodStart: anchor, asOf: anchor, opening }; };
  }
  const { data, packet, error } = H.dataOf(w);
  assert.ifError(error);
  const page = await loadStackPage({ data });
  assert.equal(page.status(), 'rendered');
  const views = page.context().recommendation.payPeriodViews;
  const current = views.find(v => v.role === 'active');
  const flags = packet.transactions.filter(tx => tx.unassignedSalaryStream);
  return { current, views, flags, html: page.blockHtml('waterfall') };
}

async function check() {
  for (const [day, amount, near] of [[19, 700, false], [20, 700, false], [21, 694, true]]) {
    const date = '2027-01-' + day;
    const { current: v, flags, html } = await read([paid, credit(date, amount)], { asOf: date, near });
    assert.equal(flags.length, 1);
    assert.equal(flags[0].unassignedPayrollPrior, '2027-01-15');
    assert.equal(v.fromTodayFunding.currentCash, 2500 + 2150 + amount);
    assert.equal(v.incomeTotal, 2150 + amount);
    assert.equal(v.stackSummary.surplus.amount, 2150 + amount - 2750 - 400);
    assert.equal(v.stackSummary.surplus.trust, 'estimated');
    assert.deepEqual(Array.from(v.income.filter(row => row.otherIncome), r => [r.date, r.actual]), [[date, amount]]);
    assert.equal(v.income.find(row => row.id === 'amandaSalary15').actual, null);
    assert.equal(v.stackSummary.income.amanda.amount, null);
    assert.equal(v.stackSummary.income.dale.amount, 2150);
    assert.equal(v.stackSummary.income.dale.trust, 'calculated');
    assert.match(html, /data-row="amanda"[^]*?To confirm/);
    assert.match(html, /Deficit after deductions/);
  }

  const before = await read([paid, credit('2027-01-14', 700)], { asOf: '2027-01-18' });
  assert.equal(before.current.opening, 3200);
  assert.equal(before.current.fromTodayFunding.currentCash, 5350);
  assert.equal(before.current.incomeTotal, 2150);
  assert.equal(before.current.plannedPeriodClose, 2200, 'the earlier posting is already in the opening');
  for (const amount of [349, 350, 700, 1400]) {
    const { current } = await read([paid, credit('2027-01-19', amount)]);
    assert.equal(current.opening, 2500);
    assert.equal(current.incomeTotal, 2150 + amount);
    assert.equal(current.plannedPeriodClose, 2500 + 2150 + amount - 2750 - 400);
    assert.equal(current.stackSummary.surplus.amount, 2150 + amount - 2750 - 400);
  }
  for (const [payee, extra] of [[salary + ' 0123', {}], ['Renamed payer', { originalName: salary }],
    [salary, { notes: 'early pay for scheduled payday 2027-01-31' }]]) {
    const { current, flags } = await read([paid, credit('2027-01-22', 700, payee, extra)],
      { asOf: '2027-01-22', near: true });
    assert.equal(flags.length, 1);
    assert.equal(current.incomeTotal, 2850);
    assert.equal(current.plannedPeriodClose, 2200);
    assert.equal(current.income.find(row => row.id === 'amandaSalary15').actual, null);
    if (extra.notes) assert.equal(flags[0].unassignedSalaryNext, '2027-01-31');
  }
  // Neither direct-payee credit establishes a payday. Both posted
  // receipts still belong in cash, each on its own date, exactly once.
  const distinct = [credit('2027-01-19', 700), credit('2027-01-22', 700)];
  for (const order of [distinct, [...distinct].reverse()]) {
    const { current, flags } = await read([paid, ...order], { asOf: '2027-01-22' });
    assert.equal(flags.length, 2);
    assert.equal(current.fromTodayFunding.currentCash, 6050);
    assert.equal(current.incomeTotal, 3550);
    assert.equal(current.plannedPeriodClose, 2900);
    assert.equal(current.stackSummary.income.amanda.amount, null);
    assert.equal(current.stackSummary.income.other.amount, 1400);
  }
  const renamed = await read([paid, credit('2027-01-22', 700, 'Changed name', { originalName: salary })],
    { asOf: '2027-01-22' });
  assert.equal(renamed.flags.length, 1);
  assert.equal(renamed.current.plannedPeriodClose, 2200);
  assert.equal(renamed.current.stackSummary.income.amanda.amount, null);
  const missing = await read([paid]);
  assert.equal(missing.current.incomeTotal, 2850);
  assert.equal(missing.current.budgetProgress.income.actual.amount, 2150);
  assert.equal(missing.current.fromTodayFunding.currentCash, 4650);
  assert.equal(missing.current.stackSummary.surplus.trust, 'estimated');
  assert.equal(missing.current.stackSummary.income.amanda.depositStatus, 'to-confirm');
  assert.match(missing.html, /\$700<\/span><span class="wf-status">To confirm/);

  const resolved = await read([paid, credit('2027-01-15', 700)], { replay: true });
  assert.equal(resolved.current.stackSummary.surplus.trust, 'calculated');
  assert.equal(resolved.current.stackSummary.surplus.amount, -300);
  assert.equal(resolved.current.stackSummary.income.amanda.depositStatus, undefined);
  assert.doesNotMatch(resolved.html, /To confirm/);
  assert.equal(resolved.flags.length, 0);

  // End of November, one day before the other employer's Dec 4 payday.
  const end = await read([credit('2026-11-20', 2150, 'Invented employer'), credit('2026-12-03', 900)],
    { asOf: '2026-12-03', anchor: '2026-11-20' });
  assert.equal(end.current.incomeTotal, 3050);
  assert.equal(end.flags[0].unassignedSalaryStream, 'amandaSalaryMonthEnd');
  assert.equal(end.flags[0].unassignedPayrollPrior, '2026-11-30');

  // The receipt falls between two unproved paydays, in a new fortnight.
  // Do not count the next assumption as well, even as its own due day passes.
  const first = credit('2026-10-23', 2150, 'Invented employer');
  const middle = credit('2026-10-24', 700);
  const october = { asOf: '2026-10-24', anchor: '2026-10-09' };
  for (const near of [false, true]) {
    for (const asOf of ['2026-10-24', '2026-10-31', '2026-11-01']) {
      const { current, flags } = await read([first, middle], { ...october, asOf, near });
      assert.equal(flags[0].unassignedSalaryNext, '2026-10-31');
      assert.equal(current.incomeTotal, 2850);
      assert.equal(current.stackSummary.surplus.amount, 2450);
      assert.equal(current.stackSummary.surplus.trust, 'estimated');
      assert.equal(current.income.find(row => row.id === 'amandaSalaryMonthEnd').actual, null);
    }
    const { current } = await read([first, middle, credit('2026-10-31', 900)],
      { ...october, asOf: '2026-11-01', near });
    assert.equal(current.incomeTotal, 3750);
    assert.equal(current.stackSummary.surplus.trust, 'calculated');
  }
  for (const [amount, detail] of [[15, {}], [15, { category: 111, notes: 'expense reimbursement' }]]) {
    const { current, flags } = await read([first, credit('2026-10-24', amount, salary, detail)], october);
    assert.equal(flags.length, 0);
    assert.equal(current.stackSummary.income.other.amount, amount);
    assert.equal(current.incomeTotal, 2150 + 900 + amount);
  }

  for (const receipt of [credit('2027-01-19', 700, 'Invented benefit'),
    credit('2027-01-19', 700, salary, { category: 111, notes: 'expense reimbursement' })]) {
    const additional = await read([paid, receipt]);
    assert.equal(additional.flags.length, 0);
    assert.equal(additional.current.stackSummary.income.other.amount, 700);
    assert.equal(additional.current.stackSummary.income.amanda.depositStatus, 'to-confirm');
  }
  const extra = await read([paid, credit('2027-01-15', 700), credit('2027-01-19', 110)]);
  assert.equal(extra.flags.length, 0);
  assert.equal(extra.current.incomeTotal, 2960);
  for (const tx of [
    credit('2027-01-20', 700, salary, { pending: true }),
    credit('2027-01-20', 700, salary, { account: 'chequing-b' }),
    credit('2027-01-20', 700, salary, { notes: 'item: different receipt' }),
    credit('2027-01-20', 700, salary, { raw: { recurring_id: 87212 } }),
  ]) assert.equal((await read([paid, tx])).flags.length, 0);
}
check().then(() => console.log('Late and missing salary checks passed.')).catch(error => {
  console.error(error);
  process.exitCode = 1;
});
