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
const PAYEE = { triangle: 'CAN TIRE MC', mbna: 'MBNA MASTERCARD' }, SORTED = { triangle: 'Minimum payment - Triangle Mastercard', mbna: 'Minimum payment - Amazon Mastercard' };
for (const [card, payeePattern] of Object.entries(PAYEE)) identity.rules.push({ eventId: card + '-min', payeePattern, atlasAccountId: 'chequing-a',
  direction: 'debit', postingDateRule: 'covers-statement-cycle-or-latest-due', settlesWhen: 'amount-at-least' });
const driver = require('./lib/refresh-household/driver')(path.join(__dirname, '..'), { identity });
driver.setMap(H.accountMap);
Object.values(SORTED).forEach((name, i) => {
  H.CATS[name] = 520 + i;
  H.snapshot([], 0).categories.push({ id: 520 + i, name, is_income: false, exclude_from_totals: true, exclude_from_budget: true });
});
// Triangle's minimum is due on the 1st (the last day, Oct 1), or on another day of the month where a case says so.
const household = (due = 1) => {
  const data = H.canonical();
  data.plan.cardPurchaseCoverage.payDownOnly = ['tdcc', 'triangle', 'mbna'];
  data.plan.obligations.find(row => row.id === 'triangle-min').day = due;
  return data;
};

const PERIOD = { start: '2026-09-18', end: '2026-10-01' }, LAST = PERIOD.end;
const sent = (date, cents, more) => ({ acct: 'chequing-a', date, cents, cat: SORTED.triangle, payee: PAYEE.triangle, from: at(date, 8), ...more });
const got = (date, cents, more) => ({ acct: 'triangle', date, cents: -cents, cat: 'Transfer', payee: 'PAYMENT - THANK YOU', from: at(date, 8), ...more });
const amazon = [sent('2026-09-24', 1000, { cat: SORTED.mbna, payee: PAYEE.mbna }), got('2026-09-24', 1000, { acct: 'mbna' })];
const back = (date, cents) => [{ acct: 'chequing-a', date, cents: -cents, cat: 'Transfer', payee: 'Returned transfer to card', notes: 'card payment: Triangle Mastercard', from: at(date, 8) },
  { acct: 'triangle', date, cents, cat: 'Transfer', payee: 'PAYMENT REVERSED', from: at(date, 8) }];

// The household lives the last evening, then `days` of the next period. What each save answers, and the close it wrote.
async function live(rows, { days = ['2026-10-02', '2026-10-05'], own = ['triangle'], period = PERIOD, evening = LAST, due } = {}) {
  const world = rowsFor({ drop: e => e.kind === 'cardpay' && own.includes(e.econ.card),
    rows: () => [{ acct: 'chequing-b', date: '2026-09-25', cents: 82000, from: at('2026-09-25', 8) }, ...rows] });
  const [pressed, timed] = [driver.session(), driver.session()], answers = [[], []], pages = [], next = [];
  timed.saving = false;
  const step = (day, hour) => [H.iso(at(day, hour)), H.snapshot(world, at(day, hour) - 600000)];
  for (const session of [pressed, timed]) await session.refresh(household(due), ...step(evening, 21));
  for (const day of days) {
    const r = await pressed.refresh(household(due), ...step(day, 12));
    answers[0].push(r.cap.map(c => c.closing).join());
    const page = reading(r.data, driver.advise(r.data));
    pages.push(page.period(period.start).surplus);
    next.push(page.surplus);
    answers[1].push(await timed.timed(household(due), ...step(day, 8), period));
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
    const r = await never([sent(EARLY, 1200), got(EARLY, 1200), ...back('2026-09-30', 1200)], 1948);
    assert.deepEqual(r.closes, [[], []], 'the minimum is unpaid again: not known as paid');
    const later = await live([sent(EARLY, 1200), got(EARLY, 1200), ...back('2026-10-06', 1200)], { days: ['2026-10-02', '2026-10-07'] });
    assert.deepEqual([later.closes, later.pages], [[[1948], [1948]], [1948, 1948]]);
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
