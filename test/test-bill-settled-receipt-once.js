'use strict';
/* "Count ledger evidence once" (Amendment 3) and OD-050 (a tied payment pays its bill at what was paid). The opening says that a due date is
 * paid, but not by which receipt. When the bill's price in Lunch Money changes later, the old receipt may no longer fit the new price. It
 * still pays that due date, once, at its own amount, and never comes back as a purchase.
 * Invented world: pay 1,400 on Oct 9 into Bills, Budget 400 with nothing bought, one bill "Invented band room" due on the 20th, its price read
 * from its item. The opening of the first reading settled the due date; the second reading, on Oct 21, has the new price.
 * By hand: after deductions = in Bills - what is left of the 400 - bills still due. Surplus = 1,400 - the bill at what was paid - 400.
 * At the close the period is over and nothing is held for the rest of the 400: Surplus = 1,400 - everything that was paid.
 * Two equal real payments stay two. A payment that the bank returned pays nothing: the due date is open again at the price of today.
 * `node test/test-bill-settled-receipt-once.js` */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
// An invented engine commit, so a tree without git can save a close.
if (!fs.existsSync(path.join(__dirname, '..', '.git'))) Object.assign(process.env, { RENDER: 'true', RENDER_GIT_COMMIT: 'a'.repeat(40) });
const H = require('./acceptance/harness');
const Live = require('../scripts/live-plan');
const Observe = require('../scripts/provider-observe.js');
const Forecast = require('../public/forecast');
const History = require('../scripts/private-period-history');

const PAYEE = 'Invented band room', ITEM = 7123460, LINK = { raw: { recurring_id: ITEM } }, BARE = {}, SHOP = { payee: 'Invented hardware shop' };
const pay = (id, amount, date, tie = LINK) => ({ id, amount, date, account: 'chequing-a', payee: PAYEE, ...tie });
const earlier = (day, amounts, tie = LINK) => amounts.map((amount, i) => pay(700 + i, amount, `2026-0${7 + i}-${day}`, tie));

function world({ price, rows, cash, day = '20', history = [], opening, item = [] }, asOf) {
  const w = H.baseWorld(asOf);
  w.accounts.find(account => account.id === 'chequing-a').value = cash;
  w.bills = [{ id: 'band', label: PAYEE, amount: 80, frequency: 'monthly', day: Number(day), firstDue: '2026-01-01', confidence: 'confirmed', payingAccount: 'chequing-a', householdObligation: true }];
  w.identityRules = w.identityRules.concat([{ eventId: 'band', lunchMoneyRecurringIds: [String(ITEM)], linkedFrom: '2026-07-01', payeePatterns: [PAYEE], atlasAccountId: 'chequing-a', direction: 'debit',
    requiredCurrency: 'cad', requiredPostingEvidence: 'posted', postingDateRule: 'covers-early-or-due-on-or-before-posting', ...(item.length ? { settlementFrom: 'lunchmoney-matched-occurrences' } : {}) }]);
  w.transactions = [{ amount: -1400, date: '2026-10-09', category: 'Payroll', account: 'chequing-a', payee: 'Invented employer' }, ...rows].filter(row => row.date <= asOf).map((row, i) => H.lm({ id: 500 + i, ...row }));
  if (history.length) w.amountHistory = { transactions: history.map(row => H.lm(row)) };
  // Every card is known and owes nothing, so the close waits on no card.
  w.debts = ['travelvisa', 'cashback', 'tdcc', 'triangle', 'mbna'].map(id => ({ id, label: 'Invented card ' + id, structure: 'Revolving', secured: false, balance: 0, pending: 0, rate: 0.2, limit: 1000, evidenceDate: asOf }));
  w.accounts.push(...w.debts.map((card, i) => ({ id: card.id, providerId: 9101 + i, role: 'revolving-credit', collection: 'debts', label: card.label, value: 0, held: true, raw: { credit_limit: 1000 } })));
  w.planPatch = plan => { plan.cardPurchaseCoverage = { rule: 'aggregate-per-card-per-pay-period', ...require('./fixtures/card-coverage-opening')('2026-10-09') }; };
  w.recurringItems = { status: 'read', read: { unexpectedPaginationEvidence: false, requestedWindow: { startDate: '2026-09-30', endDate: asOf }, items: [{ providerId: String(ITEM), status: 'reviewed', unavailableFields: [],
    criteria: { startDate: '2026-01-' + day, endDate: null, granularity: 'month', quantity: 1, anchorDate: '2026-01-' + day, currency: 'CAD', plaidAccountId: '9001', manualAccountId: null, amount: price.toFixed(2) },
    matches: { expectedOccurrenceDates: ['2026-10-' + day], missingTransactionDates: [], foundTransactions: item.map(id => ({ transactionId: String(id), date: rows.find(row => row.id === id).date })) } }] } };
  H.productionOpening(w);
  const data = H.canonicalOf(w, H.planOf(w)), at = asOf + 'T18:00:00Z', payload = H.rawPayload(w);
  if (opening) data.plan.opening = structuredClone(opening);
  payload.fetchedAt = at;
  for (const account of payload.plaid_accounts) Object.assign(account, { status: 'active', balance_last_update: at, last_fetch: at, plaid_last_successful_update: at });
  return { data, payload, accountMap: H.accountMapOf(w), identity: H.identityOf(w), periods: [] };
}
// [after deductions, Surplus, the bill's status and what was paid for it, the bank rows that count as purchases]
function figures(data, asOf, start = '2026-10-09') {
  const reading = Forecast.recommend(data.plan, asOf, { currentPeriodActuals: data.liveOverlay.currentPeriodActuals, debts: data.debts });
  const row = reading.defaultView.calendarPeriods.find(period => period.start === start).bills.find(bill => bill.id === 'band');
  return [reading.defaultView.billsAccountPeriodBalance.amount, reading.payPeriodViews.find(period => period.start === start).stackSummary.surplus.amount,
    row ? row.status + ' ' + (row.actual ?? row.remaining) : 'none',
    data.liveOverlay.currentPeriodActuals.transactions.filter(tx => tx.amount > 0 && tx.date >= start && tx.representedBill !== true && !tx.billReturnMate).map(tx => tx.amount)];
}
const settled = (first, asOf) => JSON.parse(JSON.stringify(Live.fromObservation(world(first, asOf)).data.plan.opening));
// The reading as the server takes it, then the copy it saves, read back.
async function served(input, evidence) {
  const { mock } = require('node:test'), read = fs.readFileSync;
  let check;
  try {
    mock.method(fs, 'readFileSync', function (file, ...rest) { return file === Observe.DEFAULT_IDENTITY ? JSON.stringify(input.identity) : read.call(this, file, ...rest); });
    mock.method(Observe, 'loadLiveAccountMap', () => input.accountMap);
    mock.method(Observe, 'resolveLiveCredential', async () => ({ source: 'environment', token: 'synthetic' }));
    mock.method(Observe, 'fetchLunchMoneyLive', async () => ({ ...input.payload, provider: 'lunchmoney', accounts: input.payload.plaid_accounts,
      transactionWindow: { ...input.payload.transactionWindow, truncated: false }, pendingCoverage: { ...input.payload.pendingCoverage, truncated: false } }));
    const data = await Live.applyForServer(input.data, { ATLAS_LIVE_OVERLAY: 'live' }, { ...(evidence ? { evidence } : {}), onObservation: value => { check = value; } });
    return { data, evidence: check?.evidence };
  } finally { mock.restoreAll(); }
}

const ONE = [pay(1, 79.5, '2026-10-14')], SEP = pay(9, 80, '2026-09-20', BARE), LATE = [pay(1, 79.5, '2026-10-18', BARE)], PAIR = [...ONE, pay(2, 79.5, '2026-10-19')], BOTH = [...ONE, pay(2, 79.5, '2026-10-14')];
const OLD = earlier('20', [62, 71, 95]), SAME = earlier('20', [80, 80, 80], BARE), PRICE = { price: 80, cash: 1320.5 };
for (const [name, on, first, then, wanted, closed] of [
  ['the price goes down: the 79.50 pays, and is no purchase', '14', { ...PRICE, rows: ONE }, { price: 40 }, [920.5, 920.5, 'PAID 79.5', []], [1320.5, 79.5]],
  ['the same, paired by Lunch Money', '14', { ...PRICE, rows: ONE, item: [1] }, { price: 40 }, [920.5, 920.5, 'PAID 79.5', []], [1320.5, 79.5]],
  ['the same, known by its shop and its history', '18', { ...PRICE, rows: LATE, history: SAME }, { price: 40 }, [920.5, 920.5, 'PAID 79.5', []], [1320.5, 79.5]],
  ['the price goes up', '14', { ...PRICE, rows: ONE }, { price: 130 }, [920.5, 920.5, 'PAID 79.5', []], [1320.5, 79.5]],
  ['the price goes up, known by its shop and its history', '18', { ...PRICE, rows: LATE, history: SAME }, { price: 130 }, [920.5, 920.5, 'PAID 79.5', []], [1320.5, 79.5]],
  ['another amount every month, now lower', '14', { price: 51, cash: 1349, rows: [pay(1, 51, '2026-10-14')], history: OLD }, { price: 30 }, [949, 949, 'PAID 51', []], [1349, 51]],
  ['another amount every month, now higher', '14', { price: 51, cash: 1349, rows: [pay(1, 51, '2026-10-14')], history: OLD }, { price: 90 }, [949, 949, 'PAID 51', []], [1349, 51]],
  ['two equal real payments, one settled, one after it: the second is a purchase', '14', { ...PRICE, rows: ONE }, { price: 40, rows: PAIR, cash: 1241 }, [920.5, 920.5, 'PAID 79.5', [79.5]], [1241, 79.5]],
  ['two equal real payments, both settled: both pay', '14', { ...PRICE, rows: BOTH, cash: 1241 }, { price: 40 }, [841, 841, 'PAID 159', []], [1241, 159]],
  ['a second payment at the new price: both pay', '14', { ...PRICE, rows: ONE }, { price: 40, rows: [...ONE, pay(2, 40, '2026-10-19')], cash: 1280.5 }, [880.5, 880.5, 'PAID 119.5', []], [1280.5, 119.5]],
  ['79.50 at another shop on the same day stays a purchase', '14', { ...PRICE, rows: [...ONE, { ...pay(2, 79.5, '2026-10-14', BARE), ...SHOP }], cash: 1241 }, { price: 40 }, [920.5, 920.5, 'PAID 79.5', [79.5]], [1241, 79.5]],
  ['two at the shop, none linked: which one was the bill is not known, both stay purchases', '18', { ...PRICE, rows: LATE, history: SAME }, { price: 40, rows: [...LATE, pay(2, 60.5, '2026-10-16', BARE)], cash: 1260 }, [1000, 960, 'PAID 0', [79.5, 60.5]], null],
  ['known by its shop, last month\'s payment is in the reading too', '18', { ...PRICE, rows: [SEP, ...LATE], history: SAME.slice(0, 2) }, { price: 40 }, [920.5, 920.5, 'PAID 79.5', []], [1320.5, 79.5]],
  ['known by its shop, but marked not verified: a purchase, as before', '18', { ...PRICE, rows: LATE, history: SAME }, { price: 40, rows: [{ ...LATE[0], notes: 'bill verified\nbill not verified' }] }, [1000, 960, 'PAID 0', [79.5]], null],
  ['the opening settled the due date of September, not this one: as before', '14', { ...PRICE, rows: ONE }, { price: 40, dated: '2026-09-20' }, [960, 960, 'still due 40', [79.5]], null],
  ['the opening never settled it: due at the new price, as before', null, null, { ...PRICE, price: 40, rows: ONE }, [960, 960, 'still due 40', [79.5]], null],
]) test('settled once: ' + name, async () => {
  const state = first ? { ...first, ...then, opening: settled(first, '2026-10-' + on) } : then;
  if (then.dated) for (const row of state.opening.representedEvents) row.date = then.dated;
  else if (first) assert.ok(state.opening.representedEvents.some(row => row.id === 'band' && row.date === '2026-10-20'), 'the first reading settled Oct 20');
  const input = world(state, '2026-10-21');
  assert.deepEqual(figures(Live.fromObservation(input).data, '2026-10-21'), wanted, 'the open page');
  const live = await served(input);
  assert.ok(live.evidence, 'the reading is saved');
  assert.equal(Object.hasOwn(live.evidence.payload, 'amountHistory'), false);
  assert.deepEqual(figures((await served(input, live.evidence)).data, '2026-10-21'), wanted, 'the saved copy');
  if (closed === null) return;
  const { sourceCompleteness, publication } = History.captureClosing(world(state, '2026-10-23'), { now: () => new Date('2026-10-23T18:01:00Z') }).content;
  assert.deepEqual([sourceCompleteness.reasons, publication.closeStackSurplus?.amount, publication.bills.find(row => row.id === 'band')?.amount], [[], ...closed], 'the close');
});

// The settled 79.50 comes back. What the page prints for the bill, and Surplus. By hand: 1,400 - 400 - what the bill costs in the end. The
// bill is due again, so the close waits for it. Not checked where it is due again: "after deductions", which still follows the opening's word.
const { loadStackPage } = require('./lib/budget-page-harness');
const vm = require('node:vm');
const back = (amount, date, tie = {}) => ({ ...pay(3, -amount, date), payee: 'PAYMENT RETURNED', ...tie });
async function printed(data) {
  let realm; const make = vm.createContext;
  vm.createContext = (...args) => realm = make(...args);
  try { // The page reads its own answer, as a browser does.
    const page = await loadStackPage({ data, globals: { fetch: url => Promise.resolve({ status: 200, ok: true,
      json: () => Promise.resolve(/periods|balance-history/.test(String(url)) ? null : vm.runInContext('(' + JSON.stringify(data) + ')', realm)) }) } });
    page.selectPeriod('2026-10-09');
    return page.blockHtml('cards').match(/<details\b[^>]*data-stack-card="bills"[\s\S]*?<\/details>/)[0].match(/<li\b[^>]*sc-bill[\s\S]*?<\/li>/)[0]
      .replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').replace(PAYEE, '').trim();
  } finally { vm.createContext = make; }
}
const RETURNED = back(79.5, '2026-10-15');
for (const [name, day, then, surplus, card, closed, after] of [
  ['the next day, read before the due date', '16', { price: 40, cash: 1400, rows: [...ONE, RETURNED] }, 960, 'Due Oct 20 $40', null],
  ['the next day, read after the due date', '21', { price: 40, cash: 1400, rows: [...ONE, RETURNED] }, 960, 'Due Oct 20 $40', null],
  ['the next day, the price went up', '16', { price: 130, cash: 1400, rows: [...ONE, RETURNED] }, 870, 'Due Oct 20 $130', null],
  ['the next day, the price is the same', '16', { price: 80, cash: 1400, rows: [...ONE, RETURNED] }, 920, 'Due Oct 20 $80', null],
  ['and is paid again at the new price: once', '21', { price: 40, cash: 1360, rows: [...ONE, RETURNED, pay(4, 40, '2026-10-19')] }, 960, 'Paid Oct 19 $40 ✓', [1360, 40], 960],
  ['and is paid again at the same amount: once', '21', { price: 80, cash: 1320.5, rows: [...ONE, RETURNED, pay(4, 79.5, '2026-10-19')] }, 920.5, 'Paid Oct 19 $80 ✓', [1320.5, 79.5], 920.5],
  ['only 20.00 of it: still paid', '16', { price: 40, cash: 1340.5, rows: [...ONE, back(20, '2026-10-15')] }, 920.5, 'Paid Oct 14 $80 ✓', [1320.5, 79.5], 940.5],
  ['no: 79.50 from another shop: still paid', '16', { price: 40, cash: 1400, rows: [...ONE, { ...pay(3, -79.5, '2026-10-15', BARE), ...SHOP }] }, 920.5, 'Paid Oct 14 $80 ✓', [1320.5, 79.5], 1000],
]) test('the settled payment comes back, ' + name, async () => {
  const state = { ...PRICE, ...then, opening: settled({ ...PRICE, rows: ONE }, '2026-10-14') }, asOf = '2026-10-' + day, input = world(state, asOf);
  const check = async (data, where) => {
    const [bank, left, status, purchases] = figures(data, asOf);
    assert.deepEqual([left, purchases, await printed(data)], [surplus, [], card], where);
    if (closed) assert.deepEqual([bank, status], [after, 'PAID ' + closed[1]], where);
    else assert.equal(status.endsWith(' 79.5'), false, where + ': the returned payment is not what was paid');
  };
  await check(Live.fromObservation(input).data, 'the open page');
  const live = await served(input);
  assert.ok(live.evidence, 'the reading is saved');
  await check((await served(input, live.evidence)).data, 'the saved copy');
  const { sourceCompleteness, publication } = History.captureClosing(world(state, '2026-10-23'), { now: () => new Date('2026-10-23T18:01:00Z') }).content;
  if (!closed) assert.deepEqual(sourceCompleteness.reasons, ['publication:bills-actual-unavailable'], 'the close waits for the bill');
  else assert.deepEqual([sourceCompleteness.reasons, publication.closeStackSurplus?.amount, publication.bills.find(row => row.id === 'band')?.amount], [[], ...closed], 'the close');
});
test('the settled payment comes back in the next pay period: read as if the bill had never been paid', async () => {
  const read = async (rows, opening) => {
    const { data } = Live.fromObservation(world({ ...PRICE, price: 40, cash: 1400, rows, opening }, '2026-10-24'));
    return [figures(data, '2026-10-24', '2026-10-23'), await printed(data)];
  };
  const returned = await read([...ONE, back(79.5, '2026-10-24')], settled({ ...PRICE, rows: ONE }, '2026-10-14'));
  assert.deepEqual(returned, await read([]));
  assert.equal(returned[1], 'Due Oct 20 $40');
});
