'use strict';
/* #2622: money the bank itself moves between two of the household's own accounts, with no five-character reference, is no spending when
 * the bank's own words stand on both sides, "PTS TO:" and "PTS FRM:", each with nothing but a number behind them that ends in the last
 * digits of the other account: same day, exactly opposite amounts, both posted. Then it is the same own transfer as one with a reference
 * on both sides. Any other text, and anything less, stays as it was: the money counts as spent.
 * Through the real bank read, server memory, a restart and both savers, in an invented household (test/lib/refresh-household).
 * By hand, Sep 18 to Oct 1: pay 3,100, bills 250, minimums 82, groceries 820.  3,100 - 250 - 82 - 820 = 1,948, running, finished and saved.
 * 50 more that really left: 1,898.  `node test/test-bank-move-to-savings.js [part of a name]` */
const assert = require('node:assert/strict'), path = require('node:path');
const { H, at, rowsFor, identity } = require('./lib/refresh-household/scenario');
require('../scripts/scoped-card-admission');
const driver = require('./lib/refresh-household/driver')(path.join(__dirname, '..'), { identity });
driver.setMap(H.accountMap);

const PERIOD = { start: '2026-09-18', end: '2026-10-01' }, DAY = '2026-09-24';
const MASK = { 'chequing-a': '1063', 'chequing-b': '5274', savings: '8391', 'savings-dont-touch': '7702' };
const EVERYDAY = 'chequing-b', SAVINGS = 'savings', BILLS = 'chequing-a';
const NUMBER = Object.fromEntries(Object.entries(MASK).map(([id, mask]) => [id, '0045612' + mask]));
let next;
const row = (acct, cents, oname, more) => { const id = next++; return { id, acct, date: DAY, cents, from: at(DAY, 8), cat: null, payee: 'Invented transfer', oname, plaid: 'B' + id, ...more }; };
const out = (from, to, more) => row(from, 5000, 'PTS TO: ' + NUMBER[to], more);
const into = (to, from, more) => row(to, -5000, 'PTS FRM: ' + NUMBER[from], more);
const move = (from = EVERYDAY, to = SAVINGS, more) => [out(from, to, more), into(to, from, more)];
const named = (sent, got) => [row(EVERYDAY, 5000, sent), row(SAVINGS, -5000, got)];
const later = (n, more) => ({ date: H.dstr(H.day(DAY) + n), from: at(H.dstr(H.day(DAY) + n), 8), ...more });
const base = () => row(EVERYDAY, 82000, 'INVENTED MARKET', { cat: 'Groceries', payee: 'Invented Market' });

// [running page, the same reading after a restart, finished page, saved after a refresh, saved by the timer]
async function play(make, masks = MASK) {
  next = 9101;
  const all = rowsFor({ rows: () => [base(), ...make()] }), page = driver.session(), timer = driver.session(), server = driver.session();
  const step = date => { const t = at(date, 12), shot = H.snapshot(all, t - 600000);
    for (const account of shot.accounts) { const id = Object.keys(H.ACCT).find(key => H.ACCT[key] === account.id); if (masks[id]) account.mask = masks[id]; }
    return [H.canonical(), H.iso(t), shot]; };
  const surplus = data => driver.advise(data).payPeriodViews.find(view => view.start === PERIOD.start).stackSummary.surplus.amount;
  const saved = session => session.rows.map(r => JSON.parse(r.record).content).filter(r => r.kind === 'closing' && r.period.start === PERIOD.start)
    .map(r => r.publication.closeStackSurplus?.amount ?? null);
  const first = await page.refresh(...step('2026-09-30'));
  assert.equal(first.data.liveOverlay.applied, true, 'the reading is accepted');
  assert.ok(page.mem.exportClear(), 'the server keeps the reading');
  await server.refresh(...step('2026-09-30'));
  server.restart();
  const kept = await server.refresh(...step('2026-09-30'), 'late503');
  assert.ok(kept.data.liveOverlay.applied, 'the kept reading is shown when the bank does not answer');
  const finished = await page.refresh(...step('2026-10-02'));
  await timer.refresh(...step('2026-09-30'), 'ok', false);
  await timer.refresh(...step('2026-10-02'), 'ok', false);
  await timer.timed(...step('2026-10-02'), PERIOD);
  return [surplus(first.data), surplus(kept.data), surplus(finished.data), ...saved(page), ...saved(timer)];
}
const all = n => [n, n, n, n, n];
const REF = [() => row(EVERYDAY, 5000, 'AB123 TFR-TO 7000004'), () => row(SAVINGS, -5000, 'AB123 TFR-FR 7000001')];
const cases = [ // name, rows, hand, account endings when others than above
  ['no move at all', () => [], 1948],
  ['the same transfer with a reference (as today)', () => REF.map(make => make()), 1948],
  ['the monthly move', () => move(), 1948],
  ['the move filed as Transfer', () => move(EVERYDAY, SAVINGS, { cat: 'Transfer' }), 1948],
  ['the number without a space before it', () => named('PTS TO:' + NUMBER[SAVINGS], 'PTS FRM:' + NUMBER[EVERYDAY]), 1948],
  ['the move into the Bills account', () => move(EVERYDAY, BILLS), 1948],
  ['a move out of the Bills account stays as it was', () => move(BILLS), 1898],
  ['a move out of the Bills account after payday is not the finished Surplus', () => move(BILLS, SAVINGS, later(8)), 1948],
  ['the move out of Savings', () => move(SAVINGS, EVERYDAY), 1948],
  ['two months, two moves', () => [...move(), ...move(EVERYDAY, SAVINGS, later(-30))], 1948],
  ['there and back on one day', () => [...move(), ...move(SAVINGS, EVERYDAY)], 1948],
  ['an equal purchase beside the move', () => [...move(), row(EVERYDAY, 5000, 'INVENTED SHOP', { cat: 'Misc' })], 1898],
  ['an equal purchase and an equal deposit, no move', () => [row(EVERYDAY, 5000, 'INVENTED SHOP', { cat: 'Misc' }), row(SAVINGS, -5000, 'INVENTED DEPOSIT')], 1898],
  // Two payments that have nothing to do with each other can carry both endings (DOT, comment 8206033110). Only the bank's own words count.
  ['a shop payment and a cash deposit with both endings', () => [row(EVERYDAY, 5000, 'INVENTED SHOP PAYMENT TO ' + NUMBER[SAVINGS], { cat: 'Groceries' }),
    row(SAVINGS, -5000, 'INVENTED CASH DEPOSIT FROM ' + NUMBER[EVERYDAY])], 1898],
  ['a transfer to a person and a deposit with both endings', () => [row(EVERYDAY, 5000, 'TRANSFER TO ' + NUMBER[SAVINGS], { cat: 'Misc' }),
    row(SAVINGS, -5000, 'DEPOSIT FROM ' + NUMBER[EVERYDAY])], 1898],
  ['other words of a bank', () => named('SSV TO: ' + NUMBER[SAVINGS], 'SSV FROM: ' + NUMBER[EVERYDAY]), 1898],
  ['PTS FROM instead of PTS FRM', () => named('PTS TO: ' + NUMBER[SAVINGS], 'PTS FROM: ' + NUMBER[EVERYDAY]), 1898],
  ['words before the bank words', () => named('INVENTED PTS TO: ' + NUMBER[SAVINGS], 'PTS FRM: ' + NUMBER[EVERYDAY]), 1898],
  ['words behind the number', () => named('PTS TO: ' + NUMBER[SAVINGS] + ' RENT', 'PTS FRM: ' + NUMBER[EVERYDAY]), 1898],
  ['a number in pieces', () => named('PTS TO: 0045 612' + MASK[SAVINGS], 'PTS FRM: 0045 612' + MASK[EVERYDAY]), 1898],
  ['only the side that left', () => [out(EVERYDAY, SAVINGS)], 1898],
  ['the other side a day later', () => [out(EVERYDAY, SAVINGS), into(SAVINGS, EVERYDAY, later(1))], 1898],
  // Still pending, so neither save has it yet (#2781).
  ['the other side still pending', () => [out(EVERYDAY, SAVINGS), into(SAVINGS, EVERYDAY, { pending: true })], 1898],
  ['another amount', () => [out(EVERYDAY, SAVINGS), row(SAVINGS, -4999, 'PTS FRM: ' + NUMBER[EVERYDAY])], 1898],
  ['two equal moves on one day', () => [...move(), ...move()], 1848],
  ['a text that names nobody', () => [row(EVERYDAY, 5000, 'INVENTED TRANSFER'), row(SAVINGS, -5000, 'INVENTED TRANSFER')], 1898],
  ['one side names nobody', () => [out(EVERYDAY, SAVINGS), row(SAVINGS, -5000, 'INVENTED TRANSFER')], 1898],
  ['sent to an account outside', () => [row(EVERYDAY, 5000, 'PTS TO: 00456129999'), into(SAVINGS, EVERYDAY)], 1898],
  ['received from an account outside', () => [out(EVERYDAY, SAVINGS), row(SAVINGS, -5000, 'PTS FRM: 00456129999')], 1898],
  ['the text names its own account', () => [out(EVERYDAY, EVERYDAY), into(SAVINGS, SAVINGS)], 1898],
  ['the direction is the wrong way round', () => [row(EVERYDAY, 5000, 'PTS FRM: ' + NUMBER[SAVINGS]), row(SAVINGS, -5000, 'PTS TO: ' + NUMBER[EVERYDAY])], 1898],
  ['an e-transfer to a person', () => [row(EVERYDAY, 5000, 'SEND E-TFR TO 6128391'), into(SAVINGS, EVERYDAY)], 1898],
  ['only the shown name has the number, not the bank text', () => [row(EVERYDAY, 5000, 'INVENTED TRANSFER', { payee: 'PTS TO: ' + NUMBER[SAVINGS] }), into(SAVINGS, EVERYDAY)], 1898],
  ['the ledger does not know the account numbers', () => move(), 1898, {}],
  ['two accounts with the same ending', () => move(), 1898, { ...MASK, 'savings-dont-touch': MASK.savings }],
];

(async () => {
  await driver.ready;
  next = 9001;
  await driver.session().refresh(H.canonical(), H.iso(at('2026-09-30', 10)), H.snapshot(rowsFor({ rows: () => [base()] }), at('2026-09-30', 9)), 'ok', false);
  const part = process.argv[2] || '';
  let failed = 0;
  for (const [name, make, hand, masks] of cases) {
    if (!name.includes(part)) continue;
    let got;
    try { got = await play(make, masks); assert.deepEqual(got, name.endsWith('pending') ? all(hand).slice(0, 3) : all(hand)); console.log('  PASS  ' + name + ': ' + hand); } catch (error) {
      failed++; console.log('  FAIL  ' + name + ': hand ' + hand + ', got ' + JSON.stringify(got ?? error.message)); }
  }
  driver.close();
  process.exit(failed ? 1 : 0);
})().catch(error => { console.error(error); process.exit(1); });
