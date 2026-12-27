'use strict';
// A period's button keeps the figure the last bank reading gave it, however many paydays pass without a new one (#2565): the period that runs
// now, those that ended since and those to come. A saved close wins. A period no reading has reached shows the plan's figure while the plan still
// has all of its pay, and a dash after that (tech lead, Dec 27, 2026, #2488 comment 8125434286).
// Real refresh path, archive and page, an invented household. By hand, income - bills - mortgage - Budget - cards:
//   Oct 2: 2,400 - 155 - 1,300 - 790 - 60 = 95       Oct 16: 3,100 - 45 - 0 - 790 - 70 = 2,195   Oct 30: 2,400 - 205 - 1,300 - 790 - 60 = 45
//   Nov 13: 3,100 - 200 - 0 - 790 - 82 = 2,028      Nov 27: 2,400 - 205 - 1,300 - 790 - 45 = 60   Dec 11: 3,100 - 155 - 0 - 790 - 82 = 2,073
//   Never in a reading: Dec 25 2,400 - 205 - 1,300 - 790 - 60 = 45. Jan 8 has two pays: 2,400 + 700 - 155 - 0 - 790 - 72 = 2,083.
//   The plan alone, read a few days later, has lost a pay: on Nov 8 that of Oct 30, 45 - 2,400 = -2,355; on Jan 14 one of two, and it counts neither, 2,083 - 3,100 = -1,017.
//   Saved after a reading of Oct 19, with 500 really spent: Oct 2 is 2,400 - 155 - 1,300 - 500 - 60 = 385.
// `node test/test-buttons-keep-last-reading.js [name of one case]`
const assert = require('node:assert/strict'), path = require('node:path');
const { H, at, rowsFor, identity } = require('./lib/refresh-household/scenario');
require('../scripts/scoped-card-admission'); // loaded before the first reading, as in a server that has been running
const driver = require('./lib/refresh-household/driver')(path.join(__dirname, '..'), { identity });
driver.setMap(H.accountMap);
const { loadStackPage } = require('./lib/budget-page-harness');
const say = text => process.stdout.write(text + '\n');
const household = () => {
  const data = H.canonical();
  data.plan.commitments.forEach(row => { row.sinkingFund = true; });
  data.plan.cardPurchaseCoverage.payDownOnly = H.CARDS.slice(2);
  return data;
};
const two = (date, cents, out, into) => [{ acct: 'chequing-a', date, cents, cat: 'Transfer', ...out, from: at(date, 8) }, { cat: 'Transfer', ...into, date, cents: -cents, from: at(date, 8) }];
const CARD = H.CARDS[3], CARDNAME = H.CARDNAME[CARD]; // the invented household's own card
const minimum = (date, statement) => two(date, 1200, { payee: 'TR123 TFR-TO C/C', notes: `card payment: ${CARDNAME}\nminimum: ${CARDNAME}, ${statement} statement` },
  { acct: CARD, payee: 'PAYMENT - THANK YOU' });
const bought = (date, cents, more) => ({ acct: 'chequing-b', date, cents, from: at(date, 8), ...more });
const world = rowsFor({ drop: e => e.kind === 'cardpay' && e.econ.card === CARD && e.rows[0].date < '2026-11-01',
  rows: () => [bought('2026-09-25', 82000), bought('2026-10-06', 50000), ...minimum('2026-09-19', '2026-08-14'), ...minimum('2026-09-24', '2026-09-14'),
    bought('2026-10-08', 13000, { cat: 'Misc', payee: 'Invented travel desk', tag: 801 }), bought('2026-10-09', 20000, { cat: 'Misc', payee: 'Invented gift shop', tag: 802 }),
    ...two('2026-10-02', 193600, { payee: 'AB987 TFR-TO 7000001' }, { acct: 'savings', payee: 'AB987 TFR-FR 7000002' })] });
const BALANCE = new RegExp('Invented ' + H.CARDS[0] + ' \\$875 ');
const words = html => String(html || '').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
const buttons = page => Object.fromEntries([...page.blockHtml('timeline').matchAll(/data-stack-period="([\d-]+)"[\s\S]*?data-stack-chip-amount[^>]*>([^<]*)</g)].map(m => [m[1], m[2]]));
const since = (shown, start) => Object.fromEntries(Object.entries(shown).filter(([key]) => key >= start));

const OCT2 = '2026-10-02', OCT16 = '2026-10-16', DASH = '\u2014';
const HAND = { [OCT2]: '+$95', [OCT16]: '+$2,195', '2026-10-30': '+$45', '2026-11-13': '+$2,028', '2026-11-27': '+$60', '2026-12-11': '+$2,073' };
const LINES = { [OCT16]: [3100, 45, 0, 790, 70], '2026-10-30': [2400, 205, 1300, 790, 60], '2026-11-13': [3100, 200, 0, 790, 82] };
const OF_TODAY = ['fromTodayFunding', 'paydaySweep', 'opening', 'currentBalance', 'liveCurrentBalance', 'balanceAfterDeductions', 'leftover'];
const read = (bank, hour = 20) => H.snapshot(world, at(bank, hour));
async function session(saving = false) {
  const s = driver.session(); s.saving = false;
  await s.refresh(household(), H.iso(at('2026-09-28', 12)), read('2026-09-27'));
  s.saving = saving;
  return s;
}
// The page opened on `day`. 'down': the bank does not answer.
async function open(s, day, reading, mode = 'down', hour = 12) {
  const { data } = await s.refresh(household(), H.iso(at(day, hour)), reading, mode);
  return { data, page: await loadStackPage({ data }) };
}

const CASES = {
  async 'one to six paydays without a reading'() {
    const s = await session(), reading = read('2026-10-12'), first = (await open(s, '2026-10-12', reading, 'ok', 21)).page;
    assert.deepEqual(since(buttons(first), OCT2), HAND, 'what the reading itself shows');
    for (const [day, now] of [['2026-10-25', OCT16], ['2026-10-30', '2026-10-30'], ['2026-11-08', '2026-10-30'], ['2026-11-14', '2026-11-13']]) {
      const { data, page } = await open(s, day, reading);
      assert.equal(page.status(), 'rendered', day);
      assert.equal(data.liveOverlay.retainedRefresh.attempt.qualified, false, day);
      assert.equal(page.selectedKey(), now, day);
      assert.deepEqual(since(buttons(page), OCT2), HAND, day);
      const views = page.context().recommendation.payPeriodViews, running = views.find(view => view.start === now), { surplus } = running.stackSummary;
      assert.equal(views.filter(view => view.role === 'active').length, 1, day);
      assert.ok(!Number.isFinite(running.fromTodayFunding?.availableNow), day + ': nothing is available now');
      assert.deepEqual(OF_TODAY.filter(key => running[key] != null), [], day + ': the running period owns no cash of the old reading');
      for (const view of views.filter(view => view.start >= OCT2 && view.start < now)) {
        assert.equal(view.timelineRole, 'past', day + ' ' + view.start);
        assert.deepEqual(OF_TODAY.slice(0, 5).filter(key => view[key] != null), [], day + ' ' + view.start + ': nor one that ended');
      }
      const box = words(page.blockHtml('waterfall')), cards = words(page.blockHtml('cards')), credit = words(page.blockHtml('credit'));
      assert.match(cards, /Savings (Balance )?\$5,436/, day + ': the savings goals stay on the page');
      assert.match(credit, BALANCE, day + ': and the balance of a card');
      const { terms } = surplus, [income, bills, mortgage, budget, minimums] = LINES[now];
      assert.deepEqual([terms.income, terms.bills, terms.mortgage, terms.household, terms.credit], LINES[now], day);
      assert.equal(surplus.amount, income - bills - mortgage - budget - minimums, day + ': the lines give the Surplus');
      assert.match(box, new RegExp('Surplus after deductions ' + HAND[now].replace(/[+$]/g, '\\$&') + '(?!\\d)'), day);
      assert.match(credit, new RegExp('Credit paid back / spent this pay period \\$0 / \\$' + minimums + ' '), day + ': the minimums still due');
      page.selectPeriod(OCT16); // the period in between, or the running one: its lines are there and add up
      assert.match(words(page.blockHtml('waterfall')), /Total income \$3,100 .*Surplus after deductions \+\$2,195/, day);
      page.selectPeriod(now);
    }
  },
  // The plan alone, with every pay of the period in it, or no sum. Its scheduled lines stand either way.
  async 'a period no reading has reached'() {
    const s = await session(), reading = read('2026-10-12');
    await open(s, '2026-10-12', reading, 'ok', 21);
    for (const [day, now, amount, income, lines] of [['2026-12-26', '2026-12-25', '+$45', '$2,400', 'Bills \\$205 \u2212 Budget \\$790 \u2212 Mortgage \\$1,300'],
      ['2026-12-31', '2026-12-25', DASH, '', 'Bills \\$205 \u2212 Budget \\$790 \u2212 Mortgage \\$1,300'],
      ['2027-01-09', '2027-01-08', '+$2,083', '$3,100', 'Bills \\$155 \u2212 Budget \\$790 \u2212 Mortgage \\$0'],
      ['2027-01-14', '2027-01-08', DASH, '', 'Bills \\$155 \u2212 Budget \\$790 \u2212 Mortgage \\$0']]) {
      const { page } = await open(s, day, reading), escape = text => text.replace(/[+$]/g, '\\$&');
      assert.equal(page.selectedKey(), now, day);
      assert.deepEqual(since(buttons(page), OCT2), { ...since(HAND, OCT2), [now]: amount }, day);
      assert.match(words(page.blockHtml('waterfall')), new RegExp('Total income ' + escape(income) + ' ?\u2212 ' + lines + ' .*Surplus after deductions ' + escape(amount)), day);
      assert.match(words(page.blockHtml('cards')), /Savings (Balance )?\$5,436/, day + ': the savings goals stay on the page');
      assert.match(words(page.blockHtml('credit')), BALANCE, day + ': and the balance of a card');
    }
  },
  // The reading of a period's last day has shown the next one from its first day. Those figures stay when that one ends too.
  // (Which figure the ended Oct 2 to 15 has in between is #2560.)
  async 'a reading of the last day'() {
    const s = await session(), reading = read('2026-10-15');
    await open(s, '2026-10-15', reading, 'ok', 21);
    const before = since(buttons((await open(s, '2026-10-25', reading)).page), OCT16);
    assert.deepEqual(before, since(HAND, OCT16));
    for (const [day, now] of [['2026-10-30', '2026-10-30'], ['2026-11-08', '2026-10-30'], ['2026-11-14', '2026-11-13']]) {
      const { page } = await open(s, day, reading);
      assert.equal(page.selectedKey(), now, day);
      assert.deepEqual(since(buttons(page), OCT16), before, day);
      assert.equal(buttons(page)[OCT2], '+$95', day + ': as it ran, its Budget still set aside');
    }
  },
  // The timer saved Oct 2 to 15 from its own reading, after the last picture the page has.
  async 'a saved close wins'() {
    const s = await session(true), reading = read('2026-10-12');
    await open(s, '2026-10-12', reading, 'ok', 21);
    assert.equal(buttons((await open(s, '2026-10-18', reading)).page)[OCT2], '+$95', 'not saved yet');
    const closing = await s.timed(household(), H.iso(at('2026-10-19', 21)), read('2026-10-19'), { start: OCT2, end: '2026-10-15' });
    assert.equal(closing, 'appended', 'the timer saved it');
    for (const [day, now] of [['2026-10-20', OCT16], ['2026-10-31', '2026-10-30'], ['2026-11-14', '2026-11-13']]) {
      const { data, page } = await open(s, day, reading);
      assert.ok(data.periodHistory?.some(row => row.content.kind === 'closing' && row.content.period.start === OCT2), day + ': the archive has it');
      assert.equal(data.meta.asOf, '2026-10-12', day);
      assert.equal(page.selectedKey(), now, day);
      assert.deepEqual(since(buttons(page), OCT2), { ...HAND, [OCT2]: '+$385' }, day);
      page.selectPeriod(OCT2);
      assert.match(words(page.blockHtml('waterfall')), /Surplus after deductions \+\$385/, day);
    }
  },
  // A new reading takes over again.
  async 'the bank is back'() {
    const s = await session(), reading = read('2026-10-12');
    await open(s, '2026-10-12', reading, 'ok', 21);
    await open(s, '2026-11-02', reading);
    const { data, page } = await open(s, '2026-11-02', read('2026-11-02'), 'ok', 21);
    assert.equal(data.liveOverlay.retainedRefresh, undefined);
    assert.equal(page.selectedKey(), '2026-10-30');
    assert.equal(page.context().recommendation.payPeriodViews.find(view => view.role === 'active').start, '2026-10-30');
    assert.equal(page.status(), 'rendered');
  },
};
(async () => {
  await driver.ready;
  const log = console.log, err = console.error; console.log = console.error = () => {};
  let run = 0;
  for (const [name, test] of Object.entries(CASES)) {
    if (process.argv[2] && process.argv[2] !== name) continue;
    run++;
    try { await test(); say('PASS ' + name); } catch (error) { process.exitCode = 1; say('FAIL ' + name + ': ' + error.message.split('\n').slice(0, 30).join(' / ')); }
  }
  console.log = log; console.error = err;
  assert.ok(run, 'a case by that name');
  driver.close(); process.exit(process.exitCode || 0);
})().catch(error => { process.stderr.write((error.stack || error) + '\n'); process.exit(1); });
