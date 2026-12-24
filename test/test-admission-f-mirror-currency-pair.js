'use strict';
// LANE-F item F4 (TL ruling D11, Dec 19): the mirror of F2. A linked card pair whose PENDING leg is in the household currency (CAD) and whose
// POSTED leg is another currency (a foreign-currency settlement row). Invented inputs; the production observer and the page's own Forecast.
// HAND VALUES from the rule text, never from the function under test:
//  - AMENDMENTS-EXPORT.md:122, :134, :145: a matched pending+posted pair counts once, at the larger amount, until settlement is final.
//  - AMENDMENTS-EXPORT.md:75 (3.3 item 2): "while anything is unsorted the figure can be low, never high": a counted purchase never disappears.
//  - D13 (TL, Dec 19): the CAD leg counts and the other-currency leg is not compared (no exchange rate is ever read).
//  - Income 1400 per pay, planned Groceries 400, Card B groceries 410: Surplus = 1400 - max(400, 410 + purchases on card A).
//    CAD pending 45 + USD posted 35: the posted USD row is not CAD evidence, the CAD authorization is the only CAD leg: 1400 - 410 - 45 = 945.
//    CAD pending 80 + USD posted 55: 1400 - 410 - 80 = 910.
// Controls: same-currency pairs (lane A), F2's cross-currency direction, and single-leg shapes read exactly as before.
const assert = require('node:assert/strict');
const H = require('./acceptance/harness'), Live = require('../scripts/live-plan'), F = require('../public/forecast');
const active = a => a.payPeriodViews.find(v => v.role === 'active');
const advise = d => F.recommend(d.plan, F.budgetAsOf(d), F.budgetRecommendInputs(d));
const A = 'travelvisa', B = 'cashback', day = '2026-10-14';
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
  w.planPatch = p => { p.cardPurchaseCoverage = { rule: 'aggregate-per-card-per-pay-period', opening: { confirmed: true, asOf: '2026-10-09', currency: 'cad',
    fundingAccountId: 'chequing-a', purchases: [] }, payDownOnly: [] }; };
  for (const when of ['2026-09-25', '2026-10-09', '2026-10-23'].filter(d => d <= day)) tx(w, 'chequing-a', -1400, { date: when, payee: 'Invented employer', category: 'Payroll' });
  return w;
}
function tx(w, key, amount, extra = {}, fields = {}) {
  const r = H.lm({ account: key, id: 95001 + w.transactions.length, providerAccountId: w.accounts.find(x => x.id === key).providerId,
    date: '2026-10-11', payee: 'Invented Market', amount, category: 'Groceries', ...extra });
  Object.assign(r, fields); w.transactions.push(r); return r;
}
function surplus(pending, posted, { pendingCurrency, postedCurrency, link = true } = {}) {
  const w = world();
  tx(w, B, 410);
  if (pending !== null) tx(w, A, pending, { pending: true }, { plaidTransactionId: 'p001', ...(pendingCurrency ? { currency: pendingCurrency } : {}) });
  tx(w, A, posted, {}, { plaidTransactionId: 's001', ...(link ? { plaidPendingTransactionId: 'p001' } : {}), ...(postedCurrency ? { currency: postedCurrency } : {}) });
  H.productionOpening(w);
  const plan = H.planOf(w), payload = H.rawPayload(w), accountMap = H.accountMapOf(w), identity = H.identityOf(w), canonical = H.canonicalOf(w, plan);
  const { data } = Live.fromObservation({ data: canonical, payload, accountMap, identity });
  const stack = active(advise(data)).stackSummary;
  assert.equal(stack.surplus.terms.income, 1400);
  return stack.surplus.amount;
}
const rows = [
  // [label, pending, posted, options, hand Surplus, why]
  ['CAD pending 45 linked to USD posted 35', 45, 35, { pendingCurrency: 'cad', postedCurrency: 'usd' }, 945, '1400 - 410 - 45: the CAD authorization counts'],
  ['CAD pending 80 linked to USD posted 55', 80, 55, { pendingCurrency: 'cad', postedCurrency: 'usd' }, 910, '1400 - 410 - 80'],
  ['CAD pending 35 linked to USD posted 45', 35, 45, { pendingCurrency: 'cad', postedCurrency: 'usd' }, 955, '1400 - 410 - 35: the USD leg is never compared'],
  ['CAD pending 45 linked to USD posted 45', 45, 45, { pendingCurrency: 'cad', postedCurrency: 'usd' }, 945, '1400 - 410 - 45'],
  // Controls that were already right and must not move.
  ['USD pending 45 linked to CAD posted 35 (F2 direction)', 45, 35, { pendingCurrency: 'usd', postedCurrency: 'cad' }, 955, '1400 - 410 - 35'],
  ['CAD pending 45 linked to CAD posted 35 (lane A control)', 45, 35, { pendingCurrency: 'cad', postedCurrency: 'cad' }, 945, 'larger counts once: 1400 - 410 - 45'],
  ['CAD pending 45 unlinked, USD posted 35: the USD leg is not CAD evidence', 45, 35, { pendingCurrency: 'cad', postedCurrency: 'usd', link: false }, 945, '1400 - 410 - 45'],
  ['CAD pending 45 alone', 45, null, { link: false }, 945, '1400 - 410 - 45'],
  ['USD pending 45 linked to USD posted 35 (no CAD evidence at all)', 45, 35, { pendingCurrency: 'usd', postedCurrency: 'usd' }, 990, 'no CAD leg exists: 1400 - 410'],
];
let failures = 0;
for (const [label, pending, posted, options, hand, why] of rows) {
  // 'CAD pending alone' has no posted row: surplus() always adds one, so that row is built with a pending-only world.
  const got = posted === null ? pendingOnly(pending) : surplus(pending, posted, options);
  console.log(label.padEnd(76), 'got', got, 'hand', hand, '(' + why + ')');
  try { assert.equal(got, hand, label); } catch (e) { failures++; console.error('FAIL', e.message); }
}
function pendingOnly(amount) {
  const w = world();
  tx(w, B, 410);
  tx(w, A, amount, { pending: true }, { plaidTransactionId: 'p001', currency: 'cad' });
  H.productionOpening(w);
  const plan = H.planOf(w), payload = H.rawPayload(w), accountMap = H.accountMapOf(w), identity = H.identityOf(w), canonical = H.canonicalOf(w, plan);
  const { data } = Live.fromObservation({ data: canonical, payload, accountMap, identity });
  return active(advise(data)).stackSummary.surplus.amount;
}
assert.equal(failures, 0);
console.log('PASS admission F4: a CAD pending leg of a linked cross-currency pair stays counted; same-currency, F2-direction and single-leg figures unchanged');
