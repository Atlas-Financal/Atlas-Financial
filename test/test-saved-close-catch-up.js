'use strict';
// Finding 2 (switch rehearsal): a pay period whose close could not be saved before the next payday was never saved.
// Rules under test: every ended period without a close is tried again, not only the latest; one still incomplete at the
// next payday is saved marked provisional; a provisional close may be replaced by exactly one complete close, appended
// as a new row; the page never treats a provisional close as final; and a close first saved after the next period had
// ended too does not replace what the page shows for as long as Forecast can rebuild the period. Invented data only.
const assert = require('node:assert/strict');
const { household, archive, visit, clockOf, PAYDAYS } = require('./fixtures/saved-history-household');
const Forecast = require('../public/forecast');
const History = require('../scripts/private-period-history');
const Live = require('../scripts/live-plan');
const Operating = require('../scripts/operating-answer');
const Read = require('../scripts/period-history-read');

let checks = 0;
const eq = (a, b, m) => { assert.deepEqual(a, b, m); checks++; };
const [A, B, C] = PAYDAYS; // A = 10-09..10-22, B = 10-23..11-05, C = 11-06..11-19
const SPEND = [['2026-10-12', 50], ['2026-10-25', 80]];
// Hand values: A 1,400 - 50 = 1,350; B 1,400 - 80 = 1,320.
const good = (day, more = {}) => household({ day, spend: SPEND, ...more });
const noPayA = (day, more = {}) => good(day, { pay: PAYDAYS.filter(d => d !== A), ...more }); // A's pay is not in this reading: A is incomplete
const state = (book, start) => book.closes(start).map(r => [r.content.closingState, r.content.publication.closeStackSurplus?.amount ?? null]);
// A copy has no receipt for its engine commit, so it gets one no invented id is a piece of.
const reseal = candidate => { const { schema, capturedAt, content } = structuredClone(candidate); content.engine.commit = 'f'.repeat(40); return { schema, capturedAt, content, captureId: History.contract.digest({ schema, capturedAt, content }) }; };
const closeOf = (input, start) => { const { payload, ...rest } = structuredClone(input); return History.capture({ ...rest, payload, kind: 'closing', periodStart: start }, { now: clockOf(input) }); };
const LONG_AFTER = '2027-02-10', FOR_IT = { pay: Array.from({ length: 10 }, (_, i) => Forecast.addDays(A, 14 * i)) }; // period A is no longer rebuilt
// Waits for the thing itself. A busy machine may take long; after half a minute the checks that follow fail.
async function until(ready) { for (const end = Date.now() + 30000; !ready() && Date.now() < end;) await new Promise(r => setTimeout(r, 5)); }
async function served(book, day, more) { // what the household's page is given, and what Forecast makes of it
  const lines = [], reader = Read.create({ env: { [Read.FLAG]: 'on' }, openStore: async () => book.store, log: l => lines.push(JSON.parse(l)), gate: { tryAcquire: () => () => {} } });
  reader.withHistory({});
  await until(() => lines.length);
  const history = reader.withHistory({}).periodHistory;
  const input = good(day, more), live = Live.fromObservation(input);
  const views = Forecast.recommend(live.data.plan, Operating.asOfFrom(live.data, {}), { ...Operating.recommendOpts(live.data, {}), periods: [], periodHistory: history }).payPeriodViews;
  return { history, view: start => views.find(v => v.start === start) };
}

(async () => {
  // 1. Missed altogether (Atlas on hold, or nobody opened it): saved, complete, at the next chance.
  {
    const book = archive();
    await visit(good('2026-10-13'), book); // the archive knows period A
    eq((await visit(good('2026-11-07'), book)).closing, 'appended', 'the next visit saves');
    eq([state(book, A), state(book, B)], [[['complete-at-capture', 1350]], [['complete-at-capture', 1320]]], 'both ended periods');
    const before = structuredClone(book.table);
    eq((await visit(good('2026-11-08'), book)).closing, 'already-captured', 'then nothing is left to do');
    eq(book.closes().length, 2, 'no second close');
    eq(book.table.slice(0, before.length), before, 'and no earlier row changes');
  }

  // 2. Incomplete until the next payday, then provisional, then exactly one complete replacement.
  {
    const book = archive();
    await visit(good('2026-10-13'), book);
    for (const day of ['2026-10-27', '2026-11-04']) {
      eq((await visit(noPayA(day), book)).closing, 'history-closing-incomplete', day + ': refused while the next payday has not come');
      eq(book.closes().length, 0, day + ': nothing saved');
    }
    // A reading that is itself cut short is no basis for even a provisional close.
    await visit(noPayA('2026-11-07', { editPayload: p => { p.transactionWindow.hasMore = true; p.transactionWindow.complete = false; } }), book);
    eq(book.closes(A).length, 0, 'a truncated read saves no provisional close');
    eq((await visit(noPayA('2026-11-07'), book)).closing, 'appended', 'after the next payday it is saved');
    eq(book.closes(A).map(r => r.content.closingState), ['provisional'], 'marked provisional');
    eq(state(book, B), [['complete-at-capture', 1320]], 'the latest period is saved complete as usual');
    const first = structuredClone(book.table);
    await visit(noPayA('2026-11-08', { spend: [...SPEND, ['2026-10-14', 5]] }), book);
    eq(book.table, first, 'another incomplete reading adds nothing');

    const page = await served(book, '2026-11-08');
    eq([page.view(A).capturedClose, page.view(A).stackSummary.surplus.amount], [undefined, 1350], 'the page goes on showing the period as it can still be rebuilt');
    const old = (await served(book, LONG_AFTER, FOR_IT)).view(A);
    eq([old.capturedClose.savedOnly, old.capturedClose.closingState], [true, 'provisional'], 'once it cannot, the page shows the row and is told it is provisional');
    eq([old.stackSummary.surplus.trust, old.balanceAfterDeductionsTrust].includes('calculated'), false, 'and shows no figure of it as settled');
    eq(page.view(B).stackSummary.surplus.trust, 'calculated', 'a complete close is unchanged');

    eq((await visit(good('2026-11-10'), book)).closing, 'appended', 'a later complete reading completes it');
    eq(state(book, A).slice(1), [['complete-at-capture', 1350]], 'as one appended complete close');
    eq(book.table.slice(0, first.length), first, 'the provisional row stays byte-identical');
    const after = await served(book, '2026-11-10');
    eq(after.history.filter(r => r.content.kind === 'closing' && r.content.period.start === A).length, 1, 'the page gets one close for the period');
    eq([after.view(A).capturedClose, after.view(A).stackSummary.surplus.amount], [undefined, 1350], 'and still shows what it can rebuild');
    const whole = (await served(book, LONG_AFTER, FOR_IT)).view(A);
    eq([whole.capturedClose.closingState, whole.stackSummary.surplus.amount, whole.stackSummary.surplus.trust],
      ['complete-at-capture', 1350, 'calculated'], 'later the complete one');
    const done = structuredClone(book.table);
    await visit(good('2026-11-12', { spend: [...SPEND, ['2026-10-14', 5]] }), book);
    eq(book.table, done, 'exactly one replacement: a different complete reading adds nothing');
    await assert.rejects(book.store.append({ enabled: true, candidate: closeOf(good('2026-11-13', { spend: [...SPEND, ['2026-10-15', 6]] }), A) }),
      { code: 'history-original-or-closing-conflict' }, 'and the archive itself refuses a third close'); checks++;
  }

  // The latest close comes first. One run then takes at most one missing and one provisional period, in turn, because it
  // holds the archive's only session; while a missing one remains the day is not done.
  {
    const book = archive(), D = '2026-12-04', E = '2026-12-05', later = { pay: [...PAYDAYS, D].filter((d, i, all) => all.indexOf(d) === i) };
    await visit(good('2026-10-13'), book);
    const runs = [];
    for (let i = 0; i < 12; i++) { // the same reading, offered again every ten minutes
      const order = [], input = good(E, later), at = new Date(clockOf(input)().getTime() + i * 600000);
      const store = { ...book.store, append: request => { if (request.candidate.content.kind === 'closing') order.push(request.candidate.content.period.start); return book.store.append(request); } };
      const outcome = await require('../scripts/period-history-refresh-capture').captureOnce({ input, store, now: () => at });
      runs.push([order.length, outcome.closing, outcome.remaining === true]);
    }
    eq(runs[0], [2, 'appended', true], 'the first run saves the latest and one earlier, and is not done');
    eq(Math.max(...runs.map(run => run[0])), 2, 'no run does more');
    eq(runs.at(-1), [0, 'already-captured', false], 'and then the day is done');
    eq(book.closes().map(row => row.content.period.start).sort(), [A, B, C, '2026-11-20'], 'every ended period is saved, once');
  }

  // The part of the server that starts these runs: while more is left the day stays open, with nothing left it closes.
  {
    const { EventEmitter } = require('node:events');
    const answers = [{ closing: 'appended', opening: 'appended', remaining: true }, { closing: 'already-captured', opening: 'already-captured' }];
    let clock = 0, ended = 0;
    const owner = require('../scripts/period-history-refresh-capture').create({ log: () => { ended++; }, clock: () => clock, gate: require('../scripts/period-history-session-gate').create(),
      spawn: () => { const worker = new EventEmitter(); worker.terminate = async () => {}; setImmediate(() => { worker.emit('message', answers.shift()); worker.emit('exit', 0); }); return worker; } });
    const ask = async () => { const before = ended, said = owner.offer({ canonical: {}, evidence: { payload: {} }, env: { [Read.FLAG]: 'on' }, day: '2026-12-05' }); if (said === 'started') await until(() => ended > before); clock += 600001; return said; };
    eq([await ask(), await ask(), await ask()], ['started', 'started', 'done'], 'asked again until nothing is left');
  }

  // 3. An archive that never knew a period does not invent it.
  {
    const book = archive();
    await visit(good('2026-11-07'), book);
    eq([book.closes(A).length, book.closes(B).length], [0, 1], 'periods from before the archive began are left alone');
  }

  // 4. Rows the old version already saved. Provisional: completed once. "Complete" but dated on its own last day
  //    (payday morning, Finding 1): also not final, completed once. Both rows stay as they were.
  for (const wrong of ['provisional', 'last-day']) {
    const book = archive();
    const old = wrong === 'provisional' ? closeOf(noPayA('2026-10-27'), A)
      : (() => { const c = closeOf(household({ day: '2026-10-24', spend: [['2026-10-12', 9]] }), A); c.content.asOf = '2026-10-22'; return reseal(c); })();
    await book.store.append({ enabled: true, candidate: old });
    const row = structuredClone(book.table[0]);
    const page = await served(book, '2026-10-27');
    eq(page.view(A).capturedClose.closingState, old.content.closingState, wrong + ': shown as it was saved');
    eq((await visit(good('2026-10-28'), book)).closing, 'appended', wrong + ': completed by the next complete reading');
    eq(state(book, A).at(-1), ['complete-at-capture', 1350], wrong + ': with the right figure');
    eq(book.table[0], row, wrong + ': the old row is byte-identical');
    eq((await visit(good('2026-10-29'), book)).closing, 'already-captured', wrong + ': once');
  }
  {
    const book = archive();
    await visit(good('2026-10-27'), book);
    const before = structuredClone(book.closes());
    await visit(good('2026-10-29', { spend: [...SPEND, ['2026-10-14', 5]] }), book);
    eq(book.closes(), before, 'a complete close dated after its period is never replaced');
    await assert.rejects(book.store.append({ enabled: true, candidate: closeOf(good('2026-10-29', { spend: [...SPEND, ['2026-10-14', 5]] }), A) }),
      { code: 'history-original-or-closing-conflict' }, 'by the archive rule itself'); checks++;
  }
  // The same figures, first saved as incomplete: the complete close is still recorded, once.
  {
    const book = archive(), whole = closeOf(good('2026-10-27'), A), part = structuredClone(whole);
    part.content.sourceCompleteness = { status: 'incomplete', reasons: ['evidence:reconciliation-unresolved'] };
    part.content.closingState = 'provisional';
    await book.store.append({ enabled: true, candidate: reseal(part) });
    eq((await book.store.append({ enabled: true, candidate: whole })).status, 'appended', 'equal figures do not leave a period provisional');
    eq((await book.store.append({ enabled: true, candidate: whole })).status, 'duplicate', 'a retry of it is a no-op');
    eq(book.closes(A).map(r => r.content.closingState), ['provisional', 'complete-at-capture'], 'two rows, the second complete');
  }

  // 5. A payday transfer already proved for the period is never lost to a replacement that does not show it.
  {
    const book = archive(), sweep = ['2026-10-23', 600];
    await book.store.append({ enabled: true, candidate: closeOf(noPayA('2026-10-27', { sweep }), A) });
    eq(book.closes(A)[0].content.publication.paydayTransferDate, sweep[0], 'the provisional close holds the proved transfer');
    await visit(good('2026-10-28'), book);
    eq(book.closes(A).length, 1, 'a complete reading without the transfer does not replace it');
    await visit(good('2026-10-29', { sweep }), book);
    eq(book.closes(A).map(r => [r.content.closingState, r.content.publication.balanceAfterDeductions]).at(-1), ['complete-at-capture', 600], 'one that shows it does');
  }
  // The opening of a period is an original only when it is read on the period's first day. On any other day the save
  // no longer works the whole page out first as an original that must be refused (#2530).
  {
    const real = Live.fromObservation;
    const opening = async day => {
      const book = archive();
      let readings = 0;
      Live.fromObservation = (...args) => { readings++; return real(...args); };
      try { eq((await visit(good(day), book)).opening, 'appended', day + ': the opening is saved'); } finally { Live.fromObservation = real; }
      return [book.rows().filter(r => r.content.kind !== 'closing').map(r => [r.content.kind, r.content.period.start]), readings];
    };
    // A close is chosen and captured from one reading (#2530). The opening is one more on either day.
    eq(await opening('2026-10-23'), [[['original', B]], 2], 'on payday, an original');
    eq(await opening('2026-10-24'), [[['first-observed', B]], 2], 'the day after, first observed, worked out once');
  }

  console.log('PASS ended pay periods are caught up, provisional once, complete once (' + checks + ' checks)');
  process.exit(0);
})().catch(error => { console.error(error); process.exit(1); });
