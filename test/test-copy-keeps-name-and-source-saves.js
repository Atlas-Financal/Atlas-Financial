'use strict';
/* #2741, second part, through the real refresh and both savers. The server refuses a reading when its own copy gives another answer; then the page stands
 * still or is blank, and the finished period is never saved. The copy lacked two things: the name of a reviewed Lunch Money item (A), and who wrote a payment (B).
 * Invented household (test/lib/refresh-household), period October 16 to 29:
 *   A  a reviewed item of 15 a month on a card, called "Invented Stream Club"; its charge of October 20 says "Zqradio". No planned bill covers it.
 *   B  a planned yearly fee of 120 on a card, charged October 19, and a credit of 120 on October 21 that somebody entered by hand.
 * By hand: Surplus is 15 lower with A and 120 lower with B (a credit entered by hand is not the bank's reversal and gives nothing back by itself).
 * The item's name is provider text: it may stand in the private copy, never in a saved period. `node test/test-copy-keeps-name-and-source-saves.js` */
const assert = require('node:assert/strict'), path = require('node:path');
const { H, at, rowsFor, identity, reading } = require('./lib/refresh-household/scenario');
const NAME = 'Invented Stream Club', CHARGE = 'Zqradio';
identity.rules.unshift({ eventId: 'fee', payeePattern: 'Invented fee', originalNamePattern: 'ANNUAL FEE', lunchMoneyItemNames: ['Invented fee'], atlasAccountId: 'travelvisa', direction: 'debit' });
// In this one process a module first loaded during a reading would make the server drop that reading; its own worker thread has none of that.
require('../scripts/scoped-card-admission');
const driver = require('./lib/refresh-household/driver')(path.join(__dirname, '..'), { identity });
driver.setMap(H.accountMap);

const count = { kept: 0, refused: 0 }, apply = driver.Live.applyForServer;
driver.Live.applyForServer = (canonical, env, options) => apply(canonical, env, options?.onObservation && !options.evidence
  ? { ...options, onObservation(check) { if (check.qualified) count[check.evidence ? 'kept' : 'refused']++; options.onObservation(check); } } : options);

const PERIOD = { start: '2026-10-16', end: '2026-10-29' }, CHARGED = ['2026-08-20', '2026-09-20', '2026-10-20'];
const row = (acct, date, cents, cat, payee, more) => ({ acct, date, cents, cat, payee, from: date < H.START ? 0 : at(date, 8), ...more });
const item = seen => ({ id: 8801, description: null, status: 'reviewed', overrides: { payee: NAME }, created_by: 1, created_at: '2026-01-01T00:00:00Z', updated_at: '2026-01-01T00:00:00Z', source: 'manual',
  transaction_criteria: { start_date: null, end_date: null, granularity: 'month', quantity: 1, anchor_date: '2026-08-20', payee: CHARGE, amount: '15.0000', to_base: 15, currency: 'cad', plaid_account_id: H.ACCT.cashback, manual_account_id: null },
  matches: { request_start_date: '2026-08-01', request_end_date: '2026-11-30', expected_occurrence_dates: CHARGED,
    found_transactions: seen.map(tx => ({ date: tx.date, transaction_id: tx.id })), missing_transaction_dates: CHARGED.filter(day => !seen.some(tx => tx.date === day)) } });

async function figures({ named, fee }) {
  const rows = rowsFor({ rows: () => [
    ...(named ? CHARGED : []).map(day => row('cashback', day, 1500, 'Internet', CHARGE, { notes: 'bill verified', raw: { recurring_id: 8801 } })),
    ...(fee ? [row('travelvisa', '2026-10-19', 12000, 'Utilities', 'Invented fee', { notes: 'bill paid: Invented fee', oname: 'ANNUAL FEE', raw: { source: 'plaid' } }),
      row('travelvisa', '2026-10-21', -12000, 'Utilities', 'Credit', { oname: 'ANNUAL FEE REVERSAL', raw: { source: 'manual' } })] : [])] });
  const household = () => {
    const data = H.canonical();
    if (fee) data.plan.bills.push({ id: 'fee', label: 'Invented fee', amount: 120, frequency: 'yearly', month: 10, day: 19, payee: 'Invented fee', confidence: 'confirmed', payingAccount: 'travelvisa', jointCash: false });
    return data;
  };
  const step = (day, hour) => {
    const state = H.snapshot(rows, at(day, hour) - 600000);
    if (named) state.recurring = [item(state.transactions.filter(tx => tx.recurring_id === 8801))];
    return [household(), H.iso(at(day, hour)), state];
  };
  const pressed = driver.session(), timed = driver.session();
  timed.saving = false;
  await driver.session().refresh(...step('2026-10-15', 12)); // the first reading of a process may be dropped (see above): not one of these
  count.kept = count.refused = 0;
  let page, names;
  for (const day of ['2026-10-19', '2026-10-21', '2026-10-28', '2026-10-30']) {
    const { data } = await pressed.refresh(...step(day, 12));
    page = reading(data, driver.advise(data));
    names = data.plan.bills.map(bill => bill.label);
    assert.deepEqual([page.kept, page.blank], [null, null], 'the page stands still or is blank on ' + day);
    await timed.refresh(...step(day, 13));
  }
  await timed.timed(...step('2026-10-30', 14), PERIOD);
  assert.equal(names.includes(NAME), !!named, 'the page calls the bill by its item name');
  const saved = session => session.rows.map(entry => JSON.parse(entry.record).content)
    .find(content => content.kind === 'closing' && content.period.start === PERIOD.start)?.publication.closeStackSurplus?.amount;
  for (const entry of [...pressed.rows, ...timed.rows]) for (const text of [NAME, CHARGE]) assert.ok(!entry.record.toLowerCase().includes(text.toLowerCase()), 'a saved period holds no provider name');
  return { ...count, figures: [page.period(PERIOD.start).surplus, saved(pressed), saved(timed)] };
}

(async () => {
  const plain = await figures({}), results = [];
  assert.deepEqual([plain.refused, plain.figures], [0, Array(3).fill(plain.figures[0])]);
  for (const [name, household, lower] of [['A: an item whose charge has another name', { named: true }, 15], ['B: a fee and a credit entered by hand', { fee: true }, 120], ['A and B together', { named: true, fee: true }, 135]]) {
    const seen = await figures({ named: false, ...household });
    assert.equal(seen.refused, 0, name + ': readings the server refused');
    assert.equal(seen.kept, plain.kept, name);
    assert.deepEqual(seen.figures, plain.figures.map(figure => figure - lower), name + ': the page and both savers');
    results.push(name);
  }
  console.log(results.join('; ') + ': ' + plain.kept + ' readings each kept, 0 refused, both saves right');
  process.exit(0);
})().catch(error => { console.error(error.message); process.exit(1); });
