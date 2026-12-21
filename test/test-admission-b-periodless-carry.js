'use strict';
// LANE-B4 (DeepSeek check of LANE-B3, HIGH-1): a picture whose plan has no readable pay period must not clear the
// remembered lost purchase. Red first on LANE-B3 (and on the stack and LANE-B2 where noted); green with LANE-B4.diff.
// Each sequence runs through one release controller, one page read per reading.
// Invented household: income 1,400 per pay period (every second Friday from 2026-09-25), one Budget row planned 400,
// card B spends 410 (or as named). Hand rule (W\AMENDMENTS-EXPORT.md): Surplus = income - bills - max(total budgeted,
// total spent) (Amendment 3.7, line 313); a later complete reading that omits an observed purchase may not raise
// Surplus (s22 r3; lines 118-119); low, never high (3.3; 3.1-1; 3.1-2).
const { day, at, sample, worker, controller, view, cases, F, Memory } = require('./lib/test-admission-b-world');
const T = t => (t.includes('T') ? t : day + 'T' + t) + '.000Z';
const { check, done } = cases();
const S = (income, budgeted, spent) => income - Math.max(budgeted, spent);
// Hand Surplus of each invented reading (no code under test).
const K = {
  prior: { kind: 'prior', hand: S(1400, 400, 410 + 60) },                         // 930, observes the 60 bakery purchase
  prior300: { kind: 'prior', opts: { spend: 300 }, hand: S(1400, 400, 300 + 60) }, // 1000, the 60 again
  clear: { kind: 'clear', hand: S(1400, 400, 410) },                              // 990, no 60
  clear510: { kind: 'clear', opts: { spend: 510 }, hand: S(1400, 400, 510) },      // 890, no 60
  clear550: { kind: 'clear', opts: { spend: 550 }, hand: S(1400, 400, 550) },      // 850, no 60
  // Next pay period (2026-10-23 to 2026-11-05): the 10-11 purchases fall in the closed period, so spent is 0.
  nextClear: { kind: 'clear', opts: { date: '2026-10-23' }, hand: S(1400, 400, 0) }, // 1000
};
// The pay period comes from the payroll income stream (Forecast.seaspanPayroll); renaming that row or removing every
// income row leaves a qualified complete reading with no readable pay period (Forecast.spendingCycle null).
const noPeriod = o => { const row = o.canonical.plan.income.find(x => x.id === 'payroll'); row.id = 'salary';
  row.label = 'Invented salary'; return o; };
const noIncome = o => { o.canonical.plan.income = []; return o; };
// Run readings in order through one controller; returns [amount, admission] per page read.
async function seq(steps) {
  let c = null; const out = [];
  for (const [name, time, mod] of steps) {
    let o = sample(K[name].kind, { ...(K[name].opts || {}), time: T(time) }); if (mod) o = mod(o);
    const r = await worker(o);
    if (!c) c = controller(o);
    at(T(time)); const p = await c.page(r, o.canonical);
    out.push([view(p.data).amount ?? null, p.admission ?? null]);
  }
  return out;
}
const OK = 'eligible-for-display', NO = 'rejected-before-display', HELD = 'held-by-display';

(async () => {
  // Fixture guard: the period-less reading is a real qualified worker result with no pay period (not vacuous).
  for (const [label, mod] of [['payroll row renamed', noPeriod], ['no income rows', noIncome]]) {
    const r = await worker(mod(sample('clear', { time: T('18:02:00') })));
    check(`setup: ${label}: qualified, complete, no readable pay period, not a scoped hold`,
      [r.check?.qualified, r.data?.liveOverlay?.currentPeriodActuals?.transactionCoverage,
        F.spendingCycle(r.data.plan, F.budgetAsOf(r.data)), r.data?.liveOverlay?.scopedCardRefresh === true],
      [true, 'complete', null, false], 'DS B3CHECK HIGH-1 trigger');
  }
  {
    const r = await seq([['prior', '18:00:00'], ['clear510', '18:01:00'], ['clear', '18:02:00', noPeriod], ['clear', '18:03:00']]);
    check('period-less picture after the low install: 890 still serves', [r[1][0], r[1][1], r[2][0], r[2][1]],
      [K.clear510.hand, OK, K.clear510.hand, HELD], 'H1b; the period-less picture is held by the display');
    check('then 990 still without the 60: refused, 890 serves (B3 served 990)', [r[3][0], r[3][1]], [K.clear510.hand, NO],
      's22 r3 remembered through a period-less picture; DS: B3 990, BASE 990');
  }
  {
    const r = await seq([['prior', '18:00:00'], ['clear510', '18:01:00'], ['clear', '18:02:00', noIncome], ['clear', '18:03:00']]);
    check('no income rows at all in between: 990 refused, 890 serves', [r[2][1], r[3][0], r[3][1]], [HELD, K.clear510.hand, NO]);
  }
  {
    const r = await seq([['prior', '18:00:00'], ['clear510', '18:01:00'], ['clear', '18:02:00', noPeriod],
      ['clear', '18:03:00', noPeriod], ['clear', '18:04:00']]);
    check('two period-less pictures in a row: 990 refused, 890 serves', [r[3][1], r[4][0], r[4][1]], [HELD, K.clear510.hand, NO]);
  }
  // Same-instant forms.
  {
    const r = await seq([['prior', '18:00:00'], ['clear510', '18:01:00'], ['clear', '18:01:00', noPeriod], ['clear', '18:02:00']]);
    check('same instant as the low install: the period-less reading is refused; 990 then refused, 890 serves',
      [r[2][0], r[2][1], r[3][0], r[3][1]], [K.clear510.hand, NO, K.clear510.hand, NO], 'TL D1 unknown never wins');
  }
  {
    const r = await seq([['prior', '18:00:00'], ['clear510', '18:01:00'], ['clear', '18:02:00', noPeriod], ['clear', '18:02:00']]);
    check('990 at the period-less picture\'s own instant: refused, 890 serves', [r[3][0], r[3][1]], [K.clear510.hand, NO]);
  }
  // Controls: legitimate later readings still replace the low install through a period-less picture.
  {
    const r = await seq([['prior', '18:00:00'], ['clear510', '18:01:00'], ['clear', '18:02:00', noPeriod], ['prior300', '18:03:00']]);
    check('control: the 60 seen again (1000) installs', [r[3][0], r[3][1]], [K.prior300.hand, OK]);
  }
  {
    const r = await seq([['prior', '18:00:00'], ['clear510', '18:01:00'], ['clear', '18:02:00', noPeriod], ['clear550', '18:03:00'],
      ['clear', '18:04:00']]);
    check('control: a still lower 850 installs; the 60 stays remembered (990 refused at 850)', [r[3][0], r[3][1], r[4][0], r[4][1]],
      [K.clear550.hand, OK, K.clear550.hand, NO]);
  }
  // Bound: the memory is one pay period's. A reading of the next pay period is not judged by it.
  {
    const r = await seq([['prior', '18:00:00'], ['clear510', '18:01:00'], ['clear', '18:02:00', noPeriod],
      ['nextClear', '2026-10-23T18:00:00']]);
    check('bound: next pay period after a period-less picture installs its own figure (1000)', [r[3][0], r[3][1]],
      [K.nextClear.hand, OK], 'memory lapses with the pay period');
  }
  done();
})().catch(error => { console.error(error); process.exitCode = 1; });
