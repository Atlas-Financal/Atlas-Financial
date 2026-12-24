'use strict';
// LANE-B, TL s22 rulings 3 and 4 (W\OPEN-RULINGS.md s22; Astra admission review sections 1 "Disappearing evidence"
// and 3 "Order and freshness"). Red first: each failing case is Astra's own probe reversed, with the hand value
// beside it. Invented household: income 1,400 per pay period, one Budget row planned 400, card B spends 410.
// Hand rule (W\AMENDMENTS-EXPORT.md): Surplus = income - bills - max(total budgeted, total spent) (Amendment 3.7,
// line 313); a card credit of unknown purpose is ignored (line 75); a missing source keeps its last known value and
// must not artificially inflate Surplus (lines 118-119); recalculate from the LATEST evidence (line 121).
const { A, id, day, at, sample, worker, controller, view, cases, Memory } = require('./lib/test-admission-b-world');
const T = t => day + 'T' + t + '.000Z';
const now = T('18:00:00'), earlier = T('17:59:00'), later = T('18:01:00');
const { check, done } = cases();
const run = async (kind, opts = {}) => { const o = sample(kind, opts); const r = await worker(o); return { o, r }; };
const warm = async x => { at(x.r.check.checkedAt); const c = controller(x.o); const p = await c.page(x.r); return { c, p }; };
const amount = p => view(p.data).amount;
const newest = (c, x) => c.mem.readDisplay(x.o.context)?.checkedAt ?? null;
const S = (income, budgeted, spent) => income - Math.max(budgeted, spent);

(async () => {
  const prior = await run('prior', { time: now });         // A: 60 bakery purchase seen at 18:00
  check('setup: 18:00 reading with the 60 purchase', amount((await warm(prior)).p), S(1400, 400, 410 + 60), 'Amendment 3.7 :313');

  // ---- Ruling 3: a purchase already observed this period disappears ------------------------------------
  {
    const { c } = await warm(prior);
    const loss = await run('missing', { time: later });   // 18:01: the 60 is gone, a -25 credit of unknown purpose
    at(later); const p = await c.page(loss.r, loss.o.canonical);
    check('R3 purchase seen at 18:00 missing at 18:01: Surplus', amount(p), S(1400, 400, 410 + 60), 's22 r3; :118-119; Astra results.txt:31 gave 990');
    check('R3 the loss is not installed as current', p.admission, 'rejected-before-display', 's22 r3');
    check('R3 the newest held picture stays 18:00', newest(c, prior), now);
    check('R3 no capture offer from the reading that lost it', c.offers.length, 1, 's22 r3 + r6');
    check('R3 page never blank: a dated retained picture serves', [view(p.data).retained, p.retained], [true, true]);
  }
  {
    const fresh = await run('missing', { time: later });
    const { p } = await warm(fresh);
    check('R3 control: never observed, nothing lost (cold)', [amount(p), p.admission], [S(1400, 400, 410), 'eligible-for-display'], ':75 credit ignored');
  }
  {
    const pending = await run('pending60', { time: now }), posted = await run('posted60', { time: later });
    const { c, p: first } = await warm(pending);
    at(later); const p = await c.page(posted.r, posted.o.canonical);
    check('R3 control: posted replacement linked to the pending 60 installs', [amount(p), p.admission],
      [S(1400, 400, 410 + 60), 'eligible-for-display'], 'explained by the Plaid predecessor link; first ' + amount(first));
  }
  {
    const known = await run('known', { time: later });
    const { c } = await warm(prior);
    at(later); const p = await c.page(known.r, known.o.canonical);
    check('R3 control: the 60 still present with the unknown credit installs', [amount(p), p.admission],
      [S(1400, 400, 410 + 60), 'eligible-for-display']);
  }
  {
    const next = await run('clear', { date: '2026-10-23', time: '2026-10-23T18:00:00.000Z' });
    const { c } = await warm(prior);
    at(next.r.check.checkedAt); const p = await c.page(next.r, next.o.canonical);
    check('R3 control: a new pay period starts clean', [view(p.data).start, amount(p), p.admission],
      ['2026-10-23', S(1400, 400, 0), 'eligible-for-display']);
  }

  // ---- Ruling 4: evidence order by the household's observation time -------------------------------------
  const stepBack = async (label, x, hand, rule, base = prior) => {
    const { c } = await warm(base);
    at(now); const p = await c.page(x.r, x.o.canonical);
    check(label + ': Surplus', amount(p), hand, rule);
    check(label + ': not installed', p.admission, 'rejected-before-display');
    check(label + ': newest held stays', newest(c, base), base.r.check.checkedAt);
    check(label + ': no new capture offer', c.offers.length, 1);
  };
  await stepBack('R4 same plan 17:59 after 18:00 (control)', await run('missing', { time: earlier }), S(1400, 400, 470), 's22 r4');
  await stepBack('R4 plan 420 then 17:59 evidence', await run('missing', { time: earlier, plan: 420 }), S(1400, 420, 470),
    's22 r4 independent of plan; :121; Astra results.txt:46 gave 980');
  await stepBack('R4 equal check time, different rows', await run('missing', { time: now }), S(1400, 400, 470),
    's22 r4 conflicting tie rejected; Astra results.txt:49 gave 990');
  {
    const first = await run('prior', { time: now, bankTime: T('16:00:00') }), lag = await run('clear', { time: later, bankTime: T('13:00:00') });
    const { c } = await warm(first);
    at(later); const p = await c.page(lag.r, lag.o.canonical);
    check('R4 later fetch, earlier bank instant', [amount(p), p.admission, newest(c, first)], [S(1400, 400, 470), 'rejected-before-display', now],
      's22 r4 bank instant; Astra results.txt:51 gave 990');
  }
  {
    const y1 = await run('yesterday', { spend: 470, time: now }), y2 = await run('yesterday', { time: earlier });
    await stepBack('R4 same prior bank day, 18:00 then 17:59', y2, S(1400, 400, 470), 's22 r4; Astra results.txt:53 gave 990', y1);
  }
  {
    const pic = (await warm(prior)).c.mem.exportClear();
    const changed = await run('missing', { time: earlier, plan: 420 });
    const c = controller(changed.o); c.mem.restoreClear(structuredClone(pic));
    at(now); const p = await c.page(changed.r, changed.o.canonical);
    check('R4 restart restores the accepted time (plan changed)', [amount(p), p.admission], [S(1400, 420, 470), 'rejected-before-display'],
      's22 r4 restart; Astra results.txt:62 gave 980');
  }
  {
    const after = await run('prior', { date: '2026-10-23', time: '2026-10-23T18:00:00.000Z' });
    const prev = await run('clear', { date: '2026-10-22', time: '2026-10-23T06:59:00.000Z' });
    const { c } = await warm(after);
    at(prev.r.check.checkedAt); const p = await c.page(prev.r, prev.o.canonical);
    check('R4 a closed period does not become current again', [view(p.data).start, p.admission], ['2026-10-23', 'rejected-before-display'],
      's22 r4; Astra results.txt:69 gave start 2026-10-09');
  }
  {
    const old = await run('missing', { time: earlier, plan: 420 });
    const c = controller(prior.o); at(now);
    const j1 = c.start(old.o.canonical), j2 = c.start(prior.o.canonical);
    c.finish(prior.r, 1); await j2; c.finish(old.r, 0); const got1 = await j1;
    check('R4 older job completing last gets the held picture', [view(got1).amount, newest(c, prior), c.offers.length], [S(1400, 400, 470), now, 1],
      'Astra results.txt:57 gave 980');
  }
  // LANE-B2 (V1): the session-only delivery must be a scoped card hold on the integrated stack. 'known' (the 60
  // purchase plus a -25 card credit of unknown purpose) stays one under lane A's pairing rule; 'distinct' does not
  // (two unlinked 45s now both count, no hold, no session-only delivery, so these cases passed or failed vacuously).
  // Each setup asserts the hold and the session-only display first, so a fixture that stops being scoped fails loudly.
  const sessionOnly = async (c, time = later) => {
    const big = sample('known', { time }); big.large = true;
    const small = await worker(big);
    check('R4 setup: the 18:01 reading is a scoped card hold', [small.data.liveOverlay.scopedCardRefresh === true,
      Memory.displayHoldCodes(small.data)], [true, ['card-purchase-coverage-unconfirmed']], 'fixture guard (not vacuous)');
    at(time); const shown = await c.page(small, big.canonical);
    check('R4 setup: session-only 18:01 delivery shown to its caller', [shown.session, view(shown.data).scoped, amount(shown)],
      [true, true, S(1400, 400, 410 + 60)], ':75 credit ignored; :313');
    check('R4 setup: the session-only delivery is not kept as the held picture', newest(c, { o: big }), now);
  };
  {
    const { c } = await warm(await run('clear', { time: now }));
    await sessionOnly(c);
    const mid = await run('missing', { time: T('18:00:30') });
    const p = await c.page(mid.r, mid.o.canonical);
    check('R4 18:00:30 after the session-only 18:01 delivery is not installed', [p.admission, p.qualified, newest(c, { o: mid.o }), c.offers.length],
      ['rejected-before-display', false, now, 1],
      's22 r3: it lost the 60 the session-only delivery observed and 990 is not below the served 990 (LANE-B5: the mark alone no longer refuses); Astra results.txt:76 installed it');
  }
  {
    // The same order with nothing lost: the 18:00:30 reading keeps the 60 and the credit. LANE-B5 (TL ruling 4, Dec 20:
    // no lane serves a figure above BASE) re-points this check: it is newer than the served 18:00 picture and lower
    // (930 < 990), so it is installed; refusing it served 990 against BASE 930. Was: rejected, newest 18:00, 1 offer.
    const { c } = await warm(await run('clear', { time: now }));
    await sessionOnly(c);
    const mid = await run('known', { time: T('18:00:30') });
    const p = await c.page(mid.r, mid.o.canonical);
    check('R4 18:00:30 with nothing lost, after the 18:01 session-only delivery: lower than the served 990, installed',
      [p.admission, amount(p), newest(c, { o: mid.o }), c.offers.length],
      ['eligible-for-display', S(1400, 400, 470), T('18:00:30'), 2], 'TL ruling 4 (B5): never above BASE 930; :313');
  }
  // Controls that must stay: newer or equal evidence always installs, whatever the plan.
  {
    const { c } = await warm(prior);
    const plan500 = await run('prior', { time: later, plan: 500 });
    at(later); const p = await c.page(plan500.r, plan500.o.canonical);
    check('R4 control: later evidence with a new plan 500 installs', [amount(p), p.admission], [S(1400, 500, 470), 'eligible-for-display']);
  }
  {
    const { c } = await warm(prior);
    at(now); const p = await c.page(prior.r, prior.o.canonical);
    check('R4 control: the exact same reading again installs', [amount(p), p.admission], [S(1400, 400, 470), 'eligible-for-display']);
  }
  {
    const old = await run('missing', { time: earlier });
    const { p } = await warm(old);
    check('R4 control: empty memory has nothing to prove older (accepted as before)', [amount(p), p.admission], [S(1400, 400, 410), 'eligible-for-display']);
  }
  done();
})().catch(error => { console.error(error); process.exitCode = 1; });
void A; void id;
