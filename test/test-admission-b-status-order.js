'use strict';
// LANE-B, TL s22 ruling 4 with the tech lead's 21:25 PT addition (DeepSeek HIGH-2 at server-live-refresh.js
// 849-853, 956-959, 1006-1016, 1227-1242): the main thread must not accept a worker-asserted scopedDelivery or
// peerDisplayOnly as a status-only replacement without the ordering check. Red first: on BASE a session-only
// scoped delivery fetched later but carrying an EARLIER bank instant displaces the held picture at the
// status-only read. Invented household: income 1,400 per pay period, one Budget row planned 400, card B spends 410.
// Hand rule (W\AMENDMENTS-EXPORT.md): Surplus = income - bills - max(total budgeted, total spent) (Amendment 3.7,
// line 313); recalculate from the LATEST evidence (line 121), where "latest" is the household's observation order
// (s22 r4: evidence day, then check time, then bank instant).
const { day, at, sample, worker, controller, view, cases, Memory } = require('./lib/test-admission-b-world');
const T = t => day + 'T' + t + '.000Z';
const now = T('18:00:00'), later = T('18:01:00');
const { check, done } = cases();
const S = (income, budgeted, spent) => income - Math.max(budgeted, spent);
const run = async (kind, opts = {}) => { const o = sample(kind, opts); const r = await worker(o); return { o, r }; };
// LANE-B2 (V1): 'known' (the 60 purchase plus a -25 card credit of unknown purpose) stays a scoped card hold under
// lane A's pairing rule ('distinct' no longer does, so no session-only delivery existed and case 1 passed vacuously).
// Every case first asserts the hold, so a fixture that stops being scoped fails loudly instead of passing.
const sessionOnly = async opts => {
  const o = sample('known', opts); o.large = true; const r = await worker(o);
  check('setup: the 18:01 reading is a scoped card hold (bank ' + opts.bankTime.slice(11, 16) + ')',
    [r.data.liveOverlay.scopedCardRefresh === true, Memory.displayHoldCodes(r.data)], [true, ['card-purchase-coverage-unconfirmed']],
    'fixture guard (not vacuous)');
  return { o, r };
};

(async () => {
  {
    // Held: the 18:00 clear picture with bank instant 16:00. Then an 18:01 session-only scoped delivery whose bank
    // instant is 13:00: a later fetch of older bank evidence. It must not displace the held picture.
    const held = await run('clear', { time: now, bankTime: T('16:00:00') });
    at(now); const c = controller(held.o); await c.page(held.r);
    const lag = await sessionOnly({ time: later, bankTime: T('13:00:00') });
    at(later); const p = await c.page(lag.r, lag.o.canonical);
    check('R4+ session-only delivery with an earlier bank instant: status-only read', [p.session, view(p.data).amount, view(p.data).scoped],
      [false, S(1400, 400, 410), false], 's22 r4 bank instant; TL 21:25 addition (HIGH-2 at 1227-1242)');
    check('R4+ the held picture stays newest', c.mem.readDisplay(held.o.context)?.checkedAt, now);
  }
  {
    // Control: the same session-only delivery with a later bank instant (17:00) is newer evidence and is shown.
    const held = await run('clear', { time: now, bankTime: T('16:00:00') });
    at(now); const c = controller(held.o); await c.page(held.r);
    const next = await sessionOnly({ time: later, bankTime: T('17:00:00') });
    at(later); const p = await c.page(next.r, next.o.canonical);
    check('R4+ control: session-only delivery with a later bank instant is shown to its caller', [p.session, view(p.data).scoped, view(p.data).amount],
      [true, true, S(1400, 400, 410 + 60)], ':75 credit ignored; :313');
  }
  {
    // Control: cold process (no held picture) shows the session-only delivery, as before.
    const cold = await sessionOnly({ time: later, bankTime: T('13:00:00') });
    at(later); const c = controller(cold.o); const p = await c.page(cold.r, cold.o.canonical);
    check('R4+ control: cold session-only delivery is shown', [p.session, view(p.data).scoped, view(p.data).amount], [true, true, S(1400, 400, 410 + 60)]);
  }
  done();
})().catch(error => { console.error(error); process.exitCode = 1; });
