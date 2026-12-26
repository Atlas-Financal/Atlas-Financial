'use strict';
/* #2570: two equal purchases on the same day, account and shop, one posted and one pending.
 * Only a proven link (the bank's own reference, or a row the ledger itself joined) makes the pending row a copy.
 * Without proof both count: the lower Surplus stands, and a real unlinked copy waits so it never stays too low for good.
 * Played through the real refresh and BOTH savers (refresh and timed) over Dec 30..Jan 5.
 * Invented figures only. `node test/test-equal-cash-purchases-pending.js [case...]` */
const assert = require('node:assert/strict');
const path = require('node:path');
require('../scripts/scoped-card-admission');
const driver = require('./lib/refresh-household/driver')(path.join(__dirname, '..'), {
  identity: {
    schema: 'atlas-provider-transaction-identity/v1',
    billPaymentPayees: [],
    rules: [
      { eventId: 'payroll', payeePattern: 'Invented Employer', atlasAccountId: 'chequing-a', direction: 'credit' },
      { eventId: 'hydro', payeePattern: 'Invented Hydro Co', atlasAccountId: 'chequing-a', direction: 'debit' },
      { eventId: 'internet', payeePattern: 'Invented Internet Co', atlasAccountId: 'chequing-a', direction: 'debit' },
    ],
  },
});

const START = '2026-11-06';
const PERIOD = { start: '2026-12-18', end: '2026-12-31' };
const NEXT = { start: '2027-01-01', end: '2027-01-14' };
const CASH = { 'chequing-a': 1001, 'chequing-b': 1002, savings: 1003 };
const CARDS = { cashback: 2002, travelvisa: 2001, tdcc: 2003, heloc: 2004, mbna: 2005, triangle: 2006 };
const CATS = { Groceries: 501, Payroll: 507, Transfer: 508, Utilities: 510, 'Credit Card Payment': 515 };
const DAYS = ['2026-12-30', '2026-12-31', '2027-01-01', '2027-01-02', '2027-01-03', '2027-01-04', '2027-01-05'];

driver.setMap({
  schema: 'atlas-provider-account-map/v1',
  provider: 'lunchmoney',
  scope: 'live',
  mappings: [
    ...Object.entries(CASH).map(([id, n]) => ({
      providerAccountId: String(n), canonical: { collection: 'cash', id }, atlasRole: 'household-cash',
    })),
    ...Object.entries(CARDS).map(([id, n]) => ({
      providerAccountId: String(n), canonical: { collection: 'debts', id }, atlasRole: id === 'heloc' ? 'heloc' : 'revolving-credit',
    })),
  ],
});

function makeCanonical({ pay = 2000, bill = 200, budget = 400, payDownOnly = [], open } = {}) {
  const bills = bill > 0 ? [
    { id: 'hydro', label: 'Invented Hydro Co', amount: bill, day: 20, payee: 'Invented Hydro Co', frequency: 'monthly', confidence: 'confirmed', payingAccount: 'chequing-a' },
    { id: 'internet', label: 'Invented Internet Co', amount: bill, day: 5, payee: 'Invented Internet Co', frequency: 'monthly', confidence: 'confirmed', payingAccount: 'chequing-a' },
  ] : [];
  return {
    meta: { asOf: START, title: 'Invented household 2570' },
    accounts: [],
    revolvingExtra: [],
    debts: Object.keys(CARDS).map(id => ({
      id, label: 'Invented ' + id, structure: id === 'heloc' ? 'Interest-only revolving' : 'Revolving',
      secured: id === 'heloc', balance: 500, pending: 0, rate: 0, limit: 8000, statementCloseDay: 14, evidenceDate: START,
    })),
    plan: {
      opening: { asOf: START, representedEvents: [] },
      windowDays: 28,
      defaults: { targetBuffer: 0, extraDebtMonthly: 0 },
      startingCash: {
        breakdown: Object.keys(CASH).map(id => ({
          id, label: 'Invented ' + id, value: open[id], evidenceDate: START, confidence: 'confirmed',
        })),
      },
      income: [{ id: 'payroll', label: 'Invented salary', frequency: 'biweekly', anchor: START, amount: pay, confidence: 'confirmed' }],
      bills,
      obligations: [],
      commitments: [],
      groups: [],
      funding: { options: [] },
      cardPurchaseCoverage: {
        rule: 'aggregate-per-card-per-pay-period',
        payDownOnly,
        opening: { asOf: START, confirmed: true, currency: 'cad', fundingAccountId: 'chequing-a', purchases: [] },
      },
      budget: {
        categories: [{ id: 'groceries', label: 'Groceries', class: 'essential', plannedPayday: budget, confidence: 'confirmed', from: ['Groceries'] }],
      },
    },
  };
}

const row = (id, acct, date, amount, payee, cat, more = {}) => ({ id, acct, date, amount, payee, cat, ...more });
function baseHistory({ pay = 2000, bill = 200, priorGroceries = 300, p2Groceries = 0 } = {}) {
  const out = [
    ...['2026-11-06', '2026-11-20', '2026-12-04', '2026-12-18', '2027-01-01'].map((d, i) =>
      row(100 + i, 'chequing-a', d, -pay, 'Invented Employer', 'Payroll')),
    ...['2026-11-10', '2026-11-24', '2026-12-08', '2026-12-22'].map((d, i) =>
      row(300 + i, 'chequing-b', d, priorGroceries, 'Invented Market', 'Groceries')),
  ];
  if (bill > 0) {
    out.push(
      ...['2026-11-20', '2026-12-20'].map((d, i) => row(200 + i, 'chequing-a', d, bill, 'Invented Hydro Co', 'Utilities')),
      ...['2026-11-05', '2026-12-05', '2027-01-05'].map((d, i) => row(210 + i, 'chequing-a', d, bill, 'Invented Internet Co', 'Utilities')),
    );
  }
  if (p2Groceries > 0) out.push(row(350, 'chequing-b', '2027-01-02', p2Groceries, 'Invented Market', 'Groceries'));
  return out;
}

const at = (day, hour) => new Date(Date.parse(day + 'T00:00:00Z') + (hour + 8) * 3600000);
const visible = (rows, day) => rows.filter(r => {
  const start = r.from || r.date;
  if (day < start) return false;
  if (r.gone && day >= r.gone) return false;
  return true;
});

function snapshot(rows, open, day, hour) {
  const when = new Date(at(day, hour) - 600000).toISOString();
  const seen = visible(rows, day);
  const movedPosted = id => seen.filter(r => r.acct === id && !r.pending && !r.group && r.date >= START).reduce((s, r) => s + r.amount, 0);
  const stamp = {
    currency: 'cad', institution_name: 'Invented Bank',
    balance_last_update: when, last_fetch: when, plaid_last_successful_update: when, status: 'active',
  };
  const named = id => ({ name: 'Invented ' + id, display_name: 'Invented ' + id });
  return {
    tags: [], recurring: [],
    categories: Object.entries(CATS).map(([name, id]) => ({
      id, name, is_income: name === 'Payroll',
      exclude_from_totals: ['Transfer', 'Credit Card Payment'].includes(name),
      exclude_from_budget: false, archived: false, is_group: false,
    })),
    accounts: [
      ...Object.entries(CASH).map(([id, n]) => ({
        id: n, ...named(id), type: 'depository', subtype: 'checking',
        balance: (open[id] - movedPosted(id)).toFixed(2), limit: null, ...stamp,
      })),
      ...Object.entries(CARDS).map(([id, n]) => ({
        id: n, ...named(id), type: 'credit', subtype: 'credit card',
        balance: (500 + movedPosted(id)).toFixed(2), limit: 8000, ...stamp,
      })),
    ],
    transactions: seen.map(r => ({
      id: r.id, date: r.date, amount: r.amount.toFixed(4), currency: 'cad',
      payee: r.payee, original_name: r.oname || r.payee, notes: r.notes || null,
      category_id: CATS[r.cat], plaid_account_id: CASH[r.acct] || CARDS[r.acct],
      is_pending: r.pending === true, group_parent_id: r.parent || null,
      ...(r.group ? { is_group_parent: true } : {}),
      pending_transaction_id: r.predecessor ?? null,
      status: r.pending ? 'pending' : 'reviewed', tag_ids: [], recurring_id: null,
      plaid_metadata: r.plaid ? {
        transaction_id: r.plaid, pending_transaction_id: r.pplaid || null, pending: r.pending === true,
      } : null,
    })),
  };
}

function closingOf(session) {
  const rows = session.rows.map(r => JSON.parse(r.record).content)
    .filter(c => c.kind === 'closing' && c.period.start === PERIOD.start);
  if (!rows.length) return null;
  const last = rows.at(-1);
  return { amount: last.publication.closeStackSurplus?.amount ?? null, state: last.closingState, count: rows.length };
}

function surplusOf(data, start) {
  const v = driver.advise(data).payPeriodViews.find(x => x.start === start);
  return v?.stackSummary?.surplus?.amount ?? null;
}

async function play(extraRows, opts = {}) {
  const open = { 'chequing-a': 9000, 'chequing-b': 3000, savings: 3000 };
  const history = baseHistory(opts).filter(row => !opts.replaceDecemberBill || row.id !== 201);
  const all = [...history, ...extraRows];
  const canon = () => makeCanonical({ ...opts, open });
  const step = (day, hour) => [canon(), at(day, hour).toISOString(), snapshot(all, open, day, hour)];
  const refS = driver.session();
  const timS = driver.session();
  const byDay = {};
  for (const day of opts.days || DAYS) {
    const fin = day >= '2027-01-01';
    const r = await refS.refresh(...step(day, 12), 'ok', true);
    await timS.refresh(...step(day, 12), 'ok', false);
    if (fin) await timS.timed(...step(day, 12.2), PERIOD);
    byDay[day] = {
      run: surplusOf(r.data, fin ? NEXT.start : PERIOD.start),
      fin: fin ? surplusOf(r.data, PERIOD.start) : null,
      ref: closingOf(refS),
      tim: closingOf(timS),
    };
  }
  return byDay;
}

const SHOP = 'Invented Corner Grocer';
const g40 = (acct = 'chequing-b') => row(400, acct, '2026-12-28', 40, 'Invented Market', 'Groceries');
const g100 = (acct = 'chequing-b') => row(400, acct, '2026-12-28', 100, 'Invented Market', 'Groceries');
const f4Rows = (acct, tag, { noPlaid = false, linkedPost = false } = {}) => [
  g40('chequing-b'),
  row(901, acct, '2026-12-30', 60, SHOP, 'Groceries', noPlaid ? {} : { plaid: `p-${tag}-a` }),
  row(902, acct, '2026-12-30', 60, SHOP, 'Groceries', noPlaid ? { pending: true, gone: '2027-01-02' } : { plaid: `p-${tag}-bp`, pending: true, gone: '2027-01-02' }),
  row(903, acct, '2026-12-30', 60, SHOP, 'Groceries', noPlaid ? { from: '2027-01-02' }
    : { plaid: `p-${tag}-b`, ...(linkedPost ? { pplaid: `p-${tag}-bp` } : {}), from: '2027-01-02' }),
];

const CASES = {
  async 'control: ordinary 300 groceries'() {
    const d = await play([]);
    assert.equal(d['2026-12-30'].run, 1400);
    assert.equal(d['2026-12-31'].run, 1400);
    assert.equal(d['2027-01-01'].fin, 1500);
    assert.equal(d['2027-01-01'].ref?.amount, 1500);
    assert.equal(d['2027-01-01'].tim?.amount, 1500);
    assert.equal(d['2027-01-05'].fin, 1500);
    return { d, note: 'run=1400 fin=1500 saved=1500(Jan1)' };
  },
  async '1a: F4 unlinked on chequing-a'() {
    const d = await play(f4Rows('chequing-a', '1a'));
    assert.equal(d['2026-12-30'].run, 1340, 'Dec 30 running must count both 60s');
    assert.equal(d['2026-12-31'].run, 1340, 'Dec 31 running must count both 60s');
    assert.equal(d['2027-01-01'].fin, 1340, 'Jan 1 finished must count both 60s');
    assert.notEqual(d['2027-01-01'].ref?.amount, 1400, 'refresh must never save 1400');
    assert.notEqual(d['2027-01-01'].tim?.amount, 1400, 'timer must never save 1400');
    assert.equal(d['2027-01-05'].fin, 1340);
    assert.equal(d['2027-01-05'].ref?.amount, 1340);
    assert.equal(d['2027-01-05'].tim?.amount, 1340);
    return { d, note: `run=${d['2026-12-30'].run} jan1=${d['2027-01-01'].fin} saved=${d['2027-01-05'].ref?.amount}/${d['2027-01-05'].tim?.amount}` };
  },
  async '1b: F4 no-plaid on chequing-b (weekly)'() {
    const d = await play(f4Rows('chequing-b', '1b', { noPlaid: true }));
    assert.equal(d['2026-12-30'].run, 1340);
    assert.equal(d['2026-12-31'].run, 1340);
    assert.equal(d['2027-01-01'].fin, 1340);
    assert.notEqual(d['2027-01-01'].ref?.amount, 1400);
    assert.notEqual(d['2027-01-01'].tim?.amount, 1400);
    assert.equal(d['2027-01-05'].ref?.amount, 1340);
    assert.equal(d['2027-01-05'].tim?.amount, 1340);
    return { d, note: `run=${d['2026-12-30'].run} jan1=${d['2027-01-01'].fin} saved=${d['2027-01-05'].ref?.amount}/${d['2027-01-05'].tim?.amount}` };
  },
  async '2a: F4 on everyday card (travelvisa)'() {
    const d = await play(f4Rows('travelvisa', '2a', { linkedPost: true }));
    assert.equal(d['2026-12-30'].run, 1340);
    assert.equal(d['2026-12-31'].run, 1340);
    assert.equal(d['2027-01-01'].fin, 1340);
    assert.equal(d['2027-01-05'].ref?.amount, 1340);
    assert.equal(d['2027-01-05'].tim?.amount, 1340);
    return { d, note: `run=${d['2026-12-30'].run} jan1=${d['2027-01-01'].fin} saved=${d['2027-01-05'].ref?.amount}/${d['2027-01-05'].tim?.amount}` };
  },
  async '2b: F4 on pay-down card (tdcc)'() {
    const d = await play(f4Rows('tdcc', '2b', { linkedPost: true }), { payDownOnly: ['tdcc'] });
    // Pay-down card: while running, both 60s count in Budget (460) + unexpected pay-down activity (120) -> 1220 (not 1340).
    // Finished period counts both 60s in Budget (460) -> 1340 (not 1400). Right today on main1225; must stay right.
    assert.equal(d['2026-12-30'].run, 1220, '2b Dec 30 run');
    assert.equal(d['2026-12-31'].run, 1220, '2b Dec 31 run');
    assert.equal(d['2027-01-01'].fin, 1340, '2b Jan 1 fin');
    assert.equal(d['2027-01-05'].fin, 1340, '2b Jan 5 fin');
    assert.equal(d['2027-01-05'].ref?.amount, 1340, '2b Jan 5 ref');
    assert.equal(d['2027-01-05'].tim?.amount, 1340, '2b Jan 5 tim');
    return { d, note: `run=${d['2026-12-30'].run} jan1=${d['2027-01-01'].fin} saved=${d['2027-01-05'].ref?.amount}/${d['2027-01-05'].tim?.amount}` };
  },
  async '3a: Atlas failing card case (Dot A/B/C)'() {
    const opts = { pay: 1400, bill: 0, budget: 300, priorGroceries: 260, p2Groceries: 300 };
    const dA = await play([
      row(901, 'travelvisa', '2026-12-30', 100, SHOP, 'Groceries', { plaid: 'da-1' }),
      row(902, 'travelvisa', '2026-12-30', 100, SHOP, 'Groceries', { plaid: 'da-2p', pending: true, gone: '2027-01-02' }),
      row(903, 'travelvisa', '2026-12-30', 100, SHOP, 'Groceries', { plaid: 'da-2', pplaid: 'da-2p', from: '2027-01-02' }),
    ], opts);
    assert.equal(dA['2026-12-30'].run, 940, 'World A must be 940 while second card purchase pending');
    assert.equal(dA['2027-01-01'].fin, 940);
    assert.equal(dA['2027-01-05'].ref?.amount, 940);
    assert.equal(dA['2027-01-05'].tim?.amount, 940);
    const dB = await play([
      row(901, 'travelvisa', '2026-12-30', 100, SHOP, 'Groceries', { plaid: 'db-1', pplaid: 'db-1p' }),
      row(902, 'travelvisa', '2026-12-30', 100, SHOP, 'Groceries', { plaid: 'db-1p', pending: true, gone: '2027-01-02' }),
    ], opts);
    assert.equal(dB['2026-12-30'].run, 1040, 'World B linked twin must count once');
    assert.equal(dB['2027-01-05'].ref?.amount, 1040);
    assert.equal(dB['2027-01-05'].tim?.amount, 1040);
    return { d: dA, note: `A=${dA['2026-12-30'].run}/${dA['2027-01-05'].ref?.amount} B=${dB['2026-12-30'].run}/${dB['2027-01-05'].ref?.amount}` };
  },
  async '3b: 1,778 card case'() {
    const opts = { pay: 2500, bill: 222, budget: 400, priorGroceries: 300 };
    const d = await play([
      row(901, 'travelvisa', '2026-12-30', 100, SHOP, 'Groceries', { plaid: 'c78-1' }),
      row(902, 'travelvisa', '2026-12-30', 100, SHOP, 'Groceries', { plaid: 'c78-2p', pending: true, gone: '2027-01-02' }),
      row(903, 'travelvisa', '2026-12-30', 100, SHOP, 'Groceries', { plaid: 'c78-2', pplaid: 'c78-2p', from: '2027-01-02' }),
    ], opts);
    assert.equal(d['2026-12-30'].run, 1778, 'two separate $100 card purchases must be 1778, not 1878');
    assert.equal(d['2027-01-01'].fin, 1778);
    assert.equal(d['2027-01-05'].ref?.amount, 1778);
    assert.equal(d['2027-01-05'].tim?.amount, 1778);
    return { d, note: `run=${d['2026-12-30'].run} saved=${d['2027-01-05'].ref?.amount}/${d['2027-01-05'].tim?.amount}` };
  },
  async '4: real copy WITH bank link counts once'() {
    const d = await play([
      g40('chequing-a'),
      row(901, 'chequing-a', '2026-12-30', 60, SHOP, 'Groceries', { plaid: 'p4-post', pplaid: 'p4-pend' }),
      row(902, 'chequing-a', '2026-12-30', 60, SHOP, 'Groceries', { plaid: 'p4-pend', pending: true, gone: '2027-01-02' }),
    ]);
    assert.equal(d['2026-12-30'].run, 1400);
    assert.equal(d['2026-12-31'].run, 1400);
    assert.equal(d['2027-01-01'].fin, 1400);
    assert.equal(d['2027-01-01'].ref?.amount, 1400);
    assert.equal(d['2027-01-01'].tim?.amount, 1400);
    return { d, note: `run=${d['2026-12-30'].run} saved=${d['2027-01-01'].ref?.amount}(Jan1)` };
  },
  async '4b: direct ledger reference, same row ID, and grouped copy count once'() {
    const observed = [], byHand = [];
    const date = '2026-12-30', acct = 'chequing-a';
    const grocery = (id, amount, extra) => row(id, acct, date, amount, SHOP, 'Groceries', extra);
    for (const [name, rows, expected] of [
      ['numeric ledger predecessor', [
        row(901, acct, date, 100, 'SEND E-TFR ***A1b', 'Transfer', { predecessor: 902 }),
        row(902, acct, date, 100, 'SEND E-TFR ***A1b', 'Transfer', { pending: true, gone: '2027-01-02' }),
      ], 1300],
      ['string ledger predecessor', [grocery(901, 60, { predecessor: '902' }),
        grocery(902, 60, { pending: true, gone: '2027-01-02' })], 1340],
      ['same ledger row ID', [grocery(901, 60), grocery(901, 60, { pending: true, gone: '2027-01-02' })], 1340],
      ['group with linked pending child', [
        grocery(900, 60, { group: true }), grocery(901, 60, { parent: 900, predecessor: 902 }),
        grocery(902, 60, { parent: 900, pending: true, gone: '2027-01-02' }),
      ], 1340],
    ]) {
      const d = await play([g100('chequing-b'), ...rows]);
      // Filled $400 budget. $100 transfer or $60 grocery above it is deducted once.
      observed.push([name, d[date].run, d['2027-01-01'].fin, d['2027-01-01'].ref?.amount, d['2027-01-01'].tim?.amount]);
      byHand.push([name, expected, expected, expected, expected]);
    }
    assert.deepEqual(observed, byHand, 'run, final, refresh, timer per link');
    return { note: 'numeric 1300; string, same ID and group 1340, both savers' };
  },
  async '5a: real copy WITHOUT link, pending gone Jan 1'() {
    const d = await play([
      g40('chequing-a'),
      row(901, 'chequing-a', '2026-12-30', 60, SHOP, 'Groceries', { plaid: 'p5a-post' }),
      row(902, 'chequing-a', '2026-12-30', 60, SHOP, 'Groceries', { plaid: 'p5a-pend', pending: true, gone: '2027-01-01' }),
    ]);
    assert.equal(d['2026-12-30'].run, 1340, 'twice while both show');
    assert.equal(d['2026-12-31'].run, 1340);
    assert.equal(d['2027-01-01'].ref, null, 'waits on Jan 1 after pending disappears');
    assert.equal(d['2027-01-01'].tim, null);
    assert.equal(d['2027-01-04'].fin, 1400, 'once after wait clears');
    assert.equal(d['2027-01-04'].ref?.amount, 1400);
    assert.equal(d['2027-01-04'].tim?.amount, 1400);
    return { d, note: `run=${d['2026-12-30'].run} jan1=${d['2027-01-01'].ref} jan4=${d['2027-01-04'].ref?.amount}/${d['2027-01-04'].tim?.amount}` };
  },
  async '5b: real copy WITHOUT link, pending still showing Jan 1, gone Jan 2'() {
    const d = await play([
      g40('chequing-a'),
      row(901, 'chequing-a', '2026-12-30', 60, SHOP, 'Groceries', { plaid: 'p5b-post' }),
      row(902, 'chequing-a', '2026-12-30', 60, SHOP, 'Groceries', { plaid: 'p5b-pend', pending: true, gone: '2027-01-02' }),
    ]);
    assert.equal(d['2026-12-30'].run, 1340, 'twice while both show');
    assert.equal(d['2027-01-01'].fin, 1340, 'still twice on Jan 1 while pending shows');
    assert.equal(d['2027-01-01'].ref, null, 'must NOT lock 1340 on Jan 1 while unlinked copy shows');
    assert.equal(d['2027-01-01'].tim, null, 'timer must NOT lock 1340 on Jan 1');
    assert.equal(d['2027-01-04'].ref?.amount, 1400, 'refresh saves 1400 once pending copy is gone');
    assert.equal(d['2027-01-04'].tim?.amount, 1400, 'timer saves 1400 once pending copy is gone');
    assert.equal(d['2027-01-05'].fin, 1400, 'page returns to 1400 once pending copy gone and wait ends');
    const firstSave = saver => Object.keys(d).find(day => d[day][saver]?.amount != null);
    return { d, note: `firstSave=${firstSave('ref')}/${firstSave('tim')} run=${d['2026-12-30'].run} jan1save=${d['2027-01-01'].ref?.amount ?? 'wait'} jan4save=${d['2027-01-04'].ref?.amount}/${d['2027-01-04'].tim?.amount} jan5fin=${d['2027-01-05'].fin}` };
  },
  async '5c: second purchase still pending Jan 1, absent Jan 2, posts Jan 3'() {
    // 2026-12-25, #2570. Two unlinked purchases count twice. The second has its own linked posting
    // after a gap in the bank list. Neither saver can freeze 1400 in the gap: 2000 - 200 - 300 - 40 - 60 - 60 = 1340.
    for (const [acct, noNative] of [['chequing-b', false], ['travelvisa', false], ['travelvisa', true]]) {
      const rows = f4Rows(acct, '5c', { linkedPost: true });
      // Check the original pair and a card control without a bank reference for the first charge.
      if (noNative) delete rows.find(r => r.id === 901).plaid;
      rows.find(r => r.id === 903).from = '2027-01-03';
      const d = await play(rows);
      assert.equal(d['2026-12-31'].run, 1340);
      for (const saver of ['ref', 'tim']) {
        if (acct === 'travelvisa') {
          assert.equal(d['2027-01-01'][saver]?.amount, 1340, 'the same lower Visa close as main');
          assert.deepEqual(d['2027-01-02'][saver], d['2027-01-01'][saver]);
        } else {
          assert.equal(d['2027-01-01'][saver], null, acct + ': unresolved pair');
          assert.equal(d['2027-01-02'][saver], null, acct + ': still missing');
        }
        assert.equal(d['2027-01-03'][saver]?.amount, 1340, acct + ': both posted');
        assert.equal(d['2027-01-05'][saver]?.amount, 1340);
        assert.equal(d['2027-01-05'][saver]?.count, 1);
      }
    }
    return { note: 'both savers save 1340 once, waiting for the unresolved cash pair' };
  },
  async '5d: Visa retains both full card charges when one disappears until Jan 5'() {
    // 2026-12-25 #2570: main saved 4000 - 45 - 550 - 59 - 59 = 3287 on Jan 1. A proved link
    // for the second purchase arrives on Jan 5. Until then a cancellation looks identical.
    const grocery = (id, extra) => row(id, 'travelvisa', '2026-12-30', 59, SHOP, 'Groceries', extra);
    // 2026-12-25: the same 3287 is due when the first row has only a ledger ID.
    for (const [returns, first] of [[true, 'first'], [false, 'first'], [true, null]]) {
      const d = await play([
        grocery(901, { plaid: first }),
        grocery(902, { plaid: 'second', pending: true, gone: '2027-01-02' }),
        ...(returns ? [grocery(903, { plaid: 'second-posted', pplaid: 'second', from: '2027-01-05' })] : []),
      ], { pay: 4000, bill: 45, priorGroceries: 550 });
      assert.equal(d['2026-12-31'].run, 3287);
      for (const saver of ['ref', 'tim']) {
        assert.equal(d['2027-01-01'][saver]?.amount, 3287);
        // As on main, a genuine cancellation can leave the archive 59 low (3346 - 59 = 3287).
        assert.deepEqual(d['2027-01-05'][saver], d['2027-01-01'][saver]);
        assert.equal(d['2027-01-05'][saver]?.count, 1);
      }
    }
    return { note: 'Visa saves 3287 once, cancellation limitation unchanged from main' };
  },
  async '5e: cross-date or merchantless pairs on cash and card wait'() {
    // 2026-12-25 #2570: cannot lock in either 2000 - 200 - 300 - 40 - 60 = 1400
    // or 1400 - 60 = 1340 until the second charge resolves.
    for (const acct of ['chequing-b', 'travelvisa']) for (const dated of [true, false]) {
      const d = await play([g40('chequing-a'),
        row(901, acct, '2026-12-30', 60, dated ? SHOP : '', 'Groceries', { plaid: 'first' }),
        row(902, acct, dated ? '2026-12-28' : '2026-12-30', 60, dated ? SHOP : '', 'Groceries',
          { plaid: 'second', pending: true }),
      ], { days: ['2026-12-31', '2027-01-01'] });
      assert.equal(d['2027-01-01'].ref, null, acct + ': refresh must wait');
      assert.equal(d['2027-01-01'].tim, null, acct + ': timer must wait');
    }
    return { note: 'both savers wait for both accounts' };
  },
  async '5f: conflict or missing receipt on either card charge keeps the close waiting'() {
    const History = require('../scripts/private-period-history'), Observer = require('../scripts/provider-observe');
    // Examine this reason alone. In the control both 59 charges have full, distinct card evidence.
    const waits = (side, flag) => {
      const bankRows = ['first', 'second'].map(id => ({ providerAccountId: '2001', providerTransactionId: id,
        plaidTransactionId: 'native-' + id, provider: 'lunchmoney' }));
      const transactions = bankRows.map((row, i) => ({ id: row.providerTransactionId, pending: !!i,
        accountRole: 'revolving-credit', atlasAccountId: 'travelvisa', originalDescriptionKnown: true,
        originalMerchant: SHOP, currency: 'cad', date: '2026-12-30', amount: 59, coverageRef: Observer.cardCoverageReference(row) }));
      const recon = transactions.map(tx => ({ id: tx.id, pending: tx.pending, amount: 59,
        cardPurchaseCoverage: { status: 'awaiting-coverage', remaining: 59 } }));
      if (flag === 'unproved') recon.splice(side, 1);
      else if (flag === 'other predecessor') bankRows[side].pendingTransactionId = 'someone-else';
      else if (flag === 'missing reference') delete transactions[side].coverageRef;
      else if (flag === 'duplicate reference') transactions[side].coverageRef = transactions[1 - side].coverageRef;
      else if (flag) transactions[side][flag] = true;
      return History.sourceCompletenessFor({ kind: 'closing', period: PERIOD, bankRows, fetchedAt: '2027-01-01T17:00:00Z',
        report: { currentPeriodActuals: { transactions }, obligationReconciliationReceipt: {
          trusted: true, oneOccurrenceOneTransaction: true, noTransactionConsumedTwice: true, counts: { unverified: 0, ambiguous: 0 } } },
        publication: { budgetProgress: { household: { actual: { completeness: 'complete', evidence: [{ recon }] } } } },
      }).reasons.includes('evidence:reconciliation-unresolved');
    };
    assert.equal(waits(), false);
    for (const side of [0, 1]) for (const flag of ['pendingPostedDuplicate', 'pendingPostedAmbiguous',
      'contradictoryEvidence', 'coverageCurrencyConflict', 'unproved', 'other predecessor',
      'missing reference', 'duplicate reference']) assert.equal(waits(side, flag), true, flag);
    return { note: 'both charges need full, uncontradicted evidence' };
  },
  async '6: amounts 60 and 61 count as two'() {
    const d = await play([
      g40('chequing-a'),
      row(901, 'chequing-a', '2026-12-30', 60, SHOP, 'Groceries', { plaid: 'p6-a' }),
      row(902, 'chequing-a', '2026-12-30', 61, SHOP, 'Groceries', { plaid: 'p6-bp', pending: true, gone: '2027-01-02' }),
      row(903, 'chequing-a', '2026-12-30', 61, SHOP, 'Groceries', { plaid: 'p6-b', pplaid: 'p6-bp', from: '2027-01-02' }),
    ]);
    assert.equal(d['2026-12-30'].run, 1339);
    assert.equal(d['2027-01-01'].fin, 1339);
    assert.equal(d['2027-01-05'].ref?.amount, 1339);
    assert.equal(d['2027-01-05'].tim?.amount, 1339);
    return { d, note: `run=${d['2026-12-30'].run} saved=${d['2027-01-05'].ref?.amount}/${d['2027-01-05'].tim?.amount}` };
  },
  async '7: two pending and one posted (all 60, unlinked)'() {
    const d = await play([
      g40('chequing-a'),
      row(901, 'chequing-a', '2026-12-30', 60, SHOP, 'Groceries', { plaid: 'p7-a' }),
      row(902, 'chequing-a', '2026-12-30', 60, SHOP, 'Groceries', { plaid: 'p7-bp', pending: true, gone: '2027-01-02' }),
      row(903, 'chequing-a', '2026-12-30', 60, SHOP, 'Groceries', { plaid: 'p7-cp', pending: true, gone: '2027-01-02' }),
      row(904, 'chequing-a', '2026-12-30', 60, SHOP, 'Groceries', { plaid: 'p7-b', pplaid: 'p7-bp', from: '2027-01-02' }),
      row(905, 'chequing-a', '2026-12-30', 60, SHOP, 'Groceries', { plaid: 'p7-c', pplaid: 'p7-cp', from: '2027-01-02' }),
    ]);
    assert.equal(d['2026-12-30'].run, 1280);
    assert.equal(d['2027-01-01'].fin, 1280);
    assert.equal(d['2027-01-05'].ref?.amount, 1280);
    assert.equal(d['2027-01-05'].tim?.amount, 1280);
    return { d, note: `run=${d['2026-12-30'].run} saved=${d['2027-01-05'].ref?.amount}/${d['2027-01-05'].tim?.amount}` };
  },
  async 'noted bill and separate debit three days later'() {
    // 2000 less 200 paid on the bill, 300 groceries and a separate 200 expense.
    const d = await play([
      row(901, 'chequing-a', '2026-12-20', 200, 'Invented Hydro Co', 'Utilities', { pending: true, notes: 'bill paid: Invented Hydro Co' }),
      row(902, 'chequing-a', '2026-12-23', 200, 'Invented Hydro Co', 'Utilities'),
    ], { replaceDecemberBill: true, days: DAYS.slice(1, 6) });
    assert.equal(d['2026-12-31'].run, 1300);
    for (const day of DAYS.slice(2, 6)) {
      const { fin, ref, tim } = d[day];
      assert.deepEqual([fin, ref?.amount, ref?.count, tim?.amount, tim?.count], [1300, 1300, 1, 1300, 1], day);
    }
    return { d, note: 'both savers 1300 on Jan 1' };
  },
  async '8: bill due and its pending copy counts once'() {
    // Filled budget (400 groceries) so any double-count of the 200 Hydro pending copy drops Surplus 1400 -> 1200.
    const d = await play([
      g100('chequing-b'),
      row(902, 'chequing-a', '2026-12-20', 200, 'Invented Hydro Co', 'Utilities', { pending: true, gone: '2027-01-02' }),
    ]);
    assert.equal(d['2026-12-30'].run, 1400, 'pending bill copy must not double-count');
    assert.equal(d['2027-01-01'].fin, 1400);
    assert.equal(d['2027-01-05'].ref?.amount, 1400);
    assert.equal(d['2027-01-05'].tim?.amount, 1400);
    return { d, note: `run=${d['2026-12-30'].run} saved=${d['2027-01-05'].ref?.amount}/${d['2027-01-05'].tim?.amount}` };
  },
  async '9: pending e-transfer and its posted copy (2590 unchanged)'() {
    // Filled budget (400 groceries); 100 e-transfer counted once -> 1300, twice while unlinked -> 1200 and waits.
    const dLinked = await play([
      g100('chequing-b'),
      row(901, 'chequing-a', '2026-12-30', 100, 'SEND E-TFR ***A1b', 'Transfer', { plaid: 'e9-post', pplaid: 'e9-pend' }),
      row(902, 'chequing-a', '2026-12-30', 100, 'SEND E-TFR ***A1b', 'Transfer', { plaid: 'e9-pend', pending: true, gone: '2027-01-02' }),
    ]);
    assert.equal(dLinked['2026-12-30'].run, 1300);
    assert.equal(dLinked['2027-01-01'].ref?.amount, 1300);
    assert.equal(dLinked['2027-01-01'].tim?.amount, 1300);
    const dCross = await play([
      g100('chequing-b'),
      row(901, 'chequing-a', '2026-12-28', 100, 'SEND E-TFR ***A1b', 'Transfer', { plaid: 'e9x-pend', pending: true, gone: '2027-01-01' }),
      row(902, 'chequing-a', '2026-12-30', 100, 'SEND E-TFR ***A1b', 'Transfer', { plaid: 'e9x-post' }),
    ]);
    assert.equal(dCross['2026-12-30'].run, 1200, '9 cross Dec 30 run');
    assert.equal(dCross['2027-01-01'].ref, null, '9 cross Jan 1 ref waits');
    assert.equal(dCross['2027-01-01'].tim, null, '9 cross Jan 1 tim waits');
    assert.equal(dCross['2027-01-05'].fin, 1300, '9 cross Jan 5 fin');
    assert.equal(dCross['2027-01-05'].ref?.amount, 1300, '9 cross Jan 5 ref');
    assert.equal(dCross['2027-01-05'].tim?.amount, 1300, '9 cross Jan 5 tim');
    return { d: dCross, note: `linked=${dLinked['2026-12-30'].run}/${dLinked['2027-01-01'].ref?.amount} cross=${dCross['2026-12-30'].run}->${dCross['2027-01-05'].ref?.amount}/${dCross['2027-01-05'].tim?.amount}` };
  },
  async '10: ordinary single purchase, pending then posted'() {
    const d = await play([
      g40('chequing-a'),
      row(901, 'chequing-a', '2026-12-30', 100, SHOP, 'Groceries', { plaid: 'p10-pend', pending: true, gone: '2027-01-02' }),
      row(902, 'chequing-a', '2026-12-30', 100, SHOP, 'Groceries', { plaid: 'p10-post', pplaid: 'p10-pend', from: '2027-01-02' }),
    ]);
    assert.equal(d['2026-12-30'].run, 1360);
    assert.equal(d['2026-12-31'].run, 1360);
    assert.equal(d['2027-01-01'].fin, 1360);
    assert.equal(d['2027-01-05'].ref?.amount, 1360);
    assert.equal(d['2027-01-05'].tim?.amount, 1360);
    return { d, note: `run=${d['2026-12-30'].run} saved=${d['2027-01-05'].ref?.amount}/${d['2027-01-05'].tim?.amount}` };
  },
};

(async () => {
  await driver.ready;
  // Warm up module loading on first refresh in process.
  const open = { 'chequing-a': 9000, 'chequing-b': 3000, savings: 3000 };
  await driver.session().refresh(
    makeCanonical({ open }), at('2026-12-30', 10).toISOString(),
    snapshot(baseHistory(), open, '2026-12-30', 10), 'ok', false,
  );
  const filters = process.argv.slice(2);
  const entries = Object.entries(CASES).filter(([name]) => !filters.length || filters.some(f => name.includes(f)));
  let failed = 0;
  for (const [name, fn] of entries) {
    try {
      const res = await fn();
      console.log(`  PASS  ${name} (${res.note})`);
    } catch (err) {
      failed++;
      const detail = err && 'actual' in err ? ` (got ${JSON.stringify(err.actual)}, want ${JSON.stringify(err.expected)})` : '';
      console.log(`  FAIL  ${name}: ${String(err && err.message || err).split('\n')[0]}${detail}`);
    }
  }
  driver.close();
  process.exit(failed ? 1 : 0);
})().catch(err => {
  driver.close();
  console.error(err.stack || err);
  process.exit(1);
});
