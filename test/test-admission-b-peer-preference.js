'use strict';
// LANE-B, tech lead 21:25 PT item 5: the server must not prefer an incomplete peer picture over a complete retained
// one. Red first: Astra admission review section 2 ("direct caller") reversed. On BASE the serve() caller of a
// proved peer reading receives the peer picture (transaction coverage incomplete, Surplus unknown) although the
// complete 18:00 picture is retained. Invented household: income 1,400 per pay period, one Budget row planned 400,
// card B spends 410, card A a 60 purchase. Hand rule (W\AMENDMENTS-EXPORT.md): Surplus = income - bills -
// max(total budgeted, total spent) (Amendment 3.7, line 313); a missing source must not change Surplus and keeps its
// last known value (lines 118-119).
const { day, at, sample, worker, controller, view, cases } = require('./lib/test-admission-b-world');
const T = t => day + 'T' + t + '.000Z';
const now = T('18:00:00'), later = T('18:01:00');
const { check, done } = cases();
const S = (income, budgeted, spent) => income - Math.max(budgeted, spent);
const run = async (kind, opts = {}) => { const o = sample(kind, opts); const r = await worker(o); return { o, r }; };
const pick = d => { const v = view(d); return [v.coverage, v.amount, v.retained]; };

(async () => {
  const prior = await run('prior', { time: now });
  const peer = await run('peer', { time: later });
  check('setup: the worker proved the peer reading', peer.r.peerDisplayOnly, true);
  {
    const c = controller(prior.o); at(now); await c.page(prior.r);
    at(later); const job = c.start(peer.o.canonical); c.finish(peer.r); const got = await job;
    check('P5 direct caller with a complete retained picture', pick(got), ['complete', S(1400, 400, 410 + 60), true],
      'TL item 5; :118-119; Astra results.txt:43 gave the incomplete peer picture, Surplus null');
  }
  {
    const c = controller(prior.o); at(now); await c.page(prior.r);
    at(later); const p = await c.page(peer.r, peer.o.canonical);
    check('P5 control: page with a compatible picture keeps it', [view(p.data).amount, p.session], [S(1400, 400, 410 + 60), false], 'Astra results.txt:36');
  }
  {
    const c = controller(peer.o); at(later); const job = c.start(peer.o.canonical); c.finish(peer.r); const got = await job;
    check('P5 control: cold direct caller still gets the proved peer picture', pick(got).slice(0, 2), ['incomplete', null]);
  }
  {
    const c = controller(peer.o); at(later); const p = await c.page(peer.r, peer.o.canonical);
    check('P5 control: cold page shows the peer to its session', [p.session, view(p.data).coverage], [true, 'incomplete'], 'Astra results.txt:37');
  }
  done();
})().catch(error => { console.error(error); process.exitCode = 1; });
