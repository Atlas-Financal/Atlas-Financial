'use strict';
// LANE-B2 H1b (TL D1, Dec 19 23:4x PT): a LATER reading that lost an already observed purchase must never serve a
// figure higher than BASE. Lane B's ruling-3 refusal (s22 r3, option B) kept the earlier picture even when the new
// reading read LOWER, so the page showed more than the reading itself (lane B 930, BASE 890, hand 830). The rule: a
// lost-purchase reading whose own Surplus is lower than a held picture's is installed; equal, higher or unknown keeps
// the refusal; anything older is still refused by ruling 4. Red first on BASE+A+F+F2+B+D+P; green with LANE-B2.diff.
// Invented household: income 1,400 per pay period, one Budget row planned 400, card B spends 410 (or as named).
// Hand rule (W\AMENDMENTS-EXPORT.md): Surplus = income - bills - max(total budgeted, total spent) (Amendment 3.7,
// line 313); a card credit of unknown purpose is ignored (line 75); a later complete reading that omits an observed
// purchase may not raise Surplus (s22 r3; lines 118-119).
const { day, at, sample, worker, controller, view, cases } = require('./lib/test-admission-b-world');
const T = t => day + 'T' + t + '.000Z';
const now = T('18:00:00'), later = T('18:01:00'), earlier = T('17:59:00');
const { check, done } = cases();
const S = (income, budgeted, spent) => income - Math.max(budgeted, spent);
const run = async (kind, opts = {}) => { const o = sample(kind, opts); const r = await worker(o); return { o, r }; };
const newest = (c, x) => c.mem.readDisplay(x.o.context)?.checkedAt ?? null;
// Hand Surplus of each invented reading (no code under test). `has60` names the observed 60 bakery purchase.
const kinds = {
  prior: { kind: 'prior', opts: {}, hand: S(1400, 400, 410 + 60), has60: true },              // 930
  prior300: { kind: 'prior', opts: { spend: 300 }, hand: S(1400, 400, 300 + 60), has60: true }, // 1000
  clear: { kind: 'clear', opts: {}, hand: S(1400, 400, 410), has60: false },                  // 990
  clear470: { kind: 'clear', opts: { spend: 470 }, hand: S(1400, 400, 470), has60: false },   // 930
  clear510: { kind: 'clear', opts: { spend: 510 }, hand: S(1400, 400, 510), has60: false },   // 890
};
const step = async (heldName, nextName, time = later) => {
  const held = await run(kinds[heldName].kind, { ...kinds[heldName].opts, time: now });
  const next = await run(kinds[nextName].kind, { ...kinds[nextName].opts, time });
  at(now); const c = controller(held.o); await c.page(held.r);
  at(time); const p = await c.page(next.r, next.o.canonical);
  return { c, held, next, p };
};

(async () => {
  for (const [name, k] of Object.entries(kinds)) {
    const x = await run(k.kind, { ...k.opts, time: now }); at(now); const p = await controller(x.o).page(x.r);
    check(`setup: ${name} alone reads its hand Surplus`, [view(p.data).amount, p.admission], [k.hand, 'eligible-for-display'], ':313');
  }
  {
    // H1b: held 18:00 prior (930, the 60 observed). 18:01 the 60 is gone without a link but card B rose 410 -> 510.
    const { c, next, p } = await step('prior', 'clear510');
    check('H1b later reading lost the 60 but reads lower: Surplus never above BASE', view(p.data).amount, S(1400, 400, 510),
      'TL D1; BASE 890, lane B gave 930; hand with both purchases ' + S(1400, 400, 510 + 60));
    check('H1b the lower reading is installed as current', [p.admission, newest(c, next), c.offers.length], ['eligible-for-display', later, 2]);
  }
  {
    // Control (lane B R3, kept): the loss reads HIGHER (990 > 930): refused, the dated 930 serves.
    const { c, held, p } = await step('prior', 'clear');
    check('control: lost the 60 and reads higher: refused, held 930 serves', [view(p.data).amount, p.admission, newest(c, held), c.offers.length],
      [S(1400, 400, 470), 'rejected-before-display', now, 1], 's22 r3');
  }
  {
    // Control: the loss reads EQUAL (card B 470 replaces 410 + 60): the refusal stays (equal keeps the held one).
    const { c, held, p } = await step('prior', 'clear470');
    check('control: lost the 60, equal Surplus: refused, held 930 serves', [view(p.data).amount, p.admission, newest(c, held)],
      [S(1400, 400, 470), 'rejected-before-display', now], 'TL D1 equal keeps the held one');
  }
  {
    // Control: the lower lost-purchase reading is OLDER (17:59): ruling 4 still refuses it, whatever its figure.
    const { c, held, p } = await step('prior', 'clear510', earlier);
    check('control: lower but older reading still refused by ruling 4', [view(p.data).amount, p.admission, newest(c, held)],
      [S(1400, 400, 470), 'rejected-before-display', now], 's22 r4');
  }
  {
    // Control (H1b bound): the comparison is with the held PICTURE, the one a refusal serves, not with a session-only
    // delivery. Held 18:00 prior with card B 560 (780, the 60 observed); 18:01 a session-only scoped hold (930, the
    // 60 observed) shown to its caller and not kept; 18:02 the 60 is gone, card B 510 (890). 890 is lower than the
    // session-only 930 but higher than the held 780: refused, and the held 780 serves (not higher than the reading).
    const T2 = T('18:02:00');
    const held = await run('prior', { spend: 560, time: now });
    at(now); const c = controller(held.o); await c.page(held.r);
    const big = sample('known', { time: later }); big.large = true;
    const small = await worker(big);
    at(later); const shown = await c.page(small, big.canonical);
    check('H1b bound setup: 18:01 session-only delivery shown (930) and not kept as the held picture',
      [shown.session, view(shown.data).amount, newest(c, held)], [true, S(1400, 400, 410 + 60), now], 'fixture guard (not vacuous)');
    const next = await run('clear', { spend: 510, time: T2 });
    at(T2); const p = await c.page(next.r, next.o.canonical);
    check('control (H1b bound): lost the 60, lower than the session-only 930 but not the held 780: refused, 780 serves',
      [view(p.data).amount, p.admission, newest(c, held)], [S(1400, 400, 560 + 60), 'rejected-before-display', now],
      'TL D1 serve the picture whose Surplus is not higher; s22 r3');
  }
  {
    // Control: nothing lost, later reading with less spending installs as before (no change).
    const { p } = await step('clear', 'prior300');
    check('control: nothing lost, later reading installs', [view(p.data).amount, p.admission], [S(1400, 400, 360), 'eligible-for-display']);
  }
  // Invariant over every ordered pair of different readings, the second one minute later: what is served is never
  // above the second reading's own figure (BASE's); a lost purchase serves the lower of the two, otherwise the second.
  const names = Object.keys(kinds);
  for (const a of names) for (const b of names) {
    if (a === b) continue;
    const { p } = await step(a, b);
    const lost = kinds[a].has60 && !kinds[b].has60;
    const hand = lost ? Math.min(kinds[a].hand, kinds[b].hand) : kinds[b].hand;
    check(`invariant ${a} then ${b} a minute later (${lost ? 'lost 60' : 'nothing lost'}): served ${lost ? '= min' : '= second'}, never above BASE`,
      [view(p.data).amount, view(p.data).amount <= kinds[b].hand], [hand, true]);
  }
  done();
})().catch(error => { console.error(error); process.exitCode = 1; });
