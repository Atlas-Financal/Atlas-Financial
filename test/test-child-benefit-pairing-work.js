'use strict';
// Forecast asks of every deposit whether it is income the plan already counts, and part of that answer is the child benefit's
// pairing. It used to read the text of every ledger row again for every deposit, so the work grew with deposits times rows.
// Failure it catches: that coming back, or the cheaper order changing what is paired. Invented figures, worked out by hand.
const assert = require('node:assert/strict');
const F = require('../public/forecast');
const Fixture = require('./fixtures/budget-surface-data');

const BENEFIT = 437;
// The fixture household (pay period Aug 14 to 27, household day Aug 20) with a monthly benefit due on Aug 20, 60 more
// purchases, some small deposits, and the credits named. `counted`: reads of the account text of a purchase.
function household({ credits = [], deposits = 0 }) {
  const data = Fixture.served(), counted = { reads: 0 }, packet = data.liveOverlay.currentPeriodActuals;
  data.plan.income.push({ id: 'childBenefit', label: 'Synthetic benefit', frequency: 'monthly', day: 20, amount: BENEFIT, confidence: 'confirmed' });
  const like = packet.transactions.find(tx => tx.atlasAccountId === 'chequing-b' && tx.amount > 0);
  const row = (id, change) => ({ ...like, id, coverageRef: undefined, ...change });
  for (let i = 0; i < 60; i++) {
    const purchase = row('buy-' + i, { amount: 1, date: '2026-08-' + (14 + i % 6) });
    Object.defineProperty(purchase, 'atlasAccountId', { enumerable: true, get() { counted.reads++; return 'chequing-b'; } });
    packet.transactions.push(purchase);
  }
  const income = { isIncome: true, category: 'Income', categoryName: 'Income', merchant: 'Synthetic deposit' };
  for (let i = 0; i < deposits; i++) packet.transactions.push(row('small-' + i, { ...income, amount: -(3 + i), date: '2026-08-16' }));
  credits.forEach((change, i) => packet.transactions.push(row('credit-' + i, { ...income, amount: -BENEFIT, date: '2026-08-20', ...change })));
  return { data, counted };
}
function benefit(options) {
  const { data, counted } = household(options);
  const advice = F.recommend(data.plan, F.budgetAsOf(data), F.budgetRecommendInputs(data));
  const view = advice.payPeriodViews.find(period => period.role === 'active');
  const rows = view.income.filter(row => row.id === 'childBenefit');
  return { reads: counted.reads, rows: rows.map(row => [row.date, row.status, row.actual ?? null]), all: view.income.length };
}
let failures = 0;
const check = (name, fn) => { try { fn(); console.log('PASS ' + name); } catch (error) { failures++; console.log('FAIL ' + name + '\n  ' + String(error.message).split('\n').slice(0, 14).join('\n  ')); } };

const few = benefit({ deposits: 2 }), many = benefit({ deposits: 14 });
console.log('account text of a purchase read ' + few.reads + ' times with 2 deposits, ' + many.reads + ' with 14');
check('12 more deposits add no reading of the purchases at all', () => assert.equal(many.reads, few.reads));
const RECEIVED = [['2026-08-20', 'received', BENEFIT]];
for (const [name, credits, expected] of [
  ['paid on its day: received once', [{}], RECEIVED],
  ['paid six days early, in the same month and pay period: received', [{ date: '2026-08-14' }], RECEIVED],
  ['paid into Bills: not the benefit', [{ atlasAccountId: 'chequing-a', account: 'chequing-a' }], null],
  ['one dollar less: not the benefit', [{ amount: -(BENEFIT - 1) }], null],
  ['still pending: not received', [{ pending: true }], null],
  ['a transfer of the same amount: not the benefit', [{ kindHint: 'transfer', isIncome: false }], null],
  ['money going out of the same amount: not the benefit', [{ amount: BENEFIT }], null],
  ['two equal credits in one month: neither is taken as proof', [{}, { date: '2026-08-19' }], null],
]) check(name, () => {
  const { rows } = benefit({ credits });
  if (expected) assert.deepEqual(rows, expected);
  else assert.ok(rows.every(row => row[1] !== 'received' || row[2] === null), JSON.stringify(rows));
});
if (failures) { console.log(failures + ' check(s) failed'); process.exit(1); }
console.log('child benefit pairing: all checks passed');
