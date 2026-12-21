'use strict';
// LANE-F item F2 (TL ruling 2026-12-19 22:05 PT): a linked card pair whose pending leg was authorised in one currency and whose posted leg
// settled at a different converted amount in the household's currency (CAD). Invented inputs; the production observer and the page's own Forecast.
// HAND VALUES from the rule text, never from the function under test:
//  - AMENDMENTS-EXPORT.md:122, :134, :145: "a genuinely matched pair counts once ... while settlement is unresolved".
//  - AMENDMENTS-EXPORT.md:75 (3.3 item 2) "while anything is unsorted the figure can be low, never high": a counted purchase never disappears.
//  - Income 1400 per pay, planned Groceries 400, Card B groceries 410: Surplus = 1400 - max(400, 410 + purchases on card A). So with a CAD posted
//    purchase of 35 on card A the household spent 410 + 35 = 445 and Surplus is 1400 - 445 = 955; with 45 it is 945. The posted CAD amount is what the
//    bank settled in the household's currency, so it counts; a pending leg in another currency is not CAD evidence and is not compared with it.
// Amounts are never converted; no exchange rate is read. Controls: same-currency pairs (lane A) read exactly as before.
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
  ['USD pending 45 linked to CAD posted 35', 45, 35, { pendingCurrency: 'usd', postedCurrency: 'cad' }, 955, '1400 - 410 - 35: the posted CAD purchase counts'],
  ['USD pending 35 linked to CAD posted 45', 35, 45, { pendingCurrency: 'usd', postedCurrency: 'cad' }, 945, '1400 - 410 - 45'],
  ['USD pending 45 linked to CAD posted 45', 45, 45, { pendingCurrency: 'usd', postedCurrency: 'cad' }, 945, '1400 - 410 - 45'],
  // Controls that were already right: same-currency linked pairs (lane A) and the single-leg shapes.
  ['CAD pending 45 linked to CAD posted 35 (lane A control)', 45, 35, {}, 945, 'larger counts once: 1400 - 410 - 45'],
  ['CAD pending 35 linked to CAD posted 45', 35, 45, {}, 945, '1400 - 410 - 45'],
  ['CAD pending 45 unlinked to CAD posted 35 (look-alike, both count)', 45, 35, { link: false }, 910, '1400 - 410 - 45 - 35'],
  ['USD pending 45 unlinked, CAD posted 35: the USD leg is not CAD evidence', 45, 35, { pendingCurrency: 'usd', postedCurrency: 'cad', link: false }, 955, '1400 - 410 - 35'],
  ['CAD posted 35 alone', null, 35, { link: false }, 955, '1400 - 410 - 35'],
  // Not changed by F2 (named residuals in the report): a posted row that is not CAD stays out of the CAD packet exactly as before.
  ['USD pending 45 linked to USD posted 35 (no CAD evidence at all)', 45, 35, { pendingCurrency: 'usd', postedCurrency: 'usd' }, 990, 'no CAD leg exists: 1400 - 410'],
];
let failures = 0;
for (const [label, pending, posted, options, hand, why] of rows) {
  const got = surplus(pending, posted, options);
  console.log(label.padEnd(72), 'got', got, 'hand', hand, '(' + why + ')');
  try { assert.equal(got, hand, label); } catch (e) { failures++; console.error('FAIL', e.message); }
}
assert.equal(failures, 0);
console.log('PASS admission F2: a CAD posted leg of a linked cross-currency pair counts; same-currency and single-leg figures unchanged');
