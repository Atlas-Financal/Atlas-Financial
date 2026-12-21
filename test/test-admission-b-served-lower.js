'use strict';
// LANE-B3 (DeepSeek check of LANE-B2, four HIGH sequences): the served page figure never exceeds the lower Surplus of
// the pictures a reading conflicts with, nor BASE's (the newest reading's own figure). Red first on the stack and on
// LANE-B2; green with LANE-B3.diff. Each sequence runs through one release controller, one page read per reading.
// Invented household: income 1,400 per pay period, one Budget row planned 400, card B spends 410 (or as named).
// Hand rule (W\AMENDMENTS-EXPORT.md): Surplus = income - bills - max(total budgeted, total spent) (Amendment 3.7,
// line 313); a card credit of unknown purpose is ignored (line 75); a later complete reading that omits an observed
// purchase may not raise Surplus (s22 r3; lines 118-119); low, never high (3.3).
const { day, at, sample, worker, controller, view, cases } = require('./lib/test-admission-b-world');
const T = t => day + 'T' + t + '.000Z';
const { check, done } = cases();
const S = (income, budgeted, spent) => income - Math.max(budgeted, spent);
// Hand Surplus of each invented reading (no code under test).
const K = {
  prior: { kind: 'prior', hand: S(1400, 400, 410 + 60) },                         // 930, observes the 60 bakery purchase
  prior300: { kind: 'prior', opts: { spend: 300 }, hand: S(1400, 400, 300 + 60) }, // 1000, the 60 again
  prior560: { kind: 'prior', opts: { spend: 560 }, hand: S(1400, 400, 560 + 60) }, // 780, with the 60
  clear: { kind: 'clear', hand: S(1400, 400, 410) },                              // 990, no 60
  clear300: { kind: 'clear', opts: { spend: 300 }, hand: S(1400, 400, 300) },      // 1000
  clear430: { kind: 'clear', opts: { spend: 430 }, hand: S(1400, 400, 430) },      // 970, no 60
  clear480: { kind: 'clear', opts: { spend: 480 }, hand: S(1400, 400, 480) },      // 920, no 60
  clear510: { kind: 'clear', opts: { spend: 510 }, hand: S(1400, 400, 510) },      // 890, no 60
  clear550: { kind: 'clear', opts: { spend: 550 }, hand: S(1400, 400, 550) },      // 850, no 60
  known: { kind: 'known', hand: S(1400, 400, 410 + 60) },                         // 930, scoped card hold (credit ignored)
  known510: { kind: 'known', opts: { spend: 510 }, hand: S(1400, 400, 510 + 60) }, // 830, scoped card hold
  pending60: { kind: 'pending60', hand: S(1400, 400, 410 + 60) },                 // 930, the 60 pending
  posted60: { kind: 'posted60', hand: S(1400, 400, 410 + 60) },                   // 930, the 60 posted, linked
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
    out.push([view(p.data).amount ?? null, p.admission ?? null, p.session]);
  }
  return out;
}
const OK = 'eligible-for-display', NO = 'rejected-before-display';

(async () => {
  // HIGH-1 (forgotten lost purchase): the 60 lost by an installed lower reading stays remembered.
  {
    const r = await seq([['prior', '18:00:00'], ['clear510', '18:01:00'], ['clear', '18:02:00']]);
    check('HIGH-1 setup: prior 930, then the lower 890 that lost the 60 is installed (H1b)', [r[0][0], r[1][0], r[1][1]],
      [K.prior.hand, K.clear510.hand, OK], ':313');
    check('HIGH-1 18:02 still without the 60 (990): refused, the lower 890 serves', [r[2][0], r[2][1]], [K.clear510.hand, NO],
      's22 r3 remembered; DS: B2 990, stack 930, BASE 990');
  }
  {
    const r = await seq([['prior', '18:00:00'], ['clear510', '18:00:00'], ['clear', '18:01:00']]);
    check('HIGH-1 same instant: 930 then 890 at the same check (H1), then 990 at 18:01: 890 serves', [r[1][0], r[2][0], r[2][1]],
      [K.clear510.hand, K.clear510.hand, NO], 'TL D1; DS: B2 990');
  }
  {
    // Controls: what ends a low install. The purchase comes back; a still lower reading; a linked posted replacement.
    const r = await seq([['prior', '18:00:00'], ['clear510', '18:01:00'], ['clear', '18:02:00'], ['prior300', '18:03:00']]);
    check('HIGH-1 control: the 60 seen again (1000) installs over the low 890', [r[3][0], r[3][1]], [K.prior300.hand, OK]);
  }
  {
    const r = await seq([['prior', '18:00:00'], ['clear510', '18:01:00'], ['clear550', '18:02:00'], ['clear', '18:03:00']]);
    check('HIGH-1 control: a still lower reading (850) installs; the 60 stays remembered through it', [r[2][0], r[2][1], r[3][0], r[3][1]],
      [K.clear550.hand, OK, K.clear550.hand, NO]);
  }
  {
    const r = await seq([['pending60', '18:00:00'], ['clear510', '18:01:00'], ['posted60', '18:02:00']]);
    check('HIGH-1 control: the pending 60 settles (linked posted row) after the low install: installs 930', [r[1][0], r[2][0], r[2][1]],
      [K.clear510.hand, K.posted60.hand, OK], 'linked replacement explains the purchase');
  }
  // HIGH-2 (comparison with every held picture): the comparison is with the SERVED picture (scoped card hold 930).
  {
    const r = await seq([['clear300', '18:00:00'], ['known', '18:01:00'], ['clear430', '18:02:00']]);
    check('HIGH-2 setup: 1000, then the scoped card hold 930 serves (clear 1000 still held)', [r[0][0], r[1][0], r[1][1]],
      [K.clear300.hand, K.known.hand, OK], ':75 credit ignored');
    check('HIGH-2 18:02 lost the 60, 970: above the served 930: refused, 930 serves', [r[2][0], r[2][1]], [K.known.hand, NO],
      'DS: B2 970, stack 930, BASE 970');
  }
  {
    const r = await seq([['clear300', '18:00:00'], ['known', '18:01:00'], ['clear430', '18:01:00']]);
    check('HIGH-2 same instant as the scoped picture: 970 refused, 930 serves', [r[2][0], r[2][1]], [K.known.hand, NO]);
  }
  {
    const r = await seq([['clear300', '18:00:00'], ['known', '18:01:00'], ['clear480', '18:02:00']]);
    check('HIGH-2 control: lost the 60 but below the served 930 (920): installed', [r[2][0], r[2][1]], [K.clear480.hand, OK], 'TL D1 H1b');
  }
  {
    // Ember HIGH-1 (same root cause): prior300 1000 (with the 60), scoped hold 930 serves over the clear 1000; at 18:02
    // the 60 is lost and the reading is 990: between the two pictures, above the served 930: refused, 930 serves.
    const r = await seq([['prior300', '18:00:00'], ['known', '18:01:00'], ['clear', '18:02:00']]);
    check('Ember HIGH-1: lost the 60, 990 between the served 930 and the clear 1000: refused, 930 serves', [r[1][0], r[2][0], r[2][1]],
      [K.known.hand, K.known.hand, NO], 'Ember: B2 990, stack 930, BASE 990; hand with the 60 counted 930');
  }
  {
    // Ember P1 sibling: clear picture 780 behind the served scoped 930. A lost reading of 890 is installed: below the
    // served 930 (a refusal would show 930), equal to BASE. The 780 is not what the page shows in any tree.
    const r = await seq([['prior560', '18:00:00'], ['known', '18:01:00'], ['clear510', '18:02:00']]);
    check('Ember sibling: page shows the scoped 930 over the clear 780; lost 890 installs (below the served 930)',
      [r[0][0], r[1][0], r[2][0], r[2][1]], [K.prior560.hand, K.known.hand, K.clear510.hand, OK], 'never above BASE 890');
  }
  // HIGH-3 (session-only mark blocking H1): a same-instant conflict is decided against the served picture only.
  {
    const r = await seq([['clear', '18:00:00'], ['known510', '18:00:00', { large: true }], ['prior', '18:00:00']]);
    check('HIGH-3 setup: same-instant session-only 830 is not served to the page; 990 serves', r[1][0], K.clear.hand);
    check('HIGH-3 same instant: 930 below the served 990 installs (the session-only 830 does not block)', [r[2][0], r[2][1]],
      [K.prior.hand, OK], 'TL D1; DS: B2 990, stack 990, BASE 930');
  }
  {
    const r = await seq([['clear', '18:00:00'], ['known510', '18:01:00', { large: true }], ['prior', '18:01:00']]);
    check('HIGH-3 later form setup: 18:01 session-only 830 shown to its caller', [r[1][0], r[1][2]], [K.known510.hand, true]);
    check('HIGH-3 later form: 930 at the session-only instant, below the served 990: installs', [r[2][0], r[2][1]], [K.prior.hand, OK]);
  }
  // HIGH-4 (unknown-Surplus picture): an unknown picture never keeps out a known lower same-instant reading.
  {
    const r = await seq([['clear', '18:00:00'], ['clear', '18:01:00', { withheld: true }], ['clear510', '18:01:00']]);
    check('HIGH-4 setup: the 18:01 plan-withheld picture (no Surplus) keeps the clear 990 on the page', [r[1][0], r[1][1]],
      [K.clear.hand, 'held-by-display']);
    check('HIGH-4 same instant: known 890 against the withheld picture: installed', [r[2][0], r[2][1]], [K.clear510.hand, OK],
      'DS: B2 990, stack 990, BASE 890');
  }
  {
    const r = await seq([['clear', '18:00:00', { withheld: true }], ['clear510', '18:00:00']]);
    check('HIGH-4 no clear picture: the withheld picture shows no figure; a known same-instant 890 installs', [r[0][0], r[1][0], r[1][1]],
      [null, K.clear510.hand, OK], 'unknown never keeps out a known figure; BASE 890');
  }
  {
    const r = await seq([['clear', '18:00:00'], ['clear', '18:01:00', { withheld: true }], ['clear510', '18:02:00']]);
    check('HIGH-4 control: a later known reading installs over the withheld picture', [r[2][0], r[2][1]], [K.clear510.hand, OK]);
  }
  {
    // Control: the served picture behind a withheld newest one is the clear picture (930, with the 60). A later
    // reading that lost the 60 and reads lower (890) is installed; the withheld picture's unknown figure plays no part.
    const r = await seq([['prior', '18:00:00'], ['prior', '18:01:00', { withheld: true }], ['clear510', '18:02:00']]);
    check('HIGH-4 control: lost the 60, below the clear 930 served behind a withheld picture: installed', [r[1][0], r[2][0], r[2][1]],
      [K.prior.hand, K.clear510.hand, OK], 'TL D1 H1b against the served picture');
  }
  done();
})().catch(error => { console.error(error); process.exitCode = 1; });
