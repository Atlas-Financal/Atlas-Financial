'use strict';
/* The recorded rule, OD-089: a pending transaction counts as paid. A pending payment
 * that is tied to a bill of the household (note, recurring link, tag or the bill's own payee history, with the limits a posted one has)
 * pays the bill at the pending amount, without a pending mark. When it posts, the posted row takes its place, also at another amount;
 * when it disappears, the bill is due again. A pending payment that is not tied pays nothing. A bill marked fixed, and a bill that comes
 * in pieces, keep the rest. OD-043: Bills and Weekly spend are the accounts that pay a bill; from Savings it stays due, note or not.
 * A bill that is charged to a card is paid by its pending charge too: counted once, in the bill, and nothing leaves the bank for it.
 * Invented world: pay 1,000, Groceries 200 of 200 spent, one bill "Invented hydro" planned at 120, due Oct 14.
 * By hand: Surplus = 800 - Bills - Other spending. `node test/test-bill-pending-paid.js` */
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
// As test/lib/test-admission-b-world.js does: an invented engine commit, so a tree without git can save a close.
if (!require('node:fs').existsSync(path.join(__dirname, '..', '.git'))) Object.assign(process.env, { RENDER: 'true', RENDER_GIT_COMMIT: 'a'.repeat(40) });
const H = require('./acceptance/harness');
const Live = require('../scripts/live-plan');
const Forecast = require('../public/forecast');
const Assistant = require('../scripts/assistant-packet');
const packet = (data, day) => Assistant.buildPacket({ data, now: day + 'T18:00:00Z', periods: { monthly: [] }, questionsMarkdown: '', env: {} });
const History = require('../scripts/private-period-history');
const Auto = require('../scripts/period-history-auto-capture');
const Observe = require('../scripts/provider-observe');
const { memoryArchive } = require('./ledger-simulator/previous-day-period-close');
const { loadStackPage } = require('./lib/budget-page-harness');

const PAYEE = 'Invented hydro', SHOP = { payee: 'Invented hardware shop' }, ITEM = 7001;
const bill = (extra = {}) => ({ id: 'hydro', label: PAYEE, amount: 120, frequency: 'monthly', day: 14, confidence: 'confirmed', payee: PAYEE,
  rule: { lunchMoneyItemNames: [PAYEE], lunchMoneyRecurringIds: [String(ITEM)] }, ...extra });
const cabin = item => bill({ id: 'cabin', label: 'Invented cabin', amount: 90, payee: 'Invented cabin', rule: { lunchMoneyItemNames: ['Invented cabin'], lunchMoneyRecurringIds: [String(item)] } });
const LINK = { raw: { recurring_id: ITEM } }, TAG = { ...LINK, tags: [{ id: 8813, name: 'bill verified' }] };
const paid = (amount, date, tie = TAG, extra = {}) => ({ account: 'chequing-a', amount, date: date.length > 2 ? date : '2026-10-' + date, category: 'Utilities', payee: PAYEE, ...tie, ...extra });
const past = day => ['2026-07-', '2026-08-', '2026-09-'].map(month => paid(120, month + day, {}));

function input(rows, { bills = [bill()], history = past(14), item = [] }, day, at) {
  const w = H.baseWorld(day);
  w.budget = w.budget.slice(0, 1); w.budget[0].plannedPayday = 200;
  w.income[0].amount = 1000;
  w.bills = structuredClone(bills);
  w.transactions = [...['2026-10-09', '2026-10-23'].flatMap((date, i) => [{ account: 'chequing-a', amount: -1000, date, category: 'Payroll', payee: 'Invented employer' },
    { account: 'chequing-b', amount: 200, date: ['2026-10-10', '2026-10-24'][i], category: 'Groceries', payee: 'Invented grocer' }]), ...rows]
    .filter(row => row.date <= day).map((row, i) => H.lm({ id: 600000 + i, ...row }));
  if (history.length) w.amountHistory = { transactions: history.map((row, i) => H.lm({ id: 700000 + i, ...row })) };
  // Every card is known and owes nothing, so the close waits on no card.
  w.debts = ['travelvisa', 'cashback', 'tdcc', 'triangle', 'mbna'].map(id => ({ id, label: 'Invented card ' + id, structure: 'Revolving', secured: false, balance: 0, pending: 0, rate: 0.2, limit: 1000, evidenceDate: day }));
  w.accounts.push(...w.debts.map((card, i) => ({ id: card.id, providerId: 9101 + i, role: 'revolving-credit', collection: 'debts', label: card.label, value: 0, held: true, raw: { credit_limit: 1000 } })));
  w.planPatch = plan => { if (day >= '2026-10-23') plan.opening.priorAsOf = '2026-10-23';
    plan.cardPurchaseCoverage = { rule: 'aggregate-per-card-per-pay-period', ...require('./fixtures/card-coverage-opening')('2026-10-09') }; };
  // The item's own list of the payments Lunch Money found for it.
  if (item.length) w.recurringItems = { status: 'read', read: { unexpectedPaginationEvidence: false, requestedWindow: { startDate: '2026-10-01', endDate: day }, items: [{ providerId: String(ITEM), status: 'reviewed',
    unavailableFields: [], criteria: null, matches: { expectedOccurrenceDates: ['2026-10-14'], missingTransactionDates: [], foundTransactions: item.map(id => ({ transactionId: String(id), date: '2026-10-14' })) } }] } };
  H.productionOpening(w);
  const payload = H.rawPayload(w);
  payload.fetchedAt = at;
  for (const account of payload.plaid_accounts) Object.assign(account, { status: 'active', balance_last_update: at, last_fetch: at, plaid_last_successful_update: at });
  // A pending row that the newest complete list no longer holds.
  for (const row of payload.transactions) if (row.gone) row.atlasPendingAbsentAt = at;
  return { payload, data: H.canonicalOf(w, H.planOf(w)), accountMap: H.accountMapOf(w), identity: H.identityOf(w), periods: [] };
}
// The open page: what the Bills card prints and the Surplus.
async function read(rows, world = {}, day = '2026-10-21', start = '2026-10-09') {
  const { data } = Live.fromObservation(input(rows, world, day, day + 'T18:00:00Z'));
  if (world.fixed) data.plan.bills.find(row => row.id === 'hydro').amountFixed = true;
  const page = await loadStackPage({ data });
  assert.equal(page.status(), 'rendered');
  page.selectPeriod(start);
  const card = page.blockHtml('cards').match(/<details\b[^>]*data-stack-card="bills"[\s\S]*?<\/details>/)?.[0] || '';
  const printed = [...card.matchAll(/<li\b[^>]*sc-bill[\s\S]*?<\/li>/g)].map(m => m[0].replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim());
  return [printed.join(' + ').replaceAll('Invented ', ''), page.context().recommendation.payPeriodViews.find(period => period.start === start).stackSummary.surplus.amount];
}
// The close a refresh would store (only a complete one is stored): its Surplus, else why not.
function close(rows, world = {}, day = '2026-10-23') {
  const at = day + 'T07:01:00Z';
  const { sourceCompleteness, publication } = History.captureClosing(input(rows, world, day, at), { now: () => new Date(at) }).content;
  // A payment that the bank still shows as pending: the page counts it at once (OD-089), the save waits for the bank (#2781) and holds this figure.
  if (sourceCompleteness.reasons.join() === 'evidence:reconciliation-unresolved' && rows.some(row => row.pending)) return publication.closeStackSurplus?.amount ?? 'waits without a Surplus';
  return sourceCompleteness.status === 'complete' ? publication.closeStackSurplus?.amount ?? 'stored without a Surplus' : sourceCompleteness.reasons.join(' ');
}
// The same close through the real refresh. Only the bank's answer is invented: the live reading, its kept copy, the replay of that copy and the
// scheduled save run as on the server, into an archive in memory. The writers get the kept copy, which has no 200-day history.
async function refreshed(t, rows, world, day = '2026-10-23') {
  const fs = require('node:fs'), readFile = fs.readFileSync, at = day + 'T07:01:00Z', store = memoryArchive(), x = input(rows, world, day, at);
  const { plaid_accounts: accounts, ...rest } = x.payload, accountMap = { ...x.accountMap, scope: 'live' };
  t.mock.method(fs, 'readFileSync', (file, ...more) => file === Observe.DEFAULT_IDENTITY ? JSON.stringify(x.identity) : readFile(file, ...more));
  t.mock.method(Observe, 'resolveLiveCredential', async () => ({ token: 'INVENTED-NOT-A-CREDENTIAL', source: 'env' }));
  t.mock.method(Observe, 'fetchLunchMoneyLive', async () => structuredClone({ ...rest, provider: 'lunchmoney', accounts,
    transactionWindow: { ...rest.transactionWindow, truncated: false }, pendingCoverage: { ...rest.pendingCoverage, truncated: false } })); // the reader always writes both
  let kept;
  const answer = await Auto.runOnce({ canonical: x.data, env: { ATLAS_LIVE_OVERLAY: 'live', ATLAS_PROVIDER_ACCOUNT_MAP_JSON: JSON.stringify(accountMap) },
    period: { start: '2026-10-09', end: '2026-10-22' }, windowStart: at, now: () => new Date(at), openStore: async () => store,
    buildInput: (data, payload) => { kept = payload; return { ...x, data, payload, accountMap }; } });
  t.mock.restoreAll();
  const waits = rows.some(row => row.pending);
  assert.deepEqual([answer, store.rows.length, Object.hasOwn(kept || {}, 'amountHistory')], [{ closing: waits ? 'history-closing-incomplete' : 'appended', provider: true }, waits ? 0 : 1, false]);
  return store.rows[0]?.content;
}
const P = { pending: true }, NOTE = { notes: 'bill paid: Invented hydro' }, SAVINGS = { account: 'savings' }, WEEKLY = { account: 'chequing-b' }, CARD = { account: 'card', providerAccountId: 9101 };
const DUE = 'hydro Due Oct 14 $120', OPEN = 'open', PAID = amount => `hydro $${amount} ✓`, POSTED = (amount, day) => `hydro Paid Oct ${day} $${amount} ✓`;
const TOLERANT = { bills: [bill({ rule: { ...bill().rule, amountToleranceDollars: 25 } })] };
const FREE = { bills: [bill({ rule: { ...bill().rule, atlasAccountId: undefined } })] };
const pending = (amount, date, tie = TAG, extra = {}) => paid(amount, date, tie, { ...P, ...extra });
// The phone: 88, every month in pieces of 50 and 38, its rule as the household has it.
const PHONE = { bills: [bill({ amount: 88, rule: { settlesWhen: 'two-leg-sum', sameAccountSplitLegs: true, singleLegSettles: true, postingDateRule: 'covers-early-or-due-on-or-before-posting' } })],
  history: ['07', '08', '09'].flatMap(month => [paid(50, `2026-${month}-14`, LINK), paid(38, `2026-${month}-14`, LINK)]) };
const THREE = { ...PHONE, history: ['07', '08', '09'].flatMap(month => [30, 30, 28].map(amount => paid(amount, `2026-${month}-14`, LINK))) };
const SHIPPED = { bills: [bill({ rule: { lunchMoneyRecurringIds: [String(ITEM)], linkedFrom: '2026-10-01', postingDateRule: 'covers-early-or-due-on-or-before-posting' } })] };
const cardBill = rule => ({ bills: [bill({ account: 'travelvisa', payingAccount: 'travelvisa', ...rule })], history: past(14).map(row => ({ ...row, ...CARD })) });

for (const [name, rows, world, printed, surplus, saved] of [
  ['150, tagged', [pending(150, '14')], {}, PAID(150), 650, 650],
  ['150, a note that names the bill, at another payee', [pending(150, '14', NOTE, SHOP)], {}, PAID(150), 650, 650],
  ['it posts at 150', [paid(150, '14')], {}, POSTED(150, 14), 650, 650],
  ['it posts at 140', [paid(140, '14')], {}, POSTED(140, 14), 660, 660],
  ['it disappears', [], {}, DUE, 680, OPEN],
  ['150, tagged, but the newest list no longer holds it: due, with the mark of a payment still seen', [pending(150, '14', { ...TAG, raw: { ...LINK.raw, gone: true } })], {}, DUE + ' …', 680, OPEN],
  ['150, not tied', [pending(150, '14', {}, SHOP)], {}, DUE, 530, OPEN],
  ['112, tagged, below the plan', [pending(112, '14')], {}, PAID(112), 688, 688],
  ['112, tagged, five days early', [pending(112, '09')], {}, PAID(112), 688, 688],
  ['112, linked only, five days late', [pending(112, '19', LINK)], {}, PAID(112), 688, 688],
  ['112, by payee history alone', [pending(112, '14', {})], {}, PAID(112), 688, 688],
  ['84, by payee history alone: outside its range', [pending(84, '14', {})], {}, DUE, 596, OPEN],
  ['112, a name alone, no earlier payment', [pending(112, '14', {})], { history: [] }, DUE, 568, OPEN],
  ['112, no earlier payment, named by the list of the recurring item', [pending(112, '14', {}, { id: 610001 })], { item: [610001], history: [] }, PAID(112), 688, 688],
  ['120, tagged, and 120 posted three days later, nothing joins the two: two payments', [pending(120, '14'), paid(120, '17', {})], {}, PAID(120), 560, 560],
  ['112, no tie, renamed on the page, the bank text still names the shop', [pending(112, '14', {}, { payee: 'Invented new name', raw: { original_name: PAYEE } })], {}, PAID(112), 688, 688],
  ['112, tagged, a rule as the household has it', [pending(112, '17')], SHIPPED, PAID(112), 688, 688],
  ['200, linked only: above one and a half times the plan', [pending(200, '14', LINK)], {}, DUE, 480, OPEN],
  ['200, tagged', [pending(200, '14')], {}, PAID(200), 600, 600],
  ['112, linked to an item two bills share', [pending(112, '14')], { bills: [bill(), cabin(ITEM)] }, 'cabin Due Oct 14 $90 + ' + DUE, 478, OPEN],
  ['112, "bill not verified" as the last line', [pending(112, '14', { ...TAG, notes: 'bill verified\nbill not verified' })], {}, DUE, 568, OPEN],
  ['posted 140 and pending 150, nothing joins the two: two payments', [pending(150, '14'), paid(140, '15')], {}, POSTED(140, 15), 510, 510],
  ['posted 120 and pending 50, both tagged: the posted one paid it', [paid(120, '14'), pending(50, '16')], {}, POSTED(120, 14), 630, 630],
  ['50 on a bill marked fixed: the rest stays held', [pending(50, '14')], { fixed: true }, 'hydro Paid $50 · Left $70 $120', 680, null],
  ['100, a rule with its own tolerance, no tie: as it reads once posted', [pending(100, '14', {})], TOLERANT, DUE, 680, OPEN],
  ['the same, posted', [paid(100, '14', {})], TOLERANT, DUE, 680, OPEN],
  ['50 and 70 on a bill marked fixed', [pending(50, '14'), pending(70, '15')], { fixed: true }, PAID(120), 680, 680],
  ['the phone, its first piece', [pending(50, '14')], PHONE, 'hydro Paid $50 · Left $38 $88', 712, null],
  ['the phone, one piece posted and one pending', [paid(50, '14'), pending(38, '15')], PHONE, POSTED(88, 14), 712, 712],
  ['the phone, 48 posted and 38 pending, two dollars under the plan: finished', [paid(48, '14'), pending(38, '15')], PHONE, POSTED(86, 14), 714, 714],
  ['a bill that comes in three pieces, one posted and a pending one that pays the rest', [paid(30, '14'), pending(58, '15')], THREE, POSTED(88, 14), 712, 712],
  ['the same, both posted', [paid(30, '14'), paid(58, '15')], THREE, POSTED(88, 15), 712, 712],
  ['a bill that comes in three pieces, one posted and one pending', [paid(30, '14'), pending(30, '15')], THREE, 'hydro Paid $60 · Left $28 $88', 712, null],
  ['the phone, both pieces', [pending(50, '14'), pending(38, '15')], PHONE, PAID(88), 712, 712],
  ['112 on the card a bill is charged to', [pending(112, '14', TAG, CARD)], cardBill({}), PAID(112), 688, 688],
  ['120 from Weekly spend with a note', [pending(120, '14', NOTE, WEEKLY)], {}, PAID(120), 680, 680],
  ['the same, posted', [paid(120, '14', NOTE, WEEKLY)], {}, POSTED(120, 14), 680, 680],
  ['120 from Weekly spend, a rule that names no account', [pending(120, '14', NOTE, WEEKLY)], FREE, PAID(120), 680, 680],
  // The 120 itself is a purchase from Savings, which counts in Other spending as any other purchase from there does.
  ['120 from Savings with a note', [pending(120, '14', NOTE, SAVINGS)], {}, DUE, 560, OPEN],
  ['the same, posted', [paid(120, '14', NOTE, SAVINGS)], {}, DUE, 560, OPEN],
  ['the same, a rule that names no account', [paid(120, '14', NOTE, SAVINGS)], FREE, DUE, 560, OPEN],
  ['the same, three days late', [paid(120, '17', NOTE, SAVINGS)], FREE, DUE, 560, OPEN],
  ['the same, pending', [pending(120, '17', NOTE, SAVINGS)], FREE, DUE, 560, OPEN],
  ['112 on the card a bill is charged to, a rule that names no account', [paid(112, '14', TAG, CARD)], cardBill({ rule: { ...bill().rule, atlasAccountId: undefined } }), POSTED(112, 14), 688, 688],
]) test('pending: ' + name, async () => {
  assert.deepEqual(await read(rows, world), [printed, surplus]);
  if (saved === null) return;
  const stored = close(rows, world);
  if (saved === OPEN) assert.ok(typeof stored === 'string' || stored === surplus, 'the close stored ' + stored + ', not ' + surplus);
  else assert.equal(stored, saved);
});

test('pending on the payday, posted after it at another amount: the old period pays it once, the new one owes nothing', async () => {
  const world = { bills: [bill({ day: 22 })], history: past(22) }, before = [pending(150, '22')], after = [paid(140, '24')];
  for (const [rows, day, printed, surplus] of [[before, '2026-10-23', PAID(150), 650], [after, '2026-10-24', POSTED(140, 24), 660]]) {
    assert.deepEqual(await read(rows, world, day), [printed, surplus]);
    assert.deepEqual(await read(rows, world, day, '2026-10-23'), ['', 800]);
  }
  assert.equal(close(before, world), 650);
});
// A bill that is charged to a card, marked as one that no bank account pays, or not. By hand: the bank holds 2,500; a charge takes nothing out of
// it, pending or posted (2,500 after the bills), a payment from Bills does (2,350), and a bill still due keeps its 120 (2,380).
// UNPAID (Operating Manual, month end): the finished period was read whole and nothing in it can have paid the bill, so the period is saved with the
// bill unpaid and its whole 120 off. By hand 1,000 - 200 - 120 = 680; a charge on a card that is not the bill's is a purchase of 150: 530.
// So is a charge of 150 at another shop on the bill's own card, 530: a pending payment that is not tied pays nothing (OD-089), and a bill held
// open only by a look-alike amount is saved unpaid, the period is not refused for it (lead rulings D457 and D606, December 22). It is saved once
// the bank has decided the charge (#2781), as posted here.
const UNPAID = 'unpaid';
const FREE_RULE = { ...bill().rule, atlasAccountId: undefined }, OTHER = { ...CARD, providerAccountId: 9102 };
for (const mark of [{}, { jointCash: false }]) for (const [name, rows, printed, surplus, afterBills, saved = surplus, more = {}] of [
  ['150', [pending(150, '14', TAG, CARD)], PAID(150), 650, 2500], ['150, posted', [paid(150, '14', TAG, CARD)], POSTED(150, 14), 650, 2500],
  ['it posts at 140', [paid(140, '14', TAG, CARD)], POSTED(140, 14), 660, 2500], ['it disappears', [], DUE, 680, 2380, UNPAID],
  ['120, as planned', [pending(120, '14', TAG, CARD)], PAID(120), 680, 2500], ['112, by payee history alone', [pending(112, '14', {}, CARD)], PAID(112), 688, 2500],
  ['150 at another shop', [pending(150, '14', {}, { ...CARD, ...SHOP })], DUE, 530, 2380, UNPAID], ['150 on another card', [pending(150, '14', TAG, OTHER)], DUE, 530, 2380, UNPAID],
  ['50 and 38 of a bill in pieces', [pending(50, '14', LINK, CARD), pending(38, '15', LINK, CARD)], PAID(88), 712, 2500, 712, PHONE],
  ['50 of 88, the rest is still due', [pending(50, '14', LINK, CARD)], 'hydro Paid $50 · Left $38 $88', 712, 2462, null, PHONE],
  ['paid from Bills after all', [pending(150, '14')], PAID(150), 650, 2350],
]) test('a bill charged to a card' + (mark.jointCash === false ? ', no bank account pays it: ' : ': ') + name, async t => {
  const base = more.bills?.[0] || bill(), world = cardBill({ ...base, ...mark, rule: { ...base.rule, ...FREE_RULE } });
  if (more.history) world.history = more.history.map(row => ({ ...row, ...CARD }));
  assert.deepEqual(await read(rows, world), [printed, surplus]);
  const { data } = Live.fromObservation(input(rows, world, '2026-10-15', '2026-10-15T18:00:00Z')), figures = Forecast.recommend(data.plan, '2026-10-15', Forecast.budgetRecommendInputs(data));
  assert.equal(figures.defaultView.afterBills, afterBills);
  if (saved === UNPAID) {
    // The saved Surplus is the open page's, on the last days of the period and after it, and never above the hand figure with the bill off.
    const hand = 1000 - 200 - 120 - rows.reduce((sum, row) => sum + row.amount, 0);
    if (rows.length) assert.equal(await refreshed(t, rows, world), undefined);
    const { sourceCompleteness, publication } = await refreshed(t, rows.map(({ pending: open, ...row }) => row), world), { bills } = publication.budgetProgress;
    assert.deepEqual([publication.closeStackSurplus.amount, close(rows, world), (await read(rows, world, '2026-10-23'))[1], surplus], [hand, hand, hand, hand]);
    assert.deepEqual([sourceCompleteness, bills.planned.amount, bills.actual.amount, bills.actual.evidence.map(row => [row.id, row.unpaid])],
      [{ status: 'complete', reasons: [] }, 120, 0, [['hydro', 120]]]);
  }
  else if (saved !== null) assert.equal(close(rows, world), saved);
});
test('a bill charged to a card: the year ahead, the card and the lists read the pending charge as the posted one', () => {
  const seen = rows => { const { data } = Live.fromObservation(input(rows, cardBill({ jointCash: false, rule: FREE_RULE }), '2026-10-15', '2026-10-15T18:00:00Z'));
    const { knowledge, nextPeriodView, weekViews, paydayAllocation, currentPeriodAction, payPeriodViews } = Forecast.recommend(data.plan, '2026-10-15', Forecast.budgetRecommendInputs(data));
    return JSON.parse(JSON.stringify([knowledge.ending, knowledge.min.balance, nextPeriodView.afterBills, weekViews.map(week => week.afterBills), paydayAllocation.obligations, currentPeriodAction.todayActions,
      payPeriodViews[0].stackSummary.surplus.terms, payPeriodViews[0].stackSummary.credit.lines.map(line => [line.id, line.balance?.amount, line.minimum?.amount])])); };
  for (const amount of [150, 120, 112]) assert.deepEqual(seen([pending(amount, '14', TAG, CARD)]), seen([paid(amount, '14', TAG, CARD)]));
});
// The bill's own sheet: the list of its payments, newest first, reads the same before and after the payment posts.
test('the list on the bill sheet: a counted pending payment is listed and checked as a posted one', async () => {
  const list = async rows => {
    const { data } = Live.fromObservation(input(rows, {}, '2026-10-21', '2026-10-21T18:00:00Z'));
    const page = await loadStackPage({ data }), context = page.context();
    const html = page.sandbox.StackSheet.html(context, 'bill:hydro@2026-10-14');
    const lines = (html.split('<ul class="stack-sheet-hist">')[1] || '').split('</ul>')[0].split('<li>').slice(1);
    return [lines.map(row => row.replace(/<[^>]+>/g, ' ').replace(/ +/g, ' ').trim()),
    context.recommendation.billHistory.hydro.find(row => row.date === '2026-10-14').paidConfirmed];
  };
  const posted = await list([paid(150, '14')]);
  assert.match(posted[0].join(' | '), /14.*150.*✓/);
  assert.deepEqual(await list([pending(150, '14')]), posted);
  assert.deepEqual([posted[1], (await list([pending(150, '14', {}, SHOP)]))[1]], [true, false]);
});
// The cash walk holds what is still to leave Bills on the due day: the pending amount, not the plan, and for a bill paid in part the rest.
test('the cash walk holds the amount that is still to leave', () => {
  for (const [rows, world, held] of [[[pending(112, '14')], {}, 112], [[pending(150, '14')], {}, 150], [[pending(50, '14')], { fixed: true }, 120], [[], {}, 120]]) {
    const { data } = Live.fromObservation(input(rows, world, '2026-10-14', '2026-10-14T18:00:00Z'));
    if (world.fixed) data.plan.bills.find(row => row.id === 'hydro').amountFixed = true;
    const { events } = Forecast.simulate(data.plan, Forecast.budgetAsOf(data), { ...Forecast.budgetRecommendInputs(data), horizonDays: 7 });
    assert.equal(-events.find(event => event.id === 'hydro').amount, held);
  }
});
// What is still to be paid: the action of the open page, the packet with its next due, and the packet on the morning of a payday.
const phone = day => ({ bills: [{ ...PHONE.bills[0], day }], history: ['07', '08', '09'].flatMap(month => [50, 38].map(amount => paid(amount, '2026-' + month + '-' + day, LINK))) });
for (const [name, rows, world, left, due] of [
  ['no payment', [], {}, [120], [120, '2026-10-14']], ['112 pending', [pending(112, '14')], {}, [], [120, '2026-11-14']], ['112 posted', [paid(112, '14')], {}, [], [120, '2026-11-14']],
  ['the pending 112 has disappeared', [pending(112, '14', { ...TAG, raw: { ...LINK.raw, gone: true } })], {}, [120], [120, '2026-10-14']], ['112 pending, not tied', [pending(112, '14', {}, SHOP)], {}, [120], [120, '2026-10-14']],
  ['no charge on the card', [], cardBill({}), [120], [120, '2026-10-14']], ['112 pending on the card', [pending(112, '14', TAG, CARD)], cardBill({}), [], [120, '2026-11-14']], ['112 posted on the card', [paid(112, '14', TAG, CARD)], cardBill({}), [], [120, '2026-11-14']],
  ['50 of 88 pending', [pending(50, '14', LINK)], phone(14), [38], [38, '2026-10-14']], ['50 of 88 posted', [paid(50, '14', LINK)], phone(14), [38], [38, '2026-10-14']],
]) test('still to be paid today: ' + name, async () => {
  const { data } = Live.fromObservation(input(rows, world, '2026-10-14', '2026-10-14T18:00:00Z')), page = await loadStackPage({ data });
  const { currentPeriodAction: action, weekViews } = JSON.parse(JSON.stringify(page.context().recommendation));
  assert.deepEqual([action.todayActions.map(row => [row.kind, row.amount]), action.moneyMovementRequired], [left.map(amount => ['pay', amount]), left.length > 0]);
  assert.deepEqual(action.thisPaydayDue.map(row => [row.amount, row.allocated, row.remaining]), left.map(amount => [amount, amount, amount]));
  assert.equal(weekViews[0].bills.reduce((sum, row) => sum + row.remaining, 0), rows[0]?.pending ? left[0] || 0 : weekViews[0].bills[0].remaining);
  const { current, forecast } = packet(data, '2026-10-14');
  assert.equal(forecast.currentPeriodAction.noMovementToday, !left.length);
  const next = current.nextSignificantObligations;
  for (const row of [next.nextDue, next.nextPaymentOut]) assert.deepEqual([row.amount, row.date], due);
});
for (const [name, rows, world, left] of [['no payment', [], null, [120]], ['112 pending', [pending(112, '22')], null, []], ['112 posted', [paid(112, '22')], null, []], ['50 of 88 pending', [pending(50, '22', LINK)], phone(23), [38]]])
  test('the packet on the morning of a payday, before the bank has the day: ' + name, () => {
    const { data } = Live.fromObservation(input(rows, world || { bills: [bill({ day: 23 })], history: past(23) }, '2026-10-22', '2026-10-22T18:00:00Z'));
    const near = Forecast.recommend(data.plan, '2026-10-22', Forecast.budgetRecommendInputs(data)).nearBoundary;
    assert.deepEqual([near.items.map(row => row.amount), near.total], [left, left[0] || 0]);
    data.liveOverlay.paydayViewAsOf = '2026-10-23';
    const { current, forecast } = packet(data, '2026-10-23'), next = current.nextSignificantObligations;
    assert.deepEqual(forecast.currentPeriodAction.todayActions.map(row => row.amount), left);
    assert.deepEqual([next.nextDue?.amount, next.nextPaymentOut?.amount], [left[0], left[0]]);
  });
// The bank names the pending row in the posted one and both are in the reading: the posted one takes its place, once, tie included.
const PAIR = { bills: [bill({ day: 12 })], history: past(12) }, BARE = { ...PAIR, history: [] }, NOT = 'bill verified\nbill not verified', DUE12 = 'hydro Due Oct 12 $120';
const PLAIN = { ...phone(12), bills: [bill({ amount: 88, day: 12 })] };
const pair = (first, last, ties = [LINK, LINK], extra = {}, linked = true) => [pending(first, '12', { ...ties[0], raw: { ...ties[0].raw, plaid_metadata: { transaction_id: 'invented-pending' } } }),
  paid(last, '13', { ...ties[1], raw: { ...ties[1].raw, plaid_metadata: { transaction_id: 'invented-posted', ...(linked ? { pending_transaction_id: 'invented-pending' } : {}) } } }, extra)];
for (const [name, rows, world, printed, surplus, saved = surplus] of [
  ['112, then 118', pair(112, 118), PAIR, POSTED(118, 13), 682], ['118, then 112', pair(118, 112), PAIR, POSTED(112, 13), 688], ['150, then 140', pair(150, 140), PAIR, POSTED(140, 13), 660],
  ['only the pending row carries the tie', pair(112, 118, [LINK, {}]), BARE, POSTED(118, 13), 682], ['the same by a note', pair(112, 118, [NOTE, {}]), BARE, POSTED(118, 13), 682],
  ['pending two days before the due date', pair(112, 118), { bills: [bill()] }, POSTED(118, 13), 682], ['not named by the bank: both stand', pair(112, 118, [LINK, LINK], {}, false), PAIR, POSTED(118, 13), 570],
  ['the posted row is marked not verified', pair(112, 118, [TAG, TAG], { notes: NOT }), PAIR, DUE12, 562, null],
  ['a first part', pair(50, 50), phone(12), 'hydro Paid $50 · Left $38 $88', 712, null], ['a first part, and the second posted', [...pair(50, 50), paid(38, '14', LINK)], phone(12), 'hydro Paid Oct 14 $88 ✓', 712],
  ['a first part of a bill with a plain rule', pair(50, 48), PLAIN, 'hydro Paid $48 · Left $40 $88', 712, null],
]) test('pending and posted, both in the reading: ' + name, async () => {
  assert.deepEqual(await read(rows, world), [printed, surplus]);
  if (saved !== null) assert.equal(close(rows, world), saved);
});
test('the saved copy of the pair knows from its own answer that the rest is still due', () => {
  for (const ties of [[LINK, LINK], [LINK, {}]]) {
    const { payload: { amountHistory, ...payload }, ...rest } = input(pair(50, 48, ties), PLAIN, '2026-10-21', '2026-10-21T18:00:00Z');
    const { billPieces } = Live.fromObservation({ ...rest, payload: { ...payload, amountHistory } }).report;
    const { data } = Live.fromObservation({ ...rest, payload: { ...payload, billPieces } });
    const [row] = data.liveOverlay.currentPeriodActuals.representedActuals.filter(item => item.id === 'hydro');
    assert.deepEqual([row.actual, row.morePieces, row.paidTie], [48, true, undefined]);
  }
});
// The cash that is left after the bills, on every list of the walk: a payment pending today for tomorrow's bill counts at what it is.
test('a pending payment above or below the plan, one day before the due date, leaves the same cash as a posted one', () => {
  for (const amount of [150, 112]) {
    const { data } = Live.fromObservation(input([pending(amount, '14')], { bills: [bill({ day: 15 })], history: past(15) }, '2026-10-14', '2026-10-14T18:00:00Z'));
    const { weekViews, defaultView } = Forecast.recommend(data.plan, '2026-10-14', Forecast.budgetRecommendInputs(data));
    assert.deepEqual([weekViews[0].afterBills, defaultView.afterBills], [2500 - amount, 2500 - amount]);
  }
});
