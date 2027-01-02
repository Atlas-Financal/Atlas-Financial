'use strict';
// #2923: a goal is charged to a card and its date passes. Its money stays in Savings for the card until the card ledger proves that purchase
// paid, and then goes, once. One rule for an ordinary goal, a yearly Savings bill and a dated reserve. Everything here is invented.
// By hand: the item costs 3,000 and is due Jan 2, 2027; Savings holds 4,000; the following goal needs 5,000. Pay 5,000 less Budget 2,500 is a
// Surplus of 2,500 in every case.
//   charged, not paid          3,000 is the card's: 1,000 for the following goal
//   paid from Savings          Savings holds 1,000, nothing is owed: 1,000
//   paid from the Bills account Savings holds 4,000, nothing is owed: 4,000
//   a payment with no proof    Savings holds 1,000 and the charge still counts as owed: 0 until it is proved
const assert = require('node:assert/strict');
const H = require('../acceptance/harness'), Live = require('../../scripts/live-plan');
const { loadStackPage } = require('../lib/budget-page-harness');
const CARD = 9101, TAG = 7721, PAID_BY_US = 7799, COST = 3000, DUE = '2027-01-02', START = '2027-01-01';
const KIND = { goal: 'commitment', annual: 'yearly-bill', reserve: 'budget-reserve' };
const lm = row => H.lm(row.account === 'travelvisa' ? { ...row, account: 'none', providerAccountId: CARD } : row);

function world(day, kind, { charge = 0, pending = false, fromPay = false, back = 0, direct = 0, pay = [], due = DUE, on = due, late = 0, ahead = false }) {
  const w = H.baseWorld(day), paid = pay.filter(row => row.date <= day);
  const fromSavings = paid.filter(row => row.from !== 'chequing-a').reduce((sum, row) => sum + row.amount, 0) + direct;
  const owed = (pending ? 0 : charge) + late - back - paid.reduce((sum, row) => sum + row.amount, 0);
  const goal = (id, date, amount) => ({ id, label: 'Invented ' + id, date, amount, confidence: 'confirmed', sinkingFund: true });
  w.income[0].amount = 5000;
  if (ahead) w.income[0].label = 'Invented Seaspan payroll'; // the plan's pay goes past the next period only for a stream named so
  w.budget = [{ id: 'groceries', label: 'Invented Budget', class: 'essential', plannedPayday: 2500, confidence: 'confirmed', from: ['Groceries'] }];
  w.savingsPool = true;
  w.accounts.find(a => a.id === 'savings').value = COST + 1000 - fromSavings;
  w.accounts.push({ id: 'travelvisa', providerId: CARD, role: 'revolving-credit', collection: 'debts', label: 'Invented card', value: owed, held: true, raw: { credit_limit: 20000 } });
  w.debts = [{ id: 'travelvisa', label: 'Invented card', structure: 'Revolving', secured: false, balance: owed, pending: 0, rate: .2, limit: 20000, evidenceDate: day, statementCloseDay: 9 }];
  for (const a of w.accounts) a.raw = { ...a.raw, status: 'active', plaid_last_successful_update: day + 'T18:00:00Z', last_fetch: day + 'T18:00:00Z' };
  w.commitments = [goal('following', '2027-08-15', 5000), ...(kind === 'goal' ? [goal('item', due, COST)] : [])];
  if (kind === 'annual') w.bills = [{ id: 'item', label: 'Invented item', amount: COST, frequency: 'yearly', month: 1, day: 2, firstDue: DUE, payingAccount: 'chequing-a', jointCash: false, confidence: 'confirmed' }];
  if (kind === 'reserve') w.budget.push({ id: 'item', label: 'Invented item', class: 'reserve', plannedAmount: COST, planningDate: DUE, confidence: 'confirmed' });
  w.tags = [{ id: TAG, name: 'Invented goal tag' }, { id: PAID_BY_US, name: 'Paid by us' }];
  w.links = [{ tagId: TAG, goalRef: { kind: KIND[kind], id: 'item' }, occurrenceDate: due, effectiveFrom: '2026-12-24', effectiveThrough: '2027-03-25' }];
  const tagIds = [TAG, ...(fromPay ? [PAID_BY_US] : [])], shop = { category: 'Uncategorised', payee: 'Invented shop', tagIds };
  w.transactions = ['2026-12-18', START, '2027-01-15', '2027-01-29'].filter(date => date <= day)
    .map(date => lm({ date, amount: -5000, category: 'Payroll', account: 'chequing-a', payee: 'Invented employer' }));
  if (charge) w.transactions.push(lm({ date: on, amount: charge, account: 'travelvisa', pending, ...shop }));
  if (late) w.transactions.push(lm({ date: '2027-01-04', amount: late, account: 'travelvisa', ...shop }));
  if (back) w.transactions.push(lm({ date: '2027-01-04', amount: -back, account: 'travelvisa', ...shop }));
  if (direct) w.transactions.push(lm({ date: DUE, amount: direct, account: 'savings', ...shop }));
  const parts = paid.flatMap((row, n) => (row.split || [row.amount]).map(amount => ({ ...row, amount, raw: side => row.split ? { split_parent_id: 71 + n * 2 + side } : {} })));
  for (const { date, amount, from = 'savings', proof = true, raw } of parts) {
    w.transactions.push(lm({ date, amount, category: 'Transfer', account: from, payee: 'AB123 TFR-TO C/C', originalName: 'AB123 TFR-TO C/C', notes: proof ? 'card payment: Travel Visa' : undefined, raw: raw(0) }));
    if (proof) w.transactions.push(lm({ date, amount: -amount, category: 'Transfer', account: 'travelvisa', payee: 'PAYMENT - THANK YOU', raw: raw(1) }));
  }
  w.planPatch = plan => {
    if (ahead) plan.payrollPlanningAssumptions = { salaryRaiseFactor: 1, bonusRate: 0, authorizedThroughYear: 2027 };
    if (kind !== 'goal') plan.savingsEarmarks.pools[0].goalRefs.push({ kind: KIND[kind], id: 'item' });
    plan.cardPurchaseCoverage = { rule: 'aggregate-per-card-per-pay-period', ...require('../fixtures/card-coverage-opening')(START) };
  };
  return w;
}
async function read(day, kind, options) {
  const w = world(day, kind, options);
  H.productionOpening(w);
  const accountMap = H.accountMapOf(w);
  accountMap.savingsLinks.paidByUsTagId = PAID_BY_US;
  const { data } = Live.fromObservation({ data: H.canonicalOf(w, H.planOf(w)), payload: H.rawPayload(w), accountMap, identity: H.identityOf(w), periods: { monthly: [] } });
  const page = await loadStackPage({ data, periods: { monthly: [] } });
  assert.equal(page.status(), 'rendered');
  const views = page.context().recommendation.payPeriodViews;
  const card = view => {
    const { items, totals } = view.stackSummary.savings, row = id => items.find(item => item.id === KIND[id === 'item' ? kind : 'goal'] + ':' + id);
    return { balance: totals.balance, following: row('following')?.saved, spare: totals.unallocated, item: row('item') ? row('item').needed : undefined };
  };
  const now = views.find(view => view.timelineRole === 'current'), next = views.find(view => view.timelineRole === 'next');
  const later = views.filter(view => view.start > next.start && view.stackSummary?.savings);
  return { now: card(now), next: card(next), later: later.map(card), surplus: [now, next, ...later].map(view => view.stackSummary.surplus.amount) };
}

async function proveGoalCardChargeHeldUntilPaid() {
  const pay = (amount, more) => [{ date: '2027-01-05', amount, ...more }];
  for (const kind of Object.keys(KIND)) {
    for (const [name, day, options, balance, following, spare] of [
      ['charged, on its day', DUE, { charge: COST }, 4000, 1000, 0],
      ['charged, the day after', '2027-01-03', { charge: COST }, 4000, 1000, 0],
      ['charged, pending', '2027-01-03', { charge: COST, pending: true }, 4000, 1000, 0],
      ['charged, in the next pay period', '2027-01-16', { charge: COST }, 4000, 1000, 0],
      ['charged, four weeks later', '2027-01-30', { charge: COST }, 4000, 1000, 0],
      ['paid from Savings', '2027-01-06', { charge: COST, pay: pay(COST) }, 1000, 1000, 0],
      ['paid from Savings in two parts', '2027-01-06', { charge: COST, pay: [{ date: '2027-01-04', amount: 1000 }, { date: '2027-01-05', amount: 2000 }] }, 1000, 1000, 0],
      ['paid from the Bills account', '2027-01-06', { charge: COST, pay: pay(COST, { from: 'chequing-a' }) }, 4000, 4000, 0],
      ['paid, four weeks later', '2027-01-30', { charge: COST, pay: pay(COST) }, 1000, 1000, 0],
      ['a payment without proof', '2027-01-06', { charge: COST, pay: pay(COST, { proof: false }) }, 1000, 0, 0],
    ]) {
      const got = await read(day, kind, options), at = kind + ', ' + name;
      assert.deepEqual([got.now.balance, got.now.following, got.now.spare], [balance, following, spare], at + ': the running card');
      // On the next card the bill of the running period is projected as paid; the goal after it gets the same either way.
      assert.equal(got.next.following, following, at + ': the next card');
      assert.ok(got.surplus.every(amount => amount === 2500), at + ': no Surplus moves: ' + got.surplus);
    }
    // Later cards: what the card is owed has left by then, once. 4,000 - 3,000 and the Surplus of the two periods before it, charged or already paid.
    for (const options of [{ charge: COST }, { charge: COST, pay: pay(COST) }]) {
      const { later: [first], surplus } = await read('2027-01-06', kind, { ...options, ahead: true });
      assert.ok(surplus[0] > 0 && surplus[1] > 0);
      assert.equal(Math.round(first.balance * 100), Math.round((1000 + surplus[0] + surplus[1]) * 100), kind + ': the first later card');
    }
  }
  // The item itself: a reserve keeps its claim while the card is owed and gives it up when that is paid; nothing charged, nothing given up.
  const claim = async options => (await read('2027-01-06', 'reserve', options)).now;
  assert.equal((await claim({ charge: COST })).item, COST);
  assert.equal((await claim({ charge: COST, pay: pay(COST) })).item, 0);
  assert.deepEqual(await claim({}), { balance: 4000, following: 1000, spare: 0, item: COST }, 'an uncharged reserve keeps its claim past its date, as before');
  // Nothing charged to a card: an ordinary goal frees its money after its date, as before. Nor is anything owed once the purchase went back.
  assert.equal((await read('2027-01-06', 'goal', {})).now.following, 4000);
  assert.equal((await read('2027-01-06', 'goal', { charge: COST, back: COST })).now.following, 4000);
  // Bought straight from Savings: the money is gone from the balance, and nothing is kept back for a card.
  assert.deepEqual((({ balance, following }) => [balance, following])((await read('2027-01-06', 'goal', { direct: COST })).now), [1000, 1000]);
  // Paid by us: it never was Savings' debt.
  assert.equal((await read('2027-01-06', 'goal', { charge: COST, fromPay: true })).now.following, 4000);

  // A purchase dated after the goal's last day is its record only and moves no other goal (owner, #821 7563806796); one up to that day is kept.
  const share = async (kind, options, day = '2027-01-06') => (await read(day, kind, options)).now.following;
  for (const kind of ['goal', 'annual']) {
    assert.equal(await share(kind, { charge: COST, on: '2027-01-03' }), 4000, kind + ', charged the day after');
    assert.equal(await share(kind, { charge: 2000, late: 1000 }), 2000, kind + ', 2,000 on the day and 1,000 after: only the 2,000 stays back');
  }
  // A dated reserve is not finished by its date: its own claim stands, and a charge the bank dates a day later frees it once it is paid.
  assert.equal(await share('reserve', { charge: COST, on: '2027-01-03' }), 1000);
  assert.equal(await share('reserve', { charge: COST, on: '2027-01-03', pay: pay(COST) }), 1000);
  // How the hold lets go. The charge is 2,987.43 and the note names the card only. Savings holds 4,000 less what was sent.
  //   the exact amount          1,012.57, all free          the next whole dollar, 2,988     1,012, all free
  //   3,000, a round amount     1,000, and 2,987.43 still counts as owed: 0
  //   the 3,000 split in the ledger on both sides, 2,987.43 and 12.57                        1,000, all free
  const cents = 2987.43;
  for (const [amount, following, split] of [[cents, 1012.57], [2988, 1012], [3000, 0], [3000, 1000, [cents, 12.57]]])
    assert.equal(await share('goal', { charge: cents, pay: [{ date: '2027-01-05', amount, split }] }), following, amount + (split ? ' split' : ''));
  // The reserve keeps the 12.57 its plan is above the charge: 1,000 - 12.57 = 987.43.
  assert.equal(await share('reserve', { charge: cents, pay: [{ date: '2027-01-05', amount: 3000, split: [cents, 12.57] }] }), 987.43);

  // The rule is for dates from January 1, 2027 on. One that ended the day before stays as it was: 4,000, charged and unpaid or not.
  assert.equal(await share('goal', { charge: COST, due: '2027-01-01' }), 1000, 'the first day of the rule');
  for (const options of [{ charge: COST }, { charge: COST, pay: pay(COST, { proof: false }) }])
    assert.equal(await share('goal', { ...options, due: '2026-12-31' }), options.pay ? 1000 : 4000, 'finished before the rule');
  assert.equal(await share('reserve', { charge: COST, due: '2026-12-31', pay: pay(COST) }), 0, 'an earlier reserve keeps its claim, as it did');
}
module.exports = { proveGoalCardChargeHeldUntilPaid };
if (require.main === module) proveGoalCardChargeHeldUntilPaid().then(() => console.log('PASS'), error => { console.error(error); process.exitCode = 1; });
