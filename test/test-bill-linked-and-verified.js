'use strict';
/* BILL-02 as the ledger really does it: a bill's payment is LINKED to its recurring item and carries the tag "bill verified", with no
 * note. It pays the bill at what was paid, once, never beside it in Other spending: below or above the plan, with or without earlier
 * payments, up to five days before or after the due date, also across a payday; and the close is saved. The link alone does the same,
 * but not above one and a half times the plan (#2097). A "bill verified" line that names the bill does it too, on a row that could not
 * be linked; the bare line leaves the row to its payee's history, as without it. "bill not verified" as the last line withdraws it, an
 * item shared by two bills names neither, and a pending payment pays the bill as a posted one does (OD-089).
 * Invented world: pay 1,000, Groceries 200 of 200 spent, one bill "Invented hydro" planned at 120, due Oct 14.
 * By hand: Surplus = 800 - Bills - Other spending. `node test/test-bill-linked-and-verified.js` */
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
// As test/lib/test-admission-b-world.js does: an invented engine commit, so a tree without git can save a close.
if (!require('node:fs').existsSync(path.join(__dirname, '..', '.git'))) Object.assign(process.env, { RENDER: 'true', RENDER_GIT_COMMIT: 'a'.repeat(40) });
const H = require('./acceptance/harness');
const Live = require('../scripts/live-plan');
const History = require('../scripts/private-period-history');
const { loadStackPage } = require('./lib/budget-page-harness');

const PAYEE = 'Invented hydro', SHOP = { payee: 'Invented hardware shop' }, ITEM = 7001;
const bill = (extra = {}) => ({ id: 'hydro', label: PAYEE, amount: 120, frequency: 'monthly', day: 14, confidence: 'confirmed', payee: PAYEE,
  rule: { lunchMoneyItemNames: [PAYEE], lunchMoneyRecurringIds: [String(ITEM)] }, ...extra });
const cabin = item => bill({ id: 'cabin', label: 'Invented cabin', amount: 90, payee: 'Invented cabin', rule: { lunchMoneyItemNames: ['Invented cabin'], lunchMoneyRecurringIds: [String(item)] } });
const LINK = { raw: { recurring_id: ITEM } }, TAG = { ...LINK, tags: [{ id: 8813, name: 'bill verified' }] }, LINE = { notes: 'bill verified' };
const paid = (amount, date, tie = TAG, extra = {}) => ({ account: 'chequing-a', amount, date: date.length > 2 ? date : '2026-10-' + date, category: 'Utilities', payee: PAYEE, ...tie, ...extra });
const past = day => ['2026-07-', '2026-08-', '2026-09-'].map(month => paid(120, month + day, {}));

function input(rows, { bills = [bill()], history = past(14) }, day, at) {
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
  H.productionOpening(w);
  const payload = H.rawPayload(w);
  payload.fetchedAt = at;
  for (const account of payload.plaid_accounts) Object.assign(account, { status: 'active', balance_last_update: at, last_fetch: at, plaid_last_successful_update: at });
  return { payload, data: H.canonicalOf(w, H.planOf(w)), accountMap: H.accountMapOf(w), identity: H.identityOf(w), periods: [] };
}
// The open page: what the Bills card prints and the Surplus.
async function read(rows, world = {}, day = '2026-10-21', start = '2026-10-09') {
  const page = await loadStackPage({ data: Live.fromObservation(input(rows, world, day, day + 'T18:00:00Z')).data });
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
  return sourceCompleteness.status === 'complete' ? publication.closeStackSurplus?.amount ?? 'stored without a Surplus' : sourceCompleteness.reasons.join(' ');
}
// A bill still open at the close: how that close is stored is the saved-history suites' subject. Here: a Surplus it stores is the right one.
const OPEN = 'open', storedRight = (saved, surplus) => assert.ok(typeof saved === 'string' || saved === surplus, 'the close stored ' + saved + ', not ' + surplus);
const DUE = 'hydro Due Oct 14 $120', WAITS = OPEN, PART = OPEN;
const PAID = (amount, day) => `hydro Paid Oct ${day} $${amount} ✓`;

for (const [tie, name] of [[TAG, 'linked and tagged'], [LINK, 'linked, no tag']]) for (const [amount, days] of [[112, ['9', '11', '12', '13', '14', '15', '16', '17', '19']], [60, ['11', '14', '19']], [150, ['9', '14', '17']]]) {
  test(`${amount} of 120, ${name}, paid on any of ${days.length} days from Oct ${days[0]} to ${days.at(-1)}`, async () => {
    for (const day of days) for (const history of [past(14), []]) {
      const rows = [paid(amount, day.padStart(2, '0'), tie)];
      assert.deepEqual([...await read(rows, { history }), close(rows, { history })], [PAID(amount, day), 800 - amount, 800 - amount], 'Oct ' + day);
    }
  });
}
const SHARED = { bills: [bill(), { ...cabin(7002), payee: PAYEE }], history: [...past(14), ...past(14).map(row => ({ ...row, amount: 90 }))] };
// A rule as the household has it: the item's id and a start month, no item names, and a posting rule.
const SHIPPED = { bills: [bill({ rule: { lunchMoneyRecurringIds: [String(ITEM)], linkedFrom: '2026-10-01', postingDateRule: 'covers-early-or-due-on-or-before-posting' } })] };
const twice = notes => ({ ...TAG, notes });
test('#2570 conflicting predecessors keep both café charges until they settle', async () => {
  const purchase = extra => paid(60, '14', {}, { account: 'chequing-b', category: 'Groceries', payee: 'Invented café', ...extra });
  const pending = purchase({ id: 101, pending: true, raw: { plaid_metadata: { transaction_id: 'auth-101' } } });
  const posted = raw => purchase({ id: 102, raw });
  const world = { bills: [], history: [] };
  // 2026-12-25. Conflicting evidence cannot prove replacement. $1,000 - $200 - $60 - $60 = $680.
  for (const raw of [
    { pending_transaction_id: 101, plaid_metadata: { pending_transaction_id: 'auth-999' } },
    { pending_transaction_id: '101', plaid_metadata: JSON.stringify({ transaction: { pendingTransactionId: 'auth-999' } }) },
    { pending_transaction_id: '101', pendingTransactionId: '999' },
  ]) {
    const rows = [pending, posted(raw)];
    assert.equal((await read(rows, world))[1], 680);
    assert.match(close(rows, world), /evidence:reconciliation-unresolved/);
  }
  // A unique numeric ledger link or a unique bank link proves one $60 debit, leaving $740.
  for (const raw of [{ pending_transaction_id: 101 }, { plaid_metadata: { pending_transaction_id: 'auth-101' } }]) {
    const rows = [pending, posted(raw)];
    assert.deepEqual([(await read(rows, world))[1], close(rows, world)], [740, 740]);
  }
});

test('#2570 directed settlement keeps a unique recurring tie across the due day', async () => {
  // 2026-12-25: one payment of 112, not a second 120 reserve. 1000 - 200 - 112 = 688.
  const world = { history: [] };
  const earlier = paid(112, '12', LINK, { id: 101, pending: true });
  const later = paid(112, '15', {}, { id: 102, ...SHOP, raw: { pending_transaction_id: 101 } });
  for (const row of [later, { ...later, raw: { ...later.raw, ...LINK.raw } }]) {
    const rows = [earlier, row];
    assert.deepEqual([...await read(rows, world), close(rows, world)], [PAID(112, 15), 688, 688]);
  }
  // Without the link, the two payments stand separately. 1000 - 200 - 112 - 112 = 576.
  const independent = [earlier, { ...later, raw: {} }];
  assert.equal((await read(independent, world))[1], 576);
});

for (const [name, account, first, last] of [
  ['pending linked to the item', 'chequing-a', LINK, {}],
  ['pending linked on spending', 'chequing-b', LINK, {}],
  ['posted verified on Bills', 'chequing-a', {}, TAG],
  ['posted verified on spending', 'chequing-b', {}, TAG],
]) test('#2570 different predecessor, ' + name, async () => {
  // 2026-12-25. The other authorization cannot replace this one. $1,000 - $200 - $112 - $112 = $576.
  const pending = paid(112, '12', first, { account, id: 101, pending: true,
    raw: { ...first.raw, plaid_metadata: { transaction_id: 'auth-101' } } });
  const posted = raw => paid(112, '14', last, { account, id: 102, raw: { ...last.raw, ...raw } });
  const world = { history: [] };
  for (const predecessor of [{ pending_transaction_id: 999 }, { plaid_metadata: { pending_transaction_id: 'auth-999' } }]) {
    const rows = [pending, posted(predecessor)];
    assert.equal((await read(rows, world))[1], 576);
    assert.match(close(rows, world), /evidence:reconciliation-unresolved/);
  }
  // With no contrary evidence the recognized bill counts once, leaving $1,000 - $200 - $112 = $688.
  const clean = [pending, posted({})];
  assert.deepEqual([(await read(clean, world))[1], close(clean, world)], [688, 688]);
  // A directed link carries the recurring identity even when only the earlier authorization has it.
  const linked = [pending, posted({ pending_transaction_id: 101 })];
  assert.deepEqual([...await read(linked, world), close(linked, world)], [PAID(112, 14), 688, 688]);
  const sameDay = [{ ...pending, date: '2026-10-14' }, linked[1]];
  assert.deepEqual([...await read(sameDay, world), close(sameDay, world)], [PAID(112, 14), 688, 688]);
});

for (const [name, tie, history, account, dates] of [
  ['history', {}, past(14), 'chequing-a', [['12', '14'], ['14', '14'], ['14', '17']]],
  ['item', LINK, [], 'chequing-a', [['12', '14'], ['14', '14'], ['14', '17']]],
  ['verified item on spending account', TAG, [], 'chequing-b', [['12', '14'], ['14', '14'], ['14', '17'], ['17', '17']]],
]) {
  for (const [pendingDay, postedDay] of dates) test('unlinked pending Oct ' + pendingDay + ', posted Oct ' + postedDay + ', recognized by ' + name, async () => {
    const rows = [paid(112, pendingDay, {}, { account, pending: true }), paid(112, postedDay, tie, { account })];
    // The filled $200 budget and the single $112 payment leave $688.
    const running = (await read(rows, { history }))[1];
    const saved = close(rows, { history });
    assert.deepEqual([running, saved], [688, 688], JSON.stringify({ running, saved }));
  });
}
for (const [name, rows, world, ...expected] of [
  ['200, tagged, a day late', [paid(200, '15')], {}, PAID(200, 15), 600, 600],
  ['200, tagged, five days late', [paid(200, '19')], {}, PAID(200, 19), 600, 600],
  ['112, tagged, five days early, a rule with a start month and no names', [paid(112, '09')], SHIPPED, PAID(112, 9), 688, 688],
  ['112, linked only, five days late, the same rule', [paid(112, '19', LINK)], SHIPPED, PAID(112, 19), 688, 688],
  ['200, linked only', [paid(200, '15', LINK)], {}, DUE, 480, WAITS],
  ['112, tagged, at another payee, three days late', [paid(112, '17', TAG, SHOP)], {}, PAID(112, 17), 688, 688],
  ['112, tagged, from the other chequing account, three days late', [paid(112, '17', TAG, { account: 'chequing-b' })], {}, PAID(112, 17), 688, 688],
  ['112, tagged, three days late, a rule that names no account', [paid(112, '17')], { bills: [bill({ rule: { ...bill().rule, atlasAccountId: undefined } })] }, PAID(112, 17), 688, 688],
  ['112, tagged, six days late', [paid(112, '20')], {}, DUE, 568, WAITS],
  ['112, a bare "bill verified" line, at the bill\'s payee, no history', [paid(112, '14', LINE)], { history: [] }, DUE, 568, WAITS],
  ['112, the same, with its history', [paid(112, '14', LINE)], {}, PAID(112, 14), 688, 688],
  ['112, the same, five days late', [paid(112, '19', LINE)], {}, DUE, 568, WAITS],
  ['200, the same, a day late', [paid(200, '15', LINE)], {}, DUE, 480, WAITS],
  ['200, a line that names the bill, a day late', [paid(200, '15', { notes: 'bill verified - Invented hydro' }, SHOP)], {}, PAID(200, 15), 600, 600],
  ['112, a line that names the bill, five days late, no history', [paid(112, '19', { notes: 'bill verified - Invented hydro' }, SHOP)], { history: [] }, PAID(112, 19), 688, 688],
  ['112, a line that names the bill, at another payee', [paid(112, '17', { notes: 'bill verified - Invented hydro' }, SHOP)], {}, PAID(112, 17), 688, 688],
  ['112, a line that names the bill in brackets', [paid(112, '14', { notes: 'bill verified (Invented hydro)' }, SHOP)], {}, PAID(112, 14), 688, 688],
  ['90, a line, at a payee two bills share: exactly the other bill\'s amount', [paid(90, '14', LINE)], SHARED, 'cabin Paid Oct 14 $90 ✓ + ' + DUE, 590, PART],
  ['112, the same: it fits both bills and names neither', [paid(112, '14', LINE)], SHARED, 'cabin Due Oct 14 $90 + ' + DUE, 478, WAITS],
  ['112, a line that names no bill, at another payee', [paid(112, '14', { notes: 'bill verified - looks right' }, SHOP)], {}, DUE, 568, WAITS],
  ['112, a line that names the other bill', [paid(112, '14', { notes: 'bill verified - Invented cabin' })], { bills: [bill(), cabin(7002)] }, 'cabin Paid Oct 14 $112 ✓ + ' + DUE, 568, PART],
  ['112, linked to the other bill\'s item, three days late', [paid(112, '17', TAG, { raw: { recurring_id: 7002 } })], { bills: [bill(), cabin(7002)] }, 'cabin Paid Oct 17 $112 ✓ + ' + DUE, 568, PART],
  ['112, linked to an item two bills share', [paid(112, '14')], { bills: [bill(), cabin(ITEM)] }, 'cabin Due Oct 14 $90 + ' + DUE, 478, WAITS],
  ['the same, three days late', [paid(112, '17')], { bills: [bill(), cabin(ITEM)] }, 'cabin Due Oct 14 $90 + ' + DUE, 478, WAITS],
  ['112, "bill not verified" as the last line', [paid(112, '14', twice('bill verified\nbill not verified'))], {}, DUE, 568, WAITS],
  ['the same, three days late', [paid(112, '17', twice('bill verified\nbill not verified'))], {}, DUE, 568, WAITS],
  ['pending 120, tagged (OD-089)', [paid(120, '14', TAG, { pending: true })], {}, 'hydro $120 ✓', 680, 680],
  ['pending 112, tagged, three days late (OD-089)', [paid(112, '17', TAG, { pending: true })], {}, 'hydro $112 ✓', 688, 688],
  ['pending 150, tagged, more than the plan (OD-089)', [paid(150, '14', TAG, { pending: true })], {}, 'hydro $150 ✓', 650, 650],
  ['two tagged payments of the whole bill, two and three days late', [paid(120, '16'), paid(120, '17')], {}, PAID(120, 16), 560, 560],
  ['two tagged payments of 112 for one due date', [paid(112, '14'), paid(112, '19')], {}, PAID(224, 19), 576, 576],
]) test(name, async () => {
  const [printed, surplus, saved] = expected;
  assert.deepEqual(await read(rows, world), [printed, surplus]);
  if (saved === OPEN) {
    const stored = close(rows, world);
    storedRight(stored, surplus);
    assert.ok(!String(stored).includes('evidence:reconciliation-unresolved'), 'the payment is a known spending, not an open question: ' + stored);
  }
  else assert.equal(close(rows, world), saved);
});

test('across a payday, five days late: the period that owed the bill, and its close once it is paid', async () => {
  const world = { bills: [bill({ day: 22 })], history: past(22) }, rows = [paid(112, '27')];
  assert.deepEqual(await read(rows, world, '2026-10-28'), [PAID(112, 27), 688]);
  assert.deepEqual(await read(rows, world, '2026-10-28', '2026-10-23'), ['', 800]);
  storedRight(close(rows, world), 680);
  assert.equal(close(rows, world, '2026-10-28'), 688);
});
test('across a payday, five days early: nothing in the old period, whose close is final', async () => {
  const world = { bills: [bill({ day: 24 })], history: past(24) }, rows = [paid(112, '19')];
  assert.deepEqual(await read(rows, world, '2026-10-28'), ['', 800]);
  assert.deepEqual(await read(rows, world, '2026-10-28', '2026-10-23'), [PAID(112, 19), 688]);
  assert.equal(close(rows, world), 800);
});
test('the row as it arrives and the same row linked and tagged the next morning: counted once on both days', async () => {
  for (const [day, history, first] of [['14', past(14), [PAID(112, 14), 688]], ['14', [], [DUE, 568]], ['17', past(14), [DUE, 680]]]) {
    assert.deepEqual(await read([paid(112, day, {})], { history }, '2026-10-' + day), first);
    assert.deepEqual(await read([paid(112, day)], { history }, '2026-10-' + (Number(day) + 1)), [PAID(112, Number(day)), 688]);
  }
});
