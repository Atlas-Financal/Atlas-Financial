'use strict';
// LANE-S1 (SAVE1 finding S1, release R1): a card payment whose card is not confirmed withholds cash and permissions, but
// the active period's plan figure stays, as the code comment at forecast-recommend.js withholdCurrentOperatingClaims says.
// Invented household only: income 1,400 per pay period, Budget planned 300 + 100 = 400, five fed cards, no bills due.
// Hand rule (W\AMENDMENTS-EXPORT.md): 3.1-2 "It must leave supported Budget deductions, Credit paid back / spent and
// projected Surplus intact"; 3.3(1) Surplus always shows a number; 3.3(2) a posted payment to a card that is not yet
// identified counts against Surplus in full, once ("can be low, never high"); 3.7 Budget deduction = max(total budgeted,
// total spent); 3.3(4) and disposition 2: no spending permission, transfer or sweep from unidentified evidence.
// So Balance After Deductions = 1400 - 0 - max(400, spent) - 0 - unidentified payments, estimated, and is saved numeric in
// the next baseline; the close, the chain past it, available cash and every permission stay withheld.
const assert = require('node:assert/strict');
process.env.RENDER = 'true';
process.env.RENDER_GIT_COMMIT = '0123456789abcdef0123456789abcdef01234567';
const H = require('./acceptance/harness'), Live = require('../scripts/live-plan'), F = require('../public/forecast');
const History = require('../scripts/private-period-history');

const DAY = '2026-10-14', INCOME = 1400, BUDGETED = 400;
const CARDS = [['travelvisa', 'Travel', 9101], ['cashback', 'Cash Back', 9102], ['tdcc', 'Emerald', 9103],
  ['triangle', 'Triangle', 9104], ['mbna', 'MBNA', 9105]];
const sync = d => ({ plaid_last_successful_update: d + 'T12:00:00.000Z', status: 'active' });
let seq = 97000;
function world() {
  const w = H.baseWorld(DAY);
  w.categories.push({ id: 111, name: 'Credit Card Payment', exclude_from_totals: true });
  for (const a of w.accounts) a.raw = sync(DAY);
  for (const [id, label, providerId] of CARDS) w.accounts.push({ id, providerId, role: 'revolving-credit', collection: 'debts', label, value: 420, raw: sync(DAY) });
  w.debts = CARDS.map(([id, label]) => ({ id, label, balance: 180, limit: 5000, minPayment: 25, apr: 19.99 }));
  w.planPatch = plan => { plan.cardPurchaseCoverage = { rule: 'aggregate-per-card-per-pay-period', opening: { confirmed: true,
    asOf: '2026-10-09', currency: 'cad', fundingAccountId: 'chequing-a', purchases: [] }, payDownOnly: [] }; };
  for (const date of ['2026-09-25', '2026-10-09']) add(w, 'chequing-a', -INCOME, { date, payee: 'Invented employer', category: 'Payroll' });
  return w;
}
function add(w, account, amount, fields) {
  const a = w.accounts.find(x => x.id === account);
  w.transactions.push(H.lm({ id: ++seq, account, providerAccountId: a.providerId, amount, ...fields }));
}
const buy = (w, card, amount, category = 'Groceries') => add(w, card, amount, { date: '2026-10-11', payee: 'Invented Grocer', category });
const payment = (w, amount, notes) => add(w, 'chequing-a', amount, { date: '2026-10-12', payee: 'Invented card payment', category: 111,
  originalName: 'TFR-TO C/C 9988', ...(notes ? { notes } : {}) });

function read(w) {
  H.productionOpening(w);
  const plan = H.planOf(w), payload = H.rawPayload(w), accountMap = H.accountMapOf(w);
  const data = Live.fromObservation({ data: H.canonicalOf(w, plan), payload, accountMap, identity: H.identityOf(w) }).data;
  const live = JSON.parse(JSON.stringify(data));
  const advice = F.recommend(live.plan, F.budgetAsOf(live), F.budgetRecommendInputs(live));
  const input = { data: H.canonicalOf(w, H.planOf(w)), payload: H.rawPayload(w, { captureCash: true }),
    accountMap: H.accountMapOf(w, { captureCash: true }), identity: H.identityOf(w), periods: [] };
  const now = () => new Date(Date.parse(input.payload.fetchedAt) + 60000);
  let baseline;
  try { baseline = History.capture({ ...input, kind: 'original' }, { now }); } catch (_) { baseline = History.capture({ ...input, kind: 'first-observed' }, { now }); }
  return { advice, active: advice.payPeriodViews.find(v => v.role === 'active'), saved: baseline.content.publication };
}

let checks = 0, failures = 0;
const check = (name, got, hand, rule) => {
  checks++;
  const ok = JSON.stringify(got) === JSON.stringify(hand);
  if (!ok) failures++;
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name}: got ${JSON.stringify(got)}, hand ${JSON.stringify(hand)} (${rule})`);
};
const PLAN = ['balanceAfterDeductions', 'afterHouseholdBudget', 'predictedEndingBalance'];
const WITHHELD = ['available', 'plannedPeriodClose', 'projectedEnding', 'paydaySweep', 'afterDebtRepayment', 'afterBigPurchases'];

const cases = [
  // L: a posted $25 card payment with no note: no card is identified, so it counts against the plan in full, once.
  { name: 'unnoted $25 payment', build: () => { const w = world(); buy(w, 'travelvisa', 280); payment(w, 25); return w; },
    hand: INCOME - Math.max(BUDGETED, 280) - 25, rule: '3.3(2) in full, once; 3.7' },
  // E3: the ledger note names the card it paid ("Card payment: ..."): the payment pays a purchase the Budget already counts.
  { name: 'noted $45 payment of a counted purchase', build: () => { const w = world(); buy(w, 'travelvisa', 280);
    buy(w, 'cashback', 45, 'Restaurants'); payment(w, 45, 'Card payment: TD Cash Back Visa'); return w; },
    hand: INCOME - Math.max(BUDGETED, 280 + 45), rule: '3.2 the note is read; 3.3(2) identified, already in Budget; 3.7' },
];
for (const c of cases) {
  const { advice, active, saved } = read(c.build());
  for (const key of PLAN) check(`${c.name}: ${key}`, active[key], c.hand, c.rule);
  check(`${c.name}: trust`, active.balanceAfterDeductionsTrust, 'estimated', '3.1-2: withhold the exact Surplus, keep the plan');
  check(`${c.name}: never above hand`, Number.isFinite(active.balanceAfterDeductions) && active.balanceAfterDeductions <= c.hand, true, '3.3 low, never high');
  check(`${c.name}: equals the Stack Surplus`, active.balanceAfterDeductions, active.stackSummary?.surplus?.amount, 'one fact, one figure');
  check(`${c.name}: baseline saves the plan figure`, [saved.balanceAfterDeductions, saved.balanceAfterDeductionsTrust], [c.hand, 'estimated'], 'S1/R1');
  for (const key of WITHHELD) check(`${c.name}: ${key} stays withheld`, active[key] ?? null, null, '3.3(4), disposition 2');
  check(`${c.name}: no weekly cap or spend permission`, [advice.weekly ?? null, advice.paydayAllocation?.spendPermission ?? null,
    advice.paydayAllocation?.weeklyCap ?? null], [null, null, null], '3.3(4)');
}
// Control: no card payment at all. Nothing is held, and the figure is exactly what it was (calculated, untagged).
{
  const w = world(); buy(w, 'travelvisa', 280);
  const { active } = read(w);
  check('control (no payment): balanceAfterDeductions', active.balanceAfterDeductions, INCOME - Math.max(BUDGETED, 280), '3.7');
  check('control (no payment): trust unchanged', active.balanceAfterDeductionsTrust ?? null, null, 'unchanged');
  check('control (no payment): plannedPeriodClose still published', Number.isFinite(active.plannedPeriodClose), true, 'unchanged');
}
console.log(`${checks - failures}/${checks} passed`);
assert.equal(failures, 0);
