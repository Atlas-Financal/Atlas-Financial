'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { loadStackPage } = require('./lib/budget-page-harness');
const { whole } = require('./lib/whole-dollars');
const { accountMap: fixtures, canonical: fixturePlan, day, dstr, D, snapshot } = require('./lib/refresh-household/house');

const BANK = 'Invented Club Membership';
const SHOP = 'Invented Shop';
const EXCLUDED = 'Invented Club Video';
const INSTALLMENT = 'Invented Installment';
const ITEM = '9900123';
const BILLS = 'chequing-a';
const CARD = 'travelvisa';
const EXACT = 'exact-scheduled-amount';
const AMOUNT = 60;
// Hand journal: 2,000 income - 320 groceries = 1,680 before bills and extra spending.
const BEFORE_BILLS = 1680;
const ONCE = 1620;
const TWICE = 1560;
const rules = [
  { eventId: 'payroll', direction: 'credit', atlasAccountId: BILLS, payeePattern: 'Invented Employer' },
  { eventId: 'club', direction: 'debit', atlasAccountId: CARD, payeeMatchMode: 'exact',
    payeePattern: BANK, payeePatterns: [BANK], payeeExcludePatterns: [EXCLUDED], settlesWhen: EXACT },
  { eventId: 'split-club', direction: 'debit', atlasAccountId: CARD, payeeMatchMode: 'exact',
    payeePattern: SHOP, originalNamePattern: INSTALLMENT, settlesWhen: 'two-leg-sum', sameAccountSplitLegs: true },
  { eventId: 'linked-app', lunchMoneyRecurringIds: [ITEM], linkedFrom: '2026-12-01',
    atlasAccountId: BILLS, direction: 'debit', requiredCurrency: 'cad', requiredPostingEvidence: 'posted',
    postingDateRule: 'covers-early-or-due-on-or-before-posting' },
];
const root = path.join(__dirname, '..');
const gitEnvironment = Object.fromEntries(Object.entries(process.env).filter(([key]) => /^GIT_CONFIG_(COUNT|KEY_\d+|VALUE_\d+)$/.test(key)));
const driver = require('./lib/refresh-household/driver')(root, {
  identity: { schema: 'atlas-provider-transaction-identity/v1', billPaymentPayees: [], rules },
});
Object.assign(process.env, gitEnvironment);
const cash = [BILLS, 'chequing-b', 'savings'];
const ids = [...cash, CARD, 'mbna', 'cashback'];
driver.setMap({ schema: fixtures.schema, provider: fixtures.provider, scope: fixtures.scope,
  mappings: fixtures.mappings.filter(row => ids.includes(row.canonical.id)).map(row => ({ ...row,
    atlasRole: cash.includes(row.canonical.id) ? 'household-cash' : 'revolving-credit' })) });

const shifted = (date, offset) => dstr(day(date) + offset);
const time = (date, hour) => (day(date) * D) + (hour + 8) * 3600000;
const row = (date, acct, amount, cat, payee, fields = {}) => ({ date, acct, cents: Math.round(amount * 100),
  cat, payee, from: time(date, 0), ...fields });
const card = (date, fields = {}) => row(date, CARD, AMOUNT, 'Misc', SHOP, { oname: BANK, ...fields });
const recurring = (date, linked) => row(shifted(date, 2), BILLS, AMOUNT, 'Misc', SHOP,
  { raw: linked ? { recurring_id: ITEM } : {} });
const cases = [
  ['nothing', date => [card(date)], ONCE, AMOUNT],
  ['tag', date => [card(date, { tag: 77 })], ONCE, AMOUNT],
  ['link', date => [card(date, { raw: { recurring_id: '9900124' } })], ONCE, AMOUNT],
  ['note', date => [card(date, { notes: 'item: ' + SHOP })], ONCE, AMOUNT],
  ['displayed bank name', date => [card(date, { payee: BANK })], ONCE, AMOUNT],
  ['unrelated equal purchase', date => [card(date, { oname: SHOP })], TWICE, 0],
  ['both bill and equal purchase', date => [card(date), card(date, { oname: SHOP })], TWICE, AMOUNT],
  ['excluded displayed name', date => [card(date, { payee: EXCLUDED })], TWICE, 0],
  ['excluded provider name', date => [card(date, { payee: BANK, oname: EXCLUDED })], TWICE, 0],
  ['refund is not a payment', date => [card(date, { cents: -6000 })], ONCE, 0],
  ['same purchase on another card', date => [card(date, { acct: 'mbna' })], TWICE, 0],
  ['bill and equal purchase on different cards', date => [card(date), card(date, { acct: 'mbna' })], TWICE, AMOUNT],
  ['three cards', date => [card(date), card(date, { acct: 'mbna' }), card(date, { acct: 'cashback' })], 1500, AMOUNT],
  ['one cent under', date => [card(date, { cents: 5999 })], 1560.01, 0],
  ['one cent over', date => [card(date, { cents: 6001 })], 1559.99, 0],
  ['pending then posted', date => [card(date, { pending: true, until: time(shifted(date, 1), 0),
    plaid: 'invented-pending' }), card(date, { from: time(shifted(date, 1), 0),
    plaid: 'invented-posted', pplaid: 'invented-pending' })], ONCE, AMOUNT],
  ['same provider row delivered twice', date => [card(date, { raw: { id: 880010 } }),
    card(date, { raw: { id: 880010 }, nobal: true })], ONCE, AMOUNT],
  ['linked cash debit posted two days late', date => [recurring(date, true)], ONCE, AMOUNT, 'linked-app'],
  ['unlinked cash debit posted two days late', date => [recurring(date, false)], TWICE, 0, 'linked-app'],
  ['previous charge before opening', date => [card(date)], ONCE, AMOUNT, 'club', { shortWindow: true }],
  ['two same-shop bills, one paid in two rows', date => [card(date), card(date, { oname: INSTALLMENT }),
    card(date, { oname: INSTALLMENT, cents: 2000 })], 1540, AMOUNT, 'club', { split: true }],
  ['partial provider name', date => [card(date, { oname: BANK + ' online' })], TWICE, 0],
  ['bill never charged', () => [], ONCE, 0],
];

function canonical(start, id, billDay, { split } = {}) {
  const { debts } = fixturePlan();
  return { meta: { asOf: start, title: 'Invented household' }, accounts: [], revolvingExtra: [],
    debts: debts.filter(debt => ids.includes(debt.id)).map(debt => ({ ...debt, evidenceDate: start })),
    plan: { opening: { asOf: start, representedEvents: [] }, windowDays: 60,
      defaults: { targetBuffer: 0, extraDebtMonthly: 0 },
      startingCash: { breakdown: cash.map(id => ({ id, label: 'Invented ' + id,
        value: id === BILLS ? 6000 : 1500, evidenceDate: start, confidence: 'confirmed' })) },
      income: [{ id: 'payroll', label: 'Invented salary', frequency: 'biweekly', anchor: start,
        amount: 2000, confidence: 'confirmed' }],
      bills: [{ id, label: id === 'club' ? 'Streaming membership' : 'Invented linked app', day: billDay,
        frequency: 'monthly', amount: AMOUNT, jointCash: id !== 'club',
        payingAccount: id === 'club' ? CARD : BILLS, confidence: 'confirmed', subscription: true,
        budgetCategory: 'subscriptions' }, ...(split ? [{ id: 'split-club', label: 'Installment membership',
        day: billDay, frequency: 'monthly', amount: 80, payingAccount: CARD, jointCash: false,
        confidence: 'confirmed', subscription: true, budgetCategory: 'subscriptions' }] : [])],
      obligations: [], commitments: [], groups: [], funding: { options: [] },
      cardPurchaseCoverage: { rule: 'aggregate-per-card-per-pay-period', payDownOnly: [],
        opening: { asOf: start, confirmed: true, currency: 'cad', fundingAccountId: BILLS, purchases: [] } },
      budget: { categories: [
        { id: 'groceries', label: 'Groceries', class: 'essential', plannedPayday: 320,
          confidence: 'confirmed', from: ['Groceries'] },
        { id: 'subscriptions', label: 'Subscriptions', class: 'discretionary', plannedPayday: 0,
          confidence: 'confirmed', from: ['Misc'] },
      ] },
    } };
}

function saved(session, start) {
  const closing = session.rows.map(record => JSON.parse(record.record).content)
    .find(content => content.kind === 'closing' && content.period.start === start);
  return closing?.publication.closeStackSurplus?.amount ?? null;
}

async function readPage(data, start, id) {
  const page = await loadStackPage({ data, build: 'invented-release-build' });
  assert.equal(page.status(), 'rendered');
  assert.equal(page.selectPeriod(start), start);
  const view = page.context().recommendation.payPeriodViews.find(period => period.start === start);
  const bill = view.bills.find(bill => bill.id === id);
  const match = page.blockHtml('waterfall').match(/data-source="stackSummary\.surplus\.amount"[^>]*>([^<]*)/);
  const amount = view.stackSummary?.surplus?.amount ?? null;
  if (match && amount !== null) assert.equal(Number(match[1].replace(/[^\d.-]/g, '')), whole(amount));
  return [amount, bill?.actual ?? 0, bill?.displayAmountBasis,
    view.bills.find(bill => bill.id === 'split-club')?.actual ?? 0];
}

async function play({ start, due }, [name, charges, expected, paid, id = 'club', options = {}], archive) {
  const seed = shifted(start, -14);
  const end = shifted(start, 13);
  const close = shifted(end, 1);
  const data = canonical(options.shortWindow ? seed : shifted(start, -42), id, Number(due.slice(-2)), options);
  const priorMonth = shifted(due, -25).slice(0, 7) + due.slice(-3);
  const history = id === 'club' ? [card(priorMonth, { payee: BANK })] : [];
  const rows = [seed, start, close].flatMap(date => [row(date, BILLS, -2000, 'Payroll', 'Invented Employer'),
    row(shifted(date, 1), 'chequing-b', 320, 'Groceries', 'Invented Market')]).concat(history, charges(due))
    .map((transaction, index) => ({ id: 880100 + index, ...transaction }));
  const feed = (date, hour) => {
    const when = time(date, hour);
    const state = snapshot(rows, when - 600000);
    state.tags = [...state.tags, { id: 77, name: 'bill verified', archived: false }];
    if (id === 'linked-app') state.recurring = [{ id: ITEM, payee: SHOP, amount: '60.00', currency: 'cad',
      plaid_account_id: 1001, cadence: 'monthly', granularity: 'month', quantity: 1, anchor_date: due, start_date: due }];
    return [data, new Date(when).toISOString(), state];
  };
  const shared = { rows: archive?.mode === 'read' ? JSON.parse(fs.readFileSync(archive.file, 'utf8')) : [], picture: null };
  const refresh = driver.session(shared);
  if (archive?.mode === 'read') {
    const before = JSON.stringify(shared.rows);
    const archived = await refresh.refresh(...feed(shifted(close, 3), 12));
    assert.ok(archived.data.periodHistory, 'the server projects the prior archive');
    assert.equal((await readPage(archived.data, start, id))[0], expected, 'saved page figure');
    assert.equal(saved(refresh, start), expected, 'archived close figure');
    assert.equal(JSON.stringify(shared.rows), before, 'archive stays byte-for-byte unchanged');
    return { archive: 'read', figure: expected };
  }
  const timer = driver.session();
  await refresh.refresh(...feed(start, 11), 'ok', false);
  await timer.refresh(...feed(start, 11), 'ok', false);
  let pending;
  if (name === 'pending then posted') {
    const reading = await refresh.refresh(...feed(due, 12), 'ok', false);
    pending = await readPage(reading.data, start, id);
  }
  const reading = await refresh.refresh(...feed(end, 12), 'ok', false);
  const running = await readPage(reading.data, start, id);
  await timer.refresh(...feed(end, 12), 'ok', false);
  if (options.shortWindow) {
    refresh.restart();
    timer.restart();
  }
  let finishedReading = await refresh.refresh(...feed(close, 12));
  if (name === 'pending then posted' && saved(refresh, start) === null) {
    // An empty archive after restart can close the preceding window first.
    finishedReading = await refresh.refresh(...feed(shifted(close, 1), 12));
  }
  const finished = await readPage(finishedReading.data, start, id);
  await timer.refresh(...feed(close, 12), 'ok', false);
  const timerCapture = await timer.timed(...feed(close, 13), { start, end });
  const figures = [running[0], finished[0], saved(refresh, start), saved(timer, start)];
  if (archive?.mode === 'write') {
    assert.equal(figures[2], expected);
    fs.writeFileSync(archive.file, JSON.stringify(shared.rows));
    return { archive: 'write', figure: expected };
  }
  return { name, start, figures, bill: [running[1], finished[1]], pending,
    ...(options.split ? { split: [running[3], finished[3]] } : {}),
    ...(figures[2] === null || figures[3] === null ? { refreshCapture: finishedReading.cap, timerCapture } : {}),
    expected: [expected, expected, expected, expected], paid, beforeBills: BEFORE_BILLS };
}

async function main() {
  await driver.ready;
  const report = process.argv.includes('--report');
  const archiveIndex = process.argv.indexOf('--archive');
  const periods = process.argv.includes('--three-periods') ? [
    { start: '2026-12-18', due: '2026-12-19' }, { start: '2027-01-15', due: '2027-01-19' },
    { start: '2027-02-12', due: '2027-02-19' },
  ] : [{ start: '2026-12-18', due: '2026-12-19' }];
  if (archiveIndex !== -1) {
    const [, mode, file] = process.argv.slice(archiveIndex);
    assert.ok(['read', 'write'].includes(mode) && file, 'archive mode and file');
    console.log(JSON.stringify(await play(periods[0], cases[4], { mode, file })));
    return;
  }
  const chosen = process.argv.includes('--primary') ? cases.slice(0, 5)
    : process.argv.includes('--extended') ? cases.filter(([name], index) => index >= 19 || name === 'pending then posted') : cases;
  const failures = [];
  for (const period of periods) {
    for (const example of chosen) {
      const result = await play(period, example);
      console.log(JSON.stringify(result));
      try {
        assert.deepEqual(result.figures, result.expected, 'running, finished, refresh save, timer save');
        assert.deepEqual(result.bill, [result.paid, result.paid], 'bill actual running and finished');
        if (result.pending) {
          assert.equal(result.pending[0], ONCE, 'pending exact charge holds the amount once');
          assert.notEqual(result.pending[2], 'posted-actual', 'pending is not posted evidence');
        }
        if (result.split) assert.deepEqual(result.split, [80, 80], 'both pieces stay with the split bill');
      } catch (error) {
        failures.push(`${result.start} ${result.name}: ${error.message}`);
      }
    }
  }
  if (!report) assert.deepEqual(failures, []);
}

main().catch(error => { console.error(error); process.exitCode = 1; }).finally(() => driver.close());
