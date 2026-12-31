'use strict';
/* An e-transfer to a person that the bank still shows as pending, filed "Transfer". The money has left all the same, so it comes off Surplus from
 * the first day, and once: its posted copy takes its place (OD-072). A finished period is saved only when the row has posted or gone. The household's own pending
 * transfers and card payments read as before. Through the real refresh, by both saves, each into its own archive. Invented household, by hand:
 * pay 2,000; hydro 120; 200 bought in cash, 200 planned; minimum 15: 1,665. With 200 sent to a person: 1,465.
 * `node test/test-pending-money-to-person.js [case...]` */
const assert = require('node:assert/strict'), path = require('node:path');
const identity = { schema: 'atlas-provider-transaction-identity/v1', billPaymentPayees: [], rules: [
  { eventId: 'payroll', payeePattern: 'Invented Employer', atlasAccountId: 'chequing-a', direction: 'credit' },
  { eventId: 'hydro', payeePattern: 'Invented Hydro Co', atlasAccountId: 'chequing-a', direction: 'debit' } ] };
// In this one process a module first loaded during a reading would make the server drop that reading; its own worker thread has none of that.
require('../scripts/scoped-card-admission');
const driver = require('./lib/refresh-household/driver')(path.join(__dirname, '..'), { identity });
const START = '2026-11-06', PAID = 'Credit Card Payment';
const CASH = { 'chequing-a': 1001, 'chequing-b': 1002, savings: 1003 }, CARDS = { cashback: 2002, travelvisa: 2001, tdcc: 2003, heloc: 2004, mbna: 2005, triangle: 2006 };
const CATS = { Groceries: 501, Payroll: 507, Transfer: 508, Utilities: 510, [PAID]: 515 };
driver.setMap({ schema: 'atlas-provider-account-map/v1', provider: 'lunchmoney', scope: 'live', mappings: [
  ...Object.entries(CASH).map(([id, n]) => ({ providerAccountId: String(n), canonical: { collection: 'cash', id }, atlasRole: 'household-cash' })),
  ...Object.entries(CARDS).map(([id, n]) => ({ providerAccountId: String(n), canonical: { collection: 'debts', id }, atlasRole: id === 'heloc' ? 'heloc' : 'revolving-credit' }))] });
const MINIMUMS = [['T-min', 'cashback', 10, 15], ['N-min', 'triangle', 20, 12], ['U-min', 'mbna', 24, 10]];
const household = (open, payDownOnly) => ({ meta: { asOf: START, title: 'Invented household' }, accounts: [], revolvingExtra: [],
  debts: Object.keys(CARDS).map(id => ({ id, label: 'Invented ' + id, structure: id === 'heloc' ? 'Interest-only revolving' : 'Revolving', secured: id === 'heloc', balance: 500, pending: 0,
    rate: 0, limit: 8000, statementCloseDay: 14, evidenceDate: START })),
  plan: { opening: { asOf: START, representedEvents: [] }, windowDays: 28, defaults: { targetBuffer: 0, extraDebtMonthly: 0 },
    startingCash: { breakdown: Object.keys(CASH).map(id => ({ id, label: 'Invented ' + id, value: open[id], evidenceDate: START, confidence: 'confirmed' })) },
    income: [{ id: 'payroll', label: 'Invented salary', frequency: 'biweekly', anchor: START, amount: 2000, confidence: 'confirmed' }],
    bills: [{ id: 'hydro', label: 'Invented Hydro Co', amount: 120, day: 11, payee: 'Invented Hydro Co', frequency: 'monthly', confidence: 'confirmed', payingAccount: 'chequing-a' }],
    obligations: MINIMUMS.map(([id, debtId, day, amount]) => ({ id, label: 'Invented ' + id, debtId, effect: 'payment', frequency: 'monthly', day, amount, confidence: 'confirmed', payingAccount: 'chequing-a' })),
    commitments: [], groups: [], funding: { options: [] },
    cardPurchaseCoverage: { rule: 'aggregate-per-card-per-pay-period', payDownOnly, opening: { asOf: START, confirmed: true, currency: 'cad', fundingAccountId: 'chequing-a', purchases: [] } },
    budget: { categories: [{ id: 'groceries', label: 'Groceries', class: 'essential', plannedPayday: 200, confidence: 'confirmed', from: ['Groceries'] }] } } });
const row = (acct, date, amount, payee, cat = 'Transfer', more) => ({ acct, date, amount, payee, cat, ...more });
const bought = (acct, date, amount) => row(acct, date, amount, 'Invented Grocer', 'Groceries');
const NAME = { cashback: 'TD Cash Back Visa', travelvisa: 'Travel Visa', triangle: 'Triangle Mastercard', mbna: 'MBNA' }, BANK = { cashback: 'TV123 TFR-TO C/C', travelvisa: 'TV124 TFR-TO C/C', triangle: 'CAN TIRE MC', mbna: 'MBNA MASTERCARD' };
const sent = (card, date, amount, { from = 'chequing-a', note = 'card payment: ' + NAME[card], receipt = date, filed = 'Transfer' } = {}) => [
  row(from, date, amount, BANK[card], 'Transfer', note ? { notes: note } : {}), row(card, receipt, -amount, 'PAYMENT - THANK YOU', filed)];
const day = n => '2026-12-' + n;
const EVERY = [...['2026-11-06', '2026-11-20', day('04'), day('18'), '2027-01-01'].map(d => row('chequing-a', d, -2000, 'Invented Employer', 'Payroll')),
  ...['2026-11-09', '2026-11-23', day('07'), day('21')].map(d => bought('chequing-b', d, 200)),
  ...['11', '12'].flatMap(m => [row('chequing-a', `2026-${m}-11`, 120, 'Invented Hydro Co', 'Utilities'), ...sent('cashback', `2026-${m}-10`, 15), ...sent('triangle', `2026-${m}-20`, 12)]),
  ...sent('mbna', '2026-11-24', 10)], LAST = sent('mbna', day('24'), 10);
const at = (day, hour) => new Date(Date.parse(day + 'T00:00:00Z') + (hour + 8) * 3600000);
const moved = (rows, id) => rows.filter(r => r.acct === id && r.date >= START).reduce((sum, r) => sum + r.amount, 0);
function snapshot(rows, open, day, hour) {
  const when = new Date(at(day, hour) - 600000).toISOString(), seen = rows.map((r, i) => ({ ...r, id: 500001 + i })).filter(r => r.date <= day && !(day >= r.gone) && !(day < r.from));
  const stamp = { currency: 'cad', institution_name: 'Invented Bank', balance_last_update: when, last_fetch: when, plaid_last_successful_update: when, status: 'active' };
  const named = id => ({ name: 'Invented ' + id, display_name: 'Invented ' + id });
  return { tags: [], recurring: [], categories: Object.entries(CATS).map(([name, id]) => ({ id, name, is_income: name === 'Payroll', exclude_from_totals: ['Transfer', PAID].includes(name) ,
    exclude_from_budget: false, archived: false, is_group: false })),
  accounts: [...Object.entries(CASH).map(([id, n]) => ({ id: n, ...named(id), type: 'depository', subtype: 'checking', balance: (open[id] - moved(seen, id)).toFixed(2), limit: null, ...stamp })),
    ...Object.entries(CARDS).map(([id, n]) => ({ id: n, ...named(id), type: 'credit', subtype: 'credit card', balance: (500 + moved(seen, id)).toFixed(2), limit: 8000, ...stamp }))],
  transactions: seen.map(r => ({ id: r.id, date: r.date, amount: r.amount.toFixed(4), currency: 'cad', payee: r.payee, original_name: r.payee, notes: r.notes || null, category_id: CATS[r.cat],
    plaid_account_id: CASH[r.acct] || CARDS[r.acct], is_pending: r.pending === true, group_parent_id: null, status: 'reviewed', tag_ids: [], recurring_id: null, plaid_metadata: r.plaid ? {
    transaction_id: r.plaid, pending_transaction_id: r.pplaid || null, pending: r.pending === true } : null })) };
}
const PERIOD = { start: '2026-12-04', end: '2026-12-17', day: '2026-12-18' };
const closes = s => s.rows.map(r => JSON.parse(r.record).content).filter(c => c.kind === 'closing' && c.period.start === PERIOD.start).map(c => c.publication.closeStackSurplus?.amount ?? 'no figure');
// The running figure of Dec 16; then on Dec 18 and 19 what the page shows for the finished period, and what the timer and a refresh have saved; the page on Dec 23.
async function read(rows, fiveDeliveries = false) {
  const all = [...EVERY, ...LAST, ...rows], open = { 'chequing-a': 9000, 'chequing-b': 3000, savings: 3000 };
  const step = (date, hour) => [household(open, []), at(date, hour).toISOString(), snapshot(all, open, date, hour)];
  const shown = data => driver.advise(data).payPeriodViews.find(v => v.start === PERIOD.start)?.stackSummary?.surplus?.amount ?? null;
  const [timed, pressed] = [driver.session(), driver.session()];
  const running = shown((await pressed.refresh(...step(day('16'), 12), 'ok', false)).data);
  for (const s of [timed, pressed]) await s.refresh(...step(PERIOD.end, 12), 'ok', false);
  const out = [running];
  for (const date of [PERIOD.day, day('19')]) {
    await timed.timed(...step(date, 0), PERIOD);
    out.push(shown((await pressed.refresh(...step(date, 12))).data), closes(timed).join() || 'waits', closes(pressed).join() || 'waits');
  }
  if (fiveDeliveries) {
    for (const date of ['20','21','22','23','24']) {
      // Both paths receive the same bank delivery date; midnight snapshots still carry yesterday's sync.
      await timed.timed(...step(day(date), 11), PERIOD);
      out.push(shown((await pressed.refresh(...step(day(date), 12))).data), closes(timed).join() || 'waits', closes(pressed).join() || 'waits');
    }
  } else out.push(shown((await pressed.refresh(...step(day('23'), 14))).data));
  return out;
}
const person = (date, more, from = 'chequing-a') => row(from, day(date), 200, 'SEND E-TFR ***A1b', 'Transfer', more), PENDING = { pending: true };
// `waited`: the page has the figure, and neither save before the bank has decided, whatever the row is (#2781).
const W = 'waits', waited = x => [x, x, W, W, x, W, W, x], all = (now, ended = now) => [now, ...Array(7).fill(ended)], waits = [1465, 1465, W, W, 1465, W, W, 1465];
const CASES = { // rows; Dec 16; page, timer, refresh on Dec 18; the same on Dec 19; page on Dec 23, by hand
  posted: [[person('11')], all(1465)], pend: [[person('15', PENDING)], waits], pendw: [[person('15', PENDING, 'chequing-b')], waits],
  // No common id ties the posted copy to the pending row, so the saves wait; with one (latel) they don't.
  late: [[person('15', { ...PENDING, gone: day('19') }), person('15', { from: day('19') })], [1465, 1465, W, W, 1465, W, W, 1465]],
  latel: [[person('15', { ...PENDING, gone: day('19'), plaid: 'h' }), person('15', { from: day('19'), plaid: 'p', pplaid: 'h' })], [1465, 1465, W, W, 1465, 1465, 1465, 1465]],
  // Vanished: one later delivered day is not the five distinct deliveries needed to release the hold.
  gone: [[person('15', { ...PENDING, gone: day('19') })], [1465, 1465, W, W, 1465, W, W, 1465]],
  gone5: [[person('15', { ...PENDING, gone: day('19') })], [1465, 1465, W, W, 1465, W, W, ...Array.from({length:4},()=>[1465,W,W]).flat(),1665,1665,1665]],
  // The timer never saw the pending row; the refresh did. Later dated unlinked payment has no exact retained overlap proof, so only its waiting display is a dash.
  lands: [[person('15', { ...PENDING, gone: day('17') }), person('17')], [1465, null, 1465, W, null, 1465, W, null]],
  landsl: [[person('15', { ...PENDING, gone: day('17'), plaid: 'h' }), person('17', { plaid: 'p', pplaid: 'h' })], all(1465)],
  // The bank keeps the pending row beside its posted copy of another day: 1,465 by hand, 1,265 in any category (bothin). Low, and it is not saved.
  both: [[person('15', PENDING), person('17')], [1465, 1265, W, W, 1265, W, W, 1265]], bothin: [[person('15', PENDING), person('17')].map(r => ({ ...r, cat: 'Groceries' })), [1465, 1265, W, W, 1265, W, W, 1265]],
  // Last-day reading no longer contains the pending row; only the timer can save the clean figure, and the server that saw it cannot prove overlap.
  drops: [[person('15', { ...PENDING, gone: day('17') })], [1465, null, 1665, W, null, 1665, W, null]],
  own: [[row('chequing-a', day('15'), 200, 'AB987 TFR-TO ACCT', 'Transfer', PENDING)], waited(1665)],
  cardp: [[bought('travelvisa', day('09'), 60), row('chequing-a', day('15'), 60, 'TV125 TFR-TO C/C', 'Transfer', { ...PENDING, notes: 'card payment: Travel Visa' })], waited(1605)],
};
(async () => {
  await driver.ready;
  await read([]); // a process's very first reading can be dropped
  const names = process.argv.length > 2 ? process.argv.slice(2) : Object.keys(CASES); let failed = 0;
  for (const name of names) {
    const [rows, want] = CASES[name];
    const got = await read(rows, name === 'gone5'), ok = JSON.stringify(got.map(String)) === JSON.stringify(want.map(String));
    if (!ok) failed++;
    console.log(`  ${ok ? 'PASS' : 'FAIL'}  ${name}: ${got.map(x => x ?? 'a dash').join(', ')}; expected ${want.map(x => x ?? 'a dash').join(', ')}`);
  }
  driver.close(); process.exit(failed ? 1 : 0);
})().catch(e => { console.error(e.stack); process.exit(1); });
