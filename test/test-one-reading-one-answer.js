'use strict';
// One bank reading gives one answer, whatever day the page is opened, until a newer one comes (owner's decision of Dec 23, 2026).
// Real refresh path and page, an invented household. Payday Oct 16. Worked out by hand:
//   Oct 2 to 15: 2,400 - 1,300 mortgage - 155 bills - 60 cards - 790 Budget = 95. The reading of its last day cannot hold what is bought after it, so 95
//   stays until a reading from after that day. Then it counts what was really spent.
//   Oct 16 to 29, running: 3,100 - 45 bills - 790 Budget - 70 cards = 2,195. The minimums are 82, and 12 of them were paid in September.
//   Savings goals: trip 600, 130 spent, 470 left; gifts 400, 200 spent, 200 left.
// `node test/test-one-reading-one-answer.js [name of one case]`
const assert = require('node:assert/strict'), path = require('node:path');
const { H, at, rowsFor, identity } = require('./lib/refresh-household/scenario');
require('../scripts/scoped-card-admission'); // loaded before the first reading, as in a server that has been running
const driver = require('./lib/refresh-household/driver')(path.join(__dirname, '..'), { identity });
driver.setMap(H.accountMap);
const { loadStackPage } = require('./lib/budget-page-harness');
const ENDED = '2026-10-02', RUNNING = '2026-10-16', say = text => process.stdout.write(text + '\n');
const household = () => {
  const data = H.canonical();
  data.plan.commitments.forEach(row => { row.sinkingFund = true; });
  data.plan.cardPurchaseCoverage.payDownOnly = ['tdcc', 'triangle', 'mbna'];
  return data;
};
const two = (date, cents, out, into) => [{ acct: 'chequing-a', date, cents, cat: 'Transfer', ...out, from: at(date, 8) }, { cat: 'Transfer', ...into, date, cents: -cents, from: at(date, 8) }];
const minimum = (date, statement) => two(date, 1200, { payee: 'TR123 TFR-TO C/C', notes: `card payment: Triangle Mastercard\nminimum: Triangle Mastercard, ${statement} statement` },
  { acct: 'triangle', payee: 'PAYMENT - THANK YOU' });
const bought = (date, cents, more) => ({ acct: 'chequing-b', date, cents, from: at(date, 8), ...more });
const world = rowsFor({ drop: e => e.kind === 'cardpay' && e.econ.card === 'triangle' && e.rows[0].date < '2026-11-01',
  rows: () => [bought('2026-09-25', 82000), bought('2026-10-06', 50000), ...minimum('2026-09-19', '2026-08-14'), ...minimum('2026-09-24', '2026-09-14'),
    bought('2026-10-08', 13000, { cat: 'Misc', payee: 'Invented travel desk', tag: 801 }), bought('2026-10-09', 20000, { cat: 'Misc', payee: 'Invented gift shop', tag: 802 }),
    ...two('2026-10-02', 193600, { payee: 'AB987 TFR-TO 7000001' }, { acct: 'savings', payee: 'AB987 TFR-FR 7000002' })] });
const words = html => String(html || '').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
const buttons = page => Object.fromEntries([...page.blockHtml('timeline').matchAll(/data-stack-period="([\d-]+)"[\s\S]*?data-stack-chip-amount[^>]*>([^<]*)</g)].map(m => [m[1], m[2]]));

// Everything the page says: its head, every block, every period pressed, every card opened.
function everything(page) {
  const root = page.document.__root, said = {}, first = page.selectedKey();
  for (const hook of ['[data-stack-updated]', '[data-stack-refresh-status]', '[data-stack-period-head]', '[data-stack-cash-info]', '[data-stack-payday-marker]', '#stack-budget-today-evidence', '[data-stack-operating-cash]']) {
    const el = root.querySelector(hook);
    said[hook] = el ? (el.hidden ? 'hidden ' : '') + words(el.innerHTML || el.textContent) : 'none';
  }
  for (const key of page.periodKeys()) {
    page.selectPeriod(key);
    const html = ['timeline', 'waterfall', 'cards', 'credit'].map(name => page.blockHtml(name)).join('\n');
    said[key] = words(html);
    for (const [, item] of html.matchAll(/data-stack-sheet="([^"]+)"/g)) said[key + ' ' + item] = words(page.sandbox.StackSheet.html(page.context(), item));
  }
  page.selectPeriod(first);
  // A dated picture says so in the two words it has today; nothing else may differ.
  return Object.fromEntries(Object.entries(said).map(([key, text]) => [key, text.replace('dated balance', 'current balance').replace(/(Bank reading \w+ \d+ \$[\d,.]+) now/, '$1')]));
}
// `bank`'s reading of 8 in the evening, opened on `day`.
async function evening(session, bank, day, { rows = world, hour = 20, mode = 'ok' } = {}) {
  const { data } = await session.refresh(household(), H.iso(at(day, 12)), H.snapshot(rows, at(bank, hour)), mode);
  return { data, page: await loadStackPage({ data }) };
}
const session = async () => { const s = driver.session(); s.saving = false; await evening(s, '2026-09-27', '2026-09-28'); return s; };

const CASES = {
  async 'the last day has unread purchases'() {
    // The 10 a.m. reading has $500 spent and shows $95 after the $790 Budget reserve.
    // Another $50 is bought at 6 p.m. The true close is $385 - $50 = $335.
    const rows = [...world, { id: 9900, ...bought('2026-10-15', 5000), from: at('2026-10-15', 18),
      cat: 'Groceries', payee: 'Invented late grocer' }];
    const observed = [];
    const inspect = page => {
      const chip = buttons(page)[ENDED];
      page.selectPeriod(ENDED);
      const waterfall = words(page.blockHtml('waterfall'));
      return [chip, waterfall.match(/Budget (\$[\d,.]+)/)?.[1], waterfall.match(/Surplus after deductions (\+\$[\d,.]+)/)?.[1]];
    };
    for (let opening = 0; opening < 2; opening++) {
      const s = await session();
      const previous = await evening(s, '2026-10-15', '2026-10-15', { rows, hour: 10 });
      assert.equal(buttons(previous.page)[ENDED], '+$95');
      for (const day of ['2026-10-16', '2026-10-17']) {
        const { page } = await evening(s, '2026-10-15', day, { rows, hour: 10 });
        observed.push([day, inspect(page)]);
      }
      const current = await evening(s, '2026-10-19', '2026-10-19', { rows, hour: 10 });
      const held = await evening(s, '2026-10-19', '2026-10-20', { rows, hour: 10, mode: 'down' });
      const skippedSession = await session();
      await evening(skippedSession, '2026-10-15', '2026-10-15', { rows, hour: 10 });
      const skipped = await evening(skippedSession, '2026-10-15', '2026-10-30', { rows, hour: 10 });
      observed.push(['fresh', inspect(current.page)], ['held after the end', inspect(held.page)], ['two paydays later', inspect(skipped.page)]);
    }
    const wanted = [['2026-10-16', ['+$95', '$790', '+$95']], ['2026-10-17', ['+$95', '$790', '+$95']],
      ['fresh', ['+$335', '$550', '+$335']], ['held after the end', ['+$335', '$550', '+$335']],
      ['two paydays later', ['+$95', '$790', '+$95']]];
    assert.equal(JSON.stringify(observed), JSON.stringify([...wanted, ...wanted]), 'chip, Budget and waterfall Surplus on two fresh starts');
  },
  async 'a payday has passed'() {
    const s = await session(), payday = await evening(s, '2026-10-15', '2026-10-16');
    assert.equal(payday.data.liveOverlay.retainedRefresh, undefined, 'on the payday the reading is still current');
    const first = everything(payday.page);
    for (const day of ['2026-10-16', '2026-10-17', '2026-10-18', '2026-10-19', '2026-10-29']) {
      const { data, page } = day === '2026-10-16' ? payday : await evening(s, '2026-10-15', day), shown = buttons(page);
      if (day !== '2026-10-16') assert.equal(data.liveOverlay.retainedRefresh.attempt.qualified, false, day + ': dated, never current');
      assert.equal(page.selectedKey(), RUNNING, day);
      // 385 before: the Budget stays set aside until a reading from after the last day, tech lead's ruling of Dec 27, 2026 (#2488, comment 8124784625).
      assert.deepEqual([shown[ENDED], shown[RUNNING]], ['+$95', '+$2,195'], day);
      const said = everything(page);
      assert.match(said[RUNNING], /Credit \$0 \/ \$70 .*Surplus after deductions \+\$2,195/, day);
      assert.match(said[RUNNING + ' savings:commitment:trip'], /Goal \$600 Funded \$600 Spent \$130 Remaining \$470/, day);
      assert.match(said[RUNNING + ' savings:commitment:gifts'], /Goal \$400 Funded \$400 Spent \$200 Remaining \$200/, day);
      assert.deepEqual(said, first, day + ': the whole page as on the payday');
    }
  },
  // Nobody looked for a week: the first look, and a later one while the bank does not answer, print what the day after payday would have. The
  // pay of Oct 16 is not in that reading, and it is not counted as missing.
  async 'first looked at a week later'() {
    const s = await session(), first = await evening(s, '2026-10-15', '2026-10-22');
    const { data } = await s.refresh(household(), H.iso(at('2026-10-26', 12)), H.snapshot(world, at('2026-10-15', 20)), 'down');
    for (const [what, page] of [['the first look', first.page], ['later, the bank down', await loadStackPage({ data })]]) {
      assert.equal(page.selectedKey(), RUNNING, what);
      assert.match(words(page.blockHtml('waterfall')), /Total income \$3,100 .*Surplus after deductions \+\$2,195/, what);
      // 385 before; the same ruling (#2488, comment 8124784625).
      assert.deepEqual([buttons(page)[ENDED], buttons(page)[RUNNING]], ['+$95', '+$2,195'], what);
    }
  },
  // A page left open over the payday moves on to the new period, unless the household had chosen another one.
  async 'a page left open'() {
    const s = await session(), { page } = await evening(s, '2026-10-14', '2026-10-15'), later = await evening(s, '2026-10-15', '2026-10-17');
    assert.equal(page.selectedKey(), ENDED);
    // The status answer of the real server for a dated result: shown, never qualified.
    let answer = null;
    const headers = { get: name => ({ 'X-Atlas-Observation-Qualified': 'false', 'X-Atlas-Refresh-State': 'display-only' })[name] ?? null };
    Object.defineProperty(page.sandbox, 'fetch', { configurable: true, get: () => answer,
      set(real) { answer = url => real(url).then(reply => (String(url).includes('refresh=status') ? { ...reply, headers } : reply)); } });
    await page.refreshInPlace(later.data);
    // 385 before; the same ruling (#2488, comment 8124784625).
    assert.equal(page.selectedKey(), RUNNING); assert.equal(buttons(page)[ENDED], '+$95');
  },
  // The reading of Oct 14 cannot finish the old period, a day of it is unread. Both buttons keep what that reading showed.
  async 'a reading older than the last day'() {
    const s = await session(), before = buttons((await evening(s, '2026-10-14', '2026-10-15')).page);
    assert.deepEqual([before[ENDED], before[RUNNING]], ['+$95', '+$2,195'], 'while the old period runs');
    for (const day of ['2026-10-16', '2026-10-17', '2026-10-22']) {
      const { page } = await evening(s, '2026-10-14', day);
      assert.equal(page.selectedKey(), RUNNING, day); assert.deepEqual(buttons(page), before, day);
      assert.match(words(page.blockHtml('waterfall')), /Surplus after deductions \+\$2,195/, day);
    }
  },
};
(async () => {
  await driver.ready;
  const log = console.log, err = console.error; console.log = console.error = () => {};
  let run = 0;
  for (const [name, test] of Object.entries(CASES)) {
    if (process.argv[2] && process.argv[2] !== name) continue;
    run++;
    try { await test(); say('PASS ' + name); } catch (error) { process.exitCode = 1; say('FAIL ' + name + ': ' + error.message.split('\n').slice(0, 12).join(' / ')); }
  }
  console.log = log; console.error = err;
  assert.ok(run, 'a case by that name');
  driver.close(); process.exit(process.exitCode || 0);
})().catch(error => { process.stderr.write((error.stack || error) + '\n'); process.exit(1); });
