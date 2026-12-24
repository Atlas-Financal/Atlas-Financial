'use strict';
// LANE-B5 (TL ruling 4, 2026-12-20: no lane serves a figure above BASE): a reading stamped between the served picture
// and a later session-only delivery (the accepted mark) is not refused by the mark alone. It is a conflict decided
// against the served picture: installed only when its Surplus is lower. Red first on LANE-B4 and the stack; green with
// LANE-B5.diff. Each sequence runs through one release controller, one page read per reading.
// Invented household: income 1,400 per pay period, one Budget row planned 400, card B spends 410 (or as named).
// Hand rule (W\AMENDMENTS-EXPORT.md): Surplus = income - bills - max(total budgeted, total spent) (Amendment 3.7,
// line 313); a card credit of unknown purpose is ignored (line 75); a later complete reading that omits an observed
// purchase may not raise Surplus (s22 r3; lines 118-119); low, never high (3.3; 3.1-1; 3.1-2).
const { day, at, sample, worker, controller, view, cases } = require('./lib/test-admission-b-world');
const T = t => day + 'T' + t + '.000Z';
const { check, done } = cases();
const S = (income, budgeted, spent) => income - Math.max(budgeted, spent);
// Hand Surplus of each invented reading (no code under test). BASE serves the newest-arriving reading's own figure.
const K = {
  prior: { kind: 'prior', hand: S(1400, 400, 410 + 60) },                          // 930, with the 60
  prior440: { kind: 'prior', opts: { spend: 440 }, hand: S(1400, 400, 440 + 60) },  // 900, with the 60
  clear: { kind: 'clear', hand: S(1400, 400, 410) },                               // 990, no 60
  clear300: { kind: 'clear', opts: { spend: 300 }, hand: S(1400, 400, 300) },       // 1000, no 60
  clear510: { kind: 'clear', opts: { spend: 510 }, hand: S(1400, 400, 510) },       // 890, no 60
  known: { kind: 'known', hand: S(1400, 400, 410 + 60) },                          // 930, the 60 and an ignored credit
  known510: { kind: 'known', opts: { spend: 510 }, hand: S(1400, 400, 510 + 60) },  // 830
  missing: { kind: 'missing', hand: S(1400, 400, 410) },                           // 990, the 60 gone, credit ignored
};
// A complete reading whose whole plan is withheld (Surplus unknown); built from the worker's own packet.
const withheld = r => { const x = structuredClone(r); x.data.liveOverlay.operatingPlan = 'unavailable';
  delete x.data.plan.budget.categories[0].plannedPayday; return x; };
// Run readings in order through one controller; returns [amount, admission, session] per page read.
async function seq(steps) {
  let c = null; const out = [];
  for (const [name, time, extra = {}] of steps) {
    const o = sample(K[name].kind, { ...(K[name].opts || {}), time: T(time) }); if (extra.large) o.large = true;
    let r = await worker(o); if (extra.withheld) r = withheld(r);
    if (!c) c = controller(o);
    at(T(time)); const p = await c.page(r, o.canonical);
    out.push([view(p.data).amount ?? null, p.admission ?? null, p.session === true]);
  }
  return out;
}
const OK = 'eligible-for-display', NO = 'rejected-before-display';
const mark = (kind = 'known510') => [[ 'clear', '18:00:00'], [kind, '18:01:00', { large: true }]];

(async () => {
  {
    const r = await seq([...mark(), ['prior', '18:00:30']]);
    check('setup: 990 served, then the 18:01 session-only 830 shown to its caller only', [r[0][0], r[1][0], r[1][2]],
      [K.clear.hand, K.known510.hand, true], 'fixture guard (not vacuous)');
    check('930 stamped 18:00:30, below the served 990: installed (was 990 above BASE 930)', [r[2][0], r[2][1]],
      [K.prior.hand, OK], 'TL ruling 4 (B5): never above BASE; INBOX 2026-12-20 03:45');
  }
  {
    const r = await seq([...mark('known'), ['clear510', '18:00:30']]);
    check('lost the 60 the session-only delivery saw, but 890 is below the served 990: installed', [r[2][0], r[2][1]],
      [K.clear510.hand, OK], 'TL D1 H1b; BASE 890');
  }
  {
    const r = await seq([...mark(), ['prior', '18:00:30'], ['clear', '18:02:00']]);
    check('after the 930 install, a later 990 without the 60 is refused (the 60 stays observed)', [r[3][0], r[3][1]],
      [K.prior.hand, NO], 's22 r3; hand 930, BASE 990');
  }
  {
    // At the mark's own instant, between the served 890 and the session-only 930: a conflict decided against the served
    // picture (LANE-B3), never pairwise against the session-only delivery (which would install 900, above 890).
    const r = await seq([['clear510', '18:00:00'], ['known', '18:01:00', { large: true }], ['prior440', '18:01:00']]);
    check('same instant as the mark, 900 between the served 890 and the mark 930: refused, 890 serves',
      [r[1][2], r[2][0], r[2][1]], [true, K.clear510.hand, NO], 'TL D1 against the served picture; BASE 900');
  }
  // Controls: the served figure never rises above the reading or BASE, and picture order is unchanged.
  {
    const r = await seq([...mark(), ['clear300', '18:00:30']]);
    check('control: 1000 stamped 18:00:30 is above the served 990: refused, 990 serves (BASE 1000)', [r[2][0], r[2][1]],
      [K.clear.hand, NO], 'TL D1 equal-or-higher keeps the served picture');
  }
  {
    const r = await seq([...mark('known'), ['missing', '18:00:30']]);
    check('control: lost the 60 and 990 is not below the served 990: refused, 990 serves (BASE 990)', [r[2][0], r[2][1]],
      [K.clear.hand, NO], 's22 r3');
  }
  {
    const r = await seq([...mark(), ['prior', '17:59:30']]);
    check('control: older than the served 18:00 picture itself: refused, 990 serves', [r[2][0], r[2][1]], [K.clear.hand, NO],
      's22 r4 picture order unchanged');
  }
  {
    const r = await seq([...mark(), ['prior', '18:00:30', { withheld: true }]]);
    check('control: an unknown Surplus stamped 18:00:30 never wins: refused, 990 serves', [r[2][0], r[2][1]], [K.clear.hand, NO],
      'unknown never displaces a known figure');
  }
  done();
})().catch(error => { console.error(error); process.exitCode = 1; });
