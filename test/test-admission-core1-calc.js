'use strict';
// CORE1 integration checks for the Astra admission fixes (W\CORE1-r4\PLAN-ADMISSION.md I-1, I-2, I-3; TL rulings s22
// 1 and 2). Invented household, the same world as test/test-admission-a-pairing.js: income 1,400 per pay period, one
// Budget row planned 400, card B spends 410. Hand rule (W\AMENDMENTS-EXPORT.md): Surplus = income - bills -
// max(total budgeted, total spent) (Amendment 3.7, line 313); a linked pending/posted pair counts once at the larger
// amount while unsettled, and unlinked look-alikes stay separate (lines 122, 134); low, never high (3.3, line 75).
const assert = require('node:assert/strict');
const H = require('./acceptance/harness'), Live = require('../scripts/live-plan'), F = require('../public/forecast');
const makeLedgerReading = require('../public/forecast-ledger-reading.js');
const active = a => a.payPeriodViews.find(v => v.role === 'active');
const advise = d => F.recommend(d.plan, F.budgetAsOf(d), F.budgetRecommendInputs(d));
const A = 'travelvisa', B = 'cashback', day = '2026-10-14';
const S = (income, budgeted, spent) => Math.round((income - Math.max(budgeted, spent)) * 100) / 100;
let failures = 0, checks = 0;
const check = (name, got, hand, rule) => {
  checks++;
  const ok = JSON.stringify(got) === JSON.stringify(hand);
  if (!ok) failures++;
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name}: got ${JSON.stringify(got)}, hand ${JSON.stringify(hand)} (${rule})`);
};
function world() {
  const w = H.baseWorld(day);
  w.budget = [{ id: 'groceries', label: 'Groceries', class: 'essential', plannedPayday: 400, confidence: 'confirmed', from: ['Groceries'] }];
  w.accounts[0].value = 2000;
  w.categories.push({ id: 111, name: 'Credit Card Payment', exclude_from_totals: true });
  const sync = d => ({ plaid_last_successful_update: d + 'T12:00:00.000Z', status: 'active' });
  for (const a of w.accounts) a.raw = sync(day);
  w.debts = [];
  for (const [n, key] of [A, B].entries()) {
    const label = ['Travel', 'Cash Back'][n];
    w.accounts.push({ id: key, providerId: 9101 + n, role: 'revolving-credit', collection: 'debts', label, value: 800, balanceDate: day, raw: sync(day) });
    w.debts.push({ id: key, label, balance: 140, limit: 5000, minPayment: 25, apr: 19.99 });
  }
  w.planPatch = p => { p.cardPurchaseCoverage = { rule: 'aggregate-per-card-per-pay-period', opening: { confirmed: true, asOf: '2026-10-09', currency: 'cad', fundingAccountId: 'chequing-a', purchases: [] }, payDownOnly: [] }; };
  for (const when of ['2026-09-25', '2026-10-09']) tx(w, 'chequing-a', -1400, { date: when, payee: 'Invented employer', category: 'Payroll' });
  return w;
}
function tx(w, key, amount, extra = {}, fields = {}) {
  const r = H.lm({ account: key, id: 95001 + w.transactions.length, providerAccountId: w.accounts.find(x => x.id === key).providerId,
    date: '2026-10-11', payee: 'Invented Market', amount, category: 'Groceries', ...extra });
  Object.assign(r, fields); w.transactions.push(r); return r;
}
function observe(w) {
  H.productionOpening(w);
  const plan = H.planOf(w);
  return Live.fromObservation({ data: H.canonicalOf(w, plan), payload: H.rawPayload(w), accountMap: H.accountMapOf(w), identity: H.identityOf(w) }).data;
}

// I-1 cold path (Astra s5, controls.txt 1-3): the UNSCOPED reading (no scoped admission, no retained picture) of two
// separate purchases, pending 45 and posted 45, same card, merchant, day and amount, no predecessor link.
{
  const w = world(); tx(w, B, 410);
  tx(w, A, 45, { pending: true }, { plaidTransactionId: 'p001' });
  tx(w, A, 45, {}, { plaidTransactionId: 's001' });
  const data = observe(w);
  const cold = active(advise({ ...data, liveOverlay: { ...data.liveOverlay, scopedCardRefresh: false } })).stackSummary.surplus;
  check('I-1 cold path, unlinked pending 45 + posted 45: Surplus', cold.amount, S(1400, 400, 410 + 45 + 45), 's22 r1; :122, :134, :313');
}

// I-2 income fence (TL required): "both count" applies to card spending rows only, never income receipts.
{
  const L = makeLedgerReading({ spendDuplicateKey: F.classifyCurrentPeriodTransaction.spendDuplicateKey,
    // Stand-in for Forecast's own pending state: the pairing only asks pending versus posted.
    transactionPendingState: t => (t.pending === true ? 'pending' : 'posted') });
  const row = (id, amount, pending, role, account) => ({ id, date: '2026-10-09', account, accountRole: role, amount, pending,
    payee: 'Invented employer', originalMerchant: 'Invented employer' });
  const flagged = rows => [...L.pendingPostedDuplicateIdSet({ transactions: rows })].sort();
  check('I-2 unlinked pending + posted paycheque twin is still ONE receipt (both flagged as a pair)',
    flagged([row('p', -1400, true, 'household-chequing', 'chequing-a'), row('s', -1400, false, 'household-chequing', 'chequing-a')]), ['p', 's'],
    'fence: income never counts twice; :75 low never high');
  check('I-2 unlinked pending + posted card debit twin is TWO purchases (neither flagged)',
    flagged([row('p', 45, true, 'revolving-credit', A), row('s', 45, false, 'revolving-credit', A)]), [], 's22 r1; :122');
  check('I-2 unlinked pending + posted household cash twin keeps the duplicate check',
    flagged([row('p', 45, true, 'household-chequing', 'chequing-a'), row('s', 45, false, 'household-chequing', 'chequing-a')]), ['p', 's'],
    'lane A fence: receipts, cash, bills keep it');
  // End to end: a pending payroll twin beside the posted one leaves income at 1,400 and Surplus at its hand value.
  const w = world(); tx(w, B, 410);
  tx(w, 'chequing-a', -1400, { date: '2026-10-09', pending: true, payee: 'Invented employer', category: 'Payroll' });
  const s = active(advise(observe(w))).stackSummary.surplus;
  check('I-2 payroll twin end to end: [income term, Surplus]', [s.terms.income, s.amount], [1400, S(1400, 400, 410)],
    ':313; HIGH would be an income above 1,400');
}

// I-3 linked pair route (s22 r2; TL verification at integration): the posted amount plus the still-pending excess equals
// the larger amount. Pending 45 (p001) and posted 35 naming p001.
{
  const w = world(); tx(w, B, 410);
  tx(w, A, 45, { pending: true }, { plaidTransactionId: 'p001' });
  tx(w, A, 35, {}, { plaidTransactionId: 's001', plaidPendingTransactionId: 'p001' });
  const data = observe(w);
  const legs = data.liveOverlay.currentPeriodActuals.transactions.filter(r => r.account === A);
  const pend = legs.filter(r => r.pending).map(r => r.amount), post = legs.filter(r => !r.pending).map(r => r.amount);
  check('I-3 linked 45/35: [pending excess, posted]', [pend, post], [[10], [35]], 'larger 45 = 35 posted + 10 still pending');
  check('I-3 linked 45/35: excess + posted = the larger amount', pend.concat(post).reduce((a, b) => a + b, 0), 45, ':122');
  const s = active(advise(data)).stackSummary.surplus;
  check('I-3 linked 45/35: Surplus', s.amount, S(1400, 400, 410 + 45), ':122, :313 (Astra results.txt:17 gave 955)');
  // Reverse: posted is the larger (pending 35, posted 45): the pending leg adds nothing, Surplus counts 45 once.
  const w2 = world(); tx(w2, B, 410);
  tx(w2, A, 35, { pending: true }, { plaidTransactionId: 'p001' });
  tx(w2, A, 45, {}, { plaidTransactionId: 's001', plaidPendingTransactionId: 'p001' });
  const s2 = active(advise(observe(w2))).stackSummary.surplus;
  check('I-3 linked 35 pending / 45 posted: Surplus (the posted 45 once)', s2.amount, S(1400, 400, 410 + 45), ':121, :122');
}

// I-4 one pot, corrected pair (3.7 :313; :122): one authorization the shop posts as two receipts (both name it) is counted three
// times by the held reading, so the row reads over its plan and borrows room from Fuel. The corrected figure must give that room back:
// the deduction is still max(total budgeted 600, total spent), never less than the 600 budgeted.
{
  const split = (rows, fuel) => {
    const w = world();
    w.budget.push({ id: 'fuel', label: 'Fuel', class: 'essential', plannedPayday: 200, confidence: 'confirmed', from: ['Fuel'] });
    w.categories.push({ id: 112, name: 'Fuel' });
    const extra = fuel ? { category: 'Fuel', payee: 'Invented Gas' } : {};
    if (fuel) tx(w, B, 460);
    tx(w, A, rows[0], { ...extra, pending: true }, { plaidTransactionId: 'p001' });
    tx(w, A, rows[1], extra, { plaidTransactionId: 's001', plaidPendingTransactionId: 'p001' });
    tx(w, A, rows[2], extra, { plaidTransactionId: 's002', plaidPendingTransactionId: 'p001' });
    return active(advise(observe(w)));
  };
  const read = v => [v.stackSummary.surplus.amount, v.budgetHold, v.householdBudget.find(r => r.id === 'fuel').hold];
  // Groceries 300 pending, 200 + 90 posted: spent 300 + 90 = 390 of 400, nothing over. 1400 - max(600, 390) = 800.
  check('I-4 the overspent row was only a doubled authorization: [Surplus, Budget deduction, Fuel hold]',
    read(split([300, 200, 90])), [S(1400, 600, 390), 600, 200], ':313 the full budget is held; :75 low, never high');
  // Groceries 460 of 400 (60 over, drawn from Fuel); Fuel 50 pending, 30 + 10 posted: spent 60 of 200. 1400 - max(600, 520) = 800.
  check('I-4 the doubled authorization sits in the row that lends: [Surplus, Budget deduction, Fuel hold]',
    read(split([50, 30, 10], true)), [S(1400, 600, 460 + 60), 600, 140], ':313 the 60 over is deducted once');
}
console.log(`${checks - failures}/${checks} passed`);
assert.equal(failures, 0);
