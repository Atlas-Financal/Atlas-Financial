'use strict';
// #2550 and the Bills case of #2494, through the real refresh and stack page.
// Dec 18–31: the bank's ending Bills balance agrees with the plan at $1,000.
// Dec 31 peers minus Dec 30 Bills is one day; Dec 31 minus Dec 28 is three.
// Surplus is 2,400 + 700 - 790 Budget - 45 bills - (12 + 10 + 60) minimums = 2,183.
const assert = require('node:assert/strict');
const path = require('node:path');
process.env.REFRESH_HOUSEHOLD_START = '2026-12-18';
const { H, at, rowsFor, identity } = require('./lib/refresh-household/scenario');
require('../scripts/scoped-card-admission');
const driver = require('./lib/refresh-household/driver')(path.join(__dirname, '..'), { identity });
const { loadStackPage, billsAccountFigureText, stripMarkup } = require('./lib/budget-page-harness');
driver.setMap(H.accountMap);

const today = '2026-12-31', yesterday = '2026-12-30';
const journal = rowsFor({ rows: () => [] });
const sync = day => at(day, 11);
const canonical = () => {
  const data = H.canonical();
  data.plan.startingCash.breakdown.find(row => row.id === 'chequing-a').value = 1000;
  return data;
};
// Exercise the publication boundary even though the provider rejects colliding account IDs upstream.
const observe = driver.Observer.observe;
let reconcile;
driver.Observer.observe = input => {
  const report = observe(input);
  const rows = report.reconciliation.rows;
  const index = rows.findIndex(row => row.canonicalTarget === 'cash:chequing-a' && !row.fact);
  if (reconcile) {
    assert.notEqual(index, -1, 'Bills reconciliation row');
    rows.splice(index, 1, ...reconcile(rows[index]));
  }
  return report;
};
const dateFields = (account, instant) => {
  account.balance_last_update = account.last_fetch = account.plaid_last_successful_update = instant;
};
async function reading(session, options = {}, day = today) {
  const rows = options.movement ? [...journal, { id: 9000, acct: 'chequing-a', date: today,
    cents: 100, cat: 'Groceries', payee: 'Invented market', from: at(today, 9) }] : journal;
  const payload = H.snapshot(rows, sync(day));
  const account = payload.accounts.find(row => row.id === H.ACCT['chequing-a']);
  account.balance = String(options.value ?? 1000);
  if (Object.hasOwn(options, 'date')) dateFields(account, options.date && /^\d{4}-\d\d-\d\d$/.test(options.date)
    ? H.iso(sync(options.date)) : options.date);
  if (options.missing) payload.accounts = payload.accounts.filter(row => row !== account);
  if (options.sourceDuplicate) payload.accounts.splice(options.reverse ? 0 : 1, 0,
    { ...account, balance: String(options.sourceDuplicate) });
  reconcile = options.reconcile;
  try {
    return await session.refresh(canonical(), H.iso(at(day, 12)), payload);
  } finally { reconcile = null; }
}

const stale = { date: yesterday };
const duplicate = (value, reverse) => row => {
  const pair = [row, { ...row, evidenceValue: value }];
  return reverse ? pair.reverse() : pair;
};
const cases = [
  ['same day', {}, '$1,000 now', 'Bank reading Dec 31'],
  ['one day behind', stale, '$1,000', 'Bank reading Dec 30'],
  ['conflict', { ...stale, reconcile: duplicate(999, false) }, '—'],
  ['conflict reversed', { ...stale, reconcile: duplicate(999, true) }, '—'],
  ['equal values', { ...stale, reconcile: duplicate(1000, false) }, '$1,000', 'Bank reading Dec 30'],
  ['equal values reversed', { ...stale, reconcile: duplicate(1000, true) }, '$1,000', 'Bank reading Dec 30'],
  ['duplicate provider ID', { ...stale, sourceDuplicate: 1000 }, '—'],
  ['duplicate provider ID reversed', { ...stale, sourceDuplicate: 1000, reverse: true }, '—'],
  ['no Bills row', { missing: true }, '—'],
  ['missing date', { date: null }, '—'],
  ['unreadable date', { date: 'invalid' }, '—'],
  ['plan mismatch', { ...stale, value: 999 }, '—'],
  ['later Bills movement', { ...stale, movement: true }, '—'],
  ['three days behind', { date: '2026-12-28' }, '—'],
];

async function show(result) {
  const { data } = result;
  const advice = driver.advise(data);
  const active = advice.payPeriodViews.find(view => view.role === 'active');
  const page = await loadStackPage({ data });
  const cards = page.blockHtml('cards');
  const root = page.document.getElementById('stack-root');
  const controls = root.querySelector('[data-stack-cash-info]').innerHTML;
  const panelId = /aria-controls="([^"]+)"/.exec(controls)?.[1];
  const panel = panelId && root.querySelector('#' + panelId).innerHTML;
  const money = /<details\b[^>]*data-payday-breakdown="Money available"[^>]*>[\s\S]*?<\/details>/.exec(panel || '')?.[0];
  const tile = /<details\b[^>]*\bdata-stack-card="billsacct"[^>]*>[\s\S]*?<\/details>/.exec(cards)?.[0];
  return {
    figure: billsAccountFigureText(cards), tile: stripMarkup(tile || ''),
    preserved: {
      otherCards: cards.replace(tile || '', ''), waterfall: page.blockHtml('waterfall'),
      timeline: page.blockHtml('timeline'), credit: page.blockHtml('credit'),
      surplus: active?.stackSummary?.surplus, available: active?.fromTodayFunding?.availableNow ?? null,
      money, saved: advice.payPeriodViews.filter(view => view.capturedClose),
      close: active?.billsAccountPeriodBalance, cohort: data.liveOverlay?.observedCash?.accounts,
    },
  };
}

(async () => {
  await driver.ready;
  // Warm the refresh worker before checking the first served result.
  await reading(driver.session());
  const baseline = process.argv.includes('--baseline');
  for (const [name, options, expected, date] of cases) {
    const result = await reading(driver.session(), options);
    const display = await show(result);
    if (baseline) process.stdout.write(JSON.stringify({ name, ...display }) + '\n');
    else {
      if (options.date === yesterday && !options.sourceDuplicate) {
        assert.equal(result.data.liveOverlay.applied, true, name + ': the partial refresh was served');
        assert.equal(display.preserved.cohort.some(row => row.id === 'chequing-a'), false, name + ': same-day cohort');
      }
      if (name === 'one day behind' || name === 'same day') {
        assert.equal(display.preserved.surplus?.amount, 2183, name + ': Surplus');
      }
      assert.equal(display.figure, expected, name);
      if (date) assert.ok(display.tile.includes(date), name + ': reading date');
      if (name === 'three days behind') assert.equal(result.data.liveOverlay.applied, false, name);
      console.log('PASS ' + name);
    }
  }
})().catch(error => { console.error(error); process.exitCode = 1; }).finally(() => driver.close());
