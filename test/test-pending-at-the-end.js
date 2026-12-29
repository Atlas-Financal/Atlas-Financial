'use strict';
/* #2518. A card payment that has left a household account and that the bank still shows as pending when a pay period ends. The page takes it off that
 * period, and nothing saves the period as final before the bank has decided: the same wait as for a sent e-transfer (#2590), with the same end.
 * Posted inside the period it comes off there, with the bank's amount; posted in the next one it comes off there only; gone, it comes off nowhere.
 * A pending purchase does not wait, as before. A saved figure never changes.
 * Through the real refresh and the timed save, each into its own archive in memory. Everything invented, by hand: pay 1,000 a period, Budget 100,
 * groceries 150 in December. December 18 to 31: 1,000 - 150 = 850, with 75 pending 775. January 1 to 14: 1,000 - 100 = 900 while it runs, 1,000 at its end.
 * `node test/test-pending-at-the-end.js [part of a name]` */
const assert = require('node:assert/strict'), path = require('node:path');
const identity = { schema: 'atlas-provider-transaction-identity/v1', billPaymentPayees: [], rules: [
  { eventId: 'payroll', payeePattern: 'Invented Employer', atlasAccountId: 'chequing-a', direction: 'credit' }] };
// In this one process a module first loaded during a reading would make the server drop that reading; its own worker thread has none of that.
require('../scripts/scoped-card-admission');
const driver = require('./lib/refresh-household/driver')(path.join(__dirname, '..'), { identity });
const START = '2026-11-06', CASH = { 'chequing-a': 1001, 'chequing-b': 1002, savings: 1003 }, CARDS = { travelvisa: 2001, cashback: 2002 };
const PAID = 'Credit Card Payment', CATS = { Groceries: 501, Payroll: 507, Transfer: 508, [PAID]: 515 };
driver.setMap({ schema: 'atlas-provider-account-map/v1', provider: 'lunchmoney', scope: 'live', mappings: [
  ...Object.entries(CASH).map(([id, n]) => ({ providerAccountId: String(n), canonical: { collection: 'cash', id }, atlasRole: 'household-cash' })),
  ...Object.entries(CARDS).map(([id, n]) => ({ providerAccountId: String(n), canonical: { collection: 'debts', id }, atlasRole: 'revolving-credit' }))] });
const canonical = minimum => ({ meta: { asOf: START, title: 'Invented household' }, accounts: [], revolvingExtra: [],
  debts: Object.keys(CARDS).map(id => ({ id, label: 'Invented ' + id, structure: 'Revolving', secured: false, balance: 500, pending: 0, rate: 0, limit: 8000, statementCloseDay: 14, evidenceDate: START })),
  plan: { opening: { asOf: START, representedEvents: [] }, windowDays: 28, defaults: { targetBuffer: 0, extraDebtMonthly: 0 },
    startingCash: { breakdown: Object.keys(CASH).map(id => ({ id, label: 'Invented ' + id, value: 5000, evidenceDate: START, confidence: 'confirmed' })) },
    income: [{ id: 'payroll', label: 'Invented salary', frequency: 'biweekly', anchor: START, amount: 1000, confidence: 'confirmed' }], bills: [],
    obligations: minimum ? [{ id: 'T-min', label: 'Invented minimum', debtId: 'travelvisa', effect: 'payment', frequency: 'monthly', day: 28, amount: minimum, confidence: 'confirmed', payingAccount: 'chequing-a' }] : [],
    commitments: [], groups: [], funding: { options: [] },
    cardPurchaseCoverage: { rule: 'aggregate-per-card-per-pay-period', payDownOnly: [], opening: { asOf: START, confirmed: true, currency: 'cad', fundingAccountId: 'chequing-a', purchases: [] } },
    budget: { categories: [{ id: 'groceries', label: 'Groceries', class: 'essential', plannedPayday: 100, confidence: 'confirmed', from: ['Groceries'] }] } } });
const row = (acct, date, amount, payee, cat = 'Transfer', more) => ({ acct, date, amount, payee, cat, ...more });
const EVERY = [...['2026-11-06', '2026-11-20', '2026-12-04', '2026-12-18', '2027-01-01', '2027-01-15'].map(d => row('chequing-a', d, -1000, 'Invented Employer', 'Payroll')),
  ...['2026-11-09', '2026-11-23', '2026-12-07', '2026-12-21'].map(d => row('chequing-b', d, 150, 'Invented Grocer', 'Groceries'))];
const at = (day, hour) => new Date(Date.parse(day + 'T00:00:00Z') + (hour + 8) * 3600000);
function snapshot(rows, day, hour) {
  const when = new Date(at(day, hour) - 600000).toISOString(), seen = rows.map((r, i) => ({ ...r, id: 500001 + i })).filter(r => r.date <= day && !(day >= r.gone) && !(day < r.from));
  const stamp = { currency: 'cad', institution_name: 'Invented Bank', balance_last_update: when, last_fetch: when, plaid_last_successful_update: when, status: 'active' };
  const moved = id => seen.filter(r => r.acct === id && r.date >= START && !r.pending).reduce((sum, r) => sum + r.amount, 0), named = id => ({ name: 'Invented ' + id, display_name: 'Invented ' + id });
  return { tags: [], recurring: [], categories: Object.entries(CATS).map(([name, id]) => ({ id, name, is_income: name === 'Payroll', exclude_from_totals: ['Transfer', PAID].includes(name), exclude_from_budget: false, archived: false, is_group: false })),
    accounts: [...Object.entries(CASH).map(([id, n]) => ({ id: n, ...named(id), type: 'depository', subtype: 'checking', balance: (5000 - moved(id)).toFixed(2), limit: null, ...stamp })),
      ...Object.entries(CARDS).map(([id, n]) => ({ id: n, ...named(id), type: 'credit', subtype: 'credit card', balance: (500 + moved(id)).toFixed(2), limit: 8000, ...stamp }))],
    transactions: seen.map(r => ({ id: r.id, date: r.date, amount: r.amount.toFixed(4), currency: 'cad', payee: r.payee, original_name: r.payee, notes: r.notes || null, category_id: CATS[r.cat],
      plaid_account_id: CASH[r.acct] || CARDS[r.acct], is_pending: r.pending === true, group_parent_id: null, status: 'reviewed', tag_ids: [], recurring_id: null,
      plaid_metadata: r.plaid ? { transaction_id: r.plaid, pending_transaction_id: r.pplaid || null, pending: r.pending === true } : null })) };
}
const DECEMBER = { start: '2026-12-18', end: '2026-12-31' }, JANUARY = { start: '2027-01-01', end: '2027-01-14' }, POSTS = '2027-01-04';
const closes = (s, period) => s.rows.map(r => JSON.parse(r.record).content).filter(c => c.kind === 'closing' && c.period.start === period.start)
  .map(c => (c.closingState === 'provisional' ? 'not final: ' : '') + (c.publication.closeStackSurplus?.amount ?? 'no figure')).join() || 'waits';
// December on its last day; then on each day December and January on the page, and December in both saves; the servers restart after January 4. Last, January's saves.
// While the money is pending no other figure goes blank: the savings plan stays readable. Once an unnamed payment has posted it waits, as before.
function shownBy(data) {
  const advice = driver.advise(data), posted = data.liveOverlay.currentPeriodActuals.transactions.some(tx => tx.pending === false && tx.amount > 0
    && tx.accountRole === 'household-cash' && ['Transfer', PAID].includes(tx.categoryLabel) && tx.cardPaymentNoteByAmount !== false);
  if (!posted) assert.equal(advice.planSpendPaydayFunding?.status, 'ready');
  return advice;
}
async function play(rows, minimum) {
  const all = [...EVERY, ...rows], step = (day, hour) => [canonical(minimum), at(day, hour).toISOString(), snapshot(all, day, hour)];
  const [timer, visit] = [driver.session(), driver.session()], out = {};
  const view = (data, period) => shownBy(data).payPeriodViews.find(v => v.start === period.start), shown = (data, period) => view(data, period)?.stackSummary?.surplus?.amount ?? null;
  for (const s of [timer, visit]) await s.refresh(...step('2026-12-19', 12));
  for (const s of [timer, visit]) { const { data } = await s.refresh(...step(DECEMBER.end, 12), 'ok', false); out.running = shown(data, DECEMBER); assert.equal(view(data, DECEMBER).balanceAfterDeductions, out.running); }
  for (const day of ['2027-01-01', POSTS, '2027-01-05', '2027-01-08']) {
    await timer.timed(...step(day, 0), DECEMBER);
    await timer.refresh(...step(day, 11), 'ok', false);
    const { data } = await visit.refresh(...step(day, 12));
    out[day.slice(5)] = [shown(data, DECEMBER), shown(data, JANUARY), closes(timer, DECEMBER), closes(visit, DECEMBER)];
    if (day === POSTS) for (const s of [timer, visit]) s.restart();
  }
  for (const s of [timer, visit]) await s.refresh(...step(JANUARY.end, 12), 'ok', false);
  await timer.timed(...step('2027-01-15', 0), JANUARY); await visit.refresh(...step('2027-01-15', 12));
  out.january = [closes(timer, JANUARY), closes(visit, JANUARY)]; out.december = [closes(timer, DECEMBER), closes(visit, DECEMBER)];
  return out;
}
const KINDS = { 'a payment that names no card': ['chequing-a', 'TV125 TFR-TO C/C', 'Transfer'], 'a payment that names its card': ['chequing-a', 'TV124 TFR-TO C/C', 'Transfer', { notes: 'card payment: Travel Visa' }],
  'a payment from the everyday account that names no card': ['chequing-b', 'TV125 TFR-TO C/C', 'Transfer'],
  'a payment that names its card by amount only': ['chequing-a', 'TV124 TFR-TO C/C', 'Transfer', { notes: 'card payment: Travel Visa (by amount)' }], 'a payment known by its category': ['chequing-a', 'Invented payee 9', PAID], 'a purchase from the bills account': ['chequing-a', 'Invented Shop', 'Groceries'], 'a purchase from the everyday account': ['chequing-b', 'Invented Shop', 'Groceries'],
  'a purchase on a card': ['travelvisa', 'Invented Shop', 'Groceries'] };
const of = (kind, date, more, amount = 75) => { const [acct, payee, cat, own] = KINDS[kind]; return row(acct, date, amount, payee, cat, { ...own, ...more }); };
const waiting = (kind, more, amount) => of(kind, '2026-12-30', { pending: true, ...more }, amount), HELD = { plaid: 'h', gone: POSTS }, LINKED = { plaid: 'p', pplaid: 'h', from: POSTS };
// What is read: [December, January] on the page and December in both saves (timed, then after a refresh), by hand.
const reads = (running, days, december, january = 1000) => ({ running, ...days, january: Array(2).fill(String(january)), december });
// Nothing holds December: saved on January 1.
const same = (december, january = 900) => reads(december, Object.fromEntries(['01-01', '01-04', '01-05', '01-08'].map(day => [day, [december, january, String(december), String(december)]])), Array(2).fill(String(december)));
// December waits with `pending` on the page until January 4, and is `after` from then on. With the bank's link both save on January 4. Without one the money
// has only vanished, and as for an e-transfer that counts after 24 hours: the refresh on January 5 and the timer on its next run in this test, January 8.
const LINK = ['01-04', '01-04'], ALONE = ['01-08', '01-05'];
const waits = (pending, after, since, january = 900, end = 1000) => reads(pending, { '01-01': [pending, 900, 'waits', 'waits'],
  ...Object.fromEntries(['01-04', '01-05', '01-08'].map(day => [day, [after, january, ...since.map(from => (day >= from ? String(after) : 'waits'))]])) }, Array(2).fill(String(after)), end);
// Pending all the time: after the next payday the refresh saves what is known, not as final, and the timer nothing. As for an e-transfer.
const still = (december, saved = december) => reads(december, Object.fromEntries(['01-01', '01-04', '01-05', '01-08'].map(day => [day, [december, 900, 'waits', 'waits']])), ['waits', 'not final: ' + saved]);
const but = (want, days) => ({ ...structuredClone(want), ...days }), saved = (december, january) => [december, january, '775', '775'];

const tests = { async 'nothing pending'() { assert.deepEqual(await play([]), same(850)); } };
for (const kind of Object.keys(KINDS)) {
  const payment = kind.startsWith('a payment');
  tests[kind + ': still pending'] = async () => assert.deepEqual(await play([waiting(kind)]), payment ? still(775) : same(775));
  tests[kind + ': posts with its December day'] = async () => assert.deepEqual(await play([waiting(kind, { gone: POSTS }), of(kind, '2026-12-30', { from: POSTS })]), payment ? waits(775, 775, ALONE) : same(775));
  if (!payment) continue;
  tests[kind + ': posts with its December day, linked by the bank'] = async () => assert.deepEqual(await play([waiting(kind, HELD), of(kind, '2026-12-30', LINKED)]), waits(775, 775, LINK));
  // December 850 and January 1,000 - 100 - 75 = 825 while it runs, 1,000 - 75 = 925 at its end: together 1,775.
  tests[kind + ': posts in January, linked by the bank'] = async () => assert.deepEqual(await play([waiting(kind, HELD), of(kind, POSTS, LINKED)]), waits(775, 850, LINK, 825, 925));
  tests[kind + ': posts in January without a link'] = async () => assert.deepEqual(await play([waiting(kind, { gone: POSTS }), of(kind, POSTS, { from: POSTS })]), waits(775, 850, ALONE, 825, 925));
  tests[kind + ': gone for good'] = async () => assert.deepEqual(await play([waiting(kind, { gone: POSTS })]), waits(775, 850, ALONE));
  // The bank's posted copy costs more: 850 - 80 = 770.
  tests[kind + ': posts at 80'] = async () => assert.deepEqual(await play([waiting(kind, HELD), of(kind, '2026-12-30', LINKED, 80)]), waits(775, 770, LINK));
  tests[kind + ': its pending copy still listed beside the posted one'] = async () => assert.deepEqual(await play([waiting(kind, { ...HELD, gone: '2027-01-06' }), of(kind, '2026-12-30', LINKED)]), waits(775, 775, LINK));
}
const receipt = (amount, more) => row('travelvisa', '2026-12-30', -amount, 'PAYMENT - THANK YOU', 'Transfer', more);
const NONE = 'a payment that names no card', NAMED = 'a payment that names its card', bought = amount => row('travelvisa', '2026-12-22', amount, 'Invented Shop', 'Groceries');
tests['two of the same amount, and one beside a posted one: both left'] = async () => {
  assert.deepEqual(await play([waiting(NONE), waiting(NONE)]), still(700));
  assert.deepEqual(await play([waiting(NONE), of(NONE, '2026-12-29')]), still(700));
};
// Its receipt posted before it did. 75 with nothing bought: 850 - 75. 75 beside 60 bought and no minimum: 850 - 60 - 75 = 715 while it is pending, because
// nothing is credited to a card before it posts; once it has, 15 more than was bought: 850 - 60 - 15 = 775.
tests['its receipt posted first'] = async () => {
  assert.deepEqual(await play([waiting(NONE), receipt(75)]), still(775));
  assert.deepEqual(await play([bought(60), waiting(NONE), receipt(75)]), still(715));
  assert.deepEqual(await play([bought(60), waiting(NONE, HELD), of(NONE, '2026-12-30', LINKED), receipt(75)]), waits(715, 775, LINK));
};
// 60 bought on the card and 75 paid to it: 775 again. With the receipt of an unnamed 60 there: 850 - 60 = 790.
tests['the card repays its purchases first'] = async () => {
  assert.deepEqual(await play([bought(60), waiting(NAMED)]), still(775));
  assert.deepEqual(await play([bought(60), waiting(NONE, {}, 60), receipt(60)]), still(790));
};
// The minimum of 75 stays reserved, not paid, while its payment is pending (#1982), and the period waits with its save as it did: 850 - 75 = 775.
tests['a minimum due in the period: right already, and it waits as before'] = async () => {
  assert.deepEqual(await play([waiting(NAMED)], 75), still(775, 'no figure'));
  assert.deepEqual(await play([waiting(NONE), receipt(75)], 75), still(775, 'no figure'));
};
// Named while December waits, still pending or posted. From Bills: 850 - 75 all the same. From the everyday account a payment that names its card is not taken off
// beside the purchases, posted or pending, as before this change: 850. Named on December 31 beside 75 bought on that card, it paid purchases that count
// already, so the running figure rises from 850 - 75 - 75 = 700 to 775.
tests['named later'] = async () => {
  const NOTE = { notes: 'card payment: Travel Visa' };
  for (const [kind, named] of [[NONE, 775], ['a payment from the everyday account that names no card', 850]]) {
    // Under a new id it is another row to the bank, and the refresh of January 15 waits once more, as for an e-transfer.
    const pending = waits(775, named, ['never', 'never']);
    assert.deepEqual(await play([waiting(kind, { gone: POSTS }), waiting(kind, { from: POSTS, ...NOTE })]), { ...pending, december: ['waits', 'waits'] });
    assert.deepEqual(await play([waiting(kind, { gone: POSTS }), of(kind, '2026-12-30', { from: POSTS, ...NOTE })]), waits(775, named, ALONE));
    assert.deepEqual(await play([bought(75), waiting(kind)]), still(700));
    assert.deepEqual(await play([bought(75), waiting(kind, { gone: DECEMBER.end }), waiting(kind, { from: DECEMBER.end, ...NOTE })]), still(775));
  }
};
// The bank listed it only after December was saved with 850. The saved figure stays, and January takes the payment where it posts: 900 - 75 = 825.
tests['a December saved without the payment: January takes it'] = async () => assert.deepEqual(
  await play([waiting(NONE, { plaid: 'h', from: '2027-01-02', gone: '2027-01-06' }), of(NONE, '2027-01-06', { plaid: 'p', pplaid: 'h', from: '2027-01-06' })]),
  { ...same(850), '01-08': [850, 825, '850', '850'], january: ['925', '925'] });
// A purchase is as it was: once the bank dates it in January, the finished page gives it back and January has it, while the saved figure stays.
for (const kind of ['a purchase from the everyday account', 'a purchase on a card']) tests[kind + ': posts in January, as before'] = async () => assert.deepEqual(
  await play([waiting(kind, HELD), of(kind, POSTS, LINKED)]), but(same(775), { '01-08': saved(850, 900), january: ['925', '925'] }));
// What was paid back on the finished December (Credit heading): 20 posted to a card and the 75 pending are 95. It stays 95 where the 75 posts in December, and is
// 20 from the day it moved to January or vanished, also after the save and the restart.
tests['paid back on the finished period follows the payment'] = async () => {
  const { loadStackPage } = require('./lib/budget-page-harness');
  const heading = async data => { const page = await loadStackPage({ data, periods: [] }); page.selectPeriod(DECEMBER.start); return Number(/paid back \/ spent this pay period<\/span>(?:<[^>]+>|\s)*\$([\d,]+)/.exec(page.blockHtml('credit'))?.[1]); };
  const before = [row('chequing-a', '2026-12-22', 20, 'TV123 TFR-TO C/C', 'Transfer', { notes: 'card payment: Travel Visa' }), { ...receipt(20), date: '2026-12-22' }];
  for (const [name, after, ...rows] of [['December', 95, waiting(NONE, HELD), of(NONE, '2026-12-30', LINKED)], ['January', 20, waiting(NONE, HELD), of(NONE, POSTS, LINKED)], ['gone', 20, waiting(NONE, { gone: POSTS })],
    ['January, named', 20, waiting(NAMED, HELD), of(NAMED, POSTS, LINKED)]]) {
    const all = [...EVERY, ...before, ...rows], s = driver.session(), step = (day, hour) => [canonical(), at(day, hour).toISOString(), snapshot(all, day, hour)], got = [];
    for (const day of ['2026-12-19', DECEMBER.end]) await s.refresh(...step(day, 12), 'ok', false);
    for (const day of ['2027-01-01', POSTS, '2027-01-05', '2027-01-08']) { got.push(await heading((await s.refresh(...step(day, 12))).data)); if (day === POSTS) s.restart(); }
    assert.deepEqual(got, [95, after, after, after], name);
    assert.equal(closes(s, DECEMBER), name === 'December' ? '755' : '830', name); // 850 - 20 = 830, and 830 - 75 = 755
  }
};
// The bank balance still holds a pending payment, so what may be moved on January 1 is 75 less than without it, the same as once it has posted.
tests['nothing pending may be moved'] = async () => {
  const movable = async rows => {
    const s = driver.session(), step = day => [canonical(), at(day, 12).toISOString(), snapshot([...EVERY, ...rows], day, 12)];
    await s.refresh(...step(DECEMBER.end), 'ok', false);
    return driver.advise((await s.refresh(...step('2027-01-01'), 'ok', false)).data).paydayAllocation.movable;
  };
  const free = await movable([]);
  assert.ok(free > 75);
  assert.deepEqual([await movable([waiting(NAMED)]), await movable([of(NAMED, '2026-12-30')]), await movable([waiting(NONE)])], [free - 75, free - 75, free - 75]);
};

(async () => {
  await driver.ready;
  await play([]); // a process's very first reading can be dropped
  let failed = 0; const only = process.argv[2] || '';
  for (const [name, run] of Object.entries(tests).filter(([name]) => name.includes(only))) {
    try { await run(); console.log('ok - ' + name); } catch (error) { failed++; console.log('NOT OK - ' + name + '\n  ' + String(error.message).split('\n').slice(0, 40).join('\n  ')); }
  }
  driver.close(); process.exit(failed ? 1 : 0);
})();
