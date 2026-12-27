'use strict';
// #2574 and #2545: a card payment is known by its proof, not by its bank's wording. A posted debit from the household's cash and one posted
// credit on a card, the same cents, a day apart at most, in one pay period, each the only candidate, are one payment when the debit's note
// (or the payee identity) names that card, or the card's own receipt says it is a payment and the debit carries no spending category.
// Everything invented. Hand sums: pay 1,000, Budget 150, 84 bought on the card. Running holds the whole 150: 850. Finished takes what was spent: 916.

const assert = require('node:assert/strict');
const H = require('./acceptance/harness');
const Live = require('../scripts/live-plan');
const Refresh = require('../scripts/period-history-refresh-capture');
const Auto = require('../scripts/period-history-auto-capture');
const Pg = require('../scripts/private-period-history-postgres');
const History = require('../scripts/period-history-read');
const { loadStackPage } = require('./lib/budget-page-harness');
const { pgWorld, withClaims } = require('./fixtures/period-history-pg-double');

const START = '2026-12-18', END = '2026-12-31', NEXT = '2027-01-01';
const A = 'mbna', B = 'triangle', TRAVEL = 'travelvisa', BILLS = 'chequing-a';
const row = (date, account, amount, category = 'Groceries', extra = {}) => ({ date, account, amount, category, ...extra });
const purchase = amount => row('2026-12-20', A, amount);
const WEEKLY = 'chequing-b';
const pay = (source, amount, date, pending = false, card = A) => [
  row(date, source, amount, 'Transfer', { pending, payee: 'AB123 TFR-TO C/C', notes: `card payment: ${card === TRAVEL ? 'Travel Visa' : 'MBNA'}` }),
  row(date, card, -amount, 'Transfer', { pending, payee: 'PAYMENT - THANK YOU' }),
];
const interest = (amount, date = '2026-12-25') => row(date, A, amount, 'Uncategorised', { payee: 'INTEREST CHARGES' });
const weekly = (amount = 60) => pay(WEEKLY, amount, '2026-12-22');
const bills = (amount = 100) => pay(BILLS, amount, '2026-12-27');
function group(id, original, credit) {
  const member = (tx, offset) => ({ ...tx, id: id * 10 + offset, raw: { group_parent_id: id } });
  const children = [member(original, 1), member(credit, 2)];
  return [...children, { ...credit, id, amount: original.amount + credit.amount,
    raw: { is_group_parent: true, plaid_account_id: null, manual_account_id: null,
      children: children.map(tx => ({ id: tx.id, plaid_account_id: 9101, group_parent_id: id })) } }];
}

function observation(asOf, extra, { direct = 90, minimum = 0, income = 1000, budget = 150, read,
  januaryDirect, bare, minimumCard = A, minimumDate = '2026-12-29' } = {}) {
  const w = H.baseWorld(asOf);
  w.windowStart = '2026-12-04';
  w.income[0] = { ...w.income[0], anchor: START, amount: income };
  w.budget[0].plannedPayday = budget;
  w.budget[1].plannedPayday = 0;
  const cards = extra.some(tx => tx.account === TRAVEL) ? [A, B, TRAVEL] : [A, B];
  w.debts = cards.map((id, i) => {
    const label = 'Invented Card ' + String.fromCharCode(65 + i);
    w.accounts.push({ id, label, providerId: 9101 + i, role: 'revolving-credit', collection: 'debts',
      value: 1000, held: true, balanceDate: asOf, raw: { credit_limit: 5000 } });
    return { id, label, structure: 'Revolving', secured: false, balance: 1000, pending: 0,
      limit: 5000, rate: 0, evidenceDate: asOf, statementCloseDay: id === TRAVEL ? 12 : 17 };
  });
  w.obligations = minimum ? [{ id: 'minimum-a', label: 'Invented minimum', debtId: minimumCard, effect: 'payment',
    frequency: 'once', date: minimumDate, amount: minimum, payingAccount: BILLS, confidence: 'confirmed' }] : [];
  if (minimum && (read || minimumCard === TRAVEL)) w.obligations[0].statementOccurrences = [{ scheduledDate: minimumDate, dueDate: minimumDate,
    minimum, currency: 'cad', confidence: 'confirmed', ...(read ? { paymentsReflectedThrough: read } : {}) }];
  const ordinary = [
    row(START, BILLS, -income, 'Payroll', { payee: 'Invented employer' }),
    row('2026-12-19', 'chequing-b', direct, 'Groceries'),
    row(NEXT, BILLS, -income, 'Payroll', { payee: 'Invented employer' }),
    row(januaryDirect == null ? '2027-01-02' : '2027-01-08', 'chequing-b', januaryDirect ?? 150, 'Groceries'),
    ...(januaryDirect == null ? [] : [row('2027-01-15', BILLS, -income, 'Payroll', { payee: 'Invented employer' })]),
  ];
  if (bare) ordinary.splice(0, ordinary.length, ...[START, NEXT, '2027-01-15', '2027-01-29'].map(date => row(date, BILLS, -income, 'Payroll', { payee: 'Invented employer' })));
  const incomplete = new Set(extra.filter(tx => tx.date > asOf).map(tx => tx.raw?.group_parent_id).filter(Boolean));
  for (const tx of [...ordinary, ...extra].filter(tx => tx.date <= asOf)) {
    const account = w.accounts.find(a => a.id === tx.account);
    w.transactions.push(H.lm({ ...tx, raw: incomplete.has(tx.raw?.group_parent_id) ? {} : tx.raw, providerAccountId: account.providerId }));
    if (!tx.pending && !tx.raw?.is_group_parent) account.value += account.held ? tx.amount : -tx.amount;
  }
  w.planPatch = plan => {
    plan.opening = { asOf: START, representedEvents: [] };
    plan.cardPurchaseCoverage = { rule: 'aggregate-per-card-per-pay-period', payDownOnly: [],
      ...require('./fixtures/card-coverage-opening')(w.windowStart) };
  };
  H.productionOpening(w);
  const payload = H.rawPayload(w);
  for (const account of payload.plaid_accounts) {
    Object.assign(account, { status: 'active', balance_last_update: payload.fetchedAt, last_fetch: payload.fetchedAt, plaid_last_successful_update: payload.fetchedAt });
  }
  return { payload, data: H.canonicalOf(w, H.planOf(w)), accountMap: H.accountMapOf(w), identity: H.identityOf(w), periods: [] };
}

async function pageOf(input, records = []) {
  const { data } = Live.fromObservation(input);
  const page = await loadStackPage({ data: { ...data, periodHistory: records } });
  assert.equal(page.status(), 'rendered');
  return page;
}

function pageSurplus(page, start) {
  assert.equal(page.selectPeriod(start), start);
  const html = page.blockHtml('waterfall');
  const slab = html.match(/data-row="surplus"[^>]*>([\s\S]*?)<\/section>/)?.[1];
  assert.ok(slab, 'the selected period draws a Surplus row');
  const amount = slab.match(/data-source="stackSummary\.surplus\.amount"[^>]*>([^<]*)</);
  assert.ok(amount, 'the Surplus row has an amount cell');
  return amount[1] === '' ? null : Number(amount[1].replace(/[^.\d\u2212-]/g, '').replace('\u2212', '-'));
}

function archive() {
  const world = pgWorld();
  withClaims(world.catalog);
  const client = new world.Client({});
  client.seen = 4;
  const store = Pg.createPeriodHistoryPostgresStore({ client, claims: true });
  return {
    ...store,
    async records() { return History.recordsFrom(store, await store.read({ withRecords: true })); },
    onLoss: () => () => {},
    retire: async () => {},
  };
}

async function figures(rows, options, { start = START, end = END, observed = '2027-01-04' } = {}) {
  const current = pageSurplus(await pageOf(observation(end, rows, options)), start);
  const input = observation(observed, options?.posted || rows, options);
  const finished = pageSurplus(await pageOf(input), start);
  const refresh = archive(), timer = archive(), now = () => new Date(input.payload.fetchedAt);
  const refreshed = await Refresh.captureOnce({ input, store: refresh, now });
  const timed = await Auto.runOnce({ canonical: input.data, env: {}, period: { start, end },
    windowStart: input.payload.fetchedAt, openStore: async () => timer,
    observe: async () => ({ qualified: true, evidence: { payload: input.payload } }), buildInput: () => input, now });
  const records = await Promise.all([refresh.records(), timer.records()]);
  const value = rows => rows.find(row => row.content.kind === 'closing' && row.content.period.start === start)
    ?.content.publication.closeStackSurplus.amount;
  return { actual: [current, finished, value(records[0]) ?? refreshed.closing, value(records[1]) ?? timed.closing], records };
}

const BOUGHT = 84;
const sent = (amount, date = '2026-12-27', extra = {}) => row(date, BILLS, amount, 'Uncategorised', { payee: 'INVENTED PAY 77', ...extra });
const receipt = (card, amount, date = '2026-12-27', extra = {}) => row(date, card, -amount, 'Uncategorised', { payee: 'PAYMENT - THANK YOU', ...extra });
const NAMES = { [A]: 'MBNA', [B]: 'Triangle Mastercard' };
const bought = card => row('2026-12-20', card, BOUGHT);

(async () => {
  for (const card of [A, B]) {
    const noted = { notes: 'card payment: ' + NAMES[card] };
    const cases = [
      ['unknown wording, noted', [bought(card), sent(30, '2026-12-27', noted), receipt(card, 30)], 850, 916],
      ['noted, receipt worded otherwise, a day later', [bought(card), sent(30, '2026-12-27', noted), receipt(card, 30, '2026-12-28', { payee: 'INVENTED RECEIVED' })], 850, 916],
      // Nothing proves these, so they stay as before: the debit is money out beside the purchases.
      ['no note: the amount alone is not this proof', [bought(card), sent(30), receipt(card, 30)], 850, 886],
      ['a note by amount stays estimated, as before', [bought(card), sent(30, '2026-12-27', { notes: noted.notes + ' (by amount)' }), receipt(card, 30)], 850, 886],
      ['two receipts for one debit', [bought(card), sent(30), receipt(card, 30), receipt(card, 30, '2026-12-28')], 850, 886],
      ['a store return beside an unknown debit', [bought(card), sent(30), receipt(card, 30, '2026-12-27', { payee: 'Invented Grocer' })], 850, 886],
      ['a grocery debit beside an equal receipt', [bought(card), sent(30, '2026-12-27', { category: 'Groceries' }), receipt(card, 30)], 850, 886],
      ['a receipt four days after its debit', [bought(card), sent(30, '2026-12-23'), receipt(card, 30)], 850, 886],
      ['no receipt yet', [bought(card), sent(30)], 850, 886],
    ];
    for (const [name, rows, running, finished] of cases) {
      const { actual } = await figures(rows, { direct: 0 });
      assert.deepEqual(actual, [running, finished, finished, finished], `${card}: ${name} (running / finished / saved by refresh / saved by timer)`);
      console.log('PASS', card, name);
    }
  }
  console.log('card payment known by proof: all cases pass');
})().catch(error => { console.error(error); process.exit(1); });
