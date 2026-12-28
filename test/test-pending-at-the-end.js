'use strict';
/* #2518. Money that has left a household account and that the bank still shows as pending when a pay period ends: it comes off that period once, on the
 * running page, on the finished page and in both saves, as its posted copy does; a payment the bank links to it is not taken off again when it posts in
 * the next period. No new wait: a pending purchase is saved at once today too, and a sent e-transfer still waits (#2590). A saved figure never changes.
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
  .map(c => c.publication.closeStackSurplus?.amount ?? 'no figure').join() || 'waits';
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
  for (const day of ['2027-01-01', POSTS, '2027-01-08']) {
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
// What every kind reads. [December, January] on the page and December in both saves, by hand.
const same = (december, january = 900, end = 1000) => ({ running: december, '01-01': [december, january, String(december), String(december)], [POSTS.slice(5)]: [december, january, String(december), String(december)],
  '01-08': [december, january, String(december), String(december)], january: [String(end), String(end)], december: [String(december), String(december)] });
// `days`: the same with other figures on the page from January 4 or 8, or in January's saves.
const but = (want, days) => ({ ...structuredClone(want), ...days }), saved = (december, january) => [december, january, '775', '775'];

const tests = { async 'nothing pending'() { assert.deepEqual(await play([]), same(850)); } };
for (const kind of Object.keys(KINDS)) {
  tests[kind + ': still pending'] = async () => assert.deepEqual(await play([waiting(kind)]), same(775));
  tests[kind + ': posts with its December day'] = async () => assert.deepEqual(await play([waiting(kind, { gone: POSTS }), of(kind, '2026-12-30', { from: POSTS })]), same(775));
}
for (const kind of ['a payment that names no card', 'a payment from the everyday account that names no card', 'a payment that names its card']) {
  tests[kind + ': posts in January, linked by the bank: not taken off again'] = async () => assert.deepEqual(await play([waiting(kind, HELD), of(kind, POSTS, LINKED)]), same(775));
  // Without a link nothing proves that it is the same money (rule 17), so January takes it as well: 1,000 - 100 - 75 = 825, then 925. Too low, never too high.
  tests[kind + ': posts in January without a link'] = async () => assert.deepEqual(await play([waiting(kind, { gone: POSTS }), of(kind, POSTS, { from: POSTS })]),
    // Once posted, one from the everyday account that nobody named leaves an ended period without a figure, as before this change.
    but(same(775), { '01-04': saved(775, 825), '01-08': saved(775, 825), january: Array(2).fill(KINDS[kind][0] === 'chequing-b' ? 'waits' : '925') }));
  tests[kind + ': gone for good: the saved figure stays, too low'] = async () => assert.deepEqual(await play([waiting(kind, { gone: POSTS })]), same(775));
  // The bank's posted copy costs more: December was saved with 75, and the page keeps what was saved.
  tests[kind + ': posts at 80'] = async () => assert.deepEqual(await play([waiting(kind, HELD), of(kind, '2026-12-30', LINKED, 80)]), same(775));
  tests[kind + ': its pending copy still listed beside the posted one'] = async () => assert.deepEqual(await play([waiting(kind, { ...HELD, gone: '2027-01-06' }), of(kind, '2026-12-30', LINKED)]), same(775));
}
const receipt = (amount, more) => row('travelvisa', '2026-12-30', -amount, 'PAYMENT - THANK YOU', 'Transfer', more);
const NONE = 'a payment that names no card', NAMED = 'a payment that names its card';
tests['two of the same amount, and one beside a posted one: both left'] = async () => {
  assert.deepEqual(await play([waiting(NONE), waiting(NONE)]), same(700));
  assert.deepEqual(await play([waiting(NONE), of(NONE, '2026-12-29')]), same(700));
};
// 60 bought on the card and 75 paid to it: 15 more than was bought, so 850 - 60 - 15 = 775. With the receipt of an unnamed 60 there: 850 - 60 = 790.
// Its receipt posted before it did. 75 with nothing bought: 850 - 75. 75 beside 60 bought and no minimum: 850 - 60 - 75 = 715 while the period runs (nothing is
// credited to a card before it posts), and once that has ended what its posted copy gives, 775. Two cards with such a receipt identify nothing.
tests['its receipt posted first'] = async () => {
  const bought = row('travelvisa', '2026-12-22', 60, 'Invented Shop', 'Groceries');
  assert.deepEqual(await play([waiting(NONE), receipt(75)]), same(775));
  assert.deepEqual(await play([bought, waiting(NONE), receipt(75)]), { ...same(775), running: 715 });
};
tests['the card repays its purchases first'] = async () => {
  const bought = row('travelvisa', '2026-12-22', 60, 'Invented Shop', 'Groceries');
  assert.deepEqual(await play([bought, waiting(NAMED)]), same(775));
  assert.deepEqual(await play([bought, waiting(NONE, {}, 60), receipt(60)]), same(790));
};
// The minimum of 75 stays reserved, not paid, while its payment is pending (#1982), and the period waits with its save as it did: 850 - 75 = 775.
tests['a minimum due in the period: right already, and it waits as before'] = async () => {
  const waits = { ...same(775), '01-01': [775, 900, 'waits', 'waits'], '01-04': [775, 900, 'waits', 'waits'], '01-08': [775, 900, 'waits', 'waits'], december: ['waits', 'no figure'] };
  assert.deepEqual(await play([waiting(NAMED)], 75), waits);
  assert.deepEqual(await play([waiting(NONE), receipt(75)], 75), waits);
};
// Named only after the save, still pending or posted: December keeps what was saved. Named on December 31 beside 75 bought on that card, it paid purchases
// that count already, so the running figure rises from 850 - 75 - 75 = 700 to 775.
tests['named later'] = async () => {
  const NOTE = { notes: 'card payment: Travel Visa' }, bought = row('travelvisa', '2026-12-22', 75, 'Invented Shop', 'Groceries');
  for (const kind of [NONE, 'a payment from the everyday account that names no card']) {
    assert.deepEqual(await play([waiting(kind, { gone: POSTS }), waiting(kind, { from: POSTS, ...NOTE })]), same(775));
    assert.deepEqual(await play([waiting(kind, { gone: POSTS }), of(kind, '2026-12-30', { from: POSTS, ...NOTE })]), same(775));
    assert.deepEqual(await play([bought, waiting(kind)]), same(700));
    assert.deepEqual(await play([bought, waiting(kind, { gone: DECEMBER.end }), waiting(kind, { from: DECEMBER.end, ...NOTE })]), same(775));
  }
};
// Saved without it, as an older build did or because the bank listed it later: nothing took it off yet, so January does where it posts. 900 - 75 = 825.
tests['a December saved without the payment: January takes it, linked or not'] = async () => assert.deepEqual(
  await play([waiting(NONE, { plaid: 'h', from: '2027-01-02', gone: '2027-01-06' }), of(NONE, '2027-01-06', { plaid: 'p', pplaid: 'h', from: '2027-01-06' })]),
  { ...same(850), '01-08': [850, 825, '850', '850'], january: ['925', '925'] });
// A purchase is as it was: once the bank dates it in January, the finished page gives it back and January has it, while the saved figure stays.
for (const kind of ['a purchase from the everyday account', 'a purchase on a card']) tests[kind + ': posts in January, as before'] = async () => assert.deepEqual(
  await play([waiting(kind, HELD), of(kind, POSTS, LINKED)]), but(same(775), { '01-08': saved(850, 900), january: ['925', '925'] }));

(async () => {
  await driver.ready;
  await play([]); // a process's very first reading can be dropped
  let failed = 0; const only = process.argv[2] || '';
  for (const [name, run] of Object.entries(tests).filter(([name]) => name.includes(only))) {
    try { await run(); console.log('ok - ' + name); } catch (error) { failed++; console.log('NOT OK - ' + name + '\n  ' + String(error.message).split('\n').slice(0, 40).join('\n  ')); }
  }
  driver.close(); process.exit(failed ? 1 : 0);
})();
