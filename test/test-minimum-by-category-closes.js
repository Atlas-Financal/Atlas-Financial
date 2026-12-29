'use strict';
/* A card minimum paid in ONE payment that the household sorted as "Minimum payment - <card>" is known: the finished pay period is saved.
 * It never makes the saved Surplus too high: less than the minimum, or a payment that came back, still takes the minimum off; what was
 * sent beyond the minimum is taken off too (Amendment 3.11).
 * Through the real refresh path, by both saves: the one after a refresh and the timed one, each into its own archive.
 * Invented household (test/lib/refresh-household), Triangle and Amazon as cards that are only paid down. By hand, Sep 18 to Oct 1:
 *   pay 2,400 + 700 = 3,100. Bills 110 + 95 + 45 = 250. Minimums: Triangle 12 + Amazon 10 + line of credit 60 = 82. Groceries 820.
 *   3,100 - 250 - 82 - 820 = 1,948. Triangle 40 in one payment: 28 beyond the 12, 1,948 - 28 = 1,920. Twice 12: 1,948 - 12 = 1,936.
 * `node test/test-minimum-by-category-closes.js [part of a name]` */
const assert = require('node:assert/strict'), path = require('node:path');
const { H, at, rowsFor, identity, reading } = require('./lib/refresh-household/scenario');
const PAYEE = { triangle: 'CAN TIRE MC', mbna: 'MBNA MASTERCARD', tdcc: 'EU10' }, SORTED = { triangle: 'Minimum payment - Triangle Mastercard', mbna: 'Minimum payment - Amazon Mastercard', tdcc: 'Minimum payment - TD Emerald Flex' };
for (const [card, payeePattern] of Object.entries(PAYEE)) identity.rules.push({ eventId: card + '-min', payeePattern, atlasAccountId: 'chequing-a',
  direction: 'debit', postingDateRule: 'covers-statement-cycle-or-latest-due', settlesWhen: 'amount-at-least' });
// In this one process a module first loaded during a reading would make the server drop that reading; its own worker thread has none of that.
require('../scripts/scoped-card-admission');
const driver = require('./lib/refresh-household/driver')(path.join(__dirname, '..'), { identity });
driver.setMap(H.accountMap);
Object.values(SORTED).forEach((name, i) => {
  H.CATS[name] = 520 + i;
  H.snapshot([], 0).categories.push({ id: 520 + i, name, is_income: false, exclude_from_totals: true, exclude_from_budget: true });
});
// Triangle's minimum is due on the 1st (the last day, Oct 1), or on another day of the month where a case says so. So is Emerald's, on the 12th.
const household = (due = 1, emeraldDue = 12) => {
  const data = H.canonical();
  data.plan.cardPurchaseCoverage.payDownOnly = ['tdcc', 'triangle', 'mbna'];
  data.plan.obligations.find(row => row.id === 'triangle-min').day = due;
  data.plan.obligations.find(row => row.id === 'tdcc-min').day = emeraldDue;
  return data;
};

const PERIOD = { start: '2026-09-18', end: '2026-10-01' }, LAST = PERIOD.end;
const sent = (date, cents, more) => ({ acct: 'chequing-a', date, cents, cat: SORTED.triangle, payee: PAYEE.triangle, from: at(date, 8), ...more });
const got = (date, cents, more) => ({ acct: 'triangle', date, cents: -cents, cat: 'Transfer', payee: 'PAYMENT - THANK YOU', from: at(date, 8), ...more });
const amazon = [sent('2026-09-24', 1000, { cat: SORTED.mbna, payee: PAYEE.mbna }), got('2026-09-24', 1000, { acct: 'mbna' })];
const back = (date, cents) => [{ acct: 'chequing-a', date, cents: -cents, cat: 'Transfer', payee: 'Returned transfer to card', notes: 'card payment: Triangle Mastercard', from: at(date, 8) },
  { acct: 'triangle', date, cents, cat: 'Transfer', payee: 'PAYMENT REVERSED', from: at(date, 8) }];

// The household lives the last evening, then `days` of the next period. What each save answers, and the close it wrote.
async function live(rows, { days = ['2026-10-02', '2026-10-05'], own = ['triangle'], period = PERIOD, evening = LAST, due, emeraldDue, opening = 6000, restart = false } = {}) {
  H.OPEN['chequing-a'] = opening;
  const world = rowsFor({ drop: e => e.kind === 'cardpay' && own.includes(e.econ.card),
    rows: () => [{ acct: 'chequing-b', date: '2026-09-25', cents: 82000, from: at('2026-09-25', 8) }, ...rows] });
  const [pressed, timed] = [driver.session(), driver.session()], answers = [[], []], pages = [], next = [];
  timed.saving = false;
  const step = (day, hour) => [H.iso(at(day, hour)), H.snapshot(world, at(day, hour) - 600000)];
  for (const session of [pressed, timed]) await session.refresh(household(due, emeraldDue), ...step(evening, 21));
  for (const day of days) {
    if (restart) for (const session of [pressed, timed]) session.restart();
    const r = await pressed.refresh(household(due, emeraldDue), ...step(day, 12));
    answers[0].push(r.cap.map(c => c.closing).join());
    const page = reading(r.data, driver.advise(r.data));
    pages.push(page.period(period.start).surplus);
    next.push(page.surplus);
    answers[1].push(await timed.timed(household(due, emeraldDue), ...step(day, 8), period));
  }
  const closes = [pressed, timed].map(session => session.rows.map(row => JSON.parse(row.record).content)
    .filter(c => c.kind === 'closing' && c.period.start === period.start).map(c => c.publication.closeStackSurplus?.amount));
  return { answers, closes, pages, next };
}
const EARLY = '2026-09-28';
// Both saves write it on the first day of the next period, at the figure worked out by hand, and the page shows that figure.
// The period that follows, Oct 2 to 15, on its first days: 2,400 - 155 bills - 1,300 mortgage - 790 Budget - 60 minimums = 95. Nothing of this moves it.
const saved = async (rows, hand, options, after = 95) => {
  const r = await live(rows, { days: ['2026-10-02'], ...options });
  assert.deepEqual([r.answers, r.closes, r.pages, r.next], [[['appended'], ['appended']], [[hand], [hand]], [hand], [after]]);
};
// Not saved, or saved at no more than the figure worked out by hand; the page is blank or shows no more either.
const never = async (rows, hand, options) => {
  const r = await live(rows, options);
  for (const shown of [...r.closes.flat(), ...r.pages]) assert.ok(shown === null || shown <= hand, `${shown} is above ${hand}`);
  for (const shown of r.next) assert.ok(shown === null || shown <= 95, `next period: ${shown} is above 95`);
  return r;
};

// Oct 16 to 29: 2,400 + 700 = 3,100, gym 45, groceries 820, minimums 82: 3,100 - 45 - 82 - 820 = 2,153. When Triangle's 12, due Oct 20, left
// whole on Oct 15, it was taken off in that period, once: 3,100 - 45 - 70 - 820 = 2,165.
// The period that follows, Oct 30 to Nov 12: 2,400 - 205 bills - 1,300 mortgage - 790 Budget - 60 minimums = 45.
const october = day => [sent('2026-09-18', 1200), got('2026-09-18', 1200), ...amazon, sent(day, 1200), got(day, 1200), ...amazon.map(row => ({ ...row, date: '2026-10-23', from: at('2026-10-23', 8) })),
  { acct: 'chequing-b', date: '2026-10-20', cents: 82000, from: at('2026-10-20', 8) }];
const OCTOBER = { due: 20, own: ['triangle', 'mbna'], evening: '2026-10-29', days: ['2026-10-30'], period: { start: '2026-10-16', end: '2026-10-29' } };

// Emerald, a TD card: its payment carries a note and shows on the card. Its 15, due Oct 24, left on Oct 15 and came off in that period, once. By hand
// Oct 16 to 29 is 2,153 as above, and Oct 30 to Nov 12, with no minimum of Emerald's in it, 45 + 15 = 60.
const NOTE = 'card payment: TD Personal Credit Card';
const emeraldSent = (date, cents, n) => sent(date, cents, { cat: 'Transfer', payee: `EM10${n} TFR-TO C/C`, notes: NOTE }), emeraldGot = (date, cents) => got(date, cents, { acct: 'tdcc' });
// The same payment sorted by hand and without a note: the bank's words don't say which card it went to, so only the card can show that.
const emeraldSorted = (cents, n) => sent('2026-10-15', cents, { cat: SORTED.tdcc, payee: `EU10${n} TFR-TO C/C` });
const dayBefore = (...rows) => [...october('2026-10-16'), emeraldSent('2026-09-18', 1500, 1), emeraldGot('2026-09-18', 1500), ...rows];
const EMERALD = { ...OCTOBER, own: ['triangle', 'mbna', 'tdcc'], due: 24, emeraldDue: 24 };
// The trouble of other cards, on Oct 30, the day the period is read: Cash Back and Travel Visa have bought for 10,000, more than Bills holds (500 when
// Atlas began), and Cash Back shows a payment nobody knows the source of. So Atlas can't say that Bills covers the cards;
// it says nothing about Emerald's 15. Oct 30 to Nov 12: 2,400 - 205 - 1,300 - 10,000 = -9,105, their minimums inside what they bought.
const morning = at('2026-10-30', 7);
const trouble = [...['cashback', 'travelvisa'].map(acct => ({ acct, date: '2026-10-30', cents: 500000, cat: 'Groceries', payee: 'Invented Grocer', from: morning })),
  { acct: 'cashback', date: '2026-10-30', cents: -9000, cat: 'Transfer', payee: 'PAYMENT - THANK YOU', from: morning }];
const TROUBLE = { ...EMERALD, opening: 500 };

const tests = {
  async 'one payment of the whole minimum, sorted by category, on a day of the period'() {
    await saved([sent(EARLY, 1200), got(EARLY, 1200)], 1948);
  },
  async 'the same on the last day of the period, and once saved it stays as it is'() {
    const r = await live([sent(LAST, 1200), got(LAST, 1200)]);
    assert.deepEqual([r.answers, r.closes, r.pages], [[['appended', 'already-captured'], ['appended', 'already-captured']], [[1948], [1948]], [1948, 1948]]);
  },
  async 'paid two days before its due date, both in the middle of the period'() {
    await saved([sent('2026-09-22', 1200), got('2026-09-22', 1200)], 1948, { due: 24 });
  },
  async 'two cards settled this way in one period'() {
    await saved([sent(EARLY, 1200), got(EARLY, 1200), ...amazon], 1948, { own: ['triangle', 'mbna'] });
  },
  async 'a card typed up to date by hand days after the period ended'() {
    await saved([sent(LAST, 1200), got(LAST, 1200, { from: at('2026-10-04', 8) })], 1948);
  },
  async 'the category alone: the card itself never shows the payment, or shows it the day after the period'() {
    await saved([sent(EARLY, 1200)], 1948);
    await saved([sent(LAST, 1200), got('2026-10-02', 1200)], 1948);
  },
  async 'more than the minimum in that payment, or a second payment sorted the same, is taken off as well'() {
    await saved([sent(EARLY, 4000), got(EARLY, 4000)], 1920);
    await saved([sent(EARLY, 1200), got(EARLY, 1200), sent('2026-09-30', 1200), got('2026-09-30', 1200)], 1936);
  },
  async 'only a part of the minimum never makes it too high'() {
    await never([sent(EARLY, 700), got(EARLY, 700)], 1948);
  },
  async 'a payment that came back in the period settles nothing; one that comes back after the save changes no record'() {
    // Unpaid again, the page still holds the 12 on Oct 2. It rolls to the next period (OD-055, #2719) once a payment had three days to show up: 1,948 + 12 = 1,960 and 95 - 12 = 83.
    const r = await live([sent(EARLY, 1200), got(EARLY, 1200), ...back('2026-09-30', 1200)]);
    assert.deepEqual([r.closes, r.pages, r.next], [[[1960], [1960]], [1948, 1960], [83, 83]]);
    const later = await live([sent(EARLY, 1200), got(EARLY, 1200), ...back('2026-10-06', 1200)], { days: ['2026-10-02', '2026-10-07'] });
    assert.deepEqual([later.closes, later.pages], [[[1948], [1948]], [1948, 1948]]);
  },
  async 'a minimum nobody paid rolls over, also when the server restarts before every reading'() {
    // 1,948 + 12 = 1,960 is saved, the page shows the 12 held until then, and the next period holds it: 95 - 12 = 83.
    await live([], { days: ['2026-10-02'] }); // the first reading of a process may be dropped (see above): not one of these
    for (const restart of [false, true]) {
      const r = await live([], { days: ['2026-10-02', '2026-10-05', '2026-10-07'], restart });
      assert.deepEqual([r.closes, r.pages, r.next], [[[1960], [1960]], [1948, 1960, 1960], [83, 83, 83]], 'restart ' + restart);
    }
  },
  async 'a purchase sorted as a minimum payment by mistake pays no minimum and is not lost'() {
    // 40 of groceries more: 1,948 - 40 = 1,908.
    const bought = { acct: 'chequing-b', date: '2026-09-23', cents: 4000, cat: SORTED.triangle, payee: 'Invented Grocer', from: at('2026-09-23', 8) };
    await never([sent(EARLY, 1200), got(EARLY, 1200), bought], 1908);
    assert.deepEqual((await never([bought], 1908)).closes, [[], []]);
  },
  async 'a later period, the payment made on its first day'() {
    await saved(october('2026-10-16'), 2153, OCTOBER, 45);
  },
  async 'the whole minimum sent the day before the period opens, due inside it'() {
    await saved(october('2026-10-15'), 2165, OCTOBER, 45);
  },
  async 'sent whole the day before the period opens, with a note: only its own paired payment counts, not the trouble of another card'() {
    const paid = [emeraldSent('2026-10-15', 1500, 2), emeraldGot('2026-10-15', 1500)];
    await saved(dayBefore(...paid), 2153, EMERALD, 60);
    await saved(dayBefore(...paid, ...trouble), 2153, TROUBLE, -9105);
  },
  async 'the same trouble, and no payment paired on the card, or only one of two: the period stays open'() {
    const alone = await never(dayBefore(emeraldSorted(1500, 2), ...trouble), 2153, TROUBLE);
    const oneOfTwo = await never(dayBefore(emeraldSorted(800, 2), emeraldGot('2026-10-15', 800), emeraldSorted(700, 3), ...trouble), 2153, TROUBLE);
    assert.deepEqual([alone.closes, oneOfTwo.closes], [[[], []], [[], []]]);
  },
  async 'the same trouble, and only 8 of the 15 paid: the 7 still owed comes off'() {
    await never(dayBefore(emeraldSent('2026-10-15', 800, 2), emeraldGot('2026-10-15', 800), ...trouble), 2146, TROUBLE);
  },
};
(async () => {
  await driver.ready;
  let failed = 0;
  for (const [name, run] of Object.entries(tests).filter(([name]) => !process.argv[2] || name.includes(process.argv[2]))) {
    try { await run(); process.stdout.write('ok - ' + name + '\n'); }
    catch (error) { failed++; process.stdout.write('NOT OK - ' + name + '\n  ' + String(error.message).split('\n').slice(0, 14).join('\n  ') + '\n'); }
  }
  driver.close();
  process.exit(failed ? 1 : 0);
})();
