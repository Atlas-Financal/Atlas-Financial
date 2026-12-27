'use strict';
// #2604 with #2616. The Budget comes off once, as the larger of all planned and all spent. A purchase still pending with
// tomorrow's date is inside it, on a card as well as in cash. Pay the employer took back comes off beside it, never out of
// unused Budget room. Every figure is invented. Hand sums are written from the money that leaves the accounts.
const assert = require('node:assert/strict');
const { worker, controller, at, env } = require('./lib/test-admission-b-world');
const H = require('./acceptance/harness');
const Auto = require('../scripts/period-history-auto-capture');
const Capture = require('../scripts/period-history-refresh-capture');
const Pg = require('../scripts/private-period-history-postgres');
const { loadStackPage } = require('./lib/budget-page-harness');

const [START, TODAY, LAST, NEXT, LATER] = ['2026-12-18', '2026-12-30', '2026-12-31', '2027-01-01', '2027-01-04'];
const CATEGORY = { Groceries: 101, Restaurants: 102, Payroll: 108 }, CARD = 'travelvisa';
const PAYDAYS = ['2026-10-09', '2026-10-23', '2026-11-06', '2026-11-20', '2026-12-04', START, NEXT];
// A row: [account, date, amount, category, more]. `pending`: listed from TODAY, posted under its own date from NEXT on.
const spent = (amount, account = 'chequing-b', category = 'Groceries', more) => [account, '2026-12-20', amount, category, more];
const tomorrow = (amount, account = 'chequing-b') => [account, LAST, amount, 'Groceries', { pending: true }];
const nextPeriod = (amount, account = 'chequing-b') => [account, NEXT, amount, 'Groceries', { pending: true }];
const takenBack = amount => ['chequing-a', '2026-12-22', amount, 'Payroll', {}];

function archive() {
  const rows = [], client = { async query(sql, v = []) {
    if (['BEGIN', 'ROLLBACK', 'COMMIT'].includes(sql)) return { command: sql, rows: [] };
    if (sql.includes('advisory_xact_lock')) return { command: 'SELECT', rows: [{ locked: true }] };
    if (sql.startsWith('SELECT sequence')) return { command: 'SELECT', rows: structuredClone(rows) };
    assert(sql.startsWith('INSERT INTO ') && sql.includes('.revisions'), sql);
    rows.push({ sequence: v[0], revision_id: v[1], record: v[2] });
    return { command: 'INSERT', rowCount: 1 };
  } };
  return { open: async () => ({ ...Pg.createPeriodHistoryPostgresStore({ client }), claimWindow: async () => true, onLoss: () => () => {} }),
    closes: () => rows.map(r => (typeof r.record === 'string' ? JSON.parse(r.record) : r.record).content)
      .filter(c => c.kind === 'closing' && c.period.start === START).map(c => c.publication.closeStackSurplus?.amount) };
}
function household(day, stamp, rows, { restaurants, other, offers }) {
  const w = H.baseWorld(day), sync = { status: 'active', balance_last_update: stamp, plaid_last_successful_update: stamp };
  Object.assign(w.income[0], { amount: 1400, anchor: START });
  w.budget = [{ id: 'groceries', label: 'Groceries', class: 'essential', plannedPayday: 400, confidence: 'confirmed', from: ['Groceries'] }];
  if (restaurants) w.budget.push({ id: 'restaurants', label: 'Restaurants', class: 'essential', plannedPayday: restaurants, confidence: 'confirmed', from: ['Restaurants'] });
  if (other) w.budget.push({ id: 'other-spend', label: 'Other spending', plannedPayday: other, targetEffectiveFrom: '2026-12-01' });
  w.accounts[0].value = 5000;
  w.accounts.push({ id: CARD, providerId: 9101, role: 'revolving-credit', collection: 'debts', label: 'Travel Visa', value: 800 });
  w.debts = [{ id: CARD, label: 'Travel Visa', structure: 'Revolving', secured: false, pending: 0, balance: 800, limit: 5000, rate: 0.2,
    evidenceDate: day, minPayment: 25, statementCloseDay: 5 }];
  w.obligations = []; w.bills = [];
  w.planPatch = plan => { plan.cardPurchaseCoverage = { rule: 'aggregate-per-card-per-pay-period', payDownOnly: [],
    opening: { confirmed: true, asOf: START, currency: 'cad', fundingAccountId: 'chequing-a', purchases: [] } }; };
  // For the proposals: a goal without savings, card debt with a policy to pay it down, and no cash but this period's pay.
  if (offers) {
    const patch = w.planPatch, left = rows.filter(r => !r[4]?.pending && r[0] !== CARD).reduce((sum, r) => sum - r[2], 1400);
    w.savingsPool = true;
    w.commitments.push({ id: 'invented-laptop', label: 'Invented laptop', date: '2027-01-06', amount: 1800, confidence: 'confirmed', sinkingFund: true });
    w.accounts[0].value = left; w.accounts[1].value = 0;
    w.accounts.find(a => a.id === 'savings').value = 0;
    w.accounts.find(a => a.id === CARD).value = w.debts[0].balance = 2500;
    w.debts[0].minPayment = 0;
    w.planPatch = plan => { patch(plan); plan.opening.paydaySnapshot = { periodStart: START, asOf: START, opening: 0 };
      plan.nextDollar = { policy: 'true-surplus-highest-interest', provenance: 'owner-stated' }; };
  }
  const tx = (id, account, date, amount, category, pending = false, raw = {}) => Object.assign(H.lm({ id, date, amount, pending,
    category: CATEGORY[category], payee: category === 'Payroll' ? 'Invented employer' : 'Invented shop',
    ...(account === CARD ? { account: 'card', providerAccountId: 9101 } : { account }) }), raw);
  w.transactions = PAYDAYS.filter(d => d <= day).map((d, i) => tx(690000 + i, 'chequing-a', d, -1400, 'Payroll'));
  rows.forEach(([account, date, amount, category, { pending, until, bank, names } = {}], i) => {
    const waits = pending && day < (until || NEXT);
    if (date > day && !waits || pending && until && !waits) return;
    w.transactions.push(tx(700000 + i * 10 + (pending && !waits ? 1 : 0), account, date, amount, category, !!waits,
      { plaidTransactionId: bank || 'invented-' + i + (pending && !waits ? 's' : 'p'),
        ...(names || pending && !waits ? { plaidPendingTransactionId: names || 'invented-' + i + 'p' } : {}) }));
  });
  for (const a of w.accounts) { a.balanceDate = day; a.raw = sync; }
  H.productionOpening(w);
  const plan = H.planOf(w), payload = Object.assign(H.rawPayload(w), { fetchedAt: stamp });
  return { canonical: H.canonicalOf(w, plan), payload, identity: H.identityOf(w), accountMap: H.accountMapOf(w) };
}

async function play(rows, more = {}) {
  const visit = archive(), timer = archive(), seen = {};
  let control, shared;
  for (const day of [TODAY, LAST, LATER]) {
    const stamp = day + 'T16:00:00.000Z', o = household(day, stamp, rows, more);
    at(stamp);
    control ??= controller(o);
    const result = await worker(o), base = { canonical: o.canonical, env, now: () => new Date(Date.parse(stamp) + 30000),
      buildInput: (data, payload) => ({ data, payload, accountMap: o.accountMap, identity: o.identity, periods: [] }), readShared: async () => shared || null };
    if (day === LATER) await Auto.runOnce({ ...base, period: Auto.closedPeriod(o.canonical, day), windowStart: stamp,
      known: control.ctrl.closeKnown(o.canonical, env, LAST), observe: async () => ({ ...result.check, data: result.data }), openStore: timer.open });
    const page = (await control.page(result, o.canonical)).data, offer = control.offers.splice(0).at(-1);
    if (offer) await Capture.runWorker({ ...base, payload: offer.evidence.payload, priorPostedBillReceipts: offer.evidence.postedBillReceipts,
      transferPeriods: offer.transferPeriods, closeWaits: offer.closeWaits, olderCheck: offer.olderCheck, open: visit.open });
    shared = control.mem.exportClear();
    const views = (await loadStackPage({ data: structuredClone(page) })).context().recommendation.payPeriodViews;
    const surplusOf = start => views.find(v => v.start === start).stackSummary.surplus;
    seen[day] = surplusOf(START).amount;
    if (day === TODAY) {
      const { terms: t, amount } = surplusOf(START), view = views.find(v => v.start === START), b = view.predictedEndingBalanceTerms;
      assert.equal(Math.round((t.income - t.bills - t.household - t.mortgage - t.credit - amount) * 100), 0, 'the lines add up to the Surplus');
      if (b) assert.equal(b.balanceAfterDeductions, b.periodIncome - b.assignedBills - b.householdBudgetHold - (b.heldOutflowSpending || 0), 'and to the balance');
      seen.next = surplusOf(NEXT).amount;
    }
  }
  return [seen[TODAY], seen[LAST], seen[LATER], visit.closes(), timer.closes(), seen.next];
}

// Name, rows, [the day before the last, the last day, finished and both saves, the next period seen from today], how.
const cases = [
  ['a pending purchase of tomorrow just fills the plan', [spent(270), tomorrow(130)], [1000, 1000, 1000, 1000], '1,400 − 400'],
  ['it goes over the plan', [spent(350), tomorrow(130)], [920, 920, 920, 1000], '1,400 − (350 + 130)'],
  ['the same on a card', [spent(350), tomorrow(130, CARD)], [920, 920, 920, 1000], '1,400 − (350 + 130)'],
  ['pay taken back', [spent(130), takenBack(130)], [870, 870, 1140, 1000], '1,400 − 130 − 400, then − 130 − 130'],
  ['both, room left', [spent(130), tomorrow(130), takenBack(130)], [870, 870, 1010, 1000], '1,400 − 130 − 400, then − 130 − 260'],
  ['both, plan used up', [spent(270), tomorrow(130), takenBack(130)], [870, 870, 870, 1000], '1,400 − 130 − 400'],
  ['a purchase of the next payday belongs to that period', [spent(270), nextPeriod(500)], [1000, 1000, 1130, 900], '1,400 − 400; next 1,400 − 500'],
  // Everything spent (400 + the pending 300 once + the 100 + 100 already posted under it, 800 as the page counts it) passes all plans (700).
  ['pay taken back beside a pending purchase posted in parts', [spent(400, CARD), takenBack(200), [CARD, '2026-12-27', 300, 'Restaurants', { pending: true, bank: 'whole', until: LATER }],
    [CARD, '2026-12-28', 100, 'Groceries', { names: 'whole' }], [CARD, '2026-12-28', 100, 'Groceries', { names: 'whole' }]],
    [400, 400, 600, null], '1,400 − 200 − 800, then − 200 − 600 (no figure for the next period while it is open)', { restaurants: 100, other: 200 }],
];
// What the page offers on the day before the last: [Surplus, Savings now, extra debt, left after that debt]. Neither offer
// is above the Surplus and nothing is left below zero. Savings waits (null) while a purchase dated ahead is pending, as before.
async function offered(rows) {
  const stamp = TODAY + 'T16:00:00.000Z', o = household(TODAY, stamp, rows, { offers: true });
  at(stamp);
  const page = (await controller(o).page(await worker(o), o.canonical)).data;
  const advice = (await loadStackPage({ data: structuredClone(page) })).context().recommendation, view = advice.payPeriodViews.find(v => v.start === START);
  return [view.stackSummary.surplus.amount, advice.savingsFunding.period.proposal ?? null, view.extraDebt.allocated, view.afterDebtRepayment];
}
const offers = [
  ['offers, nothing unusual', [spent(130)], [1000, 1000, 1000, 0], '1,400 − 400'],
  ['offers after 130 of the pay is taken back', [spent(130), takenBack(130)], [870, 870, 870, 0], '1,400 − 130 − 400'],
  ['offers after 900 of the pay is taken back', [spent(130), takenBack(900)], [100, 100, 100, 0], '1,400 − 900 − 400'],
  ['offers beside a purchase pending for tomorrow', [spent(350), tomorrow(130)], [920, null, 920, 0], '1,400 − (350 + 130)'],
  ['the same on a card', [spent(350), tomorrow(130, CARD)], [920, null, 920, 0], '1,400 − (350 + 130)'],
  ['offers beside a purchase inside the plan', [spent(270), tomorrow(130)], [1000, null, 1000, 0], '1,400 − 400'],
];
// The fourth place: the planned-cost funding of the next period, and what may be set aside from today. In order: [next Surplus, its extra
// debt, its planned-cost funding, what is left after that funding, the same on the Savings page], then [Surplus, available from today, that
// plan's own part for the next period]. None is above the Surplus beside it; `null` with its reason only where the cash itself waits.
async function funded(rows) {
  const stamp = TODAY + 'T16:00:00.000Z', o = household(TODAY, stamp, rows, { offers: true });
  at(stamp);
  const page = (await controller(o).page(await worker(o), o.canonical)).data;
  const advice = (await loadStackPage({ data: structuredClone(page) })).context().recommendation;
  const [now, next] = [START, NEXT].map(start => advice.payPeriodViews.find(v => v.start === start)), f = next.plannedCostFunding, t = now.fromTodayFunding;
  if (f.contribution == null) assert.match(f.reason, /pending household-cash/, 'withheld for the pending cash, as before');
  else assert.equal(f.operatingPeriodSurplus, next.stackSummary.surplus.amount, 'it starts from the Surplus');
  return [next.stackSummary.surplus.amount, next.extraDebt.allocated, f.contribution, f.afterProposedFunding ?? null,
    advice.savingsFunding.lenses.find(l => l.key === 'payday').proposal, now.stackSummary.surplus.amount, t.availableNow ?? null,
    t.periods.find(p => p.payday === NEXT)?.contribution ?? null];
}
const ahead = (date, amount) => [CARD, date, amount, 'Groceries', { pending: true }];
const funding = [ // the invented goal is 1,800, so the next period could take all it has
  ['planned costs, nothing pending', [spent(270)], [1000, 1000, 1000, 0, 1000, 1000, 1000, 1000], 'next 1,400 − 400'],
  ['planned costs beside a card purchase of the next payday', [spent(270), nextPeriod(500, CARD)], [900, 900, 900, 0, 900, 1000, 1000, 900], 'next 1,400 − 500'],
  ['the same, later in that period', [spent(270), ahead('2027-01-08', 500)], [900, 900, 900, 0, 900, 1000, 1000, 900], 'next 1,400 − 500'],
  ['the same inside that plan', [spent(270), nextPeriod(300, CARD)], [1000, 1000, 1000, 0, 1000, 1000, 1000, 1000], 'next 1,400 − 400'],
  ['the same two periods ahead', [spent(270), ahead('2027-01-20', 500)], [1000, 1000, 1000, 0, 1000, 1000, 1000, 1000], 'next 1,400 − 400'],
  ['the same takes the whole pay', [spent(270), nextPeriod(1400, CARD)], [0, 0, 0, 0, 0, 1000, 1000, null], 'next 1,400 − 1,400'],
  ['the same in cash', [spent(270), nextPeriod(500)], [900, 900, null, null, null, 1000, null, null], 'next 1,400 − 500; the funding waits'],
  ['beside 130 of the pay taken back', [spent(130), takenBack(130), nextPeriod(500, CARD)], [900, 900, 900, 0, 900, 870, 870, null], 'next 1,400 − 500; now 1,400 − 130 − 400'],
  ['beside a purchase over the plan tomorrow', [spent(350), tomorrow(130, CARD), nextPeriod(500, CARD)], [900, 900, 900, 0, 900, 920, 920, 900], 'next 1,400 − 500; now 1,400 − (350 + 130)'],
];
(async () => {
  let failures = 0;
  for (const [name, rows, right, how] of funding) {
    const seen = await funded(rows).catch(e => e.message);
    try { assert.deepEqual(seen, right); console.log('  PASS  ' + name + ': ' + how); }
    catch { failures++; console.log('  FAIL  ' + name + ': ' + how + '\n        right ' + JSON.stringify(right) + '\n        seen  ' + JSON.stringify(seen)); }
  }
  for (const [name, rows, right, how] of offers) {
    const seen = await offered(rows).catch(e => e.message);
    try { assert.deepEqual(seen, right); console.log('  PASS  ' + name + ': ' + how); }
    catch { failures++; console.log('  FAIL  ' + name + ': ' + how + '\n        right ' + JSON.stringify(right) + '\n        seen  ' + JSON.stringify(seen)); }
  }
  for (const [name, rows, [today, last, closed, next], how, more] of cases) {
    const seen = await play(rows, more).catch(e => e.message), right = [today, last, closed, [closed], [closed], next];
    try { assert.deepEqual(seen, right); console.log('  PASS  ' + name + ': ' + how); }
    catch { failures++; console.log('  FAIL  ' + name + ': ' + how + '\n        right ' + JSON.stringify(right) + '\n        seen  ' + JSON.stringify(seen)); }
  }
  console.log(failures ? failures + ' failed' : 'All passed');
  process.exit(failures ? 1 : 0);
})();
