'use strict';
// Capture-on-refresh writer for the hosted period-history archive (#818).
//
// After a qualified live refresh, the server offers that refresh's retained
// source evidence here. When ATLAS_PERIOD_HISTORY_CAPTURE is exactly 'on',
// one background worker thread re-runs the existing capture seam
// (scripts/private-period-history.js) and appends to the hosted PostgreSQL
// archive (scripts/private-period-history-postgres.js):
//   - the latest fully-ended period as one `closing` record, and any earlier
//     ended period the archive knows whose close is missing or not final; and
//   - the current period's baseline, `original` when the observation falls
//     on the opening household day, otherwise `first-observed`.
// A period that already has a closing (or a baseline) is a no-op, so every
// later refresh observes the same rollover harmlessly.
//
// Fire-and-forget by construction: offer() never throws, never awaits the
// store and returns before any capture work starts, and the work runs off
// the main thread. A store failure or a slow store changes and delays
// nothing that is served. Off by default; nothing here reads or serves the
// archive. Its trigger is a served refresh, not a schedule; the one scheduled
// writer is scripts/period-history-auto-capture.js (closing records only).
// Forecast remains the only calculator.
const { Worker, isMainThread, parentPort, workerData } = require('node:worker_threads');
const SessionGate = require('./period-history-session-gate');
const OpenRows = require('./period-open-rows');

const FLAG = 'ATLAS_PERIOD_HISTORY_CAPTURE';
const RETRY_MS = 10 * 60 * 1000;
const WORKER_TIMEOUT_MS = SessionGate.SAVE_LIMIT_MS;
const YIELDED = 'history-capture-yielded';
const DAY_MS = 86400000;
const TERMINAL = new Set(['appended', 'duplicate', 'already-captured', 'not-due']);

// The outcomes a log line may name: these fixed words and nothing else, whatever an error or a worker says.
const OUTCOMES = new Set([...TERMINAL, YIELDED, ...['amendment-provenance-required', 'anchor-mismatch', 'baseline-required', 'capture-busy',
  'capture-clock-owned', 'capture-disabled', 'capture-failed', 'capture-input-invalid', 'capture-integrity-failed', 'capture-order-invalid', 'capture-timeout',
  'claim-invalid', 'claims-unavailable', 'cleanup-failed', 'closing-date-invalid', 'closing-incomplete', 'closing-period-unavailable', 'closing-required',
  'closing-selection-invalid', 'commit-uncertain', 'date-invalid', 'declaration-date-invalid', 'domain-mismatch', 'engine-version-unavailable', 'entry-invalid',
  'financial-date-in-future', 'forecast-capture-failed', 'forecast-period-unavailable', 'head-mismatch', 'integrity-failed', 'invalid', 'io-failed', 'kind-invalid',
  'missing', 'observation-unavailable', 'original-opening-unproven', 'original-or-closing-conflict', 'period-invalid', 'private-input-invalid', 'projection-invalid',
  'projection-provider-text', 'reading-refused', 'reason-invalid', 'reconstruction-period-invalid', 'record-invalid', 'replay-mismatch', 'revision-invalid',
  'revision-reason-required', 'revision-unavailable', 'schema-invalid', 'session-lost', 'session-unguarded', 'source-time-invalid', 'store-config-invalid',
  'store-tls-required', 'store-unavailable', 'store-unconfigured', 'time-invalid', 'window-claimed'].map(word => 'history-' + word)]);
const known = (value, fallback = 'history-capture-failed') => OUTCOMES.has(value) ? value : fallback;
function code(error, fallback) { return known(error && (error.code || error.message), fallback); }
// The connection owner's sanitized stage / category / SQLSTATE (never driver
// text). Re-validated here against fixed shapes so a log line can only ever
// carry three short fixed fields: a lowercase stage, a lowercase category and
// an upper-case code or null. Anything else is dropped, never logged.
function cleanDiagnostic(value) {
  try {
    if (!value || typeof value !== 'object' || Array.isArray(value) || Object.getPrototypeOf(value) !== Object.prototype) return null;
    const keys = Object.keys(value).sort();
    if (keys.join(',') !== 'category,code,stage') return null;
    const { stage, category, code: sql } = value;
    if (typeof stage !== 'string' || !/^[a-z][a-z-]{0,23}$/.test(stage)) return null;
    if (typeof category !== 'string' || !/^[a-z][a-z-]{0,23}$/.test(category)) return null;
    if (sql !== null && (typeof sql !== 'string' || !/^[A-Z0-9_]{3,40}$/.test(sql))) return null;
    return Object.freeze({ stage, category, code: sql });
  } catch (_) { return null; }
}
function diagnosticOf(error) { try { return cleanDiagnostic(error && error.diagnostic); } catch (_) { return null; } }
// Did this save add a record, or was it cut short so that nobody can say? Then the page's list is read again (#2513).
const mayHaveWritten = outcome => !outcome || outcome.wrote === true || [outcome.closing, outcome.opening]
  .some(word => ['appended', YIELDED, 'history-capture-timeout', 'history-commit-uncertain'].includes(word));
function samePeriod(row, period) { return row.period.start === period.start && row.period.end === period.end; }

// Must a close wait (server-observation-memory closeGap)? 'lost': the reading lacks a purchase the ended period had shown, or an account has
// not shown that period's end.
// 'unseen': nobody can say what it had shown; only an archive that never held a row has nothing to lose by going on.
function mustWait(closeWaits, rows) { return !!closeWaits && (closeWaits !== 'unseen' || rows.length > 0); }

// Decides and appends against an already-open store. Exported for tests;
// production reaches it only through the worker below. Never throws.
// `decided`: may an earlier period be saved for good (server-observation-memory decided)? Without it nobody has asked.
async function captureOnce({ input, store, transferPeriods = [], closeWaits = false, olderCheck, decided, stillListed, unpaidAfterWaitEnds = [], fiveDeliveredMinimumEnds = [], cardWaits = [], now = () => new Date() }) {
  const History = require('./private-period-history');
  const result = { closing: 'history-capture-failed', opening: 'history-capture-failed' };
  let rows, diagnostic = null, wrote = false;
  try {
    rows = await store.read({ withRecords: true });
    // What an earlier period really took off is what its saved close says, as on the page.
    input = { ...input, earlierCloses: await require('./period-history-read').earlierCloses(store, rows) };
  } catch (error) {
    const c = code(error, 'history-store-unavailable'); const d = diagnosticOf(error);
    return d ? { closing: c, opening: c, diagnostic: d } : { closing: c, opening: c };
  }
  async function append(candidate, exists) {
    if (exists(candidate.content.period)) return 'already-captured';
    try {
      const appended = await store.append({ enabled: true, candidate });
      if (appended.status === 'appended') wrote = true;
      return appended.status;
    } catch (error) {
      diagnostic = diagnostic || diagnosticOf(error);
      // A concurrent writer that won the singleton is the same no-op.
      return code(error, 'history-store-unavailable') === 'history-original-or-closing-conflict'
        ? 'already-captured' : code(error, 'history-store-unavailable');
    }
  }
  const closed = rows.filter(row => row.kind === 'closing');
  const complete = content => content.sourceCompleteness?.status === 'complete';
  // One that lacks only its Surplus (#2561) may still have it filled in; the store decides whether this reading may.
  const open = row => History.closeNotFinal(row) || row.surplusMissing === true;
  const saves = content => !closed.some(row => samePeriod(row, content.period) && !(complete(content) && open(row)));
  const finalEnds = new Set(closed.filter(row => !History.closeNotFinal(row)).map(row => row.period.end));
  function noteFinal(outcome, content) {
    if ((outcome === 'appended' || outcome === 'duplicate') && !History.closeNotFinal(content)) finalEnds.add(content.period.end);
  }
  // Earlier ended periods still without a final close. Their next payday has passed, so one with none at all is now saved
  // as it stands, marked provisional, unless the read itself was cut short. Runs last, and at most one missing and one
  // provisional period a run, in turn: this run holds the archive's only session, which the page and the saved picture
  // also need. While a missing one remains the day is not done, so the next visit goes on.
  async function catchUp(after) {
    const earlier = History.earlierEndedPeriods(input.data.plan, after, rows);
    // A kept list proves that this older period was observed even if the archive started later.
    // The archive never knew this one (`listedOnly`): it gets a record only when it is whole, never a provisional one.
    let listedOnly = null;
    if (olderCheck?.tracked && olderCheck.period.end < after.start
      && !earlier.some(period => period.end === olderCheck.period.end)) earlier.unshift(listedOnly = olderCheck.period);
    const due = earlier.filter(period => !closed.some(row => samePeriod(row, period) && !open(row)));
    const missing = due.filter(period => !closed.some(row => samePeriod(row, period)));
    const inTurn = (list, every) => list.length ? [list[Math.floor(now().getTime() / every) % list.length]] : [];
    const protectedPeriod = due.find(period => olderCheck?.tracked && period.end === olderCheck.period.end);
    const other = due.filter(period => period !== protectedPeriod);
    const picks = [...inTurn(other.filter(row => missing.includes(row)), RETRY_MS),
      ...inTurn(other.filter(row => !missing.includes(row)), DAY_MS)];
    if (protectedPeriod && !olderCheck.wait) {
      const index = picks.findIndex(period => missing.includes(period) === missing.includes(protectedPeriod));
      if (index < 0) picks.push(protectedPeriod);
      else picks[index] = protectedPeriod;
    }
    let left = missing.length;
    for (const period of picks) {
      // A still-listed bank row prevents even a provisional catch-up record, however old the period is.
      if (stillListed?.(period)) continue;
      let outcome;
      try {
        const earlier = History.capture({ ...input, kind: 'closing', periodStart: period.start }, { now, unpaidAfterWaitEnds, fiveDeliveredMinimumEnds, cardWaits });
        // A period with something missing is not picked above; one picked here lacks nothing the server showed, so it may be provisional.
        if (!saves(earlier.content) || (!complete(earlier.content) && (period === listedOnly
          || earlier.content.sourceCompleteness.reasons.some(reason => reason.startsWith('transport:'))))) continue;
        // Its age is no answer: without one about its open rows it gets no final record.
        if (complete(earlier.content) && decided && !decided(period)) continue;
        outcome = await append(earlier, () => false);
        noteFinal(outcome, earlier.content);
      } catch (error) { outcome = code(error, 'history-capture-failed'); }
      // Forecast no longer publishes a period this old: nothing can ever be saved for it.
      const over = outcome === 'history-forecast-period-unavailable';
      if (missing.includes(period) && (over || TERMINAL.has(outcome))) left--;
      if (over) continue;
      if (outcome === 'appended' ? result.closing === 'already-captured' : !TERMINAL.has(outcome)) result.closing = outcome;
    }
    if (left || (protectedPeriod && !finalEnds.has(protectedPeriod.end))) result.remaining = true;
  }
  let latest = null;
  try {
    const candidate = History.captureClosing(input, { now, unpaidAfterWaitEnds, fiveDeliveredMinimumEnds, cardWaits });
    latest = candidate.content.period;
    // What was not good enough to display is not good enough to save (TL rulings
    // D15 and G2, the same guard as period-history-auto-capture.js runOnce): a
    // close whose own source completeness is not complete is a provisional
    // incomplete close, which does not count as saved history. Save nothing, so
    // a later complete reading can still save the close. An existing close wins.
    // One that is not final (provisional) can still be completed, once.
    result.closing = saves(candidate.content) && (mustWait(closeWaits, rows) || !complete(candidate.content))
      ? 'history-closing-incomplete' : await append(candidate, period => !saves(candidate.content));
    noteFinal(result.closing, candidate.content);
    // The ordinary qualified refresh already holds the payload. Reproduce each
    // observed surplus through capture; a wake-up hint alone never enters history.
    const starts = new Set(transferPeriods.map(period => period.start));
    if (History.paydayTransferAmount(candidate.content) !== null) starts.add(candidate.content.period.start);
    for (const start of starts) {
      if (!closed.some(row => row.period.start === start)) continue;
      let correction;
      try {
        correction = History.capture({ ...input, kind: 'actual-correction', periodStart: start,
          reason: History.PAYDAY_TRANSFER_CORRECTION }, { now });
      } catch (error) {
        // This particular archived period has no row in today's Forecast.
        // Do not give it a correction or interrupt other published periods.
        if (error?.code === 'history-forecast-period-unavailable') continue;
        throw error;
      }
      if (!History.paydayCorrection(correction.content)) continue;
      // The correction carries one fact into the saved close: this transfer. So it is judged on the
      // proof of the transfer, not on unrelated bills. A reading that does not prove it saves nothing
      // and is asked again later (a refusal is not terminal).
      if (!History.paydayTransferProved(correction.content)) {
        if (result.closing === 'already-captured') result.closing = 'history-closing-incomplete';
        continue;
      }
      const write = await store.append({ enabled: true, candidate: correction });
      if (write.status === 'appended') { wrote = true; result.closing = 'appended'; }
    }
  } catch (error) {
    const c = code(error, 'history-capture-failed');
    // Evidence still dated inside the period (payday morning) is not terminal: the same day is tried again.
    result.closing = c === 'history-closing-period-unavailable' ? 'not-due' : c;
  }
  try {
    // Only on the pay period's own first day can capture() accept an original opening. On any other day it works the whole
    // page out before it refuses, so that attempt is left out and the answer is the same (#2530).
    const Forecast = require('../public/forecast'), today = Forecast.financialDate(now().toISOString());
    const BASELINES = ['original', 'first-observed', 'reconstructed'];
    const opened = period => rows.some(row => BASELINES.includes(row.kind) && samePeriod(row, period));
    const cycle = Forecast.spendingCycle(input.data?.plan, today);
    // A running period that has its opening gets no second one: the calendar and the archive say so before a page is worked out for it.
    // That page stood on top of the close's, and the host was killed for memory there (#2805).
    // A reading from before payday that is saved after it opens the period it was read in, not the one that runs by now.
    const readIn = Forecast.spendingCycle(input.data?.plan, Forecast.financialDate(input.payload.fetchedAt));
    if (cycle && readIn?.start === cycle.start && opened(cycle)) result.opening = 'already-captured';
    else {
      let candidate = null;
      if (cycle?.start === today) {
        try { candidate = History.capture({ ...input, kind: 'original' }, { now }); }
        catch (error) { if (code(error) !== 'history-original-opening-unproven') throw error; }
      }
      candidate ||= History.capture({ ...input, kind: 'first-observed' }, { now });
      result.opening = await append(candidate, opened);
    }
  } catch (error) { result.opening = code(error, 'history-capture-failed'); }
  try { if (latest) await catchUp(latest); } catch (error) { result.closing = code(error, 'history-capture-failed'); }
  if (olderCheck) result.finalCloseEnds = [...finalEnds];
  if (diagnostic) result.diagnostic = diagnostic;
  // An earlier period can be saved in a run whose own close is refused: then neither word says so.
  if (wrote && result.closing !== 'appended' && result.opening !== 'appended') result.wrote = true;
  return result;
}

// Builds the capture input from the same sources the served refresh used:
// canonical data, the retained source evidence, the live account map, the
// transaction-identity rules and the monthly periods file. `options.periodsFile`
// exists for tests; production uses public/periods.json.
function inputFor(canonical, payload, env, options = {}) {
  const fs = require('node:fs');
  const path = require('node:path');
  const Observer = require('./provider-observe');
  const periodsFile = options.periodsFile || path.join(__dirname, '..', 'public', 'periods.json');
  // The parsed file itself: the object the served path gives Forecast
  // (operating-answer.js loadPeriods). The seam validates its shape and fails
  // closed on a missing or malformed file (null).
  const periods = fs.existsSync(periodsFile) ? JSON.parse(fs.readFileSync(periodsFile, 'utf8')) : null;
  const identity = fs.existsSync(Observer.DEFAULT_IDENTITY)
    ? JSON.parse(fs.readFileSync(Observer.DEFAULT_IDENTITY, 'utf8')) : { rules: [], billPaymentPayees: [] };
  return { data: canonical, payload, accountMap: Observer.loadLiveAccountMap(env, canonical), identity, periods };
}

// The worker's whole job, as a function so it can be exercised in-process.
// Resolves to the one message the worker posts: fixed codes, plus the
// connection owner's sanitized diagnostic when the store refused. Never throws.
async function runWorker({ canonical, payload, priorPostedBillReceipts, transferPeriods, closeWaits, env, open, readShared, buildInput = inputFor, now } = {}) {
  let store = null;
  try {
    // Before the archive is opened: the role allows one session.
    // A reading that says nothing of the ended periods answers nothing about them.
    let olderCheck, undecided = null, overdue = false, unpaidAfterWaitEnds = [], fiveDeliveredMinimumEnds = [], cardWaits = [], decided = closeWaits ? () => false : undefined, stillListed;
    if (closeWaits?.known) {
      const memory = require('./server-observation-memory');
      const stored = await (readShared || require('./retained-picture-store').readShared)(env);
      const older = memory.olderCloseGap(closeWaits, stored);
      if (closeWaits.older) olderCheck = { period: closeWaits.older.period, tracked: older !== undefined, wait: older };
      const asked = closeWaits;
      const olderRow = period => [asked.older, ...(asked.earlier || [])].find(row => row?.period.end === period.end);
      decided = period => {
        try { return memory.decided(olderRow(period), asked.current, stored, asked.known.scope); }
        catch (_) { return false; }
      };
      stillListed = period => {
        try { return memory.openJudged(olderRow(period) || { period }, asked.current, stored, asked.known.scope).stillListed; }
        catch (_) { return false; }
      };
      try {
        const { current, known: { scope }, known: latest } = closeWaits, judged = row => (current && row?.period ? memory.openJudged(row, current, stored, scope) : null);
        undecided = judged(latest);
        unpaidAfterWaitEnds = [latest, closeWaits.older, ...(closeWaits.earlier || [])].filter(row => row?.period
          && OpenRows.unpaidAfterWait(row.period, judged(row), current)).map(row => row.period.end);
        fiveDeliveredMinimumEnds = [latest, closeWaits.older, ...(closeWaits.earlier || [])].filter(row => row?.period && OpenRows.minimumAbsenceAfterFive(row.period, judged(row), current)).map(row => row.period.end);
        cardWaits = OpenRows.cardWaits([undecided, ...[closeWaits.older, ...(closeWaits.earlier || [])].map(judged)].map(one => one?.list).filter(Boolean), current);
        // The periods before that too: only a refresh still tries to save them.
        overdue = undecided?.overdue || [closeWaits.older, ...(closeWaits.earlier || [])].some(row => judged(row)?.overdue);
      } catch (_) { /* Only the log's words. */ }
      closeWaits = memory.closeGap(closeWaits.known, closeWaits.current, stored);
    }
    let input;
    try { input = { ...buildInput(canonical, payload, env), priorPostedBillReceipts }; }
    catch (_) { return { closing: 'history-capture-input-invalid', opening: 'history-capture-input-invalid' }; }
    const openStore = open || (() => require('./private-period-history-postgres').openPeriodHistoryPostgres({ env }));
    try { store = await openStore(); }
    catch (error) {
      const c = code(error, 'history-store-unavailable'); const d = diagnosticOf(error);
      return d ? { closing: c, opening: c, diagnostic: d } : { closing: c, opening: c };
    }
    const outcome = await captureOnce({ input, store, transferPeriods, closeWaits, olderCheck, decided, stillListed, unpaidAfterWaitEnds, fiveDeliveredMinimumEnds, cardWaits, now });
    const note = overdue ? OpenRows.NOTES.overdue : outcome.closing === 'appended' && undecided?.without.length ? OpenRows.NOTES.without : null;
    return note ? { ...outcome, note } : outcome;
  } catch (_) {
    return { closing: 'history-capture-failed', opening: 'history-capture-failed' };
  } finally {
    if (store) { try { await store.retire(); } catch (_) { /* session owner retires */ } }
  }
}

if (!isMainThread && workerData && workerData.periodHistoryCapture === true) {
  runWorker({ canonical: workerData.canonical, payload: workerData.payload,
    priorPostedBillReceipts: workerData.priorPostedBillReceipts, transferPeriods: workerData.transferPeriods,
    closeWaits: workerData.closeWaits, env: process.env })
    .then(message => parentPort.postMessage(message));
}

// Main-thread owner. One capture worker at a time; a day whose closing and
// opening both reached a terminal state is not re-attempted; a failed day is
// retried no sooner than RETRY_MS. A refresh that starts stops the capture,
// once; it is offered again after that refresh, unless a newer reading was, and
// then runs to its end. Results are logged as fixed codes only.
function create({ log = line => console.log(line), clock = () => Date.now(), spawn, gate = SessionGate.shared, onFinalCloses } = {}) {
  let running = false, doneDay = null, doneTransfers = null, lastAttempt = -Infinity, lastTransfers = null, lastReady = '';
  let deferred = null;
  const start = spawn || ((data, env) => new Worker(__filename, { workerData: data, env }));
  // Keep the newest offer until `free` resolves; it already has its payload.
  // Whoever took the session first by then is waited for as well.
  function later(request, free) {
    if (!deferred) free.then(() => {
      const next = deferred, held = gate.currentRelease?.();
      deferred = null;
      if (held) later(next, held); else offer(next);
    });
    deferred = request;
    return 'busy';
  }
  // A qualified transfer can arrive during the first close or an archive read.
  function busy(request) {
    const held = gate.currentRelease?.();
    return held && (request.transferPeriods?.length || request.closeWaits?.ready) ? later(request, held) : 'busy';
  }
  function offer(request = {}) {
    const { canonical, evidence, env, day, transferPeriods = [], closeWaits = false } = request;
    let release = null;
    try {
      if (!env || env[FLAG] !== 'on') return 'disabled';
      const refreshing = gate.afterRefresh?.();
      if (refreshing) return later(request, refreshing);
      if (running) return busy(request);
      const transfers = JSON.stringify(transferPeriods);
      if (day && day === doneDay && transfers === doneTransfers) return 'done';
      const ready = closeWaits?.ready || '';
      if (clock() - lastAttempt < RETRY_MS && (!transferPeriods.length || transfers === lastTransfers)
        && (!ready || ready === lastReady)) return 'throttled';
      if (!evidence || !evidence.payload || !canonical) return 'no-evidence';
      let worker, finish, ended = null, message = null;
      const end = reason => {
        ended ||= message || { closing: reason, opening: reason };
        // The stopped worker may still own the only archive session.
        // Wait for termination or exit; rejection itself proves neither.
        if (worker) Promise.resolve().then(() => worker.terminate()).then(() => finish(ended), () => {});
      };
      // The archive role allows one session: a read in flight owns it. Skip
      // this offer without spending the retry window; the next refresh offers
      // again.
      const waiting = gate.beforeSave?.();
      if (waiting) return later(request, waiting);
      release = gate.tryAcquire(() => end(YIELDED));
      if (!release) return busy(request);
      running = true; lastAttempt = clock(); lastTransfers = transfers; lastReady = ready;
      // Deferred: no capture work, clone or worker start runs inside the
      // caller's publication turn.
      setImmediate(() => {
        let timer, settled = false;
        finish = outcome => {
          if (settled) return;
          settled = true; running = false; clearTimeout(timer); release(outcome?.closing === YIELDED, mayHaveWritten(outcome));
          const ok = outcome && TERMINAL.has(outcome.closing) && TERMINAL.has(outcome.opening) && outcome.remaining !== true;
          if (ok && day) { doneDay = day; doneTransfers = transfers; }
          if (closeWaits?.known?.scope && Array.isArray(outcome?.finalCloseEnds)) {
            try { onFinalCloses?.(closeWaits.known.scope, outcome.finalCloseEnds); } catch (_) { /* Memory only. */ }
          }
          const diagnostic = outcome ? cleanDiagnostic(outcome.diagnostic) : null;
          log(JSON.stringify({ type: 'period-history-capture',
            closing: known(outcome?.closing), opening: known(outcome?.opening),
            ...(outcome?.remaining === true ? { remaining: true } : {}),
            ...(Object.values(OpenRows.NOTES).includes(outcome?.note) ? { note: outcome.note } : {}),
            ...(diagnostic ? { diagnostic } : {}) }));
          if (outcome?.closing !== YIELDED) return;
          lastAttempt = -Infinity;
          if (!deferred) later(request, gate.afterRefresh() || Promise.resolve());
        };
        const begin = () => {
          if (ended) return finish(ended);
          try {
            worker = start({ periodHistoryCapture: true, canonical, payload: evidence.payload, transferPeriods, ...(closeWaits ? { closeWaits } : {}),
              priorPostedBillReceipts: evidence.postedBillReceipts }, env);
            timer = setTimeout(() => end('history-capture-timeout'), WORKER_TIMEOUT_MS);
            if (timer.unref) timer.unref();
            worker.once('message', value => { if (!ended) message = value; });
            worker.once('error', () => {});
            worker.once('exit', () => finish(ended || message));
            // An in-flight capture never holds process shutdown. Its store
            // write is one BEGIN..COMMIT, so an exit mid-capture keeps nothing
            // partial, and the next refresh after restart offers the day again.
            // After the listeners: adding a 'message' listener re-refs a worker.
            if (typeof worker.unref === 'function') worker.unref();
          } catch (_) { finish(null); }
        };
        // The worker that stays loaded between refreshes ends first (refresh-engine.js).
        const room = gate.roomForSave?.();
        if (room) room.then(begin); else begin();
      });
      return 'started';
    } catch (_) { running = false; if (release) release(); return 'failed'; }
  }
  return Object.freeze({ offer });
}

module.exports = { FLAG, RETRY_MS, YIELDED, code, known, mustWait, mayHaveWritten, captureOnce, runWorker, cleanDiagnostic, inputFor, create };
