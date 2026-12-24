'use strict';
// Read-only ACC2 world builder (invented fixtures only). buildWorld/observeWorld copied from ACC2-r1/run-acc2.cjs
// (unchanged logic, including the HELOC, obligations and bills options), bound to one tree.
const fs = require('node:fs');
const path = require('node:path');
module.exports = function createAcc2Lib(TREE) {
  const ACC2 = path.resolve(__dirname, '../../ACC2-r1');
  const H = require(path.join(TREE, 'test/acceptance/harness.js'));
  const Live = require(path.join(TREE, 'scripts/live-plan'));
  const F = require(path.join(TREE, 'public/forecast.js'));
  const FIX = JSON.parse(fs.readFileSync(path.join(ACC2, 'fixtures', 'acc2-fixtures.json'), 'utf8'));
const SYNC = d => ({ plaid_last_successful_update: d + 'T12:00:00.000Z', status: 'active' });
const clone = x => JSON.parse(JSON.stringify(x));

// ---------------------------------------------------------------- builder ---
function buildWorld(spec) {
  const d = FIX.defaults, asOf = spec.asOf || d.asOf;
  const w = H.baseWorld(asOf);
  w.categories.push({ id: 111, name: 'Credit Card Payment', exclude_from_totals: true });
  for (const c of spec.extraCategories || []) w.categories.push(JSON.parse(JSON.stringify(c)));
  for (const a of w.accounts) a.raw = SYNC(asOf);
  const cardIds = spec.cards || d.cards, noFeed = new Set(spec.noFeed || []);
  for (const id of cardIds) {
    const label = d.cardLabels[id], providerId = d.cardProviderIds[id];
    if (noFeed.has(id)) w.accounts.push({ id, providerId, role: 'revolving-credit', collection: 'debts', label, value: 0, raw: {} });
    else w.accounts.push({ id, providerId, role: 'revolving-credit', collection: 'debts', label, value: 0, balanceDate: asOf, raw: SYNC(asOf) });
  }
  w.debts = cardIds.map(id => ({ id, label: d.cardLabels[id], balance: 0, limit: 5000, structure: 'Revolving credit', rate: 19.99, secured: false, statementCloseDay: 13, minPayment: 25 }));
  if (spec.helocObserved) {
    w.accounts.push({ id: 'heloc', providerId: 9106, role: 'revolving-credit', collection: 'debts', label: 'Home line', value: 2500, balanceDate: asOf, raw: SYNC(asOf) });
    w.debts.push({ id: 'heloc', label: 'Home line', balance: 2500, limit: 5000, structure: 'Revolving credit', rate: 7.5, secured: true, statementCloseDay: 13 });
  }
  w.savingsPool = true;
  const goals = spec.goals || d.goals;
  w.tags = goals.map((g, i) => ({ id: 700 + i, name: 'g' + i }));
  w.commitments = goals.map(g => ({ id: g.id, label: g.label || ('Invented ' + g.id), amount: g.goal, date: g.date, confidence: 'confirmed', sinkingFund: true }));
  w.links = goals.map((g, i) => ({ tagId: 700 + i, goalRef: { kind: 'commitment', id: g.id }, occurrenceDate: g.date, effectiveFrom: '2026-09-01', effectiveThrough: g.through || '2026-12-31' }));
  w.accounts.find(a => a.id === 'savings').value = spec.pool != null ? spec.pool : d.pool;
  w.accounts.find(a => a.id === 'chequing-a').value = spec.billsCash != null ? spec.billsCash : d.billsCash;
  w.accounts.find(a => a.id === 'chequing-b').value = spec.spendingCash != null ? spec.spendingCash : d.spendingCash;
  w.planPatch = plan => {
    plan.nextDollar = { policy: 'true-surplus-highest-interest', provenance: 'owner-stated' };
    plan.cardPurchaseCoverage = { rule: 'aggregate-per-card-per-pay-period', payDownOnly: [],
      opening: { confirmed: true, asOf: '2026-10-09', currency: 'cad', fundingAccountId: 'chequing-a', purchases: [] } };
  };
  if (Array.isArray(spec.obligations)) w.obligations = JSON.parse(JSON.stringify(spec.obligations));
  if (Array.isArray(spec.bills)) w.bills = spec.bills.map(b => ({ id: b.id, label: b.label, amount: b.amount, frequency: 'monthly', day: b.day,
    confidence: 'confirmed', payee: b.payee, account: b.account || 'chequing-b', payingAccount: b.payingAccount || 'chequing-b',
    rule: { lunchMoneyItemNames: [b.ruleName || b.label] } }));
  if (Array.isArray(spec.budget)) w.budget = JSON.parse(JSON.stringify(spec.budget));
  const txs = [];
  const tx = f => { const a = w.accounts.find(x => x.id === (f.account || 'chequing-b')); return H.lm({ ...f, providerAccountId: a && a.providerId }); };
  txs.push(tx(d.payroll));
  for (const f of spec.txs || []) txs.push(tx(f));
  w.transactions = txs;
  return w;
}
function observeWorld(spec) {
  const w = buildWorld(spec);
  H.productionOpening(w);
  const plan = H.planOf(w);
  const result = Live.fromObservation({ data: H.canonicalOf(w, plan), payload: H.rawPayload(w), accountMap: H.accountMapOf(w), identity: H.identityOf(w) });
  const data = clone(result.data);
  if (Array.isArray(spec.periodHistory)) data.periodHistory = clone(spec.periodHistory);
  return data;
}
  return { H, Live, F, FIX, buildWorld, observeWorld };
};
