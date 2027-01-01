'use strict';
// Finding 1 (switch rehearsal): on payday morning the bank feed still shows the evening before. A close
// saved from that reading misses whatever posts late to the period's last day, and a saved close is final.
// Rule: a close is saved only from bank evidence dated AFTER the period's last day. Refused at first, then
// saved correctly later the same day, or the next day. Invented data only.
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const { household, archive, visit, clockOf } = require('./fixtures/saved-history-household');
const Auto = require('../scripts/period-history-auto-capture');
const Capture = require('../scripts/period-history-refresh-capture');
const Gate = require('../scripts/period-history-session-gate');
const History = require('../scripts/private-period-history');

let checks = 0;
const eq = (a, b, m) => { assert.deepEqual(a, b, m); checks++; };
const PERIOD = { start: '2026-10-09', end: '2026-10-22' }, PAYDAY = '2026-10-23';
const EVENING = '2026-10-23T06:20:00.000Z'; // 23:20 on 10-22 in Vancouver (UTC-7), the period's last day
const EARLIER = ['2026-10-12', 50], LATE = [PERIOD.end, 37.45]; // LATE is posted to the last day but seen only on payday
// Hand value: 1,400 pay - 50 - 37.45 = 1,312.55 (without the late purchase, 1,350: the wrong close).
const RIGHT = 1312.55;
const morning = fetchedAt => household({ day: PAYDAY, fetchedAt, balanceAt: EVENING, pay: [PERIOD.start], spend: [EARLIER] });
const scheduled = (input, book) => Auto.runOnce({ canonical: input.data, period: PERIOD, windowStart: input.payload.fetchedAt,
  now: clockOf(input), openStore: async () => book.store, buildInput: () => structuredClone(input),
  observe: async () => ({ qualified: true, evidence: { payload: input.payload } }) });
const surplus = book => book.closes(PERIOD.start).map(r => [r.content.publication.closeStackSurplus.amount, r.content.closingState]);

(async () => {
  const early = ['2026-10-23T07:03:00.000Z', '2026-10-23T07:05:00.000Z', '2026-10-23T15:00:00.000Z']; // 00:03, 00:05, 08:00
  const sameDay = household({ day: PAYDAY, fetchedAt: '2026-10-23T20:30:00.000Z', spend: [EARLIER, LATE] });
  const nextDay = household({ day: '2026-10-24', spend: [EARLIER, LATE] });
  for (const [when, later] of [['the same day', sameDay], ['the next day', nextDay]]) for (const at of early) {
    const byVisit = archive(), bySchedule = archive();
    eq((await visit(morning(at), byVisit)).closing, 'history-closing-date-invalid', at + ': an early visit is refused, and not as finished');
    eq(await scheduled(morning(at), bySchedule), { closing: 'not-due', provider: true }, at + ': the scheduled save is refused too');
    eq([byVisit.closes().length, bySchedule.closes().length], [0, 0], at + ': no close from the evening before');
    eq((await visit(later, byVisit)).closing, 'appended', 'a visit saves it ' + when);
    eq((await scheduled(later, bySchedule)).closing, 'appended', 'the schedule saves it ' + when);
    for (const book of [byVisit, bySchedule]) eq(surplus(book), [[RIGHT, 'complete-at-capture']], 'one close, with the late purchase counted, ' + when);
    eq((await visit(nextDay, byVisit)).closing, 'already-captured', 'and never a second one');
  }

  // One chequing account reads payday while the other still reads the last day (the live page may use that, #1714).
  {
    const book = archive();
    const split = household({ day: PAYDAY, lagging: { 'chequing-b': EVENING }, spend: [EARLIER] });
    eq((await visit(split, book)).closing, 'history-closing-date-invalid', 'one lagging chequing account refuses the close');
    eq(book.closes().length, 0, 'nothing saved');
    eq((await visit(sameDay, book)).closing, 'appended', 'saved once both accounts read payday');
    eq(surplus(book), [[RIGHT, 'complete-at-capture']], 'and correctly');
  }

  // A household that only ever opens Atlas early: the morning after payday the feed still shows payday evening. That is
  // after the period ended, so the close is saved from it and does not wait for a lucky afternoon.
  {
    const book = archive();
    await visit(morning(early[2]), book);
    const nextMorning = household({ day: '2026-10-24', fetchedAt: '2026-10-24T15:00:00.000Z', balanceAt: '2026-10-24T06:20:00.000Z', spend: [EARLIER, LATE] });
    eq((await visit(nextMorning, book)).closing, 'appended', 'the next early visit saves it');
    eq(surplus(book), [[RIGHT, 'complete-at-capture']], 'correctly');
    eq(book.closes()[0].content.asOf, PAYDAY, 'dated by its own bank evidence, payday');
  }

  // capture() itself refuses the named period, whoever asks.
  eq((() => { try { History.capture({ ...morning(early[2]), kind: 'closing', periodStart: PERIOD.start }, { now: clockOf(morning(early[2])) }); return 'saved'; }
    catch (error) { return error.code; } })(), 'history-closing-date-invalid', 'the capture seam refuses evidence dated on the last day');

  // The refusal keeps the day open even when the opening was saved: the same payday is offered again.
  {
    let now = 1e6, worker;
    const owner = Capture.create({ gate: Gate.create(), clock: () => now, log: () => {},
      spawn: () => { worker = new EventEmitter(); worker.terminate = async () => {}; return worker; } });
    const request = { canonical: {}, evidence: { payload: {} }, env: { [Capture.FLAG]: 'on' }, day: PAYDAY };
    eq(owner.offer(request), 'started', 'payday morning');
    await new Promise(r => setImmediate(r));
    worker.emit('message', { closing: (await visit(morning(early[2]), archive())).closing, opening: 'appended' });
    worker.emit('exit', 0);
    now += Capture.RETRY_MS;
    eq(owner.offer(request), 'started', 'later the same payday: tried again');
  }
  console.log('PASS saved close waits for evidence after payday (' + checks + ' checks)');
  process.exit(0);
})().catch(error => { console.error(error); process.exit(1); });
