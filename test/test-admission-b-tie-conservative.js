'use strict';
// LANE-B2 H1 (TL D1 YES, Dec 19 23:4x PT, the same-instant tie): two different readings at the SAME check
// instant. TL s22 ruling 4 refuses a "conflicting tie"; refusing a tie whose second reading shows MORE spending kept
// the higher figure (DeepSeek H1: lane B 990, BASE 930, hand 930). Rule (TL D1): on a same-instant conflict keep
// the picture whose Surplus is not higher; if equal (or unknown) keep the held one. Invariant: the served figure is
// never higher than either reading. Red first on BASE+A+F+F2+B+D+P (lane B's tie rule); green with LANE-B2.diff.
// Invented household: income 1,400 per pay period, one Budget row planned 400, card B spends 410 (or as named).
// Hand rule (W\AMENDMENTS-EXPORT.md): Surplus = income - bills - max(total budgeted, total spent) (Amendment 3.7,
// line 313); a card credit of unknown purpose is ignored (line 75); a missing source must not artificially inflate
// Surplus (lines 118-119).
const { day, at, sample, worker, controller, view, cases } = require('./lib/test-admission-b-world');
const T = t => day + 'T' + t + '.000Z';
const now = T('18:00:00');
const { check, done } = cases();
const S = (income, budgeted, spent) => income - Math.max(budgeted, spent);
const run = async (kind, opts = {}) => { const o = sample(kind, { time: now, ...opts }); const r = await worker(o); return { o, r }; };
const newest = (c, x) => c.mem.readDisplay(x.o.context)?.checkedAt ?? null;
// Hand Surplus of each invented reading (no code under test): card B 410 (or `spend`), the 60 bakery purchase on
// card A where named, the -25 unknown-purpose credit ignored.
const kinds = {
  clear: { kind: 'clear', opts: {}, hand: S(1400, 400, 410) },                  // 990
  prior: { kind: 'prior', opts: {}, hand: S(1400, 400, 410 + 60) },             // 930
  missing: { kind: 'missing', opts: {}, hand: S(1400, 400, 410) },              // 990, rows differ from clear
  clear510: { kind: 'clear', opts: { spend: 510 }, hand: S(1400, 400, 510) },   // 890
  prior300: { kind: 'prior', opts: { spend: 300 }, hand: S(1400, 400, 300 + 60) }, // 1000 (budgeted 400 > spent 360)
};
const tie = async (heldName, nextName, extra = {}) => {
  const held = await run(kinds[heldName].kind, { ...kinds[heldName].opts, ...(extra.heldOpts || {}) });
  const next = await run(kinds[nextName].kind, { ...kinds[nextName].opts, ...(extra.nextOpts || {}) });
  at(now); const c = controller(held.o); const first = await c.page(held.r);
  at(now); const p = await c.page(next.r, next.o.canonical);
  return { c, held, next, first, p };
};

(async () => {
  for (const [name, k] of Object.entries(kinds)) {
    const { p } = await (async () => { const x = await run(k.kind, k.opts); at(now); const c = controller(x.o); return { p: await c.page(x.r) }; })();
    check(`setup: ${name} alone reads its hand Surplus`, [view(p.data).amount, p.admission], [k.hand, 'eligible-for-display'], ':313');
  }
  {
    // DeepSeek H1: 18:00 clear (990) held; a second 18:00 reading adds the 60 purchase (930).
    const { c, held, p } = await tie('clear', 'prior');
    check('H1 same instant, second reading shows more spending: Surplus', view(p.data).amount, S(1400, 400, 470),
      's22 r4 tie + :118-119; lane B gave 990, BASE 930');
    check('H1 the lower reading is installed', [p.admission, newest(c, held), c.offers.length], ['eligible-for-display', now, 2]);
  }
  {
    // DeepSeek case 22: the same with bank instants 16:00 then 17:00.
    const { p } = await tie('clear', 'prior', { heldOpts: { bankTime: T('16:00:00') }, nextOpts: { bankTime: T('17:00:00') } });
    check('H1 same instant, later bank instant, more spending: Surplus', [view(p.data).amount, p.admission], [S(1400, 400, 470), 'eligible-for-display'],
      'DeepSeek case 22 gave 990');
  }
  {
    // A tie that both drops the observed 60 and raises another purchase (card B 410 -> 510): lower Surplus, served.
    const { p } = await tie('prior', 'clear510');
    check('H1 same instant, lost 60 but lower Surplus overall: never higher than either reading', [view(p.data).amount, p.admission],
      [S(1400, 400, 510), 'eligible-for-display'], 's22 r3 "may not raise Surplus"; lane B gave 930');
  }
  {
    // Control (lane B's own, kept): the second reading LOSES the 60 at the same instant (990 > 930): refused.
    const { c, held, p } = await tie('prior', 'clear');
    check('control: same instant, second reading loses the 60: refused, held 930 serves', [view(p.data).amount, p.admission, newest(c, held), c.offers.length],
      [S(1400, 400, 470), 'rejected-before-display', now, 1], 's22 r3/r4');
  }
  {
    // Control: equal Surplus, different rows (the unknown-purpose credit appears): keep the held picture.
    const { c, held, p } = await tie('clear', 'missing');
    check('control: same instant, equal Surplus, different rows: held picture kept', [view(p.data).amount, p.admission, newest(c, held), c.offers.length],
      [S(1400, 400, 410), 'rejected-before-display', now, 1], 'TL D1: equal keeps the held one');
  }
  {
    // Control: same instant, different bank time only, equal rows: equal Surplus, held kept (lane B behaviour).
    const { p } = await tie('clear', 'clear', { heldOpts: { bankTime: T('16:00:00') }, nextOpts: { bankTime: T('17:00:00') } });
    check('control: same instant, same rows, later bank time only: held kept', [view(p.data).amount, p.admission], [S(1400, 400, 410), 'rejected-before-display']);
  }
  {
    // Control: the exact same reading again installs.
    const { p } = await tie('prior', 'prior');
    check('control: exact repeat installs', [view(p.data).amount, p.admission], [S(1400, 400, 470), 'eligible-for-display']);
  }
  // Invariant over every ordered pair of different invented readings at the same instant: the served Surplus is
  // the lower of the two hand values (never higher than either reading).
  const names = Object.keys(kinds);
  for (const a of names) for (const b of names) {
    if (a === b) continue;
    const { p } = await tie(a, b);
    check(`invariant ${a} then ${b} at the same instant: served = min`, view(p.data).amount, Math.min(kinds[a].hand, kinds[b].hand));
  }
  done();
})().catch(error => { console.error(error); process.exitCode = 1; });
