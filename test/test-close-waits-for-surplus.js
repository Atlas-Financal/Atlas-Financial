'use strict';
/* A finished pay period whose Surplus the page can't show yet is not saved: it waits, and is saved with its figure once the doubt is gone.
 * After the next payday it is still saved as it stands, but only as provisional, so the figure completes it. A saved record never changes.
 * Through the real refresh path, by both saves: the one after a refresh and the timed one, each into its own archive.
 * Invented household: pay 1,000 a period, hydro 120 on the 11th, groceries 200, a card minimum of 60 due the 10th.
 *   Nov 20 to Dec 3: 1,000 - 200 - 60 (paid Dec 3) = 740. Dec 4 to 17: 1,000 - 120 - 200 = 680. A payment of 25 to another card comes off.
 * `node test/test-close-waits-for-surplus.js [part of a name]` */
const assert = require('node:assert/strict'), path = require('node:path');
const identity = { schema: 'atlas-provider-transaction-identity/v1', billPaymentPayees: [], rules: [
  { eventId: 'payroll', payeePattern: 'Invented Employer', atlasAccountId: 'chequing-a', direction: 'credit' },
  { eventId: 'hydro', payeePattern: 'Invented Hydro Co', atlasAccountId: 'chequing-a', direction: 'debit' }] };
// In this one process a module first loaded during a reading would make the server drop that reading; its own worker thread has none of that.
require('../scripts/scoped-card-admission');
const driver = require('./lib/refresh-household/driver')(path.join(__dirname, '..'), { identity });
const CASH = { 'chequing-a': [1001, 5000], 'chequing-b': [1002, 1000], savings: [1003, 1000] }, CARDS = { travelvisa: 2001, cashback: 2002 }, START = '2026-11-06';
const CATS = { Groceries: 501, Payroll: 507, Transfer: 508, Utilities: 510 };
driver.setMap({ schema: 'atlas-provider-account-map/v1', provider: 'lunchmoney', scope: 'live', mappings: [
  ...Object.entries(CASH).map(([id, [n]]) => ({ providerAccountId: String(n), canonical: { collection: 'cash', id }, atlasRole: 'household-cash' })),
  ...Object.entries(CARDS).map(([id, n]) => ({ providerAccountId: String(n), canonical: { collection: 'debts', id }, atlasRole: 'revolving-credit' }))] });
const canonical = () => ({ meta: { asOf: START, title: 'Invented household' }, accounts: [], revolvingExtra: [],
  debts: Object.keys(CARDS).map(id => ({ id, label: 'Invented ' + id, structure: 'Revolving', secured: false, balance: 500, pending: 0, rate: 0, limit: 8000, statementCloseDay: 17, evidenceDate: START })),
  plan: { opening: { asOf: START, representedEvents: [] }, windowDays: 28, defaults: { targetBuffer: 0, extraDebtMonthly: 0 },
    startingCash: { breakdown: Object.entries(CASH).map(([id, [, value]]) => ({ id, label: 'Invented ' + id, value, evidenceDate: START, confidence: 'confirmed' })) },
    income: [{ id: 'payroll', label: 'Invented salary', frequency: 'biweekly', anchor: START, amount: 1000, confidence: 'confirmed' }],
    bills: [{ id: 'hydro', label: 'Invented Hydro Co', amount: 120, day: 11, payee: 'Invented Hydro Co', frequency: 'monthly', confidence: 'confirmed', payingAccount: 'chequing-a' }],
    obligations: [{ id: 'travelvisa-min', label: 'Invented minimum', debtId: 'travelvisa', effect: 'payment', frequency: 'monthly', day: 10, amount: 60, confidence: 'confirmed', payingAccount: 'chequing-a' }],
    commitments: [], groups: [], funding: { options: [] },
    cardPurchaseCoverage: { rule: 'aggregate-per-card-per-pay-period', payDownOnly: [], opening: { asOf: START, confirmed: true, currency: 'cad', fundingAccountId: 'chequing-a', purchases: [] } },
    budget: { categories: [{ id: 'groceries', label: 'Groceries', class: 'essential', plannedPayday: 200, confidence: 'confirmed', from: ['Groceries'] }] } } });
const row = (acct, date, amount, payee, cat = 'Transfer', more) => ({ acct, date, amount, payee, cat, ...more });
const minimum = date => [row('chequing-a', date, 60, 'TV123 TFR-TO C/C', 'Transfer', { notes: 'card payment: Travel Visa' }), row('travelvisa', date, -60, 'PAYMENT - THANK YOU')];
const household = [...['2026-11-06', '2026-11-20', '2026-12-04', '2026-12-18'].map(d => row('chequing-a', d, -1000, 'Invented Employer', 'Payroll')),
  ...['2026-11-09', '2026-11-23', '2026-12-07', '2026-12-21'].map(d => row('chequing-a', d, 200, 'Invented Grocer', 'Groceries')),
  ...['06', '07', '08', '09', '10', '11', '12'].map(m => row('chequing-a', `2026-${m}-11`, 120, 'Invented Hydro Co', 'Utilities')), ...minimum('2026-11-09'), ...minimum('2026-12-03')];
const at = (day, hour) => new Date(Date.parse(day + 'T00:00:00Z') + (hour + 8) * 3600000);
function snapshot(rows, day, hour) {
  const when = new Date(at(day, hour) - 600000).toISOString(), seen = rows.map((r, i) => ({ ...r, id: 500001 + i })).filter(r => r.date <= day);
  const stamp = { currency: 'cad', institution_name: 'Invented Bank', balance_last_update: when, last_fetch: when, plaid_last_successful_update: when, status: 'active' };
  const moved = id => seen.filter(r => r.acct === id && r.date >= START && !r.pending).reduce((sum, r) => sum + r.amount, 0);
  const named = id => ({ name: 'Invented ' + id, display_name: 'Invented ' + id });
  return { tags: [], recurring: [], categories: Object.entries(CATS).map(([name, id]) => ({ id, name, is_income: name === 'Payroll', exclude_from_totals: name === 'Transfer', exclude_from_budget: false, archived: false, is_group: false })),
    accounts: [...Object.entries(CASH).map(([id, [n, open]]) => ({ id: n, ...named(id), type: 'depository', subtype: 'checking', balance: (open - moved(id)).toFixed(2), limit: null, ...stamp })),
      ...Object.entries(CARDS).map(([id, n]) => ({ id: n, ...named(id), type: 'credit', subtype: 'credit card', balance: (500 + moved(id)).toFixed(2), limit: 8000, ...stamp }))],
    transactions: seen.map(r => ({ id: r.id, date: r.date, amount: r.amount.toFixed(4), currency: 'cad', payee: r.payee, original_name: r.payee, notes: r.notes || null, category_id: CATS[r.cat],
      plaid_account_id: CASH[r.acct]?.[0] || CARDS[r.acct], is_pending: !!r.pending, group_parent_id: null, status: 'reviewed', tag_ids: [], recurring_id: null, plaid_metadata: null })) };
}
const NOVEMBER = { start: '2026-11-20', end: '2026-12-03' }, DECEMBER = { start: '2026-12-04', end: '2026-12-17' };
// 25 leaves the everyday account for another card; the bank's words don't name it.
const unnamed = date => row('chequing-b', date, 25, 'CB999 TFR-TO C/C'), shown = date => row('cashback', date, -25, 'PAYMENT - THANK YOU');
// A pending credit of 25 on another card that nobody explained: what the period has left can't be said while it is there.
const doubt = date => row('cashback', date, -25, 'Invented credit', 'Transfer', { pending: true });
const session = shared => driver.session(shared);
const refresh = (s, rows, day, capture = true) => s.refresh(canonical(), at(day, 12).toISOString(), snapshot(rows, day, 12), 'ok', capture);
const timed = (s, rows, day, period) => s.timed(canonical(), at(day, 13).toISOString(), snapshot(rows, day, 13), period);
const closes = (s, period) => s.rows.map(r => JSON.parse(r.record).content).filter(c => c.kind === 'closing' && c.period.start === period.start)
  .map(c => c.publication.closeStackSurplus?.amount ?? 'no figure');
const page = (data, period) => driver.advise(data).payPeriodViews.find(v => v.start === period.start)?.stackSummary?.surplus?.amount ?? null;
// The household looks on the period's last evening and then on `days` (each with its own bank rows). After each day: the page, and what each save holds.
async function live(period, days) {
  const pressed = session(), late = session(), out = [];
  for (const s of [pressed, late]) await refresh(s, days[0][1], period.end, false);
  for (const [day, rows] of days) {
    const r = await refresh(pressed, rows, day);
    await refresh(late, rows, day, false);
    await timed(late, rows, day, period);
    out.push([day, page(r.data, period), closes(pressed, period), closes(late, period)]);
  }
  return { out, pressed, late };
}

const tests = {
  // From the everyday account as from Bills it comes off in full, once, whichever card it paid (Amendment 3.3; #2518): 680 - 25 = 655 and 740 - 25 = 715, saved
  // on the first day. That the card shows it later changes nothing.
  async 'a payment to another card that shows days later: saved at once, and the same after'() {
    const first = [...household, unnamed('2026-12-08')], then = [...first, shown('2026-12-08')];
    const r = await live(DECEMBER, [['2026-12-28', first], ['2026-12-29', then]]);
    assert.deepEqual(r.out, [['2026-12-28', 655, [655], [655]], ['2026-12-29', 655, [655], [655]]]);
  },
  async 'the same on the first day after the period'() {
    const first = [...household, unnamed('2026-12-01')], then = [...first, shown('2026-12-01')];
    const r = await live(NOVEMBER, [['2026-12-04', first], ['2026-12-05', then]]);
    assert.deepEqual(r.out, [['2026-12-04', 715, [715], [715]], ['2026-12-05', 715, [715], [715]]]);
  },
  async 'a pending credit nobody explained, weeks after the period: it waits, then is saved with its figure'() {
    const r = await live(DECEMBER, [['2026-12-28', [...household, doubt('2026-12-08')]], ['2026-12-29', household]]);
    assert.deepEqual(r.out, [['2026-12-28', null, [], []], ['2026-12-29', 680, [680], [680]]]);
  },
  async 'a pending credit nobody explained on another card, gone the next day'() {
    const r = await live(NOVEMBER, [['2026-12-04', [...household, doubt('2026-12-01')]], ['2026-12-05', household]]);
    assert.deepEqual(r.out, [['2026-12-04', null, [], []], ['2026-12-05', 740, [740], [740]]]);
  },
  async 'only an unknown Surplus holds it: a doubt about the next period does not'() {
    const r = await live(DECEMBER, [['2026-12-28', [...household, unnamed('2026-12-19')]]]);
    assert.deepEqual(r.out, [['2026-12-28', 680, [680], [680]]]);
  },
  async 'still in doubt after the next payday: saved as provisional, never final, and its figure completes it'() {
    const first = [...household, doubt('2026-12-01')], s = session(), state = () => s.rows.map(r => JSON.parse(r.record).content)
      .filter(c => c.kind === 'closing' && c.period.start === NOVEMBER.start).map(c => [c.closingState, c.publication.closeStackSurplus?.amount ?? 'no figure']);
    // An archive knows the periods since its first record, so this one opens it in that period.
    for (const day of ['2026-11-25', '2026-12-04']) await refresh(s, first, day);
    assert.deepEqual(state(), []);
    for (const day of ['2026-12-18', '2026-12-19']) await refresh(s, first, day);
    assert.deepEqual(state(), [['provisional', 'no figure']]);
    const kept = JSON.stringify(s.rows);
    for (const day of ['2026-12-21', '2026-12-22', '2026-12-23']) await refresh(s, household, day);
    assert.deepEqual(state(), [['provisional', 'no figure'], ['complete-at-capture', 740]]);
    assert.equal(JSON.stringify(s.rows.slice(0, JSON.parse(kept).length)), kept);
  },
};
(async () => {
  await driver.ready;
  await refresh(session(), household, '2026-11-25', false); // the first reading of a process loads modules and doesn't count
  let failed = 0;
  for (const [name, run] of Object.entries(tests).filter(([name]) => !process.argv[2] || name.includes(process.argv[2]))) {
    try { await run(); process.stdout.write('ok - ' + name + '\n'); }
    catch (error) { failed++; process.stdout.write('NOT OK - ' + name + '\n  ' + String(error.message).split('\n').slice(0, 30).join('\n  ') + '\n'); }
  }
  driver.close();
  process.exit(failed ? 1 : 0);
})();
