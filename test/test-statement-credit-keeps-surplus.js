'use strict';
// #2630. A card credit nobody has identified is ignored until it is (Amendment 3.3, 1 and 2): it is no income, no payment and no
// reason for a dash. The running Surplus is the figure of the same household without it. While the bank still showed the credit as
// pending, the Surplus went blank beside money back into Bills that names no card, and beside a late payroll.
// Everything invented. By hand, December 18 to 31: pay 1,000, Budget 150, 90 of it spent.
//   on time: 1,000 - 150 = 850; a minimum of 25 due December 29: 825; 70 sent from Bills to no known card: 850 - 70 = 780.
//   payroll late: 0 - 150 = -150; with the minimum -175; with the 70 sent -220.
//   the 70 back into Bills is unidentified as well, so it adds nothing.
const assert = require('node:assert/strict');
const H = require('./acceptance/harness');
const Live = require('../scripts/live-plan');
const F = require('../public/forecast');
const { loadStackPage } = require('./lib/budget-page-harness');

const START = '2026-12-18', DAY = '2026-12-30', CARD = 'mbna', BILLS = 'chequing-a', WEEKLY = 'chequing-b';
const row = (date, account, amount, category, extra = {}) => ({ date, account, amount, category, ...extra });
const credit = (pending, amount = 100) => row('2026-12-28', CARD, -amount, 'Uncategorised', { pending, payee: 'STATEMENT CREDIT' });
const moved = (account, amount, extra = {}) => row('2026-12-27', account, amount, 'Transfer', { payee: 'AB123 TFR-TO C/C', ...extra });

function observation(extra, { minimum = 0, late = false } = {}) {
  const w = H.baseWorld(DAY);
  w.windowStart = '2026-12-04';
  w.income[0] = { ...w.income[0], anchor: START, amount: 1000 };
  w.budget[0].plannedPayday = 150;
  w.budget[1].plannedPayday = 0;
  w.accounts.push({ id: CARD, label: 'Invented card', providerId: 9101, role: 'revolving-credit', collection: 'debts',
    value: 1000, held: true, balanceDate: DAY, raw: { credit_limit: 5000 } });
  w.debts = [{ id: CARD, label: 'Invented card', structure: 'Revolving', secured: false, balance: 1000, pending: 0,
    limit: 5000, rate: 0, evidenceDate: DAY, statementCloseDay: 17 }];
  w.obligations = minimum ? [{ id: 'minimum', label: 'Invented minimum', debtId: CARD, effect: 'payment', frequency: 'once',
    date: '2026-12-29', amount: minimum, payingAccount: BILLS, confidence: 'confirmed' }] : [];
  const rows = [...(late ? [] : [row(START, BILLS, -1000, 'Payroll', { payee: 'Invented employer' })]),
    row('2026-12-19', WEEKLY, 90, 'Groceries'), ...extra];
  for (const tx of rows) {
    const account = w.accounts.find(a => a.id === tx.account);
    w.transactions.push(H.lm({ ...tx, providerAccountId: account.providerId }));
    if (!tx.pending) account.value += account.held ? tx.amount : -tx.amount;
  }
  w.planPatch = plan => {
    plan.opening = { asOf: START, representedEvents: [] };
    plan.cardPurchaseCoverage = { rule: 'aggregate-per-card-per-pay-period', payDownOnly: [],
      ...require('./fixtures/card-coverage-opening')(w.windowStart) };
  };
  H.productionOpening(w);
  const payload = H.rawPayload(w);
  for (const tx of payload.transactions.filter(t => /PAYMENT|TFR-TO/.test(t.payee))) Object.assign(tx, { category_id: null, category_name: 'Credit Card Payment' });
  for (const account of payload.plaid_accounts) Object.assign(account, { status: 'active', balance_last_update: payload.fetchedAt,
    last_fetch: payload.fetchedAt, plaid_last_successful_update: payload.fetchedAt });
  return { payload, data: H.canonicalOf(w, H.planOf(w)), accountMap: H.accountMapOf(w), identity: H.identityOf(w), periods: [] };
}

async function read(rows, options) {
  const { data } = Live.fromObservation(observation(rows, options));
  if (options.scoped) data.liveOverlay.scopedCardRefresh = true;
  const advice = F.recommend(data.plan, F.budgetAsOf(data), F.budgetRecommendInputs(data));
  const view = advice.payPeriodViews.find(v => v.role === 'active');
  const page = await loadStackPage({ data });
  assert.equal(page.selectPeriod(START), START);
  const shown = page.blockHtml('waterfall').match(/data-source="stackSummary\.surplus\.amount"[^>]*>([^<]*)</)?.[1];
  return { shown: shown ? Number(shown.replace(/\u2212/g, '-').replace(/[^\d.-]/g, '')) : null, surplus: view.stackSummary.surplus,
    permission: [view.fromTodayFunding?.availableNow ?? null, advice.weekly ?? null, advice.paydayAllocation?.spendPermission ?? null] };
}

const back = moved(BILLS, -70), sent = moved(BILLS, 70), paid = moved(BILLS, 70, { notes: 'card payment: MBNA' });
const receipt = row('2026-12-27', CARD, -70, 'Transfer', { payee: 'PAYMENT - THANK YOU' });
const late = { late: true };
const cases = [ // name, other rows, options, hand
  ['the credit alone', [], {}, 850],
  ['a minimum it does not pay', [], { minimum: 25 }, 825],
  ['money back into Bills', [back], {}, 850],
  ['money back into Bills and a minimum', [back], { minimum: 25 }, 825],
  ['money back into Bills and an unnamed payment', [back, moved(BILLS, 70, { date: '2026-12-24' })], {}, 780],
  ['a payment receipt whose debit nobody has found', [receipt], {}, 850],
  ['that receipt, money back into Bills and a minimum', [receipt, back], { minimum: 25 }, 825],
  ['late payroll', [], late, -150],
  ['late payroll and that receipt', [receipt], late, -150],
  ['late payroll and a minimum', [], { ...late, minimum: 25 }, -175],
  ['late payroll and money back into Bills', [back], late, -150],
  ['late payroll and an unnamed payment', [sent], late, -220],
  ['late payroll and a named payment', [paid, receipt], late, -220],
];

(async () => {
  const failures = [];
  for (const [name, rows, options, hand] of cases) {
    for (const [kind, credits] of [['without', []], ['posted', [credit(false)]], ['pending', [credit(true)]], ['two', [credit(true), credit(true, 40)]]]) {
      const seen = await read([...rows, ...credits], options);
      if (seen.shown !== hand || seen.surplus.amount !== hand) failures.push({ name, kind, hand, shown: seen.shown, amount: seen.surplus.amount });
      else {
        if (kind === 'pending' || kind === 'two') assert.equal(seen.surplus.trust, 'estimated', name + ', ' + kind + ': an estimate');
        for (const key of ['paymentHold', 'dependsOn', 'status']) assert.equal(seen.surplus[key], undefined, name + ', ' + kind + ': no ' + key);
        assert.equal(seen.surplus.incomeBasis, options.late ? 'verified-only' : undefined, name + ', ' + kind + ': the income counted');
      }
      if (kind === 'pending' || kind === 'two') assert.deepEqual(seen.permission, [null, null, null], name + ', ' + kind + ': no spending permission');
    }
  }
  for (const [options, hand] of [[{ scoped: true }, 850], [{ ...late, scoped: true }, -150]]) {
    const seen = await read([back, credit(true)], options);
    assert.deepEqual([seen.shown, seen.surplus.amount], [hand, hand], 'a refresh accepted for the cards it could read: ' + hand);
  }
  // Another open question than the card credit still keeps the dash: a credit into Weekly nobody has named (R43).
  for (const options of [{}, late]) {
    const seen = await read([moved(WEEKLY, -70), credit(true)], options);
    assert.deepEqual([seen.shown, seen.surplus.amount], [null, null], 'a credit into Weekly keeps its dash');
  }
  assert.deepEqual(failures, []);
  console.log('test-statement-credit-keeps-surplus: ' + cases.length * 4 + ' readings match the hand sums');
})().catch(error => { console.error(error); process.exitCode = 1; });
