'use strict';
// British Columbia stays seven hours behind UTC in winter. A phone whose time tables are older goes back an hour in November; the page must read
// the same on it as on any other phone (#2562). The served answers are the real server's; only the phone's own tables are old. Invented household:
//   Payday Nov 13, 2026. Its midnight is 07:00Z; by the old tables 07:00Z to 08:00Z is still Nov 12.
//   Nov 13 to 26, by hand: income 3,100 - bills 200 - Budget 790 - card minimums 82 = 2,028.
// `node test/test-old-phone-clock.js [name of one case]`
const assert = require('node:assert/strict'), path = require('node:path'), vm = require('node:vm');
const { H, rowsFor, identity } = require('./lib/refresh-household/scenario');
require('../scripts/scoped-card-admission'); // loaded before the first reading, as in a server that has been running
const driver = require('./lib/refresh-household/driver')(path.join(__dirname, '..'), { identity });
driver.setMap(H.accountMap);
const { loadStackPage } = require('./lib/budget-page-harness');
const Forecast = require('../public/forecast');
const { input, START, END } = require('./fixtures/private-period-history-input');
const say = text => process.stdout.write(text + '\n');
const words = html => String(html || '').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();

// The old rule: back to eight hours from the first Sunday of November, 2 a.m., to the second Sunday of March.
const Real = Intl.DateTimeFormat;
const sunday = (year, month, nth, hour) => { const first = new Date(Date.UTC(year, month, 1)); return Date.UTC(year, month, 1 + (7 - first.getUTCDay()) % 7 + 7 * (nth - 1), hour); };
const wasWinter = at => { const year = new Date(at).getUTCFullYear(); return +at < sunday(year, 2, 2, 10) || +at >= sunday(year, 10, 1, 9); };
const oldTables = Object.assign(Object.create(Intl), { DateTimeFormat: function (locale, options = {}) {
  const now = new Real(locale, options);
  if (options.timeZone !== 'America/Vancouver') return now;
  const then = new Real(locale, { ...options, timeZone: 'Etc/GMT+8' }), pick = at => (wasWinter(+(at ?? new Date())) ? then : now);
  return { format: at => pick(at).format(at), formatToParts: at => pick(at).formatToParts(at), resolvedOptions: () => now.resolvedOptions() };
} });
const OLD = { Intl: oldTables };

// What the page says: its date, its head, every period with its cards. The name of the zone, in the hidden header line, is left out.
function everything(page) {
  const root = page.document.__root, first = page.selectedKey(), said = { opened: first };
  said.updated = root.querySelector('[data-stack-updated]').textContent;
  said.header = page.document.getElementById('asof').textContent.replace(/ (PST|PDT|GMT[+-]\d+)\b/, '');
  for (const key of page.periodKeys()) {
    page.selectPeriod(key);
    said[key] = [words(root.querySelector('[data-stack-period-head]').innerHTML), ...['timeline', 'waterfall', 'cards', 'credit'].map(name => words(page.blockHtml(name)))].join(' # ');
  }
  page.selectPeriod(first);
  return said;
}
const world = rowsFor({ rows: () => [] });
const reading = iso => H.snapshot(world, Date.parse(iso));
async function session() {
  const s = driver.session(); s.saving = false;
  await s.refresh(H.canonical(), '2026-11-11T20:00:00.000Z', reading('2026-11-11T20:00:00.000Z'));
  const { data } = await s.refresh(H.canonical(), '2026-11-12T20:00:00.000Z', reading('2026-11-12T20:00:00.000Z')); // Nov 12, 1 p.m.
  assert.equal(data.liveOverlay.operatingPlan, 'live');
  return s;
}

const CASES = {
  async 'these tables are old, and the ones here are not'() {
    const hour = (tables, iso) => new tables.DateTimeFormat('en-CA', { timeZone: 'America/Vancouver', hour: 'numeric', hourCycle: 'h23' }).format(new Date(iso));
    assert.deepEqual(['2026-10-31T19:00:00Z', '2026-11-13T07:30:00Z', '2027-07-01T19:00:00Z'].map(iso => [Number(hour(Intl, iso)), Number(hour(oldTables, iso))]),
      [[12, 12], [0, 23], [12, 12]]);
  },
  async 'the first hour of a payday, the bank silent'() {
    const s = await session();
    for (const at of ['2026-11-13T07:01:00.000Z', '2026-11-13T07:59:00.000Z', '2026-11-13T08:01:00.000Z', '2026-11-13T20:00:00.000Z']) {
      const { data } = await s.refresh(H.canonical(), at, null, 'down');
      assert.equal(data.liveOverlay.retainedRefresh.attempt.attemptedAt, at);
      const phone = await loadStackPage({ data }), old = await loadStackPage({ data, globals: OLD });
      assert.equal(old.status(), 'rendered', at);
      assert.equal(old.selectedKey(), '2026-11-13', at + ': the new period runs');
      assert.match(words(old.blockHtml('waterfall')), /Surplus after deductions \+\$2,028/, at);
      assert.equal(old.document.__root.querySelector('[data-stack-updated]').textContent, 'as of Nov 12, 1 p.m.', at);
      assert.deepEqual(everything(old), everything(phone), at + ': the whole page as on any other phone');
    }
  },
  // One minute before midnight the ending period still runs, on both.
  async 'the last minute before'() {
    const s = await session(), { data } = await s.refresh(H.canonical(), '2026-11-13T06:59:00.000Z', null, 'down');
    for (const globals of [{}, OLD]) assert.equal((await loadStackPage({ data, globals })).selectedKey(), '2026-10-30');
  },
  // Up to October 31 both tables agree: a reading of that evening keeps its hour when it is looked at in November. Last winter had the hour back.
  async 'a reading from before November'() {
    const s = driver.session(); s.saving = false;
    await s.refresh(H.canonical(), '2026-11-01T03:15:00.000Z', reading('2026-11-01T03:15:00.000Z'));
    const { data } = await s.refresh(H.canonical(), '2026-11-02T18:00:00.000Z', null, 'down');
    for (const globals of [{}, OLD]) {
      const page = await loadStackPage({ data, globals });
      assert.equal(page.document.__root.querySelector('[data-stack-updated]').textContent, 'as of Oct 31, 8:15 p.m.');
      assert.equal(vm.runInContext("householdDayOf('2026-01-15T07:30:00Z')", page.sandbox), '2026-01-14');
    }
  },
  // Saved at half past midnight of Feb 17, 2030, shown while there is no picture.
  async 'a period saved just after midnight'() {
    const held = input({ day: '2030-02-18' }).data, asOf = held.meta.asOf; // a pay on its way holds the picture back, as in loadHeldStackPage
    held.plan.opening = { ...held.plan.opening, asOf, incomeReconciliation: { status: 'unavailable', asOf,
      issues: [{ id: 'payroll', date: Forecast.addDays(asOf, 1), reason: 'posted-income-occurrence-unresolved' }] } };
    held.liveOverlay = { applied: true, effectiveAsOf: asOf, operatingPlan: 'unavailable',
      operatingPlanNote: Forecast.incomeReconciliationState(held.plan, asOf).reason, currentPeriodActuals: { transactionCoverage: 'complete' } };
    const saved = { schema: 'atlas-private-period-history-projection/v1', capturedAt: '2030-02-17T07:30:00.000Z',
      content: { kind: 'closing', closingState: 'complete-at-capture', asOf: END, period: { start: START, end: END, timezone: 'America/Vancouver' },
        publication: { incomeTotal: 3000, available: 3000, incomeTrust: 'calculated', income: [], otherIncome: { amount: 0 }, budgetHold: 0, balanceAfterDeductions: 3000 } } };
    held.periodHistory = [saved];
    for (const globals of [{}, OLD]) {
      const page = await loadStackPage({ data: held, globals });
      assert.equal(page.selectedKey(), START);
      assert.match(words(page.blockHtml('waterfall')), /Shown as captured when this period closed \(2030-02-17\)/);
    }
  },
  // The day a page left open compares with is the household's, from the first look on.
  async 'a page left open'() {
    const { data } = await (await session()).refresh(H.canonical(), '2026-11-13T07:30:00.000Z', null, 'down');
    for (const globals of [{}, OLD]) {
      let now = Date.parse('2026-11-13T06:59:00Z');
      class Clock extends Date { constructor(...a) { super(...(a.length ? a : [now])); } static now() { return now; } }
      const page = await loadStackPage({ data, globals: { ...globals, Date: Clock } }), today = () => vm.runInContext('householdDayNow()', page.sandbox);
      assert.equal(today(), '2026-11-12');
      now += 60000;
      assert.equal(today(), '2026-11-13');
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
    try { await test(); say('PASS ' + name); } catch (error) { process.exitCode = 1; say('FAIL ' + name + ': ' + error.message.split('\n').slice(0, 14).join(' / ')); }
  }
  console.log = log; console.error = err;
  assert.ok(run, 'a case by that name');
  driver.close(); process.exit(process.exitCode || 0);
})().catch(error => { process.stderr.write((error.stack || error) + '\n'); process.exit(1); });
