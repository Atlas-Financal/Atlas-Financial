'use strict';
// #2492: one card's feed stands still through the close. Real refresh and timed save over the invented refresh household.
// Hand sums (invented): without the hidden purchase the period is 1,948 Surplus / 820 spent; with the 64 it is 1,884 / 884.
const assert = require('node:assert/strict');
const path = require('node:path');
const { H, at, rowsFor, identity } = require('./lib/refresh-household/scenario');
require('../scripts/scoped-card-admission');
const driver = require('./lib/refresh-household/driver')(path.join(__dirname, '..'), { identity });
driver.setMap(H.accountMap);

const PERIOD = { start: '2026-09-18', end: '2026-10-01' };
const purchase = (id, acct, date, amount, extras) => ({
  id, acct, date, cents: amount * 100, from: at(date, 8), payee: 'Invented purchase', ...extras,
});
const base = [
  purchase(9101, 'chequing-b', '2026-09-25', 500),
  purchase(9102, 'chequing-b', '2026-09-26', 200),
  purchase(9103, 'travelvisa', '2026-09-22', 120),
];
// Made September 29; the still feed hands it over only when it comes back.
const hidden = back => purchase(9110, 'travelvisa', '2026-09-29', 64, { from: at(back, 7) });
const WITHOUT = [1948, 820, 'complete-at-capture'];
const WITH = [1884, 884, 'complete-at-capture'];
const WAITS = 'history-closing-incomplete';
const STILL = ['2026-09-25', 12];
const still = (...cards) => Object.fromEntries(cards.map(card => [card, STILL]));
const writers = ['refresh', 'timer'];

// feeds: account -> [date, hour] the bank last answered for it; null: an account with no feed at all.
function household(rows, { unused = [], status = {} } = {}) {
  const all = rowsFor({ rows: () => rows }).filter(row => !unused.includes(row.acct));
  const session = driver.session();
  function inputs(date, hour, feeds = {}) {
    const t = at(date, hour);
    const snapshot = H.snapshot(all, t - 600000);
    for (const [acct, stamp] of Object.entries(feeds)) {
      const row = snapshot.accounts.find(account => account.id === H.ACCT[acct]);
      if (stamp) row.last_fetch = row.plaid_last_successful_update = H.iso(at(...stamp));
      else { delete row.last_fetch; delete row.plaid_last_successful_update; }
    }
    for (const [acct, word] of Object.entries(status)) snapshot.accounts.find(account => account.id === H.ACCT[acct]).status = word;
    return [H.canonical(), H.iso(t), snapshot];
  }
  async function save(writer, date, hour, feeds) {
    if (writer === 'timer') return session.timed(...inputs(date, hour, feeds), PERIOD);
    return (await session.refresh(...inputs(date, hour, feeds), 'ok', true)).cap.map(row => row.closing).join();
  }
  const saved = () => session.rows.map(row => JSON.parse(row.record).content)
    .filter(row => row.kind === 'closing' && row.period.start === PERIOD.start)
    .map(row => [row.publication.closeStackSurplus.amount,
      row.publication.householdBudget.reduce((sum, item) => sum + (item.spent || 0), 0), row.closingState]);
  async function open(feeds) {
    await session.refresh(...inputs('2026-10-01', 20, feeds), 'ok', false);
    await session.refresh(...inputs('2026-10-01', 21, feeds), 'ok', false);
    session.restart();
  }
  return { open, save, saved, restart: () => session.restart() };
}

async function expect(s, writer, date, hour, feeds, want) {
  const got = await s.save(writer, date, hour, feeds);
  if (!want) { assert.equal(got, WAITS, date + ' waits'); assert.deepEqual(s.saved(), [], date + ' saved nothing'); return; }
  assert.equal(got, 'appended', date);
  assert.deepEqual(s.saved(), [want], date);
}

const cases = {
  async 'still through the close, back on the fourth day: waits, then saves with the purchase'() {
    for (const writer of writers) {
      const s = household([...base, hidden('2026-10-05')]);
      await s.open(still('travelvisa'));
      await expect(s, writer, '2026-10-02', 12.1, still('travelvisa'), null);
      s.restart();
      await expect(s, writer, '2026-10-04', 12.1, still('travelvisa'), null);
      await expect(s, writer, '2026-10-05', 12.1, {}, WITH);
    }
  },
  async 'back on day two: saves that day with the purchase'() {
    for (const writer of writers) {
      const s = household([...base, hidden('2026-10-03')]);
      await s.open(still('travelvisa'));
      await expect(s, writer, '2026-10-02', 12.1, still('travelvisa'), null);
      await expect(s, writer, '2026-10-03', 12.1, {}, WITH);
    }
  },
  async 'still past the three days: saves as before, without the purchase (named limit)'() {
    for (const writer of writers) {
      const s = household([...base, hidden('2026-10-09')]);
      await s.open(still('travelvisa'));
      await expect(s, writer, '2026-10-04', 12.1, still('travelvisa'), null);
      await expect(s, writer, '2026-10-05', 12.1, still('travelvisa'), WITHOUT);
    }
  },
  async 'two still cards: both must answer'() {
    for (const writer of writers) {
      const s = household([...base, purchase(9120, 'cashback', '2026-09-23', 0.01), hidden('2026-10-03')]);
      await s.open(still('travelvisa', 'cashback'));
      await expect(s, writer, '2026-10-02', 12.1, still('travelvisa', 'cashback'), null);
      await expect(s, writer, '2026-10-03', 12.1, still('cashback'), null);
      await expect(s, writer, '2026-10-04', 12.1, {}, [1883.99, 884.01, 'complete-at-capture']);
    }
  },
  // A wait must never cost a purchase: a pending one can post after payday, dated in the next period and unlinked.
  async 'a last-day pending purchase that re-posts unlinked: no wait, saved as before with it'() {
    const pend = purchase(9301, 'chequing-b', '2026-10-01', 80, { pending: true, plaid: 'H9', until: at('2026-10-02', 13) });
    const post = purchase(9302, 'chequing-b', '2026-10-02', 80, { from: at('2026-10-03', 8), plaid: 'S9' });
    for (const writer of writers) {
      const s = household([...base, pend, post]);
      await s.open(still('travelvisa'));
      await expect(s, writer, '2026-10-02', 12.1, still('travelvisa'), [1868, 900, 'complete-at-capture']);
    }
  },
  // Main does not count a pending refund in a saved period: it saves 1,948 on payday. No wait here either, so the same.
  async 'a last-day pending refund that re-posts unlinked: no wait, saved as main saves it'() {
    const pend = purchase(9304, 'chequing-b', '2026-10-01', -80, { pending: true, plaid: 'H7', until: at('2026-10-02', 13) });
    const post = purchase(9305, 'chequing-b', '2026-10-02', -80, { from: at('2026-10-03', 8), plaid: 'S7' });
    for (const writer of writers) {
      const s = household([...base, pend, post]);
      await s.open(still('travelvisa'));
      await expect(s, writer, '2026-10-02', 12.1, still('travelvisa'), WITHOUT);
    }
  },
  async 'a pending purchase that shows up during the wait ends it, and is saved'() {
    const pend = purchase(9303, 'chequing-b', '2026-10-01', 80, { pending: true, plaid: 'H8', from: at('2026-10-03', 8) });
    for (const writer of writers) {
      const s = household([...base, pend]);
      await s.open(still('travelvisa'));
      await expect(s, writer, '2026-10-02', 12.1, still('travelvisa'), null);
      await expect(s, writer, '2026-10-03', 12.1, still('travelvisa'), [1868, 900, 'complete-at-capture']);
    }
  },
  async 'a still card nobody used in this period or the one before holds nothing'() {
    for (const writer of writers) {
      const s = household(base, { unused: ['tdcc'] });
      await s.open(still('tdcc'));
      await expect(s, writer, '2026-10-02', 12.1, still('tdcc'), WITHOUT);
    }
  },
  async 'a card with no feed at all holds nothing'() {
    for (const writer of writers) {
      const s = household(base);
      await s.open({ travelvisa: null });
      await expect(s, writer, '2026-10-02', 12.1, { travelvisa: null }, WITHOUT);
    }
  },
  async 'a card that answered on the period\'s last day holds nothing'() {
    for (const writer of writers) {
      const s = household(base);
      const feeds = { travelvisa: ['2026-10-01', 9] };
      await s.open(feeds);
      await expect(s, writer, '2026-10-02', 12.1, feeds, WITHOUT);
    }
  },
  async 'every feed current: saves on payday as before'() {
    for (const writer of writers) {
      const s = household(base);
      await s.open({});
      await expect(s, writer, '2026-10-02', 12.1, {}, WITHOUT);
    }
  },
};

(async () => {
  await driver.ready;
  let failed = 0;
  for (const [name, test] of Object.entries(cases).filter(([name]) => !process.argv[2] || name.includes(process.argv[2]))) {
    try { await test(); console.log('PASS ' + name); }
    catch (error) { failed++; console.error('FAIL ' + name + '\n  ' + error.message.split('\n').slice(0, 12).join('\n  ')); }
  }
  driver.close();
  process.exitCode = failed ? 1 : 0;
})().catch(error => { driver.close(); console.error(error.stack); process.exitCode = 1; });
