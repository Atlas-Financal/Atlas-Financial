'use strict';
// LANE-A3 (TL ruling Dec 20; amendment 3.3(2) "Surplus can read low, never high"; 3.7 one pot; 3.8 one card, one hold).
// LANE-A2 kept a 1:1 unlinked look-alike pending twin from lowering the card-minimum offset. Where the pending/posted matcher
// refuses to pair because two or more same-key rows sit on one side (same card, date, amount and payee, no link), the
// pending rows are still UNRESOLVED look-alikes: they count as spending, but the minimum is offset only by what every
// reading shares, the posted amount(s). A pending row may be the authorization of a posted purchase, so in that reading the
// world is the posted-only world. Invented data only.
// Hand values (rule text + the fixture's own inputs, never read from the code's output): card-coverage world, income 1000,
// no bills, Budget Groceries 150 (under plan in every world here), one Travel card minimum 25 due in the period.
//   Surplus = 1000 - max(150, spent) - max(0, 25 - purchases common to every reading).
const assert = require('node:assert/strict');
const Live = require('../scripts/live-plan');
const Forecast = require('../public/forecast');

const pending = { is_pending: true, status: 'pending' };
const aggregate = require.resolve('./fixtures/card-coverage-aggregate-world');
function loadInventedWorld() {
  const registry = require.resolve('../docs/connectivity/transaction-identity.json');
  const modules = [registry, require.resolve('./fixtures/card-backfill-data'), aggregate];
  const previous = modules.map(id => [id, require.cache[id]]);
  require.cache[registry] = { id: registry, loaded: true, exports: { rules: [], billPaymentPayees: [] } };
  try { return require(aggregate).world; } finally {
    for (const [id, entry] of previous) { if (entry) require.cache[id] = entry; else delete require.cache[id]; }
  }
}
const world = loadInventedWorld();

// rows: [account, amount, date, kind, extra]; the card's live and opening posted balance follow its posted rows.
function read(rows) {
  const postedSum = rows.filter(r => r[0] === 'card' && !(r[4] && r[4].is_pending)).reduce((s, r) => s + r[1], 0);
  const input = world(rows, { identity: { rules: [], billPaymentPayees: [] }, edit(c) {
    c.payload.accounts[3].balance = 400 + postedSum;
    for (const account of c.payload.accounts) account.last_fetch = c.asOf + 'T17:00:00Z';
    c.data.debts.find(d => d.id === 'travelvisa').balance = 400 + postedSum;
  } });
  const { data } = Live.fromObservation(input);
  assert.equal(data.liveOverlay.applied, true);
  const advice = Forecast.recommend(data.plan, Forecast.budgetAsOf(data), Forecast.budgetRecommendInputs(data));
  const view = advice.payPeriodViews.find(v => v.role === 'active');
  const travel = view.stackSummary.credit.lines.find(row => row.id === 'travelvisa');
  return { coverage: advice.cardPurchaseCoverage, surplus: view.stackSummary.surplus, travel };
}

const results = [];
const check = (label, actual, hand, postedOnly) => results.push([label, actual, hand, postedOnly]);
const purchase = (amount, extra, date = null) => ['card', amount, date, 'purchase', extra];
const linkedPending = id => ({ ...pending, plaid_metadata: JSON.stringify({ transaction_id: id }) });

function proveAmbiguousShapes() {
  const p10 = read([purchase(10)]);
  check('posted 10 (posted-only reading)', p10.surplus.amount, 835);
  const p20 = read([purchase(10), purchase(10)]);
  check('posted 10 + posted 10 (posted-only reading)', p20.surplus.amount, 845);
  const p5 = read([purchase(5)]);
  check('posted 5 (posted-only reading)', p5.surplus.amount, 830);

  // H1: two pendings, one posted. Common to every reading: the posted 10. Spending 30 stays counted (Budget under plan).
  const h1 = read([purchase(10), purchase(10, pending), purchase(10, pending)]);
  check('H1 posted 10 + pending 10 + pending 10', h1.surplus.amount, 835, p10.surplus.amount);
  check('H1 card Spent counts all three', h1.travel.spent.amount, 30);
  check('H1 Credit deduction 25 - 10', h1.travel.deduction.amount, 15);
  const d1 = h1.travel.deduction;
  check('H1 target - countedOffset - beyondNetted = deduction', Math.round((d1.target - d1.countedOffset - d1.beyondNetted) * 100) / 100, d1.amount);

  // H2: two posteds, one pending. Common: the two posted purchases, 20.
  const h2 = read([purchase(10), purchase(10), purchase(10, pending)]);
  check('H2 posted 10 + posted 10 + pending 10', h2.surplus.amount, 845, p20.surplus.amount);
  check('H2 Credit deduction 25 - 20', h2.travel.deduction.amount, 5);

  // H3: three-way, two posteds and two pendings. Common: the posted 20.
  const h3 = read([purchase(10), purchase(10), purchase(10, pending), purchase(10, pending)]);
  check('H3 two posted 10 + two pending 10', h3.surplus.amount, 845, p20.surplus.amount);

  // H4: one posted 5, three pendings 5. Common: the posted 5 (a purchase may carry several authorizations).
  const h4 = read([purchase(5), purchase(5, pending), purchase(5, pending), purchase(5, pending)]);
  check('H4 posted 5 + three pending 5', h4.surplus.amount, 830, p5.surplus.amount);

  // H5: a provider-linked pair plus a stray unlinked look-alike pending of the same purchase. The linked pair counts once
  // (10); the stray may be another authorization of it. Common: 10.
  const h5 = read([purchase(10, linkedPending('plaid-a3-1')), purchase(10, { pending_transaction_id: 'plaid-a3-1' }), purchase(10, pending)]);
  check('H5 linked pair 10 + stray unlinked pending 10', h5.surplus.amount, 835, p10.surplus.amount);

  // H6: the ambiguous group beside an unrelated purchase on the same card (a different payee): only the group is limited.
  const other = ['card', 7, null, 'purchase', { payee: 'Invented hardware' }];
  const p10o = read([purchase(10), other]);
  check('posted 10 + other purchase 7 (posted-only reading)', p10o.surplus.amount, 842);
  const h6 = read([purchase(10), purchase(10, pending), purchase(10, pending), other]);
  check('H6 H1 group + other purchase 7', h6.surplus.amount, 842, p10o.surplus.amount);

  // H7: minimum covered by the posted purchases alone: the extra pendings change nothing.
  const p30 = read([purchase(30)]);
  const h7 = read([purchase(30), purchase(30, pending), purchase(30, pending)]);
  check('H7 posted 30 + two pending 30 (minimum covered)', h7.surplus.amount, 850, p30.surplus.amount);

  // Boundary control (not a look-alike under the ledger's possible-replacement identity, which includes the date): the
  // same amount and payee on different days are separate purchases, both count, as before (3.3: do not collapse two
  // genuinely separate purchases because amounts and dates are similar). Pinned so a widening is a deliberate ruling.
  const diffDate = read([purchase(10, null, '2026-09-19'), purchase(10, pending, '2026-09-20')]);
  check('boundary: posted 10 on 09-19 + pending 10 on 09-20 (separate purchases)', diffDate.surplus.amount, 845);
  // Boundary control: a different amount is a different purchase (the key includes the amount): 10 + 11 = 21 offsets, 846.
  const diffAmount = read([purchase(10), purchase(11, pending)]);
  check('boundary: posted 10 + pending 11, same day and payee (separate purchases)', diffAmount.surplus.amount, 846);
}

proveAmbiguousShapes();
let failures = 0;
for (const [label, actual, hand, postedOnly] of results) {
  const neverHigh = postedOnly === undefined || (typeof actual === 'number' && actual <= postedOnly);
  const ok = actual === hand && neverHigh;
  if (!ok) failures++;
  console.log(ok ? 'ok  ' : 'FAIL', label, '| value', actual, '| hand', hand, postedOnly === undefined ? '' : '| posted-only reading ' + postedOnly);
}
assert.equal(failures, 0, failures + ' check(s) off the hand value or above the posted-only reading');
