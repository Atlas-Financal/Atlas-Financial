'use strict';
/* Bills holds less than the money kept for the cards, and an unknown credit on a card leaves that unproven. That is about today's cash only
 * (Amendment 3.1-2): the pay period that just ended is still judged by its own payments, and saved with its own figure. Never higher than right.
 * An older one that the archive holds blank stays blank: nobody can prove there what else was paid beyond a minimum.
 * Through the real refresh path, by both saves: the timed one at midnight and the one after a refresh, each into its own archive.
 * Invented household, by hand. Dec 18 to 31: pay 1,000, groceries 200, 120 more on a fourth card = 680. Minimums due in it:
 *   11 on card A, met by 300 sent from Savings: nothing leaves Bills. 63 on card B, sent Dec 14: taken off the period before.
 *   42 on card C and 35 on the credit line, sent from Bills: 680 - 42 - 35 = 603.
 *   One card, one hold (3.8): with 150 bought on C, 42 or 150 sent, C takes 150 and not 192: 680 - 150 - 35 = 495.
 *   Beyond a minimum comes off too (3.11): the line paid 35.40: 602.60.
 * `node test/test-finished-period-bills-short.js [part of a name]` */
const assert = require('node:assert/strict'), path = require('node:path');
const identity = { schema: 'atlas-provider-transaction-identity/v1', billPaymentPayees: [], rules: [
  { eventId: 'payroll', payeePattern: 'Invented Employer', atlasAccountId: 'chequing-a', direction: 'credit' },
  { eventId: 'hydro', payeePattern: 'Invented Hydro Co', atlasAccountId: 'chequing-a', direction: 'debit' },
  { eventId: 'N-min', payeePattern: 'CAN TIRE MC', atlasAccountId: 'chequing-a', direction: 'debit', postingDateRule: 'covers-statement-cycle-or-latest-due', settlesWhen: 'amount-at-least' }] };
// In this one process a module first loaded during a reading would make the server drop that reading; its own worker thread has none of that.
require('../scripts/scoped-card-admission');
const driver = require('./lib/refresh-household/driver')(path.join(__dirname, '..'), { identity });
const START = '2026-11-06', SHORT = 'coverage-bills-backing-unconfirmed', NO_FEED = 'Minimum payment - Triangle Mastercard';
const CASH = { 'chequing-a': 1001, 'chequing-b': 1002, savings: 1003 }, CARDS = { cashback: 2002, travelvisa: 2001, tdcc: 2003, heloc: 2004, mbna: 2005, triangle: 2006 };
const CATS = { Groceries: 501, Payroll: 507, Transfer: 508, Utilities: 510, [NO_FEED]: 514 };
driver.setMap({ schema: 'atlas-provider-account-map/v1', provider: 'lunchmoney', scope: 'live', mappings: [
  ...Object.entries(CASH).map(([id, n]) => ({ providerAccountId: String(n), canonical: { collection: 'cash', id }, atlasRole: 'household-cash' })),
  ...Object.entries(CARDS).map(([id, n]) => ({ providerAccountId: String(n), canonical: { collection: 'debts', id }, atlasRole: id === 'heloc' ? 'heloc' : 'revolving-credit' }))] });
const MINIMUMS = [['A-min', 'cashback', 28, 11], ['B-min', 'travelvisa', 29, 63], ['C-min', 'tdcc', 30, 42], ['L-min', 'heloc', 30, 35]];
const household = (open, minimums, closing = {}) => ({ meta: { asOf: START, title: 'Invented household' }, accounts: [], revolvingExtra: [],
  debts: Object.keys(CARDS).map(id => ({ id, label: 'Invented ' + id, structure: id === 'heloc' ? 'Interest-only revolving' : 'Revolving', secured: id === 'heloc', balance: 500, pending: 0,
    rate: 0, limit: 8000, statementCloseDay: closing[id] || 8, evidenceDate: START })),
  plan: { opening: { asOf: START, representedEvents: [] }, windowDays: 28, defaults: { targetBuffer: 0, extraDebtMonthly: 0 },
    startingCash: { breakdown: Object.keys(CASH).map(id => ({ id, label: 'Invented ' + id, value: open[id], evidenceDate: START, confidence: 'confirmed' })) },
    income: [{ id: 'payroll', label: 'Invented salary', frequency: 'biweekly', anchor: START, amount: 1000, confidence: 'confirmed' }],
    bills: [{ id: 'hydro', label: 'Invented Hydro Co', amount: 120, day: 11, payee: 'Invented Hydro Co', frequency: 'monthly', confidence: 'confirmed', payingAccount: 'chequing-a' }],
    obligations: minimums.map(([id, debtId, day, amount]) => ({ id, label: 'Invented ' + id, debtId, effect: 'payment', frequency: 'monthly', day, amount, confidence: 'confirmed', payingAccount: 'chequing-a' })),
    commitments: [], groups: [], funding: { options: [] },
    cardPurchaseCoverage: { rule: 'aggregate-per-card-per-pay-period', payDownOnly: ['triangle'], opening: { asOf: START, confirmed: true, currency: 'cad', fundingAccountId: 'chequing-a', purchases: [] } },
    budget: { categories: [{ id: 'groceries', label: 'Groceries', class: 'essential', plannedPayday: 200, confidence: 'confirmed', from: ['Groceries'] }] } } });
const row = (acct, date, amount, payee, cat = 'Transfer', more) => ({ acct, date, amount, payee, cat, ...more });
const bought = (acct, date, amount) => row(acct, date, amount, 'Invented Grocer', 'Groceries');
const NOTE = { cashback: 'card payment: TD Cash Back Visa', travelvisa: 'card payment: Travel Visa', tdcc: 'card payment: TD Personal Credit Card', heloc: 'card payment: HELOC',
  triangle: 'card payment: Triangle Mastercard' };
const sent = (card, date, amount, { from = 'chequing-a', notes = NOTE[card] } = {}) => [
  row(from, date, amount, card === 'heloc' ? 'QK321 TFR-TO 7000009' : 'TV123 TFR-TO C/C', 'Transfer', { notes }),
  row(card, date, -amount, card === 'heloc' ? 'QK321 TFR-FR 7000001' : 'PAYMENT - THANK YOU')];
const EVERY = [...['2026-11-06', '2026-11-20', '2026-12-04', '2026-12-18'].map(d => row('chequing-a', d, -1000, 'Invented Employer', 'Payroll')),
  ...['2026-11-09', '2026-11-23', '2026-12-07', '2026-12-21'].map(d => bought('chequing-b', d, 200)),
  ...['07', '08', '09', '10', '11', '12'].map(m => row('chequing-a', `2026-${m}-11`, 120, 'Invented Hydro Co', 'Utilities'))];
const UNKNOWN = row('mbna', '2026-12-26', -25, 'Invented credit');
const at = (day, hour) => new Date(Date.parse(day + 'T00:00:00Z') + (hour + 8) * 3600000);
const moved = (rows, id) => rows.filter(r => r.acct === id && r.date >= START).reduce((sum, r) => sum + r.amount, 0);
function snapshot(rows, open, day, hour) {
  const when = new Date(at(day, hour) - 600000).toISOString(), seen = rows.map((r, i) => ({ ...r, id: 500001 + i })).filter(r => r.date <= day);
  const stamp = { currency: 'cad', institution_name: 'Invented Bank', balance_last_update: when, last_fetch: when, plaid_last_successful_update: when, status: 'active' };
  const named = id => ({ name: 'Invented ' + id, display_name: 'Invented ' + id });
  return { tags: [], recurring: [], categories: Object.entries(CATS).map(([name, id]) => ({ id, name, is_income: name === 'Payroll', exclude_from_totals: ['Transfer', NO_FEED].includes(name),
    exclude_from_budget: name === NO_FEED, archived: false, is_group: false })),
  accounts: [...Object.entries(CASH).map(([id, n]) => ({ id: n, ...named(id), type: 'depository', subtype: 'checking', balance: (open[id] - moved(seen, id)).toFixed(2), limit: null, ...stamp })),
    ...Object.entries(CARDS).map(([id, n]) => ({ id: n, ...named(id), type: 'credit', subtype: 'credit card', balance: (500 + moved(seen, id)).toFixed(2), limit: 8000, ...stamp }))],
  transactions: seen.map(r => ({ id: r.id, date: r.date, amount: r.amount.toFixed(4), currency: 'cad', payee: r.payee, original_name: r.payee, notes: r.notes || null, category_id: CATS[r.cat],
    plaid_account_id: CASH[r.acct] || CARDS[r.acct], is_pending: false, group_parent_id: null, status: 'reviewed', tag_ids: [], recurring_id: null, plaid_metadata: null })) };
}
const DECEMBER = { start: '2026-12-18', end: '2026-12-31', evening: '2026-12-30', day: '2027-01-01' }, EARLIER = { start: '2026-12-04', end: '2026-12-17', evening: '2026-12-27', day: '2026-12-28' };
const closes = (s, period) => s.rows.map(r => JSON.parse(r.record).content).filter(c => c.kind === 'closing' && c.period.start === period.start).map(c => c.publication.closeStackSurplus?.amount ?? 'no figure');
// Bills ends the last evening with `left`. What both saves hold, what the page shows, and what today's cash still says.
async function live(rows, { period = DECEMBER, minimums = MINIMUMS, closing, left = 50 } = {}) {
  const open = { 'chequing-a': Math.round((left + moved(rows.filter(r => r.date <= period.day), 'chequing-a')) * 100) / 100, 'chequing-b': 3000, savings: 3000 };
  const step = (day, hour) => [household(open, minimums, closing), at(day, hour).toISOString(), snapshot(rows, open, day, hour)];
  const [timed, pressed] = [driver.session(), driver.session()];
  for (const s of [timed, pressed]) await s.refresh(...step(period.evening, 12), 'ok', false);
  await timed.timed(...step(period.day, 0), period);
  const { data } = await pressed.refresh(...step(period.day, 1)), advice = driver.advise(data);
  return { closes: [timed, pressed].flatMap(s => { const held = closes(s, period); return held.length ? held : ['waits']; }),
    page: advice.payPeriodViews.find(v => v.start === period.start)?.stackSummary?.surplus?.amount ?? null,
    today: advice.cardPurchaseCoverage.status + ' ' + advice.cardPurchaseCoverage.issues.map(issue => issue.code).join(),
    ahead: advice.sim?.weeks?.[0]?.obligations };
}
// An older period, Nov 20 to Dec 3, through one archive that has seen it open: what the archive holds for it (null: blank) and for December, after
// refreshes from Dec 28 on and the December save, by the timer or by a refresh. And what a refresh saves for it on Dec 4, when it has just ended.
const NOVEMBER = { start: '2026-11-20', end: '2026-12-03' };
async function older(paid) {
  const rows = [...EVERY, UNKNOWN, ...paid, ...FOUR], blank = s => s.rows.map(r => JSON.parse(r.record).content)
    .filter(c => c.kind === 'closing' && c.period.start === NOVEMBER.start).map(c => c.publication.closeStackSurplus?.amount ?? null);
  const run = async (last, readings) => {
    const open = { 'chequing-a': Math.round((50 + moved(rows.filter(r => r.date <= last), 'chequing-a')) * 100) / 100, 'chequing-b': 3000, savings: 3000 };
    const s = driver.session();
    for (const [day, hour, timer] of [['2026-11-25', 12], ...readings])
      await s[timer ? 'timed' : 'refresh'](household(open, MINIMUMS), at(day, hour).toISOString(), snapshot(rows, open, day, hour), timer);
    return { older: blank(s), december: closes(s, DECEMBER) };
  };
  const late = ['2026-12-28', 12], next = ['2026-12-29', 12], day = ['2027-01-02', 12];
  // First, because the first reading of a process may be dropped (see above) and only this one can spare it.
  const ownEnd = (await run('2026-12-04', [['2026-12-04', 12]])).older;
  return { ownEnd, timer: await run('2027-01-02', [late, next, ['2027-01-01', 0, DECEMBER], day]), refresh: await run('2027-01-02', [late, next, ['2027-01-01', 1], day]) };
}
const staysBlank = async (paid, hand) => {
  const held = { older: [null], december: [603] };
  assert.deepEqual(await older(paid), { timer: held, refresh: held, ownEnd: [hand] });
};
const WITHHELD = 'unavailable ' + SHORT;
// Saved twice at the figure worked out by hand and shown on the page, while today's cash stays withheld for Bills.
const saved = async (rows, hand, options) => {
  const { closes: held, page, today } = await live([...EVERY, UNKNOWN, ...rows], options);
  assert.deepEqual({ held, page, today }, { held: [hand, hand], page: hand, today: WITHHELD });
};
const waits = async (rows, options) => {
  const r = await live([...EVERY, UNKNOWN, ...rows], options);
  assert.deepEqual([r.closes, r.today], [['waits', 'waits'], WITHHELD]);
};
const OTHERS = [bought('mbna', '2026-12-10', 1400), bought('mbna', '2026-12-20', 120), bought('cashback', '2026-12-10', 400), ...sent('cashback', '2026-12-18', 300, { from: 'savings' }),
  ...sent('travelvisa', '2026-12-14', 63)];
const LINE = sent('heloc', '2026-12-29', 35), FOUR = [...OTHERS, ...LINE, ...sent('tdcc', '2026-12-29', 42)], BOUGHT = bought('tdcc', '2026-12-19', 150);
const statement = date => ({ notes: NOTE.tdcc + '\nminimum: TD Emerald Flex' + date });
const noFeed = [...MINIMUMS, ['N-min', 'triangle', 27, 19]];
const EARLY = [['K-min', 'cashback', 15, 25]], REFUND = bought('mbna', '2026-12-27', -30);

const tests = {
  async 'four minimums, each met its own way'() { await saved(FOUR, 603); },
  async 'purchases on the card that cover its minimum: taken off once, whether the minimum or all of it is sent'() {
    await saved([...FOUR, BOUGHT], 495);
    await saved([...OTHERS, ...LINE, BOUGHT, ...sent('tdcc', '2026-12-29', 150)], 495);
  },
  async 'a refund on another card in the same Budget row leaves that as it is'() {
    // 30 back on the fourth card: 495 + 30 = 525.
    await saved([...FOUR, BOUGHT, REFUND], 525);
    // The same where Savings pays card A's minimum with the 20 bought on it: 603 - 20 + 30 = 613.
    await saved([bought('mbna', '2026-12-10', 1400), bought('mbna', '2026-12-20', 120), ...sent('travelvisa', '2026-12-14', 63), ...LINE, ...sent('tdcc', '2026-12-29', 42),
      bought('cashback', '2026-12-18', 20), ...sent('cashback', '2026-12-19', 20, { from: 'savings' }), REFUND], 613);
  },
  async 'the running period stays as it was: it is not judged this way before it ends'() {
    // Dec 30: card A's 11 is still held until the period is over, 495 - 11 = 484. The credit line's 35 of November was never paid and
    // rolls on (OD-055, #2719), held here as well: 484 - 35 = 449. Card A's 11 of November went with the 300 from Savings.
    const r = await live([...EVERY, UNKNOWN, ...OTHERS, ...LINE, BOUGHT, ...sent('tdcc', '2026-12-28', 150)], { period: { ...DECEMBER, evening: '2026-12-29', day: '2026-12-30' } });
    assert.deepEqual([r.closes, r.page, r.today], [['waits', 'waits'], 449, WITHHELD]);
    // Dec 22: the cash still to go out in the week ahead holds that 11, and card C's 42 and the line's 35 of November, not paid yet: 88.
    const early = await live([...EVERY, bought('mbna', '2026-12-10', 1400), row('mbna', '2026-12-20', -25, 'Invented credit'), ...OTHERS], { period: { ...DECEMBER, evening: '2026-12-21', day: '2026-12-22' } });
    assert.deepEqual([early.ahead, early.today], [88, WITHHELD]);
  },
  async 'a refund on the card itself: only what the Budget still counts for that card is given back, never more'() {
    // 150 bought and 150 refunded: the minimum of 42 stays, 603. 120 refunded: 30 is left, the larger is 42, 603 again.
    await saved([...FOUR, BOUGHT, bought('tdcc', '2026-12-28', -150)], 603);
    await saved([...FOUR, BOUGHT, bought('tdcc', '2026-12-28', -120)], 603);
  },
  async 'the credit line paid above its minimum: the rest comes off once'() {
    const over = amount => [...OTHERS, ...sent('tdcc', '2026-12-29', 42), ...sent('heloc', '2026-12-29', amount)];
    await saved(over(35.4), 602.6);
    await saved(over(40), 598);
  },
  async 'a minimum line that cannot be read, or stands twice, leaves the card line in force'() {
    for (const line of ['', ', 2026-12-08 statement\nminimum: TD Emerald Flex, 2026-12-08 statement'])
      await saved([...OTHERS, ...LINE, ...sent('tdcc', '2026-12-29', 42, statement(line))], 603);
  },
  async 'a minimum line that names an older statement keeps the period waiting'() {
    await waits([...OTHERS, ...LINE, ...sent('tdcc', '2026-12-29', 42, statement(', 2026-11-08 statement'))]);
  },
  async 'sent the day before the period: taken off there, not here'() {
    // 680 - 35 = 645.
    await saved([...OTHERS, ...LINE, ...sent('tdcc', '2026-12-17', 42)], 645);
  },
  async 'part of it before the statement closed, the whole of it inside the period'() {
    await saved([...OTHERS, ...LINE, ...sent('tdcc', '2026-12-19', 20), ...sent('tdcc', '2026-12-28', 22)], 603, { closing: { tdcc: 22 } });
  },
  async 'met before the period by two payments, with more words after the card name: taken off neither here nor twice'() {
    // Statement Nov 23, 42 due Dec 18, sent Nov 26 and Dec 1. 680 - 35 = 645; with 150 bought on the card 495.
    const twice = { closing: { tdcc: 23 }, minimums: MINIMUMS.map(row => row[0] === 'C-min' ? ['C-min', 'tdcc', 18, 42] : row) };
    const early = (a, b) => [...OTHERS, ...LINE, ...[['2026-11-26', a], ['2026-12-01', b]].flatMap(([date, amount]) => sent('tdcc', date, amount,
      { notes: NOTE.tdcc + ' - owner decision, early\nminimum: TD Emerald Flex, 2026-11-23 statement' }))];
    await saved(early(20, 22), 645, twice);
    await saved([...early(42, 20), BOUGHT], 495, twice);
  },
  async 'a card that shows no rows at all, by its category, its card line, or a date in words'() {
    // 603 - 19 = 584.
    for (const [category, notes] of [[NO_FEED], ['Transfer', NOTE.triangle], ['Transfer', NOTE.triangle + '\nminimum: Triangle Mastercard, Dec 8, 2026 statement']])
      await saved([...FOUR, row('chequing-a', '2026-12-22', 19, 'CAN TIRE MC', category, { notes })], 584, { minimums: noFeed });
  },
  async 'a minimum not paid, or paid in part, is not known: the period waits'() {
    await waits([...OTHERS, ...LINE]);
    await waits([...OTHERS, ...LINE, BOUGHT, ...sent('tdcc', '2026-12-29', 20)]);
  },
  async 'money sent to a card nobody can name: from Bills it comes off, from the everyday account the period waits'() {
    // 603 - 27 = 576. The second is a question of its own beside the one about Bills.
    const unnamed = from => [...FOUR, row(from, '2026-12-28', 27, 'CB999 TFR-TO C/C')];
    await saved(unnamed('chequing-a'), 576);
    assert.deepEqual((await live([...EVERY, UNKNOWN, ...unnamed('chequing-b')])).closes, ['waits', 'waits']);
  },
  async 'the period before, saved late: the minimum is inside the 300 bought'() {
    // 1,000 - 200 - 120 - 300 = 380, the 25 is not taken off beside it. 10 bought: 1,000 - 200 - 120 - 25 = 655.
    const period = { period: EARLIER, minimums: EARLY }, old = row('mbna', '2026-11-28', -15, 'Invented credit');
    await saved([bought('cashback', '2026-12-06', 300), ...sent('cashback', '2026-12-13', 25), old], 380, period);
    await saved([bought('cashback', '2026-12-06', 10), ...sent('cashback', '2026-12-13', 25), old, bought('mbna', '2026-12-20', 1400)], 655, period);
  },
  async 'an older period held blank, the line paid above its minimum and a card too: stays blank, and is right when saved at its own end'() {
    // 1,000 - 200 - 11 - 63 - 58 - 48 = 620. Filled late it read 636: the 16 beyond the card's 42 were missing.
    await staysBlank([...sent('cashback', '2026-11-26', 11), ...sent('travelvisa', '2026-11-27', 63), ...sent('tdcc', '2026-11-30', 58), ...sent('heloc', '2026-11-30', 48)], 620);
  },
  async 'an older period held blank for the Bills balance alone stays blank too'() {
    // Card A met by 300 from Savings: 1,000 - 200 - 63 - 42 - 35 = 660.
    await staysBlank([bought('cashback', '2026-11-14', 400), ...sent('cashback', '2026-11-26', 300, { from: 'savings' }), ...sent('travelvisa', '2026-11-27', 63),
      ...sent('tdcc', '2026-11-30', 42), ...sent('heloc', '2026-11-30', 35)], 660);
  },
  async 'Bills holds enough: the same figures, and nothing withheld'() {
    for (const [rows, hand] of [[[...FOUR, BOUGHT], 495], [[...FOUR, BOUGHT, bought('tdcc', '2026-12-28', -120)], 603]]) {
      const r = await live([...EVERY, UNKNOWN, ...rows], { left: 5000 });
      assert.deepEqual([r.closes, r.page, r.today], [[hand, hand], hand, 'ready ']);
    }
  },
};
(async () => {
  await driver.ready;
  let failed = 0;
  for (const [name, run] of Object.entries(tests).filter(([name]) => !process.argv[2] || name.includes(process.argv[2]))) {
    try { await run(); process.stdout.write('ok - ' + name + '\n'); }
    catch (error) { failed++; process.stdout.write('NOT OK - ' + name + '\n  ' + String(error.message).split('\n').slice(0, 24).join('\n  ') + '\n'); }
  }
  driver.close();
  process.exit(failed ? 1 : 0);
})();
