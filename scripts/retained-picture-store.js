'use strict';
// Persisted last good picture (owner decision, Dale, 2026-12-01, #821 7315017025: "Yes, use Neon (Recommended)").
//
// Dale, 2026-12-01: "total should never go blank just because of an unknown. It should just show me the latest view of
// what we did know." The last good retained picture (`clearDisplay` in scripts/server-observation-memory.js) lived only
// in process memory, so every deploy or restart lost it and a first read that was withheld showed a blank shell. This
// module saves that ONE picture in the private period-history Neon database (own schema, one row; setup SQL in
// docs/PRIVATE_PERIOD_HISTORY.md) and loads it at boot.
//
// What it is not: it adds no provider and no read of any bank or Lunch Money; it holds only what the retained picture
// already holds; it grants no freshness (the picture keeps its own checkedAt and is served only as the dated retained
// picture); it never replaces a picture this process already holds; and every failure (switch off, no database,
// missing table, corrupt or oversized row, busy session) leaves exactly the memory-only behaviour that existed before.
// Nothing here logs picture content: log lines carry fixed codes only.
const { isDeepStrictEqual } = require('node:util');
const { performance } = require('node:perf_hooks');
const { Worker } = require('node:worker_threads');
const { join } = require('node:path');
const VALIDATION_WORKER = join(__dirname, 'retained-picture-validation-worker.js');
const SessionGate = require('./period-history-session-gate');
const ObservationMemory = require('./server-observation-memory');
const ClosedPeriods = require('./closed-period-display');

const FLAG = 'ATLAS_PERIOD_HISTORY_CAPTURE';
const URL_ENV = 'ATLAS_PERIOD_HISTORY_DATABASE_URL';
const DIAGNOSTIC_ENV = 'ATLAS_RESTORE_TIMING_DIAGNOSTIC';
const WORKER_TIMING_MESSAGE = 'retained-picture-validation-timing';
const READY_OUTCOMES = Object.freeze(['settled', 'timed-out']);
const ATTEST_STATES = Object.freeze([
  'awaiting-attestation', 'confirmed-now', 'stashed-pending-restore', 'stashed-applied',
  'stashed-rejected', 'stashed-stale', 'rejected-identity', 'ignored-identity', 'already-confirmed',
]);
const RESTORE_STATES = Object.freeze([
  'disabled', 'idle', 'loading', 'retry-scheduled', 'pending-confirm',
  'confirmed', 'none-saved', 'kept-memory', 'unavailable',
]);
const SCHEMA = 'atlas-retained-picture/v1';
const SOURCE = 'live';
const MAX_BYTES = 8 * 1024 * 1024;
const RESTORE_WAIT_MS = 4000;
// A restore and a save both validate in the background (the restore's caller waits only RESTORE_WAIT_MS; a save runs after
// the refresh has published), so each may take as long as a refresh may run (LIVE_REFRESH_TIMEOUT_MS, 240 s in
// server-live-refresh.js). The real picture validates in 36 to 39 s: the 30 s bound made the restore time out
// (ignored-validation-timeout, fixed for restore in #2361) and, on the second boot, the save too
// (save-validation-timeout at 07:48:42 UTC, #2307), so no fresh picture was ever saved and the next restart restored an old
// one (#2297).
const VALIDATION_WAIT_MS = 240000;
const RESTORE_VALIDATION_WAIT_MS = VALIDATION_WAIT_MS;
const SESSION_WAIT_MS = 3000;
// The existing history holder may run its full worker deadline.
const BUSY_RETRY_WAIT_MS = SessionGate.SAVE_LIMIT_MS;
const RETRY_MS = 5 * 60 * 1000;
// Bounded cold-start retries when the boot read hits transient archive
// contention (e.g. CONNECTION LIMIT 1 during a rolling deploy or wake-up).
const BOOT_RETRY_DELAY_MS = 5000;
const MAX_BOOT_RETRIES = 2;
const TRANSIENT_LOAD_FAILURES = new Set(['history-store-unavailable', 'history-io-failed']);
const ISO = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{3})?Z$/;

const isObject = value => !!value && typeof value === 'object' && !Array.isArray(value);
const bootMs = () => Math.max(0, Math.round(performance.now()));
const elapsedMs = (start, end = performance.now()) => start == null ? null : Math.max(0, Math.round(end - start));
const isNonNegInt = value => Number.isInteger(value) && value >= 0;
function acceptWorkerTiming(value) {
  if (!isObject(value) || value.type !== WORKER_TIMING_MESSAGE) return null;
  const keys = Object.keys(value);
  if (keys.length !== 3 || !keys.every(k => k === 'type' || k === 'parseStructureMs' || k === 'forecastProjectMs')) return null;
  if ((value.parseStructureMs !== null && !isNonNegInt(value.parseStructureMs))
    || (value.forecastProjectMs !== null && !isNonNegInt(value.forecastProjectMs))) return null;
  return { parseStructureMs: value.parseStructureMs, forecastProjectMs: value.forecastProjectMs };
}
function enabled(env) {
  // Never in demo mode (the made-up household): demo neither loads nor writes it. The demo server also refuses a
  // startup environment carrying either key; this is the second, independent guard.
  return !!env && env.ATLAS_DEMO !== '1' && env[FLAG] === 'on' && typeof env[URL_ENV] === 'string' && env[URL_ENV].length > 0;
}

// A complete, non-withheld, service-ENV retained picture: the only thing ever saved or restored.
function validPicture(p, onTiming, startedAt) {
  const structStart = onTiming ? (startedAt ?? performance.now()) : null;
  const structOk = isObject(p) && isObject(p.context) && p.credentialSource === 'env'
    && p.householdAccountId != null && p.lastBudgetAccountId === p.householdAccountId
    && typeof p.checkedAt === 'string' && ISO.test(p.checkedAt) && Number.isFinite(Date.parse(p.checkedAt))
    && isObject(p.data) && p.data.liveOverlay?.applied === true
    && ObservationMemory.completeTransactionCohort(p.data) && !ObservationMemory.displayWithheld(p.data);
  if (!structOk) {
    if (onTiming) {
      try { onTiming({ parseStructureMs: elapsedMs(structStart), forecastProjectMs: null }); }
      catch (_) { /* Diagnostics only. */ }
    }
    return false;
  }
  const projectStart = onTiming ? performance.now() : null;
  const parseStructureMs = onTiming ? elapsedMs(structStart, projectStart) : null;
  const ok = projectable(p);
  if (onTiming) {
    try { onTiming({ parseStructureMs, forecastProjectMs: elapsedMs(projectStart) }); }
    catch (_) { /* Diagnostics only. */ }
  }
  return ok;
}
// The picture must be USABLE, not only well-formed: it is proved by running, in a guarded dry run, the same path the page
// runs on it. That is the retained dated projection the server serves (live-plan withLatestCompleteRefresh), then the
// Stack's own call into Forecast on the saved plan (public/stack-shell.js prepare: Forecast.recommend with
// Forecast.budgetRecommendInputs, then Forecast.savedBudgetCloseDisplay). Any throw, a result of the wrong shape, or a
// date that is not a real calendar day (Forecast.financialDate, the existing date helper) rejects the row, so an
// incomplete or mistyped plan is never installed, whatever field it is missing. This class is closed here once: the test
// asserts a family of structurally incomplete pictures, not one example.
function projectable(p) {
  try {
    const Live = require('./live-plan');
    const Forecast = require('../public/forecast');
    const day = value => typeof value === 'string' && /^[0-9]{4}-[0-9]{2}-[0-9]{2}$/.test(value) && Forecast.financialDate(value) === value;
    if (!day(p.checkedAt.slice(0, 10))) return false;
    // The plan sections the page reads, by type. Forecast tolerates a missing section as Unknown; a saved picture, which
    // this process wrote whole, must carry every one of them or it is not the picture that was saved.
    const plan = p.data.plan;
    if (!isObject(plan) || !Array.isArray(plan.bills) || !plan.bills.every(isObject) || !isObject(plan.budget) || !Array.isArray(plan.budget.categories)
      || !isObject(plan.startingCash) || !Array.isArray(plan.startingCash.breakdown) || !plan.startingCash.breakdown.every(isObject)
      || !isObject(p.data.meta) || !isObject(p.data.refreshTrust) || !isObject(p.data.liveOverlay.currentPeriodActuals)) return false;
    const shown = Live.withLatestCompleteRefresh(p, { source: null, qualified: false, checkedAt: null, attemptedAt: null,
      reason: 'current-plan-withheld' });
    const retained = shown?.liveOverlay?.retainedRefresh;
    if (!retained || retained.observedAt !== p.checkedAt || !day(retained.asOf) || !isObject(shown.plan) || !isObject(shown.meta)
      || !day(shown.meta.asOf) || !isObject(shown.liveOverlay) || !isObject(shown.refreshTrust)) return false;
    const advice = Forecast.recommend(shown.plan, shown.meta.asOf, Forecast.budgetRecommendInputs(shown, { periods: null }));
    if (!isObject(advice) || !Array.isArray(advice.payPeriodViews)) return false;
    Forecast.savedBudgetCloseDisplay(shown, advice);
    return true;
  } catch (_) { return false; }
}
// The saved text for a picture, or null when it is not one this module may save.
// Receipt-only identity (liveOverlay.otherIncomeReceipts and finishedIncomeReceipts) is never saved or restored: a saved picture holds exactly what it held
// before that projection existed, so names appear only on a live view and never on a retained or restored one.
function withoutReceiptIdentity(picture) {
  const overlay = picture && picture.data && picture.data.liveOverlay;
  if (!isObject(overlay) || !['otherIncomeReceipts', 'finishedIncomeReceipts'].some(key => Object.hasOwn(overlay, key))) return picture;
  const { otherIncomeReceipts, finishedIncomeReceipts, ...rest } = overlay;
  return { ...picture, data: { ...picture.data, liveOverlay: rest } };
}
function encode(picture, onTiming) {
  const started = onTiming ? performance.now() : null;
  try {
    picture = withoutReceiptIdentity(picture);
    if (!validPicture(picture, onTiming, started)) return null;
    const text = JSON.stringify({ schema: SCHEMA, source: SOURCE, picture });
    return Buffer.byteLength(text, 'utf8') <= MAX_BYTES ? text : null;
  } catch (_) { return null; }
}
// The picture in a saved text, or null for anything unreadable, oversized, foreign or not a clear picture.
function decode(text, onTiming) {
  const started = onTiming ? performance.now() : null;
  try {
    if (typeof text !== 'string' || Buffer.byteLength(text, 'utf8') > MAX_BYTES) {
      if (onTiming) { try { onTiming({ parseStructureMs: elapsedMs(started), forecastProjectMs: null }); } catch (_) { /* Diagnostics only. */ } }
      return null;
    }
    const parsed = JSON.parse(text);
    if (!isObject(parsed) || parsed.schema !== SCHEMA || parsed.source !== SOURCE || Object.keys(parsed).length !== 3) {
      if (onTiming) { try { onTiming({ parseStructureMs: elapsedMs(started), forecastProjectMs: null }); } catch (_) { /* Diagnostics only. */ } }
      return null;
    }
    const restored = withoutReceiptIdentity(parsed.picture);
    return validPicture(restored, onTiming, started) ? restored : null;
  } catch (_) {
    if (onTiming) { try { onTiming({ parseStructureMs: elapsedMs(started), forecastProjectMs: null }); } catch (__) { /* Diagnostics only. */ } }
    return null;
  }
}

// The picture the servers share, read just before a first close is saved (server-observation-memory.js closeGap). Null:
// none is saved, or this server has no picture store at all. Without `data`: it cannot be read. Never throws.
async function readShared(env, open = () => require('./private-period-history-postgres').openRetainedPicturePostgres({ env })) {
  if (!enabled(env)) return null;
  let store = null;
  try {
    store = await open();
    const text = await store.readPicture();
    if (text == null) return null;
    const saved = JSON.parse(text);
    return saved.schema === SCHEMA && isObject(saved.picture?.data) ? saved.picture : {};
  } catch (_) { return {}; }
  finally { if (store) { try { await store.retire(); } catch (_) { /* The owner retires. */ } } }
}
// The record about to replace the saved one, with what the saved one says was shown (joinClosedPeriods): it can be another
// server's, or one this process began without: what it knows of finished periods goes on, here and in memory (`observations`). A saved
// text that cannot be read is replaced as it is.
function joined(record, before, observations) {
  try {
    const next = JSON.parse(record), saved = JSON.parse(before), earlier = saved?.picture;
    if (!earlier) return record;
    ObservationMemory.joinClosedPeriods(next.picture, [earlier]);
    if (saved.schema === SCHEMA) {
      ClosedPeriods.keepKnown(next.picture, earlier, observations.keepKnown?.(earlier));
    }
    const text = JSON.stringify(next);
    return Buffer.byteLength(text, 'utf8') <= MAX_BYTES ? text : record;
  } catch (_) { return record; }
}

// A newer historical read of an older clear picture may be persisted at
// that same clear timestamp, never as a new clear observation. The existing
// row's other bytes remain authoritative. A competing history whose posted
// references are not carried by this reader is not replaced.
const historyAt = picture => typeof picture?.closedHistoryAt === 'string'
  && ISO.test(picture.closedHistoryAt) && Date.parse(picture.closedHistoryAt) > Date.parse(picture.checkedAt)
  ? picture.closedHistoryAt : null;
function joinedHistory(record, before) {
  try {
    const next = JSON.parse(record), saved = JSON.parse(before), mine = next.picture, theirs = saved.picture;
    if (next.schema !== SCHEMA || saved.schema !== SCHEMA || next.source !== SOURCE || saved.source !== SOURCE
        || mine?.checkedAt !== theirs?.checkedAt || !historyAt(mine) || Date.parse(historyAt(mine)) <= Date.parse(historyAt(theirs) || theirs.checkedAt)
        || mine.householdAccountId !== theirs.householdAccountId || mine.lastBudgetAccountId !== theirs.lastBudgetAccountId
        || mine.credentialSource !== theirs.credentialSource || !isDeepStrictEqual(mine.context, theirs.context)) return null;
    // The row at the same instant must be the exact same clear observation.
    // Never use an apparent date match to overwrite an unrelated picture.
    const withoutHistory = data => { const { closedPeriods, ...liveOverlay } = data.liveOverlay; return { ...data, liveOverlay }; };
    if (!isDeepStrictEqual(withoutHistory(mine.data), withoutHistory(theirs.data))) return null;
    const fresh = mine.data.liveOverlay.closedPeriods?.reads || [], overlay = theirs.data.liveOverlay, old = overlay.closedPeriods || {};
    // Two servers can have the same last clear picture but different
    // historical facts. Only the actual ancestor of this proof may be
    // extended, also when several updates coalesced before a write.
    const origins = mine.closedHistoryOrigins, ancestor = require('node:crypto').hash('sha256', JSON.stringify(old.reads || []));
    if (!Array.isArray(origins) || origins.length > 12 || !origins.every(hash => typeof hash === 'string' && /^[a-f0-9]{64}$/.test(hash))
        || !origins.includes(ancestor)) return null;
    const rows = new Map((old.reads || []).map(row => [row.start, row]));
    let changed = false;
    for (const item of fresh) {
      const read = item.list?.at(-1), prior = rows.get(item.start)?.list?.at(-1);
      if (!read || !(Date.parse(read.at) > Date.parse(prior?.at || theirs.checkedAt))) continue;
      if (!Array.isArray(read.ledger) || Date.parse(read.at) > Date.parse(historyAt(mine))) return null;
      if (prior && (prior.base !== read.base
          || (prior.ledger || []).some(([ref, tx]) => tx.cents > 0 && !read.ledger.some(([key]) => key === ref)))) return null;
      rows.set(item.start, item); changed = true;
    }
    if (!changed || ![...rows.values()].some(row => row.list?.at(-1)?.at === historyAt(mine))) return null;
    theirs.data.liveOverlay = { ...overlay, closedPeriods: { ...old,
      reads: [...rows.values()].sort((a, b) => a.start.localeCompare(b.start)).slice(-12) } };
    theirs.closedHistoryAt = historyAt(mine);
    theirs.closedHistoryOrigins = origins;
    const text = JSON.stringify(saved);
    return Buffer.byteLength(text, 'utf8') <= MAX_BYTES ? text : null;
  } catch (_) { return null; }
}

// At most one save and one restore can reach this executor at a time per store.
// No credentials, archive connection or retries belong to the validation worker.
// `report` is told why a null result is not an answer about the picture: 'timeout' (the worker did not finish in time) or
// 'unavailable' (it could not start, errored or exited). A null with no report means the picture itself was judged invalid.
function validateOffThread(operation, input, report, waitMs = VALIDATION_WAIT_MS, workerFile = VALIDATION_WORKER, onTiming = null) {
  return new Promise(resolve => {
    const started = onTiming ? performance.now() : null;
    let workerStartupMs = null;
    let substages = null;
    let worker;
    try {
      worker = new Worker(workerFile, {
        workerData: onTiming ? { operation, input, diagnostics: true } : { operation, input }, env: {}, execArgv: []
      });
    } catch (_) { try { report?.('unavailable'); } catch (__) { /* Diagnostics only. */ } resolve(null); return; }
    let settled = false;
    const finish = (result, why) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (why) { try { report?.(why); } catch (_) { /* Diagnostics only. */ } }
      if (onTiming) {
        try {
          const timing = {};
          if (isNonNegInt(workerStartupMs)) timing.workerStartupMs = workerStartupMs;
          if (substages && isNonNegInt(substages.parseStructureMs)) timing.parseStructureMs = substages.parseStructureMs;
          if (substages && isNonNegInt(substages.forecastProjectMs)) timing.forecastProjectMs = substages.forecastProjectMs;
          onTiming(timing);
        } catch (_) { /* Diagnostics only. */ }
      }
      void worker.terminate().catch(() => {});
      resolve(result);
    };
    const timer = setTimeout(() => finish(null, 'timeout'), waitMs);
    if (onTiming) {
      worker.once('online', () => {
        if (!settled && started != null) workerStartupMs = elapsedMs(started);
      });
    }
    worker.on('message', msg => {
      const timing = onTiming ? acceptWorkerTiming(msg) : null;
      if (timing) { substages = timing; return; }
      finish(msg);
    });
    worker.once('error', () => finish(null, 'unavailable'));
    worker.once('exit', () => finish(null, 'unavailable'));
  });
}

function create({ env: baseEnv = process.env, observations, clock = Date.now, open, gate = SessionGate.shared, log = line => console.log(line),
  restoreWaitMs = RESTORE_WAIT_MS, sessionWaitMs = SESSION_WAIT_MS, busyRetryWaitMs = BUSY_RETRY_WAIT_MS,
  bootRetryDelayMs = BOOT_RETRY_DELAY_MS, maxBootRetries = MAX_BOOT_RETRIES, validationWaitMs = VALIDATION_WAIT_MS,
  restoreValidationWaitMs = RESTORE_VALIDATION_WAIT_MS,
  validationWorker = VALIDATION_WORKER,
  diagnostics = true,
  validate = (operation, input, report, onTiming) => validateOffThread(operation, input, report,
    operation === 'decode' ? restoreValidationWaitMs : validationWaitMs, validationWorker, onTiming) } = {}) {
  let env = baseEnv;
  const openStore = open || (() => require('./private-period-history-postgres').openRetainedPicturePostgres({ env }));
  // A failed or busy load is retried at most every RETRY_MS, so a down database never slows every request.
  let retryAt = 0;
  let restoring = null, restored = false, savedAt = null, savedHistoryAt = null, saving = false, pending = false;
  let restoreContext = null, restoreAttestation = null;
  let bootRetries = 0, bootRetryTimer = null;
  let restoreState = 'idle';
  const diagnosticsOn = () => diagnostics !== false && env?.[DIAGNOSTIC_ENV] !== 'off';
  const emit = record => { try { log(JSON.stringify(record)); } catch (_) { /* Diagnostics only. */ } };
  const diagFields = fields => {
    if (!diagnosticsOn() || !fields) return {};
    const out = {};
    for (const [key, value] of Object.entries(fields)) {
      if (value !== null && value !== undefined) out[key] = value;
    }
    return out;
  };
  const note = (outcome, extra, diag) => {
    emit({
      type: 'retained-picture',
      outcome,
      ...(extra || {}),
      ...(diagnosticsOn() ? { fromBootMs: bootMs(), ...diagFields(diag) } : {}),
    });
  };
  const codeOf = error => typeof error?.code === 'string' && /^history-[a-z-]+$/.test(error.code) ? error.code : 'history-io-failed';
  function cancelBootRetry() {
    if (!bootRetryTimer) return;
    clearTimeout(bootRetryTimer);
    bootRetryTimer = null;
  }
  function scheduleBootRetry(liveContext) {
    if (bootRetryTimer || bootRetries >= maxBootRetries || restored || observations.holdsPicture()
        || !enabled(env) || !liveContext || !isDeepStrictEqual(liveContext, restoreContext)) return;
    bootRetries++;
    bootRetryTimer = setTimeout(() => {
      bootRetryTimer = null;
      if (restored || restoring || observations.holdsPicture() || !enabled(env)
          || !isDeepStrictEqual(liveContext, restoreContext)) {
        if (restored || observations.holdsPicture()) restoreAttestation = null;
        return;
      }
      startRestore(liveContext);
    }, bootRetryDelayMs);
    bootRetryTimer.unref?.();
  }
  function startRestore(liveContext) {
    if (restoring) return restoring;
    restoring = load(liveContext).catch(() => {}).finally(() => {
      restoring = null;
      if (restored || observations.holdsPicture() || !bootRetryTimer) restoreAttestation = null;
    });
    return restoring;
  }
  async function session() {
    // One archive session at a time (CONNECTION LIMIT 1): wait briefly for a holder, then give up quietly.
    const deadline = Date.now() + sessionWaitMs;
    for (;;) {
      const release = gate.tryAcquire();
      if (release) return release;
      const holder = gate.currentRelease();
      if (!holder || Date.now() >= deadline) return null;
      await Promise.race([holder, new Promise(resolve => {
        const t = setTimeout(resolve, Math.max(1, deadline - Date.now())); t.unref?.();
      })]);
    }
  }
  async function withStore(fn, wait = true) {
    const sessionStarted = performance.now();
    const release = wait ? await session() : gate.tryAcquire();
    const sessionWaitMs = elapsedMs(sessionStarted);
    if (!release) return { status: 'busy', sessionWaitMs, dbReadMs: null };
    let store = null;
    const dbStarted = performance.now();
    let outcome;
    try { store = await openStore(); outcome = { status: 'ok', value: await fn(store) }; }
    catch (error) { outcome = { status: 'failed', code: codeOf(error) }; }
    finally {
      try { if (store && typeof store.retire === 'function') await store.retire(); } catch (_) { /* The owner retires. */ }
      release();
    }
    return { ...outcome, sessionWaitMs, dbReadMs: elapsedMs(dbStarted) };
  }
  async function load(liveContext) {
    let result = await withStore(store => store.readPicture());
    let sessionWaitMs = result.sessionWaitMs;
    let dbReadMs = result.dbReadMs;
    if (result.status === 'busy') {
      note('busy', null, { sessionWaitMs });
      const released = await waitForArchiveRelease();
      if (released && !restored && !observations.holdsPicture() && enabled(env)
          && isDeepStrictEqual(liveContext, restoreContext)) {
        result = await withStore(store => store.readPicture(), false);
        sessionWaitMs += result.sessionWaitMs;
        dbReadMs = result.dbReadMs;
      } else {
        if (!observations.holdsPicture()) {
          retryAt = clock() + RETRY_MS;
          restoreState = 'unavailable';
          scheduleBootRetry(liveContext);
        }
        return;
      }
    }
    if (result.status !== 'ok') {
      retryAt = clock() + RETRY_MS;
      restoreState = 'unavailable';
      if (result.status === 'busy' || TRANSIENT_LOAD_FAILURES.has(result.code)) scheduleBootRetry(liveContext);
      return note(result.status === 'busy' ? 'busy' : result.code, null, { sessionWaitMs, dbReadMs });
    }
    cancelBootRetry();
    if (result.value == null) { restored = true; restoreState = 'none-saved'; return note('none-saved', null, { sessionWaitMs, dbReadMs }); }
    let why = null;
    let workerTiming = null;
    const onTiming = diagnosticsOn() ? value => { workerTiming = value; } : null;
    const validationStarted = process.hrtime.bigint();
    const picture = await validate('decode', result.value, reason => { why = reason; }, onTiming);
    // Whole milliseconds the restore validation took: a number, never picture content. It shows how close a real picture
    // runs to its bound.
    const validationMs = Number((process.hrtime.bigint() - validationStarted) / 1000000n);
    const loadDiag = { sessionWaitMs, dbReadMs, ...(workerTiming || {}) };
    restored = true;
    // Three different causes used to share one code: the validation worker timing out, the worker failing, and the picture
    // itself being judged invalid. Fixed codes only; no picture content.
    if (!picture) {
      restoreState = 'unavailable';
      return note(why === 'timeout' ? 'ignored-validation-timeout'
        : why === 'unavailable' ? 'ignored-validation-unavailable' : 'ignored-unreadable', { validationMs }, loadDiag);
    }
    // Bound to the live source it came from: the account map and category mapping it was computed under must equal
    // this process's own. Anything else, or a context that cannot be computed now, is ignored (memory-only).
    if (!enabled(env) || !liveContext || !isDeepStrictEqual(picture.context, liveContext) ||
        !isDeepStrictEqual(liveContext, restoreContext)) {
      restoreState = 'unavailable';
      return note('ignored-identity', null, { ...loadDiag, attestState: 'ignored-identity' });
    }
    if (!observations.restoreClear(picture)) {
      restoreState = 'kept-memory';
      return note('kept-memory', null, loadDiag);
    }
    savedAt = picture.checkedAt;
    savedHistoryAt = historyAt(picture);
    const proof = restoreAttestation;
    let attestState = 'awaiting-attestation';
    // A fast identity response can arrive after the caller's bounded wait
    // but before the archive worker returns. Recheck that same in-flight
    // proof now; it is never a substitute for a current household check.
    if (proof) {
      if (isDeepStrictEqual(proof.context, liveContext) && proof.current()) {
        if (!observations.confirmRestored(proof.accountId)) {
          restoreState = 'unavailable';
          return note('ignored-identity', null, { ...loadDiag, attestState: 'stashed-rejected' });
        }
        restoreState = 'confirmed';
        attestState = 'stashed-applied';
      } else {
        restoreState = 'pending-confirm';
        attestState = 'stashed-stale';
      }
    } else {
      restoreState = 'pending-confirm';
    }
    note('restored', { validationMs }, { ...loadDiag, attestState });
  }
  // Starts the one boot load (idempotent until it succeeds). Resolves, never rejects, within restoreWaitMs: a slow or
  // absent database delays the first refresh by at most that long and then changes nothing.
  function ready(callerEnv, liveContext) {
    env = callerEnv || baseEnv;
    // An unavailable source identity cannot start a restore or consume the
    // one boot read. Keep any existing same-request proof and retry intact.
    if (liveContext == null) {
      if (enabled(env) && observations && !restored && !observations.holdsPicture()) {
        note('ignored-identity', null, { attestState: 'ignored-identity' });
      }
      return null;
    }
    if (!isDeepStrictEqual(liveContext, restoreContext)) {
      cancelBootRetry();
      restoreAttestation = null;
      bootRetries = 0;
    }
    restoreContext = liveContext;
    if (!enabled(env) || !observations || restored || observations.holdsPicture() || (!restoring && clock() < retryAt)) return null;
    cancelBootRetry();
    const readyStarted = performance.now();
    let readyOutcome = 'settled';
    const active = startRestore(liveContext);
    let timer;
    return Promise.race([active, new Promise(resolve => {
      timer = setTimeout(() => { readyOutcome = 'timed-out'; resolve(); }, restoreWaitMs);
      timer.unref?.();
    })]).finally(() => {
      clearTimeout(timer);
      if (diagnosticsOn()) {
        emit({
          type: 'retained-picture-ready',
          outcome: readyOutcome,
          readyWaitMs: elapsedMs(readyStarted),
          fromBootMs: bootMs(),
        });
      }
    });
  }
  function attestRestore(context, accountId, current) {
    if (!context || !isDeepStrictEqual(context, restoreContext) || !current()) {
      if (enabled(env) && diagnosticsOn()) {
        emit({ type: 'retained-picture-attest', attestState: 'ignored-identity', fromBootMs: bootMs() });
      }
      return;
    }
    const stashing = !!(restoring || bootRetryTimer);
    if (stashing) restoreAttestation = { context, accountId, current };
    const heldBefore = observations.holdsPicture();
    const confirmed = observations.confirmRestored(accountId);
    const heldAfter = observations.holdsPicture();
    if (confirmed) restoreState = 'confirmed';
    else if (heldBefore && !heldAfter) restoreState = 'unavailable';
    if (enabled(env) && diagnosticsOn()) {
      const attestState = confirmed ? 'confirmed-now'
        : stashing ? 'stashed-pending-restore'
          : heldBefore && !heldAfter ? 'rejected-identity'
            : heldBefore && restoreState !== 'pending-confirm' ? 'already-confirmed'
              : 'ignored-identity';
      emit({ type: 'retained-picture-attest', attestState, fromBootMs: bootMs() });
    }
  }
  function diagnosticState() {
    if (!enabled(env)) return 'disabled';
    if (restoring) return 'loading';
    if (bootRetryTimer) return 'retry-scheduled';
    return restoreState;
  }
  async function waitForArchiveRelease() {
    const holder = gate.currentRelease();
    if (!holder) return true; // It released after the short attempt.
    let timer;
    try {
      return await Promise.race([holder.then(() => true), new Promise(resolve => {
        timer = setTimeout(() => resolve(false), busyRetryWaitMs);
        timer.unref?.();
      })]);
    } finally { clearTimeout(timer); }
  }
  async function saveNewest(wait) {
    if (!enabled(env) || !observations) return false;
    const picture = observations.exportClear();
    // Nothing clear to save (every read since boot was held or incomplete) is now said, not silent. A picture that is not
    // newer than the saved one is the ordinary quiet case.
    if (!picture) { note('save-skipped-no-clear-picture'); return false; }
    if (savedAt && (Date.parse(picture.checkedAt) < Date.parse(savedAt)
        || Date.parse(picture.checkedAt) === Date.parse(savedAt) && (!historyAt(picture)
          || Date.parse(historyAt(picture)) <= Date.parse(savedHistoryAt || savedAt)))) return false;
    const ended = gate.saveStarted?.();
    try { return await savePicture(picture, wait); } finally { ended?.(); }
  }
  async function savePicture(picture, wait) {
    let why = null;
    let workerTiming = null;
    const onTiming = diagnosticsOn() ? value => { workerTiming = value; } : null;
    const validationStarted = process.hrtime.bigint();
    const record = await validate('encode', picture, reason => { why = reason; }, onTiming);
    // Whole milliseconds the save validation took: a number, never picture content (see the restore line).
    const validationMs = Number((process.hrtime.bigint() - validationStarted) / 1000000n);
    if (!record) {
      note(why === 'timeout' ? 'save-validation-timeout' : why === 'unavailable' ? 'save-validation-unavailable' : 'save-invalid',
        { validationMs }, workerTiming);
      return false;
    }
    // A validation started before a new offer must not write the older picture.
    // The DB guard remains authoritative if another process wrote a newer row.
    if (pending) {
      const current = observations.exportClear();
      if (!current || current.checkedAt !== picture.checkedAt || historyAt(current) !== historyAt(picture) ||
          current.householdAccountId !== picture.householdAccountId ||
          !isDeepStrictEqual(current.context, picture.context)) return false;
    }
    const result = await withStore(async store => {
      const before = await store.readPicture();
      // Same-clear history-only update; do not let joined() rewrite active
      // lists or other fields of that record, and compare before writing.
      if (before && historyAt(picture)) {
        let prior;
        try { prior = JSON.parse(before).picture; } catch (_) { /* Ordinary validation below. */ }
        if (prior?.checkedAt === picture.checkedAt) {
          const extended = joinedHistory(record, before);
          return extended ? store.writePicture({ checkedAt: picture.checkedAt, record: extended, before }) : 'kept-newer';
        }
      }
      return store.writePicture({ checkedAt: picture.checkedAt, record: joined(record, before, observations) });
    }, wait);
    if (result.status === 'ok') {
      savedAt = picture.checkedAt;
      if (result.value === 'written') savedHistoryAt = historyAt(picture);
      note(result.value, { validationMs }, workerTiming);
    }
    else note(result.status === 'busy' ? 'busy' : result.code);
    return result.status === 'busy';
  }
  // A busy attempt retains only one intent. After the holder releases, read
  // the current clear slot again and attempt once more, with the ordinary short
  // session wait: a page read may take the session first.
  // A timeout or I/O failure does not schedule recurring work.
  function offer(callerEnv) {
    env = callerEnv || baseEnv;
    if (observations?.holdsPicture()) { cancelBootRetry(); restoreAttestation = null; }
    if (!enabled(env) || !observations) return;
    if (saving) { pending = true; return; }
    saving = true;
    return saveNewest(true).then(async busy => {
      if (!busy) return;
      const released = await waitForArchiveRelease();
      pending = false; // All offers during this busy chain were coalesced.
      if (released) await saveNewest(true);
    }).catch(() => {}).finally(() => {
      saving = false;
      if (pending) { pending = false; offer(env); }
    });
  }
  return Object.freeze({ ready, offer, attestRestore, diagnosticState });
}

module.exports = {
  FLAG, URL_ENV, DIAGNOSTIC_ENV, WORKER_TIMING_MESSAGE, READY_OUTCOMES, ATTEST_STATES, RESTORE_STATES,
  SCHEMA, MAX_BYTES, VALIDATION_WAIT_MS, RESTORE_VALIDATION_WAIT_MS, enabled, encode, decode, readShared, validateOffThread, create,
};
