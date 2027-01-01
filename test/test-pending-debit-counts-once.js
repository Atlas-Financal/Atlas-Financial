'use strict';
/* A payment the bank still shows as pending and no bill claims (#2781, #2590): a loan payment filed Mortgage, money taken back from income,
 * an e-transfer to a person. The money has left, so it lowers Surplus from the first day (OD-072), and it does so in exactly one pay period:
 * where it posts, also when nothing links the posted row to the pending one. A finished period is not saved while such a row is open.
 * Through the real refresh, both saves (after a refresh, and the timer), each into its own archive, and the page's own Forecast, in an
 * invented household (test/lib/refresh-household), the period Sep 18 to Oct 1 and the next one, to Oct 15.
 * By hand: pay 2,400 and 700, bills 250, minimums 12, 10 and 60, groceries 820 (planned 790 for the whole Budget): 1,948. With 200 gone: 1,748.
 * The next period, with groceries of 820 too, is read once without the payment (`plain`), and must be 200 lower exactly when it posts there.
 * The household has no mortgage of its own here: beside a planned one, another payment filed Mortgage comes off nowhere even once it has
 * posted. That is an older rule for posted rows, not read here.
 * `node test/test-pending-debit-counts-once.js [part of a name]` */
const assert = require('node:assert/strict'), path = require('node:path');
const { H, at, rowsFor, identity } = require('./lib/refresh-household/scenario');
const driver = require('./lib/refresh-household/driver')(path.join(__dirname, '..'), { identity });
driver.setMap(H.accountMap);
const FIRST = { start: '2026-09-18', end: '2026-10-01' }, NEXT = { start: '2026-10-02', end: '2026-10-15' };
const LAST = FIRST.end, KNOWN = '2026-10-03'; // on this day the bank says what became of it
const row = (acct, date, cents, more = {}) => ({ acct, date, cents, from: at(date, 8), ...more });
const KINDS = {
  loan: (date, cents, more) => row('chequing-a', date, cents, { cat: 'Mortgage', payee: 'INVENTED OTHER LENDER', ...more }),
  income: (date, cents, more) => row('chequing-a', date, cents, { cat: 'Payroll', payee: 'INVENTED EMPLOYER REV', ...more }),
  person: (date, cents, more) => row('chequing-a', date, cents, { cat: 'Transfer', payee: 'SEND E-TFR ***A1b', ...more }),
  fromSavings: (date, cents, more) => row('savings', date, cents, { cat: 'Transfer', payee: 'SEND E-TFR ***A1b', ...more }),
};
const pending = (pay, more) => pay(LAST, 20000, { id: 9501, pending: true, until: at(KNOWN, 8), ...more });
const posts = (pay, date, cents = 20000, more = {}) => pay(date, cents, { id: 9502, from: at(KNOWN, 8), ...more });
const LINK = [{ plaid: 'h' }, { plaid: 'p', pplaid: 'h' }];
const WAYS = {
  'posted at once': pay => [pay(LAST, 20000)],
  'still pending': pay => [pending(pay, { until: undefined })],
  'posts on the last day, no link': pay => [pending(pay), posts(pay, LAST)],
  'posts on the last day, linked': pay => [pending(pay, LINK[0]), posts(pay, LAST, 20000, LINK[1])],
  'posts on the first day after, no link': pay => [pending(pay), posts(pay, NEXT.start)],
  'posts on the first day after, linked': pay => [pending(pay, LINK[0]), posts(pay, NEXT.start, 20000, LINK[1])],
  vanishes: pay => [pending(pay)],
  'posts at 230, no link': pay => [pending(pay), posts(pay, LAST, 23000)],
  'posts at 230, linked': pay => [pending(pay, LINK[0]), posts(pay, LAST, 23000, LINK[1])],
  'beside a second real payment of 200': pay => [pending(pay), pay(LAST, 20000, { id: 9503 }), posts(pay, LAST)],
};
const groceries = (first = 82000) => [row('chequing-b', '2026-09-25', first), row('chequing-b', '2026-10-06', 82000)];
const saved = (session, period) => session.rows.map(item => JSON.parse(item.record).content)
  .filter(item => item.kind === 'closing' && item.period.start === period.start).map(item => item.publication.closeStackSurplus?.amount ?? 'no figure').at(-1) ?? 'waits';
const surplus = (data, period) => driver.advise(data).payPeriodViews.find(view => view.start === period.start)?.stackSummary?.surplus?.amount ?? null;

// The page of the first period on its last day, on payday, when the bank has decided (Oct 3), and at the end (Oct 8); what both saves hold of
// it on payday and at the end; the next period on its last day and as both saves hold it. `unpaid`: a card minimum of 12 was never paid.
// The running period holds it, the ended one lets go of it (one card rule), and after five delivered days resolve the missing cash hold the close can save unpaid.
const canonical = () => { const data = H.canonical(); data.plan.obligations = data.plan.obligations.filter(item => item.id !== 'mortgage-pay'); return data; };
async function play(rows, { unpaid = false, restart = false, next = true, spent } = {}) {
  const all = rowsFor({ rows: () => [...groceries(spent), ...rows], drop: event => event.rows.some(item => item.cat === 'Mortgage' || unpaid && item.date === '2026-09-20') });
  const refreshed = driver.session(), timed = driver.session(), out = {};
  const step = (date, hour) => [canonical(), H.iso(at(date, hour)), H.snapshot(all, at(date, hour) - 60000)];
  const press = async (date, save = true) => (await refreshed.refresh(...step(date, 12), 'ok', save)).data;
  await timed.refresh(...step(LAST, 12), 'ok', false);
  out.last = surplus(await press(LAST, false), FIRST);
  for (const date of [NEXT.start, KNOWN, '2026-10-04', '2026-10-05', '2026-10-06', '2026-10-07', '2026-10-08']) { // each day delivers: the limit counts them
    if (restart && date === KNOWN) { refreshed.restart(); timed.restart(); }
    await timed.timed(...step(date, 0.1), FIRST);
    await timed.refresh(...step(date, 12), 'ok', false); // the timer's server is read by day too
    const data = await press(date), page = surplus(data, FIRST);
    if (date === KNOWN) {
      const actual = driver.advise(data).payPeriodViews.find(view => view.role === 'active')?.stackSummary?.surplus;
      const withoutWaiting = driver.advise(data, { closedPeriods: null }).payPeriodViews.find(view => view.role === 'active')?.stackSummary?.surplus;
      out.currentUnchanged = JSON.stringify(actual) === JSON.stringify(withoutWaiting);
    }
    if (date === NEXT.start) Object.assign(out, { payday: page, savedOnPayday: [saved(timed, FIRST), saved(refreshed, FIRST)] });
    if (date === KNOWN) { out.known = page; out.knownSaved = [saved(timed, FIRST), saved(refreshed, FIRST)]; }
    out.end = page;
  }
  out.saved = [saved(timed, FIRST), saved(refreshed, FIRST)];
  if (!next) return out;
  await timed.refresh(...step(NEXT.end, 12), 'ok', false);
  out.next = surplus(await press(NEXT.end, false), NEXT);
  await timed.timed(...step('2026-10-16', 0.1), NEXT);
  await press('2026-10-16');
  out.nextSaved = [saved(timed, NEXT), saved(refreshed, NEXT)];
  return out;
}

const wanted = process.argv[2] || '';
let failed = 0, ran = 0;
async function check(name, rows, want, options) {
  if (!name.includes(wanted)) return;
  const got = await play(rows, { next: 'next' in want, ...options }), part = Object.fromEntries(Object.keys(want).map(key => [key, got[key]]));
  ran++;
  try { assert.deepEqual(part, want); console.log('  PASS  ' + name); } catch (_) { failed++; console.log(`  FAIL  ${name}\n        got  ${JSON.stringify(part)}\n        want ${JSON.stringify(want)}`); }
}
const both = value => [value, value], WAIT = both('waits');

(async () => {
  await driver.ready;
  await play([]); // a process's first readings can be dropped
  const plain = await play([]), N = plain.next;
  assert.deepEqual([plain.last, plain.payday, plain.end, plain.savedOnPayday, plain.saved], [1948, 1948, 1948, both(1948), both(1948)], 'without the payment');
  assert.deepEqual(plain.nextSaved, both(N));
  const open = { last: 1748, payday: 1748, savedOnPayday: WAIT };
  // What each way leaves: the first period, the next one. `known`: the page on Oct 3, where a link decides at once and nothing else does.
  const RIGHT = {
    'posted at once': { last: 1748, payday: 1748, savedOnPayday: both(1748), known: 1748, end: 1748, saved: both(1748), next: N, nextSaved: both(N) },
    'still pending': { ...open, known: 1748, end: 1748, saved: WAIT, next: N, nextSaved: both(N) },
    'posts on the last day, no link': { ...open, known: 1748, end: 1748, saved: both(1748), next: N, nextSaved: both(N) },
    'posts on the last day, linked': { ...open, known: 1748, end: 1748, saved: both(1748), next: N, nextSaved: both(N) },
    'posts on the first day after, no link': { ...open, known: 1748, end: 1948, saved: both(1948), next: N - 200, nextSaved: both(N - 200) },
    'posts on the first day after, linked': { ...open, known: 1948, end: 1948, saved: both(1948), next: N - 200, nextSaved: both(N - 200) },
    vanishes: { ...open, known: 1748, end: 1948, saved: both(1948), next: N, nextSaved: both(N) },
    // 1,948 - 230 after disposition. A changed unlinked amount does not prove its overlap with the vanished hold.
    'posts at 230, no link': { ...open, known: 1718, end: 1718, saved: both(1718), next: N, nextSaved: both(N) },
    'posts at 230, linked': { ...open, known: 1718, end: 1718, saved: both(1718), next: N, nextSaved: both(N) },
    // While still listed, the separate actual and full pending cash hold both count: 1,948 - 400. After disappearance
    // with multiple possible successors, the old waiting figure is withheld until the ordinary disposition is proved.
    'beside a second real payment of 200': { ...open, known: 1548, end: 1548, saved: both(1548), next: N, nextSaved: both(N) },
  };
  for (const [way, rows] of Object.entries(WAYS)) {
    const { next, nextSaved, ...first } = RIGHT[way];
    for (const kind of ['loan', 'income', 'person']) {
      if (kind !== 'loan' && /linked|at once/.test(way) || kind === 'income' && way === 'still pending') continue; // one rule reads all three
      const want = next === N && way !== 'vanishes' ? first : RIGHT[way];
      // A vanished unlinked loan/income hold has no qualified ordinary-Budget-only overlap witness.
      // A changed amount or a competing real same-day payment cannot resolve the vanished hold either.
      // Only the old waiting Surplus is a dash; the save remains blocked, the current period is independent,
      // and the disposed end and both saved values keep their original arithmetic. A person transfer with an
      // unchanged sole Budget witness retains its exact hold; it is not included in the first exception.
      const ambiguous = (kind !== 'person' && ['posts on the first day after, no link', 'vanishes'].includes(way))
        || way === 'posts at 230, no link' || way === 'beside a second real payment of 200';
      const expected = ambiguous ? { ...want, ...(way === 'beside a second real payment of 200' ? { payday: 1548 } : {}),
        known: null, knownSaved: WAIT, currentUnchanged: true }
        : way === 'posts on the last day, no link' && ['loan','income'].includes(kind) ? { ...want, knownSaved: WAIT, currentUnchanged: true }
        : want;
      await check(`${kind}: ${way}`, rows(KINDS[kind]), expected);
    }
  }
  for (const kind of ['loan', 'person']) {
    for (const way of ['still pending', 'posts on the last day, no link', 'posts on the first day after, no link', 'posts on the first day after, linked', 'vanishes']) {
      if (kind === 'person' && !/after, no link|vanishes/.test(way)) continue;
      // One card rule (RULE.md 7): the ended period lets go of the 12 nobody paid, so it is 12 higher, and the running one holds it once, 12 lower.
      const free = value => (typeof value === 'number' ? value + 12 : value), { last, nextSaved } = RIGHT[way];
      const payday = free(RIGHT[way].payday), known = free(RIGHT[way].known), end = free(RIGHT[way].end), next = RIGHT[way].next - 12;
      const expected = kind === 'loan' && ['posts on the first day after, no link', 'vanishes'].includes(way)
        ? { last, payday, known: null, knownSaved: WAIT, savedOnPayday: WAIT, end, saved: both(end), next, nextSaved, currentUnchanged: true }
        : { last, payday, known, end, next, nextSaved };
      await check(`${kind}, a minimum never paid: ${way}`, WAYS[way](KINDS[kind]), expected, { unpaid: true });
    }
  }
  for (const way of ['still pending', 'posts on the first day after, no link', 'vanishes']) {
    const expected = way === 'still pending' ? RIGHT[way] : { ...RIGHT[way], known: null, knownSaved: WAIT, currentUnchanged: true };
    await check(`loan, a new server on Oct 3: ${way}`, WAYS[way](KINDS.loan), expected, { restart: true });
  }
  // Groceries of 640, so 150 of the planned 790 is unspent. The 200 comes off in full beside the Budget, never out of that room, as in Balance
  // After Deductions: 3,100 - 250 - 82 - 790 - 200 = 1,778. A finished period lets go of what was not spent: 3,100 - 250 - 82 - 640 - 200 = 1,928,
  // and 2,128 once the 200 is the next period's. During the unlinked disappearance the old waiting overlap is unknown.
  await check('loan, Budget left over: posts on the first day after, no link', WAYS['posts on the first day after, no link'](KINDS.loan),
    { last: 1778, payday: 1928, savedOnPayday: WAIT, known: null, knownSaved: WAIT, end: 2128, saved: both(2128), nextSaved: both(N - 200), currentUnchanged: true }, { spent: 64000, next: true });
  // The finished period releases the 150 unused Budget and the 12 nobody paid (one card rule), which goes on once:
  // 3,100 - 250 - 70 - 640 - 200 = 1,940; then the resolved, never-posted old cash hold is removed: 2,140.
  await check('loan, Budget left over, a minimum never paid: posts on the first day after, no link', WAYS['posts on the first day after, no link'](KINDS.loan),
    { last: 1778, payday: 1940, savedOnPayday: WAIT, known: null, knownSaved: WAIT, end: 2140, saved: both(2140), currentUnchanged: true }, { spent: 64000, unpaid: true });
  // Money that leaves Savings never was in this Surplus.
  await check('from Savings: still pending', WAYS['still pending'](KINDS.fromSavings), { last: 1948, payday: 1948, end: 1948, next: N });
  assert.ok(ran, 'no such case');
  console.log(failed ? `${failed} of ${ran} FAILED` : `ok: ${ran} cases`);
  process.exitCode = failed ? 1 : 0;
})().catch(error => { console.error(error); process.exitCode = 1; }).finally(() => { driver.close(); setTimeout(() => process.exit(), 50).unref(); });
