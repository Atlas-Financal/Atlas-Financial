'use strict';
// LANE-B6 (HANDB1 section 2; test-stack-retained-payday L231): in the same-instant tie, a served picture of ANOTHER pay
// period has no figure comparable with the new reading's (two periods' Surpluses are not comparable; the B4 section 5
// bound: memory acts only for a reading that has a period with the same start and end). Red on LANE-B5 and seal 1
// (LANE-B4); green with LANE-B6.diff. Each sequence runs through one release controller, one page read per reading.
// Invented household: income 1,400 per pay period (paydays Sep 25, Oct 9, Oct 23), one Budget row; card B spends 410.
// Hand rule (W\AMENDMENTS-EXPORT.md): Surplus = income - bills - max(total budgeted, total spent) (3.7, line 313); a
// credit of unknown purpose is ignored (3.3(2), line 75); one unsorted item does not withhold Surplus (3.3(1), line 74);
// low, never high (3.3); a lower same-period figure wins a same-instant conflict (TL D1).
const { sample, worker, controller, view, at, cases } = require('./lib/test-admission-b-world');
const { check, done } = cases();
const S = (income, budgeted, spent) => income - Math.max(budgeted, spent);
const OLD = '2026-10-08', NEW = '2026-10-14', T = (d, t) => d + 'T' + t + '.000Z';
const P_OLD = '2026-09-25', P_NEW = '2026-10-09';
// Hand Surplus of each invented reading (no code under test). In OLD the Oct 11 card purchase is after the reading.
const K = {
  closed: { kind: 'clear', date: OLD, opts: { plan: 600 }, hand: S(1400, 600, 0) },     // 800, closed period Sep 25 - Oct 8
  closedHigh: { kind: 'clear', date: OLD, hand: S(1400, 400, 0) },                       // 1000, closed period
  clear: { kind: 'clear', date: NEW, hand: S(1400, 400, 410) },                          // 990, new period Oct 9 - 22
  clear510: { kind: 'clear', date: NEW, opts: { spend: 510 }, hand: S(1400, 400, 510) }, // 890, new period
  missing: { kind: 'missing', date: NEW, hand: S(1400, 400, 410) },                      // 990, extra receipt ignored
};
// A complete reading whose whole plan is withheld (Surplus unknown); built from the worker's own packet.
const withheld = r => { const x = structuredClone(r); x.data.liveOverlay.operatingPlan = 'unavailable';
  delete x.data.plan.budget.categories[0].plannedPayday; return x; };
async function seq(steps) {
  let c = null; const out = [];
  for (const [name, time, extra = {}] of steps) {
    const k = K[name], o = sample(k.kind, { ...(k.opts || {}), date: k.date, time: T(k.date, time) });
    let r = await worker(o); if (extra.withheld) r = withheld(r);
    if (!c) c = controller(o);
    at(T(k.date, time)); const p = await c.page(r, o.canonical); const v = view(p.data);
    out.push([v.amount ?? null, p.admission ?? null, v.start ?? null]);
  }
  return out;
}
const OK = 'eligible-for-display', NO = 'rejected-before-display', HELD = 'held-by-display';
const hold = ['missing', '18:00:00', { withheld: true }];

(async () => {
  {
    const r = await seq([['closed', '18:00:00'], hold, ['clear', '18:00:00']]);
    check('setup: the closed period 800 serves, and the withheld new-period reading is held behind it', [r[0], r[1]],
      [[K.closed.hand, OK, P_OLD], [K.closed.hand, HELD, P_OLD]], 'fixture guard (not vacuous)');
    check('new-period 990 at the same instant as the withheld reading: installed (B5 kept the closed period 800)', r[2],
      [K.clear.hand, OK, P_NEW], 'HANDB1 s2; 3.3(1) L74, 3.3(2) L75; BASE 990; L231');
  }
  {
    const r = await seq([['closed', '18:00:00'], hold, ['clear', '18:01:00']]);
    check('control: the same reading one minute later installs (unchanged)', r[2], [K.clear.hand, OK, P_NEW], 'HANDB1 s2 control');
  }
  {
    const r = await seq([['closedHigh', '18:00:00'], hold, ['clear', '18:00:00']]);
    check('control: closed period 1000 served, the new 990 installs as before', r[2], [K.clear.hand, OK, P_NEW], 'B5 behaviour');
  }
  {
    // Different rows from the held reading (no receipt), same instant, Surplus withheld: an unknown reading never wins.
    const r = await seq([['closed', '18:00:00'], hold, ['clear', '18:00:00', { withheld: true }]]);
    check('control: an unknown Surplus at the same instant still never wins: the closed 800 serves', [r[2][0], r[2][2], r[2][1] === OK],
      [K.closed.hand, P_OLD, false], 'unknown never displaces a known figure');
  }
  // Same pay period: the tie is still decided against the served figure (lowerThanServed), as in B5.
  {
    const r = await seq([['clear510', '18:00:00'], ['missing', '18:01:00', { withheld: true }], ['clear', '18:01:00']]);
    check('control, same period: 990 at the instant of a withheld reading, above the served 890: refused, 890 serves', r[2],
      [K.clear510.hand, NO, P_NEW], 'TL D1 (LANE-B3) unchanged; BASE 990, hand 890');
  }
  {
    const r = await seq([['clear', '18:00:00'], ['missing', '18:01:00', { withheld: true }], ['clear510', '18:01:00']]);
    check('control, same period: 890 at the instant of a withheld reading, below the served 990: installed', r[2],
      [K.clear510.hand, OK, P_NEW], 'TL D1 (LANE-B3) unchanged');
  }
  {
    const r = await seq([['missing', '18:00:00', { withheld: true }], ['clear', '18:00:00']]);
    check('control, same period: a served picture with no figure never keeps out a known same-instant reading', [r[0][1], r[1]],
      [OK, [K.clear.hand, OK, P_NEW]], 'HIGH-4 rule unchanged');
  }
  done();
})().catch(error => { console.error(error); process.exitCode = 1; });
