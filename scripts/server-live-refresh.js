'use strict';
// Request lifecycle only. The existing LivePlan/Forecast modules own all values.
// Live consumers share active work. Browser reads may replay compatible private
// source evidence; Observer/LivePlan re-evaluate it and Forecast owns all values.
const { Worker, isMainThread, parentPort, workerData } = require('node:worker_threads');
const { performance } = require('node:perf_hooks');
const StageTiming = require('./refresh-stage-timing');
const CoverageDiagnostics = require('./coverage-diagnostics');
// The page follows a refresh a little longer (public/app.js) and the kept picture is checked for as long (retained-picture-store.js).
const LIVE_REFRESH_TIMEOUT_MS = 240000;
const MAX_ACTIVE_LIVE_REFRESHES = 2;
// OD-4 (#821, owner 2026-11-11): after a failed provider check, a normal page
// load shows the retained cohort without asking the provider again only for
// this long; the next normal load after it asks again, so a new sync appears
// without pressing Refresh. Bounds provider GETs to one coalesced check per
// gap from ordinary page loads.
const FAILED_CHECK_RETRY_GAP_MS = 5 * 60 * 1000;

// Refresh reuse disk witness. The result can depend on files
// it reads from disk (for example public/periods.json), not only on its
// inputs. A serve worker records every path it touches, with the file's
// revision taken BEFORE the touch; the main thread remembers the result only
// while every one of those revisions is still current, and re-checks them all
// on reuse. A change after the stat, an unreadable revision or a call it
// cannot attribute to a path leaves the result unremembered. Paths only:
// never file contents, and never logged or served.
// Captured before any wrapping below, so a revision read is never itself
// recorded (and cannot recurse).
const statUnrecorded = require('node:fs').statSync;
function diskRevision(file) {
  try {
    const stat = statUnrecorded(file, { bigint: true });
    return [file, stat.isDirectory() ? 'dir' : 'file', String(stat.dev), String(stat.ino),
      String(stat.size), String(stat.mtimeNs), String(stat.ctimeNs)];
  } catch (error) {
    return error && error.code === 'ENOENT' ? [file, 'missing'] : null;
  }
}
function recordDiskReads(root) {
  const fs = require('node:fs'), path = require('node:path'), { fileURLToPath } = require('node:url');
  const seen = new Map(), descriptors = new Set();
  let complete = true;
  const note = target => {
    try {
      // A descriptor counts only when a recorded open returned it; any other
      // descriptor names no path, so the witness is incomplete.
      if (typeof target === 'number') { if (!descriptors.has(target)) complete = false; return; }
      if (target instanceof URL) target = fileURLToPath(target);
      else if (Buffer.isBuffer(target)) target = target.toString();
      if (typeof target !== 'string') { complete = false; return; }
      const file = path.resolve(target);
      if (!seen.has(file)) {
        const revision = diskRevision(file);
        if (!revision) complete = false;
        seen.set(file, revision);
      }
    } catch (_) { complete = false; }
  };
  note(path.join(root, 'package.json'));
  note(path.join(root, '.atlas-build.json'));
  const recorded = original => function (target, ...rest) { note(target); return original.call(this, target, ...rest); };
  const wrap = (owner, names) => {
    for (const name of names) {
      const original = owner[name];
      if (typeof original !== 'function') continue;
      owner[name] = recorded(original);
      // realpathSync.native and realpath.native are reads too.
      if (typeof original.native === 'function') owner[name].native = recorded(original.native);
    }
  };
  wrap(fs, ['readFileSync', 'existsSync', 'readdirSync', 'statSync', 'lstatSync', 'accessSync',
    'readFile', 'readdir', 'stat', 'lstat', 'access', 'createReadStream', 'opendirSync', 'opendir',
    'realpathSync', 'realpath', 'readlinkSync', 'readlink', 'statfsSync', 'statfs', 'watch', 'watchFile',
    'readSync', 'read', 'fstatSync', 'fstat']);
  wrap(fs.promises, ['readFile', 'readdir', 'stat', 'lstat', 'open', 'access', 'opendir',
    'realpath', 'readlink', 'statfs']);
  // Opens are recorded by path, and the descriptor they return is known.
  const openSync = fs.openSync, open = fs.open;
  fs.openSync = function (target, ...rest) {
    note(target);
    const fd = openSync.call(this, target, ...rest);
    descriptors.add(fd);
    return fd;
  };
  fs.open = function (target, ...rest) {
    note(target);
    const done = rest.length && typeof rest[rest.length - 1] === 'function' ? rest.pop() : null;
    if (!done) return open.call(this, target, ...rest);
    return open.call(this, target, ...rest, (error, fd) => {
      if (!error) descriptors.add(fd);
      done(error, fd);
    });
  };
  return () => {
    // Repository modules this worker loaded are inputs too.
    for (const file of Object.keys(require.cache)) if (file.startsWith(root)) note(file);
    return complete ? [...seen.values()] : null;
  };
}

function unavailable(code) {
  const error = new Error(code);
  error.code = code;
  return error;
}
function contextValue(value, seen = new Map()) {
  // Private identity encoding, never a financial packet or stored schema.
  // V8's wire bytes can differ for equal one-/two-byte-backed JS strings.
  if (value === null || typeof value === 'string' || typeof value === 'boolean') return value;
  if (typeof value === 'number') return ['number', Object.is(value, -0) ? '-0' : String(value)];
  if (typeof value === 'bigint') return ['bigint', String(value)];
  if (value === undefined) return ['undefined'];
  if (typeof value !== 'object') throw unavailable('live-refresh-unavailable');
  if (seen.has(value)) return ['reference', seen.get(value)];
  const id = seen.size;
  seen.set(value, id);
  const entries = Object.entries(value).map(([name, child]) => [name, contextValue(child, seen)]);
  if (Array.isArray(value)) return ['array', id, value.length, entries];
  if (Object.getPrototypeOf(value) !== Object.prototype && Object.getPrototypeOf(value) !== null) {
    throw unavailable('live-refresh-unavailable');
  }
  return ['object', id, entries];
}

// Hash the entire acquisition, not the smaller replay projection. The job
// context binds the canonical plan, version, environment, day and write
// generation. No raw provider history, token or digest goes to disk or logs.
function liveInputKey(context, { payload, ...other }) {
  const { fetchedAt, ...source } = payload;
  const at = Date.parse(fetchedAt);
  const complete = window => window?.complete === true && window.hasMore === false && window.truncated === false;
  if (!context || other.credentialSource !== 'env' || !other.householdAccountId || !Number.isFinite(at)
      || !complete(source.transactionWindow) || !complete(source.pendingCoverage)
      || !complete(source.amountHistory?.transactionWindow)
      || source.recurringItems?.status !== 'read' || source.recurringItems.read?.complete !== true
      || source.recurringItems.read.unexpectedPaginationEvidence !== false || source.lunchMoneyBudgets?.status !== 'read'
      || !source.accounts.length || source.accounts.some(account => {
        // Even an unmapped account can report a failure. Future bank
        // instants can become admissible later on the very same day.
        if (account.status != null && account.status !== 'active') return true;
        return ['updated_at', 'balance_as_of', 'balance_last_update', 'date_last_fetched', 'last_fetch',
          'plaid_last_successful_update'].some(field => Date.parse(account[field]) > at);
      })
      // A pending absence is proof tied to this exact acquisition instant.
      || source.transactions.some(row => Object.hasOwn(row, 'atlasPendingAbsentAt'))) return null;
  // Sync evidence uses the successful update first. With a valid success,
  // only the presence of last_fetch is read. Keep the fallback, malformed
  // clocks and future instants distinct, and publish the actual new stamp.
  const Forecast = require('../public/forecast');
  source.accounts = source.accounts.map(account => {
    const success = account.plaid_last_successful_update;
    if (typeof success !== 'string' || !Forecast.financialDate(success)
        || typeof account.last_fetch !== 'string' || !Forecast.financialDate(account.last_fetch)) return account;
    return { ...account, last_fetch: undefined };
  });
  return require('node:crypto').createHmac('sha256', context)
    .update(JSON.stringify(contextValue([source, other]))).digest('hex');
}

// The trust packet of a refresh has already asked Forecast about the document the worker is about to serve. That one answer also
// serves the worker's displays (held cards, posted payday transfers, tagged Savings, card activity) unless their own question,
// the page's budgetRecommendInputs, differs in anything that could move them. What may differ: the extra debt payment and its
// target, which Forecast reads from the plan itself when they are not passed; the statement history, which only sets category
// targets; the read time, which only reopens a saved close, and here there is none; the receipt names, which only label a list.
// Any other difference, also in an input added later, asks Forecast as before.
const DISPLAYS_DO_NOT_READ = new Set(['extraDebtMonthly', 'extraDebtTarget', 'periods', 'paydayTransferReadAt', 'otherIncomeReceipts']);
function refreshAnswer(data, Forecast) {
  const Operating = require('./operating-answer'), { isDeepStrictEqual } = require('node:util');
  const advice = Operating.answerFor(data);
  if (!advice || Operating.asOfFrom(data) !== Forecast.budgetAsOf(data)) return null;
  const answered = { scenario: 'expected', ...Operating.recommendOpts(data) }, asked = Forecast.budgetRecommendInputs(data);
  asked.scenario ||= 'expected'; // Forecast's own reading of none
  const nothing = value => !value || (typeof value === 'object' && Object.keys(value).length === 0);
  return Object.keys({ ...answered, ...asked }).every(key => DISPLAYS_DO_NOT_READ.has(key)
    || (nothing(answered[key]) && nothing(asked[key])) || isDeepStrictEqual(answered[key], asked[key])) ? advice : null;
}

// One refresh, in a worker. The worker may do several, one after another (refresh-engine.js): everything a refresh finds out lives in here.
let controller = null; // of the refresh this worker is on
function work(workerData, recordReads) {
  const Live = require('./live-plan');
  const { signal } = controller = new AbortController();
  let check = { qualified: false, checkedAt: null, evidence: null };
  if (workerData.acquire) {
    // Private acquisition job: the result is an acquisition for the
    // private waiter only. It is never a served response.
    StageTiming.run(() => Live.acquireSettlementForServer(workerData.canonical, process.env, { signal,
      evidence: workerData.evidence, onObservation: value => { check = value; } }),
    stages => parentPort.postMessage({ type: StageTiming.MESSAGE, stages }))
      .then(acquisition => parentPort.postMessage({ acquisition, check }))
      .catch(() => parentPort.postMessage({ error: 'live-refresh-unavailable' }));
  } else {
    let liveKey = null, comparison;
    // Check Forecast's issues directly. The diagnostic log projects a closed
    // vocabulary and could hide a second, unrecognised reason.
    function billsBackingOnly(coverage) {
      if (coverage?.status !== 'unavailable' || !Array.isArray(coverage.issues) || !coverage.issues.length) return false;
      for (const issue of coverage.issues) if (issue?.code !== 'coverage-bills-backing-unconfirmed') return false;
      return true;
    }
    StageTiming.run(async () => {
      let data = await Live.applyForServer(workerData.canonical, process.env, { signal,
        async beforeLiveEvaluation(inputs) {
          try { liveKey = liveInputKey(workerData.liveContext, inputs); } catch (_) { liveKey = null; }
          // Opt-in diagnosis only. Never log inputs, identifiers, or hashes.
          if (process.env.ATLAS_REFRESH_KEY_LOG === '1' && (!liveKey || liveKey !== workerData.previousKey)) {
            try {
              const { payload, priorProofs, receipts, ...mapping } = inputs;
              const { fetchedAt, accounts, transactions, amountHistory, ...coverage } = payload;
              const parts = { fetchClock: accounts.map(a => a.last_fetch),
                accounts: accounts.map(({ last_fetch, ...a }) => a), transactions, amountHistory,
                coverage, priorProofs, receipts, mapping };
              const context = workerData.liveContext, previous = workerData.previousComparison;
              const names = Object.keys(parts);
              if (liveKey) comparison = { context, hashes: names.map(name => require('node:crypto')
                .createHmac('sha256', context).update(JSON.stringify(parts[name]) ?? 'undefined').digest('hex')) };
              const changed = !liveKey ? ['ineligible'] : !previous ? ['noPrevious']
                : previous.context !== context ? ['context']
                : names.filter((name, i) => comparison.hashes[i] !== previous.hashes[i]);
              console.log(JSON.stringify({ type: 'live-refresh-key-miss', changed: changed.length ? changed : ['structure'] }));
            } catch (_) { /* Diagnostics never decide reuse. */ }
          }
          if (!liveKey || liveKey !== workerData.previousKey) return;
          // The parent checks the disk witness at publication. On a miss
          // continue with this very fetch. A hit ends the job.
          await new Promise((resolve, reject) => {
            const tell = ready => {
              parentPort.once('message', message => {
                if (message?.rehearse) tell(require('./server-observation-memory').rehearse(message.data, message.rehearse));
                else if (message?.compute) resolve(); else reject(unavailable('live-refresh-enough'));
              });
              parentPort.postMessage({ type: 'unchanged', liveKey, fetchedAt: inputs.payload.fetchedAt,
                lastFetch: inputs.payload.accounts.map(account => account.last_fetch), ready });
            };
            tell(null);
          });
        },
        priorPostedBillReceipts: workerData.priorPostedBillReceipts,
        evidence: workerData.evidence,
        ...(workerData.provedPayerReceipts ? { provedPayerReceipts: workerData.provedPayerReceipts } : {}),
        onObservation: value => { check = value; },
        onCoverageDiagnostic: counts => CoverageDiagnostics.merge(check.coverageDiagnostics ||= {}, counts),
        onHouseholdIdentity: value => parentPort.postMessage({ type: 'household-identity', accountId: value }) });
      let cardActivity = null, savingsDisplay = null, transferPeriods = [], displayHoldDetail = null;
      let peerDisplayOnly = false, admittedBillsHold = false, displayReading = null;
      if (check.qualified) {
        const Memory = require('./server-observation-memory');
        const packet = data?.liveOverlay?.currentPeriodActuals;
        if (packet?.transactionCoverage === 'incomplete' && !Memory.planWithheld(data)
            && packet.syncEvidence?.some(row => row.otherCardPurchasesOnly === true)) {
          // The observer proved every omission was a purchase on another
          // card. Show the current read only when Forecast independently
          // published a peer pair and withheld all dependent cash claims.
          try {
            const forecast = require('../public/forecast');
            const advice = forecast.recommend(data.plan, forecast.budgetAsOf(data), forecast.budgetRecommendInputs(data));
            const active = advice.payPeriodViews.find(view => view.role === 'active');
            const summary = active?.stackSummary, totals = summary?.credit?.totals;
            const issues = advice.cardPurchaseCoverage?.issues;
            peerDisplayOnly = data.liveOverlay.applied === true && !data.liveOverlay.retainedRefresh
              && advice.cardPurchaseCoverage?.status === 'unavailable' && !!issues?.length
              && issues.every(row => ['coverage-history-incomplete', 'coverage-currency-or-amount-unconfirmed'].includes(row.code))
              && advice.currentPeriodAction?.unavailable === true && active?.fromTodayFunding?.availableNow === null
              && active.balanceAfterDeductions === null && summary?.surplus?.amount === null
              && summary.cashAssessment?.status === 'unknown' && totals?.currentSpent?.amount === null
              && totals.currentRepaid?.amount === null && !!totals.currentSubtotal?.ids?.length;
          } catch (_) { /* Keep the previous admission rule on any missing proof. */ }
        } else if (Memory.completeTransactionCohort(data) && !Memory.planWithheld(data)) {
          const forecast = require('../public/forecast');
          let advice;
          const savingsOrHistory = data.liveOverlay.currentPeriodActuals?.savingsLinks
            || process.env.ATLAS_PERIOD_HISTORY_CAPTURE === 'on';
          const cardHold = Memory.displayHoldCodes(data).includes('card-purchase-coverage-unconfirmed');
          const recommend = input => StageTiming.sync('forecastMs', () => {
            const { advice, reading } = Memory.recommendForDisplay(input);
            displayReading = { input, reading };
            return advice;
          });
          if (savingsOrHistory || cardHold) {
            try {
              advice = refreshAnswer(data, forecast) || recommend(data);
              if (cardHold) {
                try { displayHoldDetail = CoverageDiagnostics.displayHoldDetail(advice.cardPurchaseCoverage); }
                catch (_) { /* Diagnostics only. */ }
              }
              if (cardHold) {
                const candidate = { ...data, liveOverlay: { ...data.liveOverlay, scopedCardRefresh: true } };
                const scoped = recommend(candidate);
                // Source/operating-plan eligibility is unchanged. The door checks
                // the protections (no cash or transfer permission, held cards held,
                // Surplus withheld unless exact) in scoped-card-admission.js.
                if (require('./scoped-card-admission').scopedCardAdmission(scoped, advice).admit) {
                  admittedBillsHold = billsBackingOnly(advice.cardPurchaseCoverage) && billsBackingOnly(scoped.cardPurchaseCoverage);
                  data = candidate;
                  advice = scoped;
                }
              }
              if (savingsOrHistory) {
                transferPeriods = advice.payPeriodViews.filter(view => !view.capturedClose
                  && view.stackSummary?.surplus?.basis === 'posted-payday-transfer')
                  .map(view => ({ start: view.start, amount: view.stackSummary.surplus.amount }));
                if (data.liveOverlay.currentPeriodActuals?.savingsLinks) savingsDisplay = forecast.savingsLinkTarget.taggedDisplay(data, advice);
              }
            } catch (_) { liveKey = null; /* Do not reuse a failed projection. */ }
          }
          try {
            if (check.evidence && check.credentialSource === 'env' && check.householdAccountId) {
              cardActivity = StageTiming.sync('forecastMs', () => forecast.cardActivityForDisplay(data, advice));
              if (cardActivity && data.liveOverlay.scopedCardRefresh === true) {
                cardActivity.cards = cardActivity.cards.filter(line => line.cardActivityHold !== true);
              }
            }
          } catch (_) { liveKey = null; /* Do not reuse a failed projection. */ }
        }
      }
      const ready = check.qualified && workerData.rehearse && StageTiming.sync('forecastMs',
        () => require('./server-observation-memory').rehearse(data, workerData.rehearse));
      // Transfer a single-use proof only for the chosen fresh display.
      return { data, ...(ready?.length ? { ready } : {}), cardActivity, savingsDisplay, transferPeriods, displayHoldDetail, peerDisplayOnly, admittedBillsHold,
        ...(!workerData.evidence && displayReading?.input === data && displayReading?.reading
          ? { displayReading: displayReading.reading } : {}) };
    },
    stages => parentPort.postMessage({ type: StageTiming.MESSAGE, stages }))
      .then(result => {
        let reads = null;
        try { reads = recordReads(); } catch (_) { reads = null; }
        parentPort.postMessage({ ...result, check, ...(workerData.evidence ? { reads } : { liveKey, liveReads: reads, comparison }) });
      })
      .catch(() => parentPort.postMessage({ error: 'live-refresh-unavailable' }));
  }
}
if (!isMainThread) {
  // Record from before the planner modules load, so a file read at module
  // load is witnessed too. Settlement acquisitions are never reused.
  const recordReads = !workerData.acquire
    ? recordDiskReads(require('node:path').resolve(__dirname, '..') + require('node:path').sep) : null;
  const reads = () => { try { return recordReads(); } catch (_) { return null; } };
  // Between two refreshes the same worker, warm and loaded, answers what else has to be asked of Forecast (refresh-engine.js).
  parentPort.on('message', message => {
    if (message?.job) work(message.job, recordReads);
    else if (message?.documents) require('./page-answer').answer(message, parentPort, reads);
    else if (message?.picture) require('./retained-picture-store').answer(message.picture, parentPort, reads);
    else if (message?.figures) parentPort.postMessage({ figures: require('./server-observation-memory').figuresFor(message.figures), reads: reads() });
    else if (message?.last) parentPort.postMessage({ ready: require('./server-observation-memory').rehearse(null, message), reads: reads() });
    else if (message?.abort) controller?.abort();
  });
  if (!workerData.waits) work(workerData, recordReads);
} else {
  const crypto = require('node:crypto');
  const { isDeepStrictEqual } = require('node:util');
  const fs = require('node:fs');
  const path = require('node:path');
  const Forecast = require('../public/forecast');
  const Observer = require('./provider-observe');
  const Credentials = require('./local-credentials');
  const ObservationMemory = require('./server-observation-memory');
  const observations = ObservationMemory.create();
  const RetainedPictures = require('./retained-picture-store');
  // Persisted last good picture (#821 7315017025). Inert unless ATLAS_PERIOD_HISTORY_CAPTURE=on and the period-history
  // database is configured; every failure leaves the memory-only behaviour.
  // The picture to save is checked by the calculator that stays loaded, when the refresh that made it is over; the saved one is read, and
  // any picture without that calculator is checked, in a worker of its own.
  const retainedPictures = RetainedPictures.create({ observations, lend: async operation => {
    if (operation !== 'encode') return null;
    await saves.afterRefresh();
    await figuresAsked;
    return engine.take();
  } });
  const PAGE_SLOT_MILESTONES = Object.freeze(['before-first-non-empty', 'first-non-empty', 'subsequent']);
  let seenNonEmptyPageSlot = false;
  // Off unless ATLAS_PERIOD_HISTORY_CAPTURE=on; offer() never throws or waits.
  const periodCapture = require('./period-history-refresh-capture').create({
    onFinalCloses: (scope, ends) => observations.finishCloseChecks(scope, ends),
  });
  const saves = require('./period-history-session-gate').shared;
  const engine = require('./refresh-engine').create({ gate: saves, current: readsCurrent });
  // The two figures the memory keeps of the reading just published, asked once the page has it.
  let figuresAsked = null;
  function askFigures() {
    const waiting = observations.waiting();
    if (!waiting || figuresAsked) return;
    figuresAsked = engine.ask({ figures: waiting.question }, message => Object.hasOwn(message, 'figures'), LIVE_REFRESH_TIMEOUT_MS)
      .then(answer => { if (answer) waiting.settle(answer.figures); }).finally(() => { figuresAsked = null; });
  }
  // Around a payday the next publication wants the last reading of the period that ended (ready-answers.js). It is worked out when
  // everything of this refresh is done, the page's answer too. A refresh or a save that begins meanwhile stops it, and it is asked again
  // after that. On these days every refresh ends with a save to the archive, which ends the worker: then another one starts for this.
  let lastAsked = false, lastWorker = null;
  function askLast() {
    if (lastAsked || !engine.stays() || !observations.ending(financialDay())) return;
    lastAsked = true;
    // The page's answer takes its turn when this refresh is over, so this asks for one after it.
    setImmediate(async () => {
      try {
        for (let tries = 0; tries < 5;) {
          await saves.afterWork();
          await figuresAsked;
          await new Promise(resolve => setImmediate(resolve)); // whoever else waited goes first
          const picture = observations.ending(financialDay());
          if (!picture) return;
          const free = saves.spare(() => engine.interrupt());
          if (!free) continue;
          tries++;
          try {
            const answer = await engine.ask({ last: picture.data }, message => Object.hasOwn(message, 'ready'), LIVE_REFRESH_TIMEOUT_MS, lastWorker);
            if (answer && observations.ending(financialDay()) === picture) return observations.answered(answer.ready, picture);
          } finally { free(); }
        }
      } catch (_) { /* The next refresh works it out. */ } finally { lastAsked = false; }
    });
  }
  // A save that was stopped once runs to its end before any refresh begins (period-history-session-gate.js, at most
  // SAVE_LIMIT_MS). What is asked for meanwhile gets the last good picture, dated, and the refresh starts by itself then.
  let afterSave = null;
  function refreshAfterSave(canonical, env, options) {
    if (!afterSave) saves.finishingSave().then(() => {
      const next = afterSave;
      afterSave = null;
      serve(next.canonical, next.env, next.options).catch(() => {}); // recorded like any failed refresh
    });
    afterSave = { canonical, env, options: { preferObservation: options.preferObservation,
      forceRefresh: options.forceRefresh === true || afterSave?.options.forceRefresh === true } };
  }
  const noRoom = () => active.size >= MAX_ACTIVE_LIVE_REFRESHES || saves.finishingSave() !== null;
  const root = path.resolve(__dirname, '..') + path.sep, libraries = path.join(root, 'node_modules') + path.sep;
  // Private process-local identity only. Never log a key, environment or input.
  const keySalt = crypto.randomBytes(32);
  const active = new Set();
  const jobs = new Map();
  let generation = 0n, observationEpoch = 0n, activeWrites = 0;
  let lastDisplayIdentity = null, lastDisplayAdmitted = null;
  // Set when any live provider attempt fails (forced or automatic): the
  // retained observation stays in its slot, but replay is held until a later
  // qualified publish, so the failure is not hidden behind the earlier
  // success and the next eligible load asks the provider.
  let replayHeld = false;
  // One private worker result. Never seed from a restored or decorated page.
  let lastLive = null;
  let pageRefresh = null, pageRetry = null, pageDisplay = null, pageAdmission = null;
  // The newest dated view (evidenceDayDisplay). It stands on the signed-in page, dated, until another full picture is held. Only servePage reads
  // it: what saves, exports, compares or answers the assistant reads the observation memory, which never holds it. One exception: laterDatedView.
  let datedView = null;
  // A signed login stays valid after its browser signs out: these logins get nothing from the kept dated view. The newest 1000, in memory only.
  const signedOut = new Set();
  const pageDisplayReceipt = Symbol('page-display-receipt');
  const pageAdmissionReceipt = Symbol('page-admission-receipt');
  const pageRefreshOver = Symbol('page-refresh-over');
  const PAGE_DISPLAY_WINDOW_MS = 20000; // only the just-completed browser status poll
  // Item c (#822): one process-memory copy of the last qualified replay
  // result, so a later page load replaying the same retained observation
  // does not run Forecast again. Memory only: never written to disk, logged
  // or sent anywhere beyond the response the worker result already makes.
  // The key binds the job context (canonical, environment, household day,
  // loaded engine files, write generation), the observation epoch and the
  // exact retained observation; the disk witness (diskRevision, above) binds
  // every file the replay read. Any doubt is a miss, and a miss recomputes.
  const replayReuse = (() => {
    let slot = null;
    return Object.freeze({
      clear() { slot = null; },
      remember(key, result) {
        try {
          slot = readsCurrent(result.reads) ? { key, day: financialDay(), result: structuredClone(result) } : null;
        } catch (_) { slot = null; }
      },
      take(key) {
        if (!slot || typeof key !== 'string' || slot.key !== key || slot.day !== financialDay()
          || !readsCurrent(slot.result.reads)) {
          slot = null;
          return null;
        }
        try { return structuredClone(slot.result); } catch (_) { slot = null; return null; }
      },
    });
  })();
  // Every file the replay touched must still be at the revision it was
  // read at. An empty, malformed or incomplete witness is never current.
  function readsCurrent(reads) {
    if (!Array.isArray(reads) || reads.length === 0) return false;
    for (const entry of reads) {
      if (!Array.isArray(entry) || typeof entry[0] !== 'string') return false;
      const now = diskRevision(entry[0]);
      if (!now || !isDeepStrictEqual(now, entry)) return false;
    }
    return true;
  }
  function replayReuseKey(context, evidence) {
    return crypto.createHmac('sha256', keySalt).update(JSON.stringify(contextValue(['replay-reuse/v1',
      context, String(generation), String(observationEpoch), financialDay(), evidence]))).digest('hex');
  }

  function fileRevision(file, metadata) {
    if (!file) return null;
    try {
      const stat = fs.statSync(file, { bigint: true });
      return [file, stat.dev, stat.ino, stat.size, stat.mtimeNs, stat.ctimeNs];
    } catch (error) {
      if (error.code !== 'ENOENT' && metadata) metadata.readable = false;
      // A missing file is stable. Unreadable metadata must never authorize reuse.
      return [file, error.code === 'ENOENT' ? null : crypto.randomBytes(32).toString('hex')];
    }
  }

  function financialDay() { return Forecast.financialDate(new Date(Date.now()).toISOString()); }
  function jobKey(canonical, env, metadata = { readable: true }) {
    // Without the libraries: no figure is made with one, the refresh worker loads none, and the server loads some only at a
    // first use (the text reader of a sign-in or a speed report). Counted, that first use would look like a changed program.
    const runtime = Object.keys(require.cache).filter(file => file.startsWith(root) && !file.startsWith(libraries))
      .sort().map(file => fileRevision(file, metadata));
    const files = [Observer.DEFAULT_IDENTITY, Observer.DEFAULT_MAP, Observer.LOCAL_MAP,
      env[Observer.MAP_PATH_ENV] && path.resolve(env[Observer.MAP_PATH_ENV]),
      !Credentials.envToken(env) && process.platform === 'win32'
        ? Credentials.defaultCredentialPath(env) : null].filter(Boolean).map(file => fileRevision(file, metadata));
    // Receipt continuity uses the same compatibility inputs across day boundaries.
    metadata.billContext = crypto.createHmac('sha256', keySalt)
      .update(JSON.stringify(contextValue([canonical, Object.entries(env).sort(([a], [b]) => a.localeCompare(b)),
        process.execArgv, runtime, files, generation]))).digest('hex');
    return crypto.createHmac('sha256', keySalt).update(metadata.billContext + financialDay()).digest('hex');
  }
  // DISPLAY identity only. No day, runtime version, browser auth or write
  // generation is included. Household identity is separately attested by /me.
  function displayKey(canonical, env) {
    const map = Observer.loadLiveAccountMap(env, canonical);
    const categories = (canonical.plan?.budget?.categories || []).map(row => ({
      id: row.id, from: row.from, class: row.class,
    }));
    // Without blank fields: a saved picture's identity went through JSON, which drops them, and must still compare equal.
    return JSON.parse(JSON.stringify({ accountMap: map, categoryMapping: categories }));
  }
  // What this server has shown of the period that ended on `end`, for the timed save's own reading (closeGap). If that
  // cannot be answered, nobody can say.
  function closeKnown(canonical, env, end) {
    try { return observations.closeKnown(displayKey(canonical, env), end); } catch (_) { return { end, refs: [], unseen: true }; }
  }
  // The other way: what the timed save's reading saw of the rows the bank has not decided.
  const noteOpenRows = (scope, list) => observations.noteTimedOpen(scope, list);
  function unresolvedIncomeHold(data) {
    return ObservationMemory.planWithheld(data)
      && Forecast.incomeReconciliationState(data.plan, data.meta?.asOf).issues.length > 0;
  }
  // A picture restored at boot can be weeks old: only one without a hold is kept (#2811). It is shown while the pay period it was read in
  // still runs, and in the first days of the next one: a bank that delivers late over a payday and a long weekend (Friday to Monday) must
  // not empty the page. After that it is as if nothing were kept, for every answer: it is not shown, and it is not preferred to a newer
  // reading either. Only retainedDisplay asks this. The slot keeps the picture for the guards that compare a reading with it, and for the saves.
  const LATE_BANK_DAYS = 4;
  function outOfPeriod(picture) {
    if (!observations.wasRestored(picture)) return false;
    const start = day => Forecast.paydayPeriodOrigin(picture.data.plan, day), today = financialDay();
    const read = start(picture.data.meta.asOf), running = start(today);
    if (!read || !running) return true;
    return read !== running && (today >= Forecast.addDays(running, LATE_BANK_DAYS) || read !== start(Forecast.addDays(running, -1)));
  }
  function retainedDisplay(canonical, env, accountId, attempt, persist = true, preferClear = true, page = false) {
    try {
      // Lead ruling: the normal production provider environment is assumed
      // fixed for the process. A failed /me may reuse historical same-process
      // budget identity; no credential, credential hash or session is stored.
      if (accountId && persist) observations.observeBudget(accountId);
      // This is the trusted resolver's ENV-first source classification, not
      // a token value comparison/fingerprint. Never read a local credential.
      if (!Credentials.envToken(env || process.env)) return null;
      const context = displayKey(canonical, env);
      // Dale, 2026-11-18: the last FULL picture. When the newest retained
      // publication carries a whole-plan hold, the last non-withheld one is
      // shown instead (under the banner), if this process still holds it.
      // Precedence checks (preferClear false) read the newest held cohort.
      const newest = observations.readDisplay(context);
      if (newest && outOfPeriod(newest)) return null;
      const holds = page ? ObservationMemory.displayHoldCodes(newest?.data) : [];
      const scoped = holds.length === 1 && holds[0] === 'card-purchase-coverage-unconfirmed'
        && newest?.data.liveOverlay.scopedCardRefresh === true;
      let clear = preferClear && newest && ObservationMemory.displayWithheld(newest.data)
        ? observations.readClearDisplay(context) : null;
      if (clear && outOfPeriod(clear)) clear = null;
      const admitted = !holds.length || scoped || !clear;
      let current = false;
      const age = page ? Date.now() - Date.parse(newest?.checkedAt) : NaN;
      const replayCandidate = page === true && admitted && newest && !newest.attempt
        && !newest.data.liveOverlay.retainedRefresh && !replayHeld && !activeWrites;
      if (replayCandidate && age >= 0 && age < FAILED_CHECK_RETRY_GAP_MS) {
        // A restored picture has no replay evidence and is dated only. The full
        // key preserves the incumbent day, configuration and write barriers.
        try {
          const metadata = { readable: true };
          const key = jobKey(canonical, env || process.env, metadata);
          current = metadata.readable && observations.replayHousehold(key, newest.checkedAt) === newest.householdAccountId;
        } catch (_) { /* Dated picture only. */ }
      }
      // A scoped publication already withholds dependent card figures. Keep
      // serving its independent evidence even when it is dated or a browser
      // refresh is pending; neither case makes it current or clears the hold.
      const retained = current || (scoped && !activeWrites) ? newest : clear || newest;
      if (!retained || retained.credentialSource !== 'env'
        || (accountId && accountId !== retained.householdAccountId)
        || retained.lastBudgetAccountId !== retained.householdAccountId) return null;
      if (attempt && persist) observations.noteAttempt(context, attempt);
      // Qualified source can still fail display admission. A later browser
      // open uses that candidate's recorded time, never this request's time.
      const heldByNewest = page && newest && newest !== retained && holds.length
        && newest.householdAccountId === retained.householdAccountId;
      const receipt = attempt || retained.attempt || (heldByNewest
        ? { source: 'provider', qualified: false, checkedAt: newest.checkedAt,
          attemptedAt: newest.checkedAt, reason: 'current-plan-withheld' }
        : { source: null, qualified: false, checkedAt: null, attemptedAt: null, reason: 'current-observation-unavailable' });
      // OD-045 and #1713: the unresolved deposit limits trust in the clear
      // picture. Its amounts and source evidence remain the older publication.
      const estimated = !ObservationMemory.planWithheld(retained.data)
        && (attempt?.incomeHold === true || unresolvedIncomeHold(newest?.data));
      const display = current ? retained.data : require('./live-plan').withLatestCompleteRefresh(retained, receipt, estimated);
      const withCards = observations.withLastKnownCardActivity(context, retained.householdAccountId, retained.checkedAt, display, retained.purchaseSeals);
      const data = observations.withLastKnownSavingsDisplay(context, retained.householdAccountId, retained.checkedAt, withCards);
      // Keep the slot reason on the controller result, never in the response data.
      const pageSlot = page ? {
        slot: retained === newest ? 'newest' : 'earlier-clear',
        reason: current ? 'current'
          : retained !== newest ? 'earlier-clear-selected'
            : page === 'pending' ? 'refresh-pending'
              : replayCandidate && age >= FAILED_CHECK_RETRY_GAP_MS ? 'age-limit'
                : 'replay-or-identity-barrier',
      } : undefined;
      return { data, current, pageSlot, check: current ? { source: 'memory', qualified: true, checkedAt: retained.checkedAt }
        : data.liveOverlay.retainedRefresh.attempt,
        checkedAt: retained.checkedAt, cashEvidenceAt: retained.cashEvidenceAt || null };
    } catch (_) { return null; }
  }
  // OD-2 (#821): the worker's evidence-day view of the provider's own last
  // sync needs no process memory, so a restart cannot blank it. The view is
  // never qualified and never published. The signed-in page keeps it (datedView, above); the observation memory never does.
  //
  // Precedence against a cohort this process retained (lead design ruling on
  // #1040, 6788227366): a later as-of day wins outright. On the same household
  // day, balance evidence is compared with balance evidence, then fetch order:
  // the view (a newer fetch) wins unless its newest required balance instant
  // is strictly older than the retained cohort's newest required balance
  // instant. Equal balance instants with a later fetch go to the later fetch,
  // which covers a transaction-only change (a new or recategorised row) that
  // leaves balance times unchanged. A view that is not a later fetch, or any
  // unreadable instant, keeps the retained cohort.
  function evidenceDayNewer(view, held) {
    const viewDay = view.meta.asOf, heldDay = held.data?.meta?.asOf;
    if (typeof heldDay !== 'string') return false;
    if (viewDay !== heldDay) return viewDay > heldDay;
    const at = value => typeof value === 'string' ? Date.parse(value) : NaN;
    const viewFetch = at(view.liveOverlay.retainedRefresh.attempt?.checkedAt), heldFetch = at(held.checkedAt);
    const viewBalance = at(view.liveOverlay.retainedRefresh.observedAt), heldBalance = at(held.cashEvidenceAt);
    if (![viewFetch, heldFetch, viewBalance, heldBalance].every(Number.isFinite)) return false;
    if (viewFetch <= heldFetch) return false;
    return viewBalance >= heldBalance;
  }
  // #1715: a qualified refresh whose only gap is a held-out row
  // (ObservationMemory.heldRowCohort). Never retained, never a full picture.
  function heldRowDisplay(result) {
    return (result?.check?.qualified === true || result?.check?.observedReady === true)
      && ObservationMemory.heldRowCohort(result.data)
      && !ObservationMemory.planWithheld(result.data);
  }
  function keepDatedView(canonical, env, result, accountId, data) {
    datedView = null; // superseded by this one, whether or not this one can be kept
    if (!accountId || result.check.credentialSource !== 'env') return;
    try {
      datedView = { context: displayKey(canonical, env), householdAccountId: accountId, data: structuredClone(data), epoch: observationEpoch };
    } catch (_) { /* No compatible context: only its own caller sees it. */ }
  }
  function heldDatedView(canonical, env, accountId = null) {
    try {
      return datedView && Credentials.envToken(env || process.env) && (!accountId || accountId === datedView.householdAccountId)
        && isDeepStrictEqual(datedView.context, displayKey(canonical, env)) ? datedView : null;
    } catch (_) { return null; }
  }
  // For who waited for a reading that another one overtook: the dated view made meanwhile, when it shows a purchase of the same pay period
  // that the overtaken reading has not seen. Its own figures would go out as today's without that purchase.
  function laterDatedView(canonical, env, job, data, accountId) {
    try {
      const view = accountId && heldDatedView(canonical, env, accountId);
      if (!view || !(view.epoch > job.observationEpoch)) return null;
      const mine = ObservationMemory.periodPurchases(data), theirs = ObservationMemory.periodPurchases(view.data);
      return theirs.start === mine.start && theirs.refs.some(ref => !mine.present.has(ref)) ? view : null;
    } catch (_) { return null; }
  }
  // Another household drops it for good.
  let lastHousehold = null;
  function datedViewHousehold(accountId) {
    lastHousehold = accountId;
    if (datedView && accountId !== datedView.householdAccountId) datedView = null;
  }
  function evidenceDayDisplay(canonical, env, result, accountId) {
    const data = result?.data;
    if (result?.check?.evidenceDayView !== true || result.check.qualified === true
      || !data?.liveOverlay?.retainedRefresh || !ObservationMemory.completeTransactionCohort(data)
      || typeof data.meta?.asOf !== 'string') return null;
    // Precedence against the NEWEST held cohort, withheld or not: a view older
    // than it never wins and never drops it (rulings 6788227366 / 6788734379).
    const held = retainedDisplay(canonical, env, accountId, null, false, false);
    if (held && !evidenceDayNewer(data, held)) return null;
    // Nor does one with older balances replace the dated view the page keeps.
    const kept = heldDatedView(canonical, env, accountId);
    if (kept && Date.parse(data.liveOverlay.retainedRefresh.observedAt) < Date.parse(kept.data.liveOverlay.retainedRefresh.observedAt)) return null;
    if (emptiedList(canonical, env, data, accountId)) return null;
    // Any supersession, same day or later, drops the superseded cohort from
    // memory (lead ruling 6788734379): a process never shows figures older
    // than ones it has already superseded. An outage after a supersession is
    // then unavailable, as in a cold process.
    let shown = data;
    // What the picture it follows knew of finished periods goes on with this one, without its purchase references. It never raises a Surplus:
    // a proved row that fell stays out, and an empty base matches no close, so what a read had less of gives nothing back.
    const { readings, reviews, reads } = accountId && (held || kept)?.data.liveOverlay.closedPeriods || {};
    if (reads || readings || reviews) shown = { ...data, liveOverlay: { ...data.liveOverlay, closedPeriods: structuredClone({ readings,
      reviews: reviews?.map(row => ({ ...row, rows: row.rows?.filter(item => !(item.spent < item.original)) })),
      reads: (reads || []).map(row => ({ ...row, list: row.list.map(({ ledger, ...read }) => ({ ...read, base: '' })) })) }) } };
    try { shown = observations.withEarlierSavings(displayKey(canonical, env), accountId, shown); } catch (_) { /* No compatible context: nothing earlier. */ }
    return { data: shown, check: data.liveOverlay.retainedRefresh.attempt, supersedes: !!held };
  }
  // OD-068 F2, widened by LEAD 15 on #1797 (2026-11-30): a bank reading is current only until the bank's
  // next sync can have landed, and a sync can land at any hour (a same-day reading included). Ordinary replay
  // of a retained reading therefore lapses once the ACTUAL provider check (the retained display's own check
  // time, never the replay's apparent time) is older than the existing retry gap, and the usual attended
  // request takes the provider route (GET-only observation, within the existing read-only grant). A reading
  // checked within the gap still replays. Scheduled reads are unchanged. Read from the existing retention
  // authority; no new cache.
  function replayLapsed(canonical, env) {
    try {
      const held = observations.readDisplay(displayKey(canonical, env));
      const evidenceDay = Forecast.financialDate(held && held.cashEvidenceAt);
      const checkedAt = Date.parse(held && held.checkedAt);
      return !!evidenceDay && Number.isFinite(checkedAt) && Date.now() - checkedAt >= FAILED_CHECK_RETRY_GAP_MS;
    } catch (_) { return false; }
  }
  // OD-068 F4: a qualified previous-day answer whose bank evidence day is older than the retained complete
  // picture must not supersede it, replace its replay evidence or carry receipts. Judged against the
  // existing retained display. For current-day evidence compare fetch instants in the same household;
  // for previous-day evidence keep the existing bank-day rule.
  // The process-local job key includes credentials and cannot be carried
  // across restarts. Only fingerprint the canonical plan, never the env.
  function planFingerprint(canonical) {
    return crypto.createHash('sha256').update(JSON.stringify(canonical.plan ?? null)).digest('hex');
  }
  // Display-only cross-build compatibility includes the configured debt inputs.
  // Keep the existing observation and purchase-seal plan fingerprint unchanged.
  function displayPlanFingerprint(canonical) {
    return crypto.createHash('sha256').update(JSON.stringify(contextValue([canonical.plan ?? null, canonical.debts ?? null]))).digest('hex');
  }
  // TL s22 ruling 4: one ordering rule for every result (Memory olderThanAccepted): evidence day, then check
  // instant, then bank instant, independent of plan, job and replay keys. A refusal happens before publication
  // and history offers, and only where a compatible picture is held to serve in its place.
  function olderThanRetainedEvidence(canonical, env, result, accountId) {
    try {
      // Without an ENV credential no picture is ever served from memory (retainedDisplay): never refuse into a blank.
      if (!Credentials.envToken(env || process.env)) return false;
      return observations.olderThanAccepted(displayKey(canonical, env), accountId || null, result.data,
        result.check?.checkedAt, result.check?.cashEvidenceAt);
    } catch (_) { return false; }
  }
  // A list without one row, after a picture that had some, is no reading (Memory emptiedList), the page's kept dated view included.
  // Nor is it while the saved picture has not been read since the start: that one may have rows.
  function emptiedList(canonical, env, data, accountId) {
    try { return observations.emptiedList(displayKey(canonical, env), accountId || null, data, heldDatedView(canonical, env, accountId)?.data,
      ['loading', 'retry-scheduled', 'unavailable'].includes(retainedPictures.diagnosticState())); }
    catch (_) { return false; }
  }
  // TL s22 ruling 3: a complete reading that lost a purchase already observed in this pay period, with no linked
  // explanation (Memory lostPurchases), is not installed; the earlier picture keeps serving, dated.
  function lostObservedPurchase(canonical, env, result, accountId) {
    try {
      if (!Credentials.envToken(env || process.env) || !ObservationMemory.completeTransactionCohort(result?.data)) return false;
      const context = displayKey(canonical, env);
      return emptiedList(canonical, env, result.data, accountId)
        || observations.lostPurchases(context, accountId || null, result.data,
          result.check?.checkedAt, result.check?.cashEvidenceAt, planFingerprint(canonical), result.check?.purchaseSeals).length > 0;
    } catch (_) { return false; }
  }
  // True only for a failed provider check attempted within the retry gap. A
  // missing, unreadable or future attempt time is not recent: ask again.
  function recentFailedProviderCheck(attempt) {
    if (attempt?.source !== 'provider') return false;
    const age = Date.now() - Date.parse(attempt.attemptedAt);
    return Number.isFinite(age) && age >= 0 && age < FAILED_CHECK_RETRY_GAP_MS;
  }
  function failedAttempt(check, reason) {
    return { source: 'provider', qualified: false, checkedAt: check?.checkedAt || null,
      attemptedAt: new Date(Date.now()).toISOString(), reason: reason || 'current-observation-unavailable',
      // The rejected candidate's connection failures, never its financial
      // picture. withLatestCompleteRefresh projects only these canonical IDs.
      ...(check?.checkedAt && check.failedCreditConnections?.length
        ? { failedCreditConnections: check.failedCreditConnections } : {}) };
  }
  function emitTiming(job) {
    if (job.logged) return;
    job.logged = true;
    const elapsed = (start, end) => start == null || end == null ? null : Math.max(0, Math.round(end - start));
    const exitAt = performance.now();
    let mainBusyMs = null;
    try {
      if (job.eluAtResolve) mainBusyMs = Math.max(0, Math.round(performance.eventLoopUtilization(job.eluAtResolve).active));
    } catch (_) { mainBusyMs = null; }
    const exitWaitMs = elapsed(job.resolved, exitAt);
    // Closed fields only: no payload, error text, provider identity or key.
    // completed means the worker returned, not that provider evidence qualified.
    console.log(JSON.stringify({ type: 'live-refresh-lifecycle', outcome: job.outcome,
      totalMs: elapsed(job.started, job.finished),
      workerStartupMs: elapsed(job.started, job.online),
      workerRunMs: elapsed(job.online, job.finished),
      cleanupMs: elapsed(job.finished, exitAt),
      // cleanupMs split (timing only): resolveMs is finished -> every waiter
      // resolved; exitWaitMs is resolved -> this line; mainBusyMs is the main
      // thread's active time within exitWaitMs; teardownMs is the rest.
      resolveMs: elapsed(job.finished, job.resolved),
      exitWaitMs, mainBusyMs,
      teardownMs: exitWaitMs == null || mainBusyMs == null ? null : Math.max(0, exitWaitMs - mainBusyMs),
      waiterCount: job.waiterCount, peakWaiters: job.peakWaiters,
      cancelledWaiters: job.cancelledWaiters, timedOutWaiters: job.timedOutWaiters }));
    console.log(JSON.stringify(StageTiming.record(job.stages, job.evidence ? 'memory' : 'provider',
      job.outcome, job.check?.qualified, job.publicationMs)));
    console.log(JSON.stringify(CoverageDiagnostics.record(job.check?.coverageDiagnostics)));
    // Closed fields only: whether a remembered replay result served this job.
    if (job.reused) console.log(JSON.stringify({ type: 'live-refresh-reuse', outcome: job.outcome,
      totalMs: elapsed(job.started, job.finished) }));
  }
  // --- Write-admission freshness witness (private) -----------------------
  // A witness is minted per waiter inside the acquisition publication
  // continuation (settleWaiter, below) and paired with exactly that
  // waiter's acquisition clone. It captures the lifecycle state the
  // publication barriers just validated — generation, observationEpoch,
  // financial day and context — and re-checks it synchronously at
  // invocation: any invalidation since publication (a provider write, a
  // superseding publish or live job, a replay hold, a day rollover, a
  // context replacement) refuses. The trusted caller's synchronous
  // current-context reader is REQUIRED (B1): a fenced acquisition mints
  // no admitting witness without it — recomputing freshness from the
  // job's captured inputs is not a fallback, since replacement or ABA
  // outside those captured objects would be invisible. The reader's
  // context and monotonic revision are first captured at acquisition
  // ENTRY, before the asynchronous worker runs (B2), and rechecked in
  // the publication continuation: replacement or ABA while the worker
  // was running refuses that acquisition's witness rather than adopting
  // the newer state as its baseline. Coalesced reuse is bound to the
  // job's issuing stamp (the creating waiter's reader domain and entry
  // capture): a waiter that joined across a revision, or from another
  // reader domain, refuses even when its own capture is fresh, because
  // the shared work was issued under the earlier state. At invocation the witness
  // requires a fresh reading whose recomputed context key matches AND
  // whose revision is unchanged since entry, so replacement and ABA are
  // detected even where content — and therefore the context key —
  // returns to identical bytes. Reader failure, malformed or
  // asynchronous results, or any uncertainty refuse. There is no global
  // latest-witness slot: each closure captures only its own job's state.
  // Each waiter owns its witness — including a refusing one: minting
  // returns a fresh closure per waiter, never a shared constant.
  const REFUSING_WITNESS = () => () => false;
  function readContextReader(reader) {
    try {
      const value = reader();
      if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
      if (typeof value.then === 'function') return null;
      const revision = value.contextRevision;
      if (!Number.isSafeInteger(revision) || revision < 0) return null;
      const metadata = { readable: true };
      const key = jobKey(value.canonical, value.env, metadata);
      if (!metadata.readable) return null;
      return { key, revision };
    } catch { return null; }
  }
  // Capture the trusted reader's current context at acquisition ENTRY,
  // synchronously, before any asynchronous work runs (B2). The capture
  // is valid only when the reader is a function whose synchronous
  // reading is well-formed and names exactly the context being acquired;
  // anything else (no reader, a non-function, a throwing / asynchronous
  // / malformed reader, a context mismatch) captures null, and a null
  // capture can never mint an admitting witness (B1).
  function captureEntryContext(suppliedReader, context) {
    if (typeof suppliedReader !== 'function') return null;
    const reading = readContextReader(suppliedReader);
    if (!reading || reading.key !== context) return null;
    return reading;
  }
  function mintWitness(job, suppliedReader, entryCapture) {
    const context = job.context, day = job.day;
    const gen = generation, epoch = observationEpoch;
    // B1: the reader is required — no reader or no valid entry capture
    // yields a permanently refusing witness, never a captured-input
    // recomputation.
    if (typeof suppliedReader !== 'function' || !entryCapture) return REFUSING_WITNESS();
    // B2 (joined case): coalesced reuse is bound to the job's ISSUING
    // stamp — the reader domain and entry capture of the waiter that
    // created the job. A waiter that joined a job issued under a
    // different reader, or at an earlier context/revision, does not
    // inherit an admitting witness from its own later, fresher capture:
    // the work it would admit was started under the issuing state.
    if (suppliedReader !== job.issuingReader || !job.issuingCapture
      || entryCapture.key !== job.issuingCapture.key
      || entryCapture.revision !== job.issuingCapture.revision) return REFUSING_WITNESS();
    // B2: recheck the entry capture in the publication continuation. A
    // context replaced — or taken away and returned — while the worker
    // ran has an advanced revision, so this acquisition's witness
    // refuses rather than adopting the newer state as its baseline.
    const current = readContextReader(suppliedReader);
    if (!current || current.key !== entryCapture.key
      || current.revision !== entryCapture.revision) return REFUSING_WITNESS();
    const baseline = entryCapture;
    const reader = suppliedReader;
    return function freshnessWitness() {
      try {
        if (generation !== gen || observationEpoch !== epoch) return false;
        if (activeWrites !== 0 || replayHeld) return false;
        if (jobs.has(context + ':live')) return false;
        if (financialDay() !== day) return false;
        const reading = readContextReader(reader);
        if (!reading || reading.key !== context || reading.revision !== baseline.revision) return false;
        return true;
      } catch { return false; }
    };
  }
  function settleWaiter(job, waiter, error, data) {
    if (!job.waiters.delete(waiter)) return;
    clearTimeout(waiter.timer);
    waiter.signal?.removeEventListener('abort', waiter.cancelled);
    let displayCheck = job.displayCheck;
    // A closed observation of the incumbent job, not the result of looking
    // at a retained picture. No receipt for invalidated/cancelled work.
    const admission = job.pageAdmission || (error && job.observationEpoch === observationEpoch
      && error.code !== 'live-refresh-invalidated' && error.code !== 'live-refresh-cancelled'
      ? 'rejected-before-display' : null);
    if (admission && job.cacheable && !job.evidence && job.generation === generation
      && job.day === financialDay() && !activeWrites && waiter.pageAdmissionReceipt) {
      waiter.pageAdmissionReceipt({ admission, context: job.context, unchangedFrom: job.unchangedFrom,
        generation, epoch: observationEpoch, day: job.day });
    }
    // Timing only: true where a retained display (not this job's own
    // result, such as a dated evidence-day view) was selected to serve.
    let servedRetained = job.servedRetained === true;
    if (error && !job.acquire && error.code !== 'live-refresh-cancelled' && job.contextInput) {
      // Error/timeout/exit publication needs the same obsolete-work fence as
      // normal results. An old waiter may read a compatible dated cohort but
      // cannot rewrite a newer cohort's budget identity or failed-attempt time.
      let current = false;
      try {
        const metadata = { readable: true };
        current = job.generation === generation && job.observationEpoch === observationEpoch
          && job.day === financialDay() && job.context === jobKey(job.contextInput, job.contextEnv, metadata)
          && metadata.readable && !activeWrites;
      } catch (_) { /* Dated read only, never publication. */ }
      const receipt = job.evidence ? { source: null, qualified: false, checkedAt: null,
        attemptedAt: new Date(Date.now()).toISOString(), reason: error.code } : failedAttempt(null, error.code);
      const retained = retainedDisplay(job.contextInput, job.contextEnv, job.householdAccountId, receipt, current);
      if (retained) { data = retained.data; displayCheck = retained.check; servedRetained = true; error = null; }
    }
    if (!error && waiter.forceRefresh && job.check?.qualified !== true && !displayCheck) error = unavailable('live-refresh-unavailable');
    if (error) waiter.reject(error);
    // Each request keeps the same independent ownership as a dedicated worker.
    else {
      const checkedAt = job.check?.checkedAt;
      try { waiter.onCheck?.(displayCheck ? { ...displayCheck, retained: true } : {
        source: job.evidence ? 'memory' : 'provider', qualified: job.check?.qualified === true,
        checkedAt: typeof checkedAt === 'string' && Number.isFinite(Date.parse(checkedAt)) ? checkedAt : null }); }
      catch (_) { /* Response closed; never change a financial result. */ }
      // Timing only (scripts/request-timing.js): the path that served this
      // waiter, set where the served data was selected, never from the
      // browser-facing check (a dated view of this job's own read carries
      // a displayCheck too, and is not a retained display).
      try {
        waiter.onServedPath?.(servedRetained ? 'retained' : job.reused ? 'replay'
          : !waiter.started ? 'joined-job' : job.evidence ? 'replay' : 'provider-job');
      } catch (_) { /* Diagnostics only. */ }
      // Admission waiters receive their own acquisition clone plus their
      // own witness, minted now — inside the publication continuation,
      // after every barrier above has validated this exact job. The
      // witness pairs the job's validated state with the reader that
      // waiter itself supplied. The acquisition itself is unchanged and
      // carries no witness.
      if (job.ownDisplayOnly && waiter.pageDisplayReceipt && !servedRetained
        && job.cacheable && job.check?.credentialSource === 'env' && job.householdAccountId
        && job.check.householdAccountId === job.householdAccountId) {
        // Transport provenance issued on an already admitted, non-superseded
        // live display branch. No replay qualification follows from it.
        waiter.pageDisplayReceipt({ context: job.context, generation: job.generation,
          day: job.day, epoch: observationEpoch, checkedAt: job.check.checkedAt, displayCheck,
          cashEvidenceAt: typeof job.check.cashEvidenceAt === 'string' ? job.check.cashEvidenceAt : null,
          ...(job.scopedDelivery ? { scopedDelivery: true } : {}) });
      }
      if (job.admission) waiter.resolve({ acquisition: structuredClone(data), witness: mintWitness(job, waiter.contextReader, waiter.entryCapture) });
      else waiter.resolve(structuredClone(data));
    }
  }
  function finishJob(job, error, data) {
    if (job.settled) return;
    job.settled = true;
    if (lastDisplayIdentity === job.lastDisplayProof) lastDisplayIdentity = null;
    job.finished = performance.now();
    job.outcome = error ? error.code : 'completed';
    clearTimeout(job.timer);
    if (jobs.get(job.key) === job) jobs.delete(job.key);
    const over = !error && !job.evidence && !job.acquire && [...job.waiters].find(waiter => waiter.pageRefreshOver)?.pageRefreshOver;
    for (const waiter of [...job.waiters]) settleWaiter(job, waiter, error, data);
    // Timing only: every waiter is resolved here, before any worker cleanup
    // starts. The event-loop snapshot lets emitTiming split the wait for the
    // worker's exit into main-thread busy time and the remainder (teardown).
    job.resolved = performance.now();
    try { job.eluAtResolve = performance.eventLoopUtilization(); } catch (_) { job.eluAtResolve = null; }
    if (!job.worker) return emitTiming(job);
    const terminate = () => job.worker.terminate().catch(() => {});
    if (error || job.acquire || !engine.stays() || !job.unchangedFrom && !job.reads) {
      try { job.worker.postMessage({ abort: true }); } catch (_) { /* Already exited. */ }
      // Give cooperative transports their existing grace, then stop synchronous work.
      if (error) setTimeout(terminate, 50).unref();
      else if (!over) terminate();
      else if (job.unchangedFrom) { terminate(); over({ unchangedFrom: job.unchangedFrom, at: job.check.checkedAt }); }
      else {
        // A save or another refresh starts as if this worker were gone, and ends it.
        const retired = saves.retiringWorker?.();
        if (retired) job.worker.once('exit', retired);
        active.delete(job.worker);
        job.ended();
        emitTiming(job);
        over({ worker: job.worker });
      }
      return;
    }
    // To everyone else this refresh ends here. Its worker stays loaded for the next one.
    job.worker.off('exit', job.exited);
    if (job.unchangedFrom) {
      // It still waits to hear whether its own fetch must be worked out. It must not: it is free when it has said that it stopped.
      const { worker, settings } = job;
      for (const name of ['message', 'error']) worker.removeAllListeners(name);
      engine.expect(worker);
      worker.on('error', terminate);
      worker.on('message', message => { if (message?.type !== StageTiming.MESSAGE) engine.keep(worker, settings, job.reads); });
      worker.unref?.();
      worker.postMessage({ enough: true });
    } else engine.keep(job.worker, job.settings, job.reads);
    active.delete(job.worker);
    job.ended();
    emitTiming(job);
    askFigures();
    askLast();
    if (over) over(job.unchangedFrom ? { unchangedFrom: job.unchangedFrom, at: job.check.checkedAt } : {});
  }
  function invalidate() {
    lastLive = null;
    generation++;
    observationEpoch++;
    observations.clearCurrent();
    pageDisplay = null;
    pageAdmission = null;
    replayReuse.clear();
    // Once a write may occur, no waiting reader can publish the obsolete job.
    // Slots still belong to those workers until their actual exit.
    for (const job of [...jobs.values()]) finishJob(job, unavailable('live-refresh-invalidated'));
  }
  async function withProviderWrite(invoke) {
    activeWrites++;
    invalidate();
    try { return await invoke(); }
    finally {
      activeWrites--;
      // Includes rejected, uncertain, audit-failed and thrown write attempts.
      invalidate();
    }
  }
  function startJob(job, canonical, env) {
    if (job.settled) return;
    job.timer ||= setTimeout(() => {
      // A job-level timeout is a failed live attempt: the hold must be
      // recorded before the job settles, like every other path.
      if (!job.evidence) replayHeld = true;
      finishJob(job, unavailable('live-refresh-timeout'));
    }, LIVE_REFRESH_TIMEOUT_MS);
    if (job.reused) {
      // No worker: the remembered result meets the same barriers a fresh
      // worker result would, after every joining waiter has registered.
      const result = job.reused;
      queueMicrotask(() => {
        if (job.settled) return;
        // Re-check the disk witness at publication, after every joining
        // waiter registered (#1162 second Atlas finding): a waiter that joined
        // after a dependency changed must never receive the remembered
        // result. Any doubt drops the slot and this job computes in a worker.
        let current = false;
        try { current = readsCurrent(result.reads); } catch (_) { current = false; }
        if (current) return publishResult(job, canonical, env, result);
        replayReuse.clear();
        job.reused = null;
        clearTimeout(job.timer); job.timer = null;
        // A reuse took no worker slot; a fallback compute respects the cap.
        if (noRoom()) return finishJob(job, unavailable('live-refresh-busy'));
        startJob(job, canonical, env);
      });
      return;
    }
    const waiting = saves.beforeRefresh?.();
    if (waiting) { void waiting.then(() => startJob(job, canonical, env), () => finishJob(job, unavailable('live-refresh-unavailable'))); return; }
    if (active.size >= MAX_ACTIVE_LIVE_REFRESHES) return finishJob(job, unavailable('live-refresh-busy'));
    let ended;
    try {
      const data = { canonical, evidence: job.evidence,
        liveContext: job.liveContext, previousKey: job.previous?.liveKey, previousComparison: job.previous?.comparison,
        priorPostedBillReceipts: job.priorPostedBillReceipts,
        ...(job.provedPayerReceipts ? { provedPayerReceipts: job.provedPayerReceipts } : {}),
        acquire: job.acquire === true };
      const rehearse = !job.acquire && engine.stays() && observations.rehearsal(financialDay());
      if (rehearse) data.rehearse = rehearse;
      const settings = job.settings = JSON.stringify(Object.entries(env).sort(([a], [b]) => (a < b ? -1 : 1)));
      if (!job.acquire) lastWorker = { settings, worker: () => new Worker(__filename, { workerData: { waits: true }, env }) };
      engine.interrupt();
      const loan = job.acquire ? null : engine.take(settings);
      if (!loan) {
        const leaving = engine.beforeNew();
        if (leaving) { void leaving.then(() => startJob(job, canonical, env)); return; }
      }
      ended = job.ended = saves.refreshStarted();
      const worker = job.worker = loan?.worker || new Worker(__filename, { workerData: data, env });
      active.add(worker);
      if (loan) { job.online = performance.now(); worker.ref?.(); worker.postMessage({ job: data }); }
      worker.once('online', () => { if (!job.settled) job.online = performance.now(); });
      worker.on('message', result => {
        if (job.settled) return;
        if (result?.type === 'household-identity') {
          if (typeof result.accountId === 'string' && /^\d+$/.test(result.accountId)) {
            job.householdAccountId = result.accountId;
            datedViewHousehold(result.accountId);
            // Reuse only this refresh's existing /me proof, even if the
            // archive validation finishes after it. No new provider read.
            const current = () => {
              if (job.settled || job.acquire || job.evidence || !job.cacheable || activeWrites
                || job.generation !== generation || job.observationEpoch !== observationEpoch || job.day !== financialDay()) return false;
              try {
                const metadata = { readable: true };
                return !!Credentials.envToken(env) && jobKey(canonical, env, metadata) === job.context && metadata.readable;
              } catch (_) { return false; }
            };
            try {
              if (env.ATLAS_LAST_DISPLAY_CACHE === 'on' && current()) {
                const identity = displayIdentityDigest();
                if (identity) job.lastDisplayProof = lastDisplayIdentity = {
                  account: result.accountId, context: displayKey(canonical, env), plan: displayPlanFingerprint(canonical), identity, current,
                };
              }
              retainedPictures.attestRestore(displayKey(canonical, env), result.accountId, current); }
            catch (_) { /* No proof for a context that cannot be read. */ }
          }
          return;
        }
        if (result?.type === StageTiming.MESSAGE) {
          const stages = StageTiming.accept(result.stages);
          if (stages) job.stages = stages;
          return;
        }
        if (result?.type === 'unchanged') {
          const previous = job.previous, at = result.fetchedAt;
          if (result.ready) observations.answered(result.ready);
          if (previous && previous.liveKey === result.liveKey && job.householdAccountId === previous.check.householdAccountId
              && job.observationEpoch === observationEpoch && !activeWrites && !replayHeld
              && Forecast.financialDate(at) === job.day && Date.parse(at) >= Date.parse(previous.check.checkedAt)
              && readsCurrent(previous.liveReads)) {
            // What publication will ask Forecast around a payday is worked out by the worker first. Then all of the above is asked again.
            const rehearse = !result.ready && engine.stays() && observations.rehearsal(financialDay(), true);
            if (rehearse) {
              const { data } = previous, moved = data.meta.asOf === job.day ? { fetchedAt: at, observedAt: at } : {};
              return worker.postMessage({ rehearse, data: { ...data, liveOverlay: { ...data.liveOverlay, ...moved } } });
            }
            job.previous = null;
            previous.check.evidence.payload.accounts.forEach((account, index) => {
              if (Object.hasOwn(account, 'last_fetch')) account.last_fetch = result.lastFetch[index];
            });
            // This job owns the copy. Keep actual balance, sync and
            // transaction times intact. Re-enter every live publication
            // check, including lost purchases and period capture.
            job.unchangedFrom = previous.check.checkedAt;
            job.reads = previous.liveReads;
            if (job.stages) job.stages.workerComplete = true;
            previous.check.checkedAt = previous.check.evidence.payload.fetchedAt = at;
            // A previous-day reading keeps the bank's own time: only the check moved.
            if (previous.data.meta.asOf === job.day) previous.data.liveOverlay.fetchedAt = previous.data.liveOverlay.observedAt = at;
            return publishResult(job, canonical, env, previous);
          }
          job.previous = null;
          worker.postMessage({ compute: true });
          return;
        }
        // Never copy this temporary worker evidence into lastLive, replay
        // memory, a saved record or a request. A clock-only hit bypasses it.
        job.reads = (job.evidence ? result?.reads : result?.liveReads) || null;
        const prepared = result?.displayReading;
        if (prepared) delete result.displayReading;
        if (result?.ready) { observations.answered(result.ready); delete result.ready; }
        publishResult(job, canonical, env, result, prepared);
      });
      worker.on('error', () => {
        if (!job.settled && !job.evidence) replayHeld = true;
        finishJob(job, unavailable('live-refresh-unavailable'));
      });
      worker.on('exit', job.exited = () => {
        active.delete(worker);
        ended();
        if (!job.settled) {
          if (!job.evidence) replayHeld = true;
          finishJob(job, unavailable('live-refresh-unavailable'));
        }
        emitTiming(job);
      });
    } catch (_) {
      // A constructor failure is a failed live attempt too: record the hold
      // before settling the job.
      if (!job.worker) ended?.();
      if (!job.evidence) replayHeld = true;
      finishJob(job, unavailable('live-refresh-unavailable'));
    }
  }
  // TL s22 ruling 4: a session-only delivery (never kept as a picture) still sets the order later results obey.
  function noteSessionDelivery(job, canonical, env, result) {
    try {
      observations.noteDelivery(displayKey(canonical, env), job.householdAccountId, result.data,
        result.check.checkedAt, result.check.cashEvidenceAt, result.check.purchaseSeals);
    } catch (_) { /* No compatible context: nothing is held for it either. */ }
  }
  // Every worker result, and every reused replay result, passes through the
  // same publication barriers. Reuse skips only the worker's compute.
  function publishResult(job, canonical, env, result, prepared) {
        const publicationStarted = performance.now();
        try {
        if (job.generation !== generation || activeWrites) return finishJob(job, unavailable('live-refresh-invalidated'));
        const superseded = !job.acquire && !job.evidence && job.observationEpoch !== observationEpoch;
        if (job.evidence && job.observationEpoch !== observationEpoch) return finishJob(job, unavailable('live-refresh-invalidated'));
        // A rollover/config change during work cannot publish an old-context verdict.
        const metadata = { readable: true }, matches = job.context === jobKey(canonical, env, metadata);
        if (job.day !== financialDay() || job.cacheable && (!metadata.readable || !matches)) {
          return finishJob(job, unavailable('live-refresh-invalidated'));
        }
        job.check = result?.check;
        const lostPurchase = !job.evidence && !job.acquire && result?.check?.qualified === true
          && lostObservedPurchase(canonical, env, result, result.check?.householdAccountId || job.householdAccountId);
        const olderThanHeld = lostPurchase || !job.evidence && !job.acquire && result?.check?.qualified === true
          && olderThanRetainedEvidence(canonical, env, result, result.check?.householdAccountId || job.householdAccountId);
        const completeDisplay = result?.check?.qualified === true && !olderThanHeld
          && ObservationMemory.completeTransactionCohort(result?.data);
        const displayHolds = completeDisplay && result?.data ? ObservationMemory.displayHoldCodes(result.data) : [];
        const scopedCardRefresh = displayHolds.length === 1 && displayHolds[0] === 'card-purchase-coverage-unconfirmed'
          && result.data.liveOverlay.scopedCardRefresh === true;
        // #1715: a held-row cohort is shown only in place of the blank. It is
        // never replay evidence or a period-capture offer, so the next ordinary
        // load asks the provider again and a clean ledger is picked up.
        // A proved peer is a transient display, never a new complete
        // cohort, a replay source, a capture offer or a persistence write.
        const peerDisplay = !completeDisplay && !superseded && !olderThanHeld && !job.evidence && !job.acquire
          && job.cacheable && metadata.readable && matches && result?.peerDisplayOnly === true
          && result.check?.qualified === true && result.check.credentialSource === 'env'
          && !!job.householdAccountId && result.check.householdAccountId === job.householdAccountId
          && Forecast.financialDate(result.check.checkedAt) === financialDay();
        const heldRowOnly = !completeDisplay && (peerDisplay || ObservationMemory.heldRowCohort(result?.data));
        // Distinct valid callers retain their incumbent independent response.
        // An older completion cannot mutate the newer singleton's source,
        // household attestation, complete display cohort or last attempt.
        if (superseded) {
          if (!result?.data) return finishJob(job, unavailable('live-refresh-unavailable'));
          if (!completeDisplay) {
            const accountId = result.check?.householdAccountId || job.householdAccountId;
            const dated = evidenceDayDisplay(canonical, env, result, accountId);
            if (dated) {
              // Kept for the next opening like any other, unless the one kept there was read later or the bank has named another household.
              if (accountId === lastHousehold && !(Date.parse(datedView?.data.liveOverlay.retainedRefresh.attempt.checkedAt) >= Date.parse(dated.check.checkedAt))) {
                keepDatedView(canonical, env, result, accountId, dated.data);
              }
              job.displayCheck = dated.check;
              return finishJob(job, null, dated.data);
            }
            const retained = retainedDisplay(canonical, env, result.check?.householdAccountId || job.householdAccountId,
              failedAttempt(result.check, result.data.liveOverlay?.reason), false);
            if (retained) { job.displayCheck = retained.check; job.servedRetained = true; return finishJob(job, null, retained.data); }
            if (!heldRowDisplay(result)) return finishJob(job, null, require('./live-plan').withoutCompleteRefresh(result.data));
          }
          const later = laterDatedView(canonical, env, job, result.data, result.check?.householdAccountId || job.householdAccountId);
          if (later) { job.displayCheck = later.data.liveOverlay.retainedRefresh.attempt; job.servedRetained = true; }
          return finishJob(job, null, later ? later.data : result.data);
        }
        if (result.check?.householdAccountId) {
          observations.observeBudget(result.check.householdAccountId);
          datedViewHousehold(result.check.householdAccountId);
        }
        // Only a qualified publish releases a replay hold; a failed
        // completion, forced or not, can never cleanse it.
        if (olderThanHeld) {
          // Held evidence, replay evidence, receipts and the replay hold stay exactly as they were.
        } else if (!job.evidence && result?.data) {
          let published = false, closeWaits = false;
          if (job.cacheable && metadata.readable && matches && result.check?.qualified === true && result.check.evidence && !heldRowOnly
            && Forecast.financialDate(result.check.checkedAt) === financialDay()) {
            try {
              const accountId = result.check.householdAccountId;
              // Asked before the new picture replaces the one that saw the ended period's last purchases.
              closeWaits = completeDisplay && observations.closeWaits(displayKey(canonical, env), accountId || null, result.data, result.check.purchaseSeals);
              observations.publish(job.context, result.check.evidence, completeDisplay && accountId && result.check.credentialSource === 'env' ? {
                context: displayKey(canonical, env), householdAccountId: accountId, lastBudgetAccountId: accountId, credentialSource: 'env',
                checkedAt: result.check.checkedAt, planFingerprint: planFingerprint(canonical), data: result.data,
                ...(typeof result.check.cashEvidenceAt === 'string' ? { cashEvidenceAt: result.check.cashEvidenceAt } : {}),
                ...(result.check.purchaseSeals ? { purchaseSeals: result.check.purchaseSeals } : {}),
              } : undefined, completeDisplay && accountId ? {
                context: metadata.billContext, householdAccountId: accountId,
              } : undefined, result.cardActivity, result.savingsDisplay, prepared);
              published = true;
              if (env.ATLAS_LAST_DISPLAY_CACHE === 'on') {
                // Bind a delivered answer to the same identity attestation
                // as its worker. A later /me or changed mapping cannot
                // retrospectively authorize an older admitted document.
                const proof = job.lastDisplayProof;
                lastDisplayAdmitted = completeDisplay && !displayHolds.length && proof?.current()
                  && proof.account === accountId && proof.identity === displayIdentityDigest()
                  ? { account: proof.account, context: proof.context, plan: proof.plan, identity: proof.identity, at: result.check.checkedAt } : null;
              }
            } catch (_) { /* Live path only. */ }
          }
          if (published) {
            // Qualified source evidence supersedes source replay independently
            // of the stricter complete-transaction display-cohort admission.
            observationEpoch++;
            replayHeld = false;
            // Fire-and-forget period-history capture of this same qualified
            // evidence; nothing served waits on it or depends on its result.
            const checked = result.check;
            // The time the picture itself must carry: this check's, or the bank's own for a qualified previous-day
            // reading (OD-068). Any other day is never remembered.
            const pictureAt = result.data.meta?.asOf === job.day ? checked.checkedAt
              : result.data.meta?.asOf === Forecast.addDays(job.day, -1)
                && Forecast.financialDate(checked.cashEvidenceAt) === result.data.meta.asOf ? checked.cashEvidenceAt : null;
            if (completeDisplay && result.liveKey && checked.householdAccountId === job.householdAccountId
                && checked.credentialSource === 'env' && checked.cashEvidenceAt
                && checked.checkedAt === checked.evidence.payload.fetchedAt
                && pictureAt && !result.data.liveOverlay.retainedRefresh
                && result.data.liveOverlay.fetchedAt === pictureAt && result.data.liveOverlay.observedAt === pictureAt
                && result.data.liveOverlay.currentPeriodActuals.pendingCoverage === 'complete'
                && (!displayHolds.length || (scopedCardRefresh && result.admittedBillsHold === true))
                && readsCurrent(result.liveReads)) {
              try { lastLive = structuredClone(result); } catch (_) { lastLive = null; }
            }
            // A qualified source can omit the optional /me household ID.
            // Keep that source-only path separate from attested households.
            // TL s22 ruling 6: what was not good enough to display is not good enough to save. Only a complete
            // reading admitted by every display check above (completeDisplay) may offer a close or opening.
            if (completeDisplay && (checked.householdAccountId ?? null) === (job.householdAccountId ?? null)
                && observations.admitCapture(job.context, job.day, job.householdAccountId,
                  checked.checkedAt, checked.evidence.payload?.fetchedAt)) {
              periodCapture.offer({ canonical, evidence: checked.evidence, env, day: job.day, transferPeriods: result.transferPeriods,
                ...(closeWaits ? { closeWaits } : {}) });
            }
            // The dated view stands until another full picture is held that is not older; a withheld one does not end it. As an earlier
            // full picture there, it goes when the memory could not keep this complete reading (server-observation-memory publish).
            if (datedView && completeDisplay && result.check.householdAccountId) {
              const full = observations.readClearDisplay(datedView.context);
              if (full ? !evidenceDayNewer(datedView.data, full) : !observations.readDisplay(datedView.context)) datedView = null;
            }
            // Save the last good picture when this publication made a newer one. Nothing served waits on it.
            retainedPictures.offer(env);
          } else if (typeof result.check?.checkedAt === 'string') {
            // A dated provider answer that does not qualify is the current
            // truth: it supersedes any retained qualified observation.
            observationEpoch++;
            observations.clearCurrent();
            replayHeld = true;
          } else {
            // A failed check (no dated answer) never destroys retained
            // qualified evidence, but any failed live attempt, forced or
            // automatic (OD-4), holds replay until a later qualified publish,
            // so the next eligible load asks the provider and the failure is
            // never hidden behind the earlier success.
            replayHeld = true;
          }
        } else if (!job.evidence) {
          // A live job that produced no result at all follows the same
          // retention/hold rule as a failed check.
          replayHeld = true;
        }
        if (!completeDisplay && !job.evidence && !job.acquire) job.pageAdmission = 'rejected-before-display';
        if (job.evidence && result?.check?.qualified !== true) {
          observationEpoch++;
          observations.clearCurrent();
          return finishJob(job, unavailable('live-refresh-unavailable'));
        }
        if (job.acquire) {
          // The private waiter receives the acquisition and nothing
          // else; serve waiters on other jobs never see this result.
          return result?.acquisition
            ? finishJob(job, null, result.acquisition)
            : finishJob(job, unavailable('live-refresh-unavailable'));
        }
        if (result?.data && !completeDisplay && !job.evidence) {
          const dated = evidenceDayDisplay(canonical, env, result, result.check?.householdAccountId || job.householdAccountId);
          if (dated) {
            // A superseding view drops the older retained cohort, so a later
            // read cannot fall back to figures the page already superseded.
            if (dated.supersedes) observations.clear();
            keepDatedView(canonical, env, result, result.check?.householdAccountId || job.householdAccountId, dated.data);
            job.displayCheck = dated.check;
            job.ownDisplayOnly = true;
            return finishJob(job, null, dated.data);
          }
        }
        if (result?.data && !completeDisplay) {
          const attempt = failedAttempt(result.check, (olderThanHeld ? (lostPurchase ? 'conflicting-live-cash-evidence' : 'stale-live-cash-evidence') : result.data.liveOverlay?.reason)
            || (result.data.liveOverlay?.currentPeriodActuals?.transactionCoverage === 'truncated' ? 'posted-window-truncated' : 'current-observation-unavailable'));
          if (job.evidence) attempt.source = null; // A replay is not a new provider check.
          // TL item 5: an incomplete peer picture never displaces a complete retained one.
          const retained = retainedDisplay(canonical, env, result.check?.householdAccountId || job.householdAccountId, attempt);
          if (retained) { job.displayCheck = retained.check; job.servedRetained = true; return finishJob(job, null, retained.data); }
          if (peerDisplay) {
            noteSessionDelivery(job, canonical, env, result);
            job.ownDisplayOnly = true;
            return finishJob(job, null, result.data);
          }
          // #1715: with no last full picture retained, one held-out row does
          // not blank the page; Forecast withholds only what it touches.
          if (!olderThanHeld && heldRowDisplay(result)) {
            job.ownDisplayOnly = !job.evidence;
            return finishJob(job, null, result.data);
          }
          return finishJob(job, null, require('./live-plan').withoutCompleteRefresh(result.data));
        }
        // Remember a qualified replay result only after every barrier above
        // held, under the exact key its inputs were read with (item c).
        if (job.reuseKey && !job.reused && result?.data && result.check?.qualified === true) {
          replayReuse.remember(job.reuseKey, result);
        }
        // Dale, 2026-11-18: a complete refresh whose plan is withheld as a
        // whole (e.g. income reconciliation) shows the last non-withheld
        // picture under the banner; with none held, the withheld page (and
        // its shell) as before. A replay of that withheld observation (an
        // ordinary page load) takes the same fallback, but is not a new
        // provider check.
        if (!job.evidence && displayHolds.length) {
          // Only completed provider work that cleared the publication fences.
          // Replays, joins and callers falling back do not log new attempts.
          const line = CoverageDiagnostics.displayHold(displayHolds, result.displayHoldDetail, scopedCardRefresh);
          if (line) { try { console.log(JSON.stringify(line)); } catch (_) { /* Diagnostics only. */ } }
        }
        if (displayHolds.length && !scopedCardRefresh) {
          const attempt = failedAttempt(result.check, 'current-plan-withheld');
          if (unresolvedIncomeHold(result.data)) attempt.incomeHold = true;
          if (job.evidence) attempt.source = null;
          const clear = retainedDisplay(canonical, env, result.check?.householdAccountId || job.householdAccountId, attempt, false);
          if (clear && !ObservationMemory.displayWithheld(clear.data)) {
            // Only this attempt selected an older picture. Keep its candidate codes off that picture.
            job.pageAdmission = 'held-by-display';
            job.displayCheck = { ...clear.check, displayHolds };
            job.servedRetained = true;
            return finishJob(job, null, clear.data);
          }
        }
        if (completeDisplay && !job.evidence) job.pageAdmission = 'eligible-for-display';
        // A qualified, scoped result can be shown to its caller even when
        // reconstruction failed. Keep it out of memory replay and history.
        if (scopedCardRefresh && !job.evidence && !result.check.evidence && !job.acquire
            && job.cacheable && metadata.readable && matches
            && result.check.credentialSource === 'env' && job.householdAccountId
            && result.check.householdAccountId === job.householdAccountId
            && result.data.liveOverlay.applied === true && !result.data.liveOverlay.retainedRefresh
            && result.data.liveOverlay.fetchedAt === result.check.checkedAt
            && Forecast.financialDate(result.check.checkedAt) === job.day
            && result.data.meta?.asOf === job.day) {
          job.ownDisplayOnly = true;
          job.scopedDelivery = true;
          noteSessionDelivery(job, canonical, env, result);
        }
        // A qualified computation alone does not tell us what the page can read.
        // Only closed outcome names leave this controller.
        if (scopedCardRefresh && !job.evidence) {
          try {
            const replayed = result.check.evidence && job.householdAccountId
              && observations.replayHousehold(job.context, result.check.checkedAt) === job.householdAccountId;
            console.log(JSON.stringify({ type: 'live-refresh-scoped-delivery',
              replay: !result.check.evidence ? 'missing' : replayed ? 'available' : 'not-installed',
              sessionOnly: job.scopedDelivery === true }));
          } catch (_) { /* Logging cannot change delivery. */ }
        }
        const cardHousehold = completeDisplay && (job.evidence
          ? observations.replayHousehold(job.context, result.check.checkedAt)
          : result.check.credentialSource === 'env' && result.check.householdAccountId);
        if (cardHousehold) {
          try {
            const context = displayKey(canonical, env);
            const data = observations.withLastKnownCardActivity(context, cardHousehold,
              result.check.checkedAt, result.data, result.check.purchaseSeals);
            return finishJob(job, null, observations.withLastKnownSavingsDisplay(context, cardHousehold,
              result.check.checkedAt, data, result.savingsDisplay));
          } catch (_) { /* Incompatible or unreadable display context. */ }
        }
        return result?.data ? finishJob(job, null, result.data) : finishJob(job, unavailable('live-refresh-unavailable'));
        } finally { job.publicationMs = Math.max(0, performance.now() - publicationStarted); }
  }
  function serve(canonical, env, options = {}) {
    const Live = require('./live-plan');
    // Timing only (scripts/request-timing.js): how this response is served.
    const servedPath = path => { try { options.onServedPath?.(path); } catch (_) { /* Diagnostics only. */ } };
    if (Live.overlayModeFromEnv(env) !== 'live') {
      if (options.forceRefresh) return Promise.reject(unavailable('live-refresh-unavailable'));
      servedPath('canonical');
      return Live.applyForServer(canonical, env);
    }
    // Boot: load the saved last good picture before the first refresh decides what to serve when it is withheld. Bounded;
    // a slow or absent database changes nothing. Re-enters serve once, after the load has settled.
    if (options.retainedPictureReady !== true) {
      let liveContext = null;
      try { liveContext = displayKey(canonical, env); } catch (_) { liveContext = null; }
      const loading = retainedPictures.ready(env, liveContext);
      if (loading) return loading.then(() => serve(canonical, env, { ...options, retainedPictureReady: true }));
    }
    const signal = options.signal;
    if (signal?.aborted) return Promise.reject(unavailable('live-refresh-cancelled'));
    const unavailableDisplay = code => {
      // No reading may begin now, for example while a save runs. The assistant gets what the page shows meanwhile: the newest picture also
      // when a card is on hold in it, with that hold and its date, not an earlier one that may be many days old.
      const retained = retainedDisplay(canonical, env, null, { source: null, qualified: false,
        checkedAt: null, attemptedAt: new Date(Date.now()).toISOString(), reason: code }, true, true, 'pending');
      if (!retained) return Promise.reject(unavailable(code));
      try { options.onCheck?.({ ...retained.check, retained: true }); } catch (_) { /* Closed response. */ }
      servedPath('retained');
      return Promise.resolve(retained.data);
    };
    if (options.preferObservation === true && !options.forceRefresh) {
      const retained = retainedDisplay(canonical, env);
      if (retained && (activeWrites || recentFailedProviderCheck(retained.data.liveOverlay.retainedRefresh.attempt))) {
        if (retained.check.source === 'provider') options.onCheck?.({ ...retained.check, retained: true });
        servedPath('retained');
        return Promise.resolve(retained.data);
      }
    }
    if (activeWrites) return unavailableDisplay('live-refresh-invalidated');
    // Shorter budgets support bounded callers/tests; no caller can raise the cap.
    const requested = options.timeoutMs;
    const budget = Number.isFinite(requested) && requested > 0
      ? Math.min(requested, LIVE_REFRESH_TIMEOUT_MS) : LIVE_REFRESH_TIMEOUT_MS;
    let key, context, liveContext, evidence = null, priorProofs = null, input, workerEnv;
    const metadata = { readable: true };
    try {
      input = structuredClone(canonical);
      workerEnv = Object.fromEntries(Object.entries(env || process.env).map(([name, value]) => [name, String(value)]));
      context = jobKey(input, workerEnv, metadata);
      key = context + ':live';
      if (metadata.readable && !replayHeld && !jobs.has(key) && options.preferObservation === true && !options.forceRefresh) {
        evidence = observations.read(context);
        if (evidence && replayLapsed(canonical, env)) evidence = null;
        if (evidence) key = context + ':replay';
      }
      // A fresh provider fetch does not load the replay evidence, but the last
      // observation's proved receipts still have to reach that fetch. peek does
      // not clear the slot when the context misses.
      if (!evidence && metadata.readable) {
        // The loopback provider can pin the acquisition clock. Exclude
        // only that clock from comparison, never from job coalescing.
        const { ATLAS_LIVE_OVERLAY_NOW, ...stableEnv } = workerEnv;
        liveContext = ATLAS_LIVE_OVERLAY_NOW ? jobKey(input, stableEnv) : context;
        const held = observations.peek(context);
        const list = held && held.payload && held.payload.provedPayerReceipts;
        if (Array.isArray(list) && list.length) priorProofs = list;
      }
    } catch (_) { return unavailableDisplay('live-refresh-unavailable'); }
    let job = jobs.get(key);
    const fresh = !job;
    let reuseKey = null, reused = null;
    if (fresh && evidence) {
      try { reuseKey = replayReuseKey(context, evidence); reused = replayReuse.take(reuseKey); }
      catch (_) { reuseKey = null; reused = null; }
    }
    // Equivalent callers can join even when the distinct-worker cap is full.
    if (fresh && !reused && saves.finishingSave()) refreshAfterSave(canonical, env, options);
    if (fresh && !reused && noRoom()) return unavailableDisplay('live-refresh-busy');
    if (fresh) {
      // Starting a live job invalidates in-flight replays of the retained
      // observation (their verdicts predate this attempt), but it never
      // destroys the observation itself: the slot is replaced only by a
      // new qualified publish, a dated unqualified answer, or a hard
      // invalidator.
      if (!evidence) { observationEpoch++; pageDisplay = null; pageAdmission = null; }
      job = { key, context, evidence, liveContext, previous: liveContext && !replayHeld ? lastLive : null,
        provedPayerReceipts: priorProofs, contextInput: input, contextEnv: workerEnv, reuseKey, reused,
        priorPostedBillReceipts: !evidence && metadata.readable ? observations.readPostedBills(metadata.billContext) : null,
        cacheable: metadata.readable, day: financialDay(), generation, observationEpoch,
        started: performance.now(), waiters: new Set(), waiterCount: 0,
        peakWaiters: 0, cancelledWaiters: 0, timedOutWaiters: 0, settled: false, hadForcedWaiter: false };
      if (!evidence) lastLive = null;
      jobs.set(key, job);
    }
    return new Promise((resolve, reject) => {
      const waiter = { resolve, reject, signal, onCheck: options.onCheck, forceRefresh: options.forceRefresh === true,
        onServedPath: options.onServedPath, pageDisplayReceipt: options[pageDisplayReceipt],
        pageAdmissionReceipt: options[pageAdmissionReceipt], pageRefreshOver: options[pageRefreshOver], started: fresh };
      const leave = code => {
        if (!job.waiters.has(waiter)) return;
        if (code === 'live-refresh-cancelled') job.cancelledWaiters++;
        else job.timedOutWaiters++;
        const error = unavailable(code);
        settleWaiter(job, waiter, error);
        // A forced waiter who leaves unserved (timeout/cancel) means the
        // forced refresh has failed for the publication barrier, whatever
        // the job does next: hold replay now, and mark the job so its
        // completion bookkeeping cannot cleanse the hold. A later
        // qualified publish still releases it.
        if (!job.evidence && waiter.forceRefresh) { job.hadForcedWaiter = true; replayHeld = true; }
        if (!job.waiters.size) finishJob(job, error);
      };
      waiter.cancelled = () => leave('live-refresh-cancelled');
      waiter.timer = setTimeout(() => leave('live-refresh-timeout'), budget);
      job.waiters.add(waiter);
      job.waiterCount++;
      job.peakWaiters = Math.max(job.peakWaiters, job.waiters.size);
      signal?.addEventListener('abort', waiter.cancelled, { once: true });
      if (signal?.aborted) waiter.cancelled();
      if (fresh) startJob(job, input, workerEnv);
    });
  }
  // Browser open only. Keep the authenticated response independent of the
  // one owned refresh. The worker still uses serve's qualification,
  // coalescing, publication barriers, retained restore and bounded timeout.
  function discardBrowserDisplay(actor) {
    if (actor) signedOut.add(actor);
    if (signedOut.size > 1000) signedOut.delete(signedOut.values().next().value);
    if (actor && pageDisplay?.actor === actor) pageDisplay = null;
    if (actor && pageAdmission?.actor === actor) pageAdmission = null;
    if (actor && pageRefresh?.actor === actor) pageRefresh.actor = null;
  }
  function readBrowserDisplay(canonical, env, actor) {
    const delivery = pageDisplay;
    if (!delivery || delivery.actor !== actor || activeWrites || pageRefresh) return null;
    const age = Date.now() - delivery.completedAt;
    if (delivery.generation !== generation || delivery.epoch !== observationEpoch
      || delivery.day !== financialDay() || age < 0 || age >= PAGE_DISPLAY_WINDOW_MS) {
      pageDisplay = null;
      return null;
    }
    try {
      const metadata = { readable: true };
      const key = jobKey(canonical, env, metadata);
      if (metadata.readable && key === delivery.context) return delivery;
    } catch (_) { /* Different or unavailable context. */ }
    pageDisplay = null;
    return null;
  }
  function readPageAdmission(canonical, env, actor) {
    const receipt = pageAdmission;
    if (!receipt || !actor || receipt.actor !== actor || activeWrites || pageRefresh
      || receipt.generation !== generation || receipt.epoch !== observationEpoch
      || receipt.day !== financialDay()) return null;
    const age = Date.now() - receipt.completedAt;
    if (age < 0 || age >= PAGE_DISPLAY_WINDOW_MS) return null;
    try {
      const metadata = { readable: true };
      return jobKey(canonical, env, metadata) === receipt.context && metadata.readable ? receipt : null;
    } catch (_) { return null; }
  }
  function logPageSlot(slot, reason, attemptReason = null, env = null) {
    try {
      const existingReason = require('./live-plan').RETAINED_ATTEMPT_REASONS.includes(attemptReason)
        ? attemptReason : null;
      const nonEmpty = slot !== 'none';
      const slotMilestone = nonEmpty && !seenNonEmptyPageSlot ? 'first-non-empty'
        : seenNonEmptyPageSlot ? 'subsequent' : 'before-first-non-empty';
      if (nonEmpty) seenNonEmptyPageSlot = true;
      const diagnosticsOn = (env || process.env)?.[RetainedPictures.DIAGNOSTIC_ENV] !== 'off';
      console.log(JSON.stringify({
        type: 'live-refresh-page-slot',
        slot,
        reason,
        existingReason,
        ...(diagnosticsOn ? {
          fromBootMs: Math.max(0, Math.round(performance.now())),
          restoreState: retainedPictures.diagnosticState(),
          slotMilestone,
        } : {}),
      }));
    } catch (_) { /* Diagnostics only; the existing response still wins. */ }
  }
  // The held picture as the page is given it: as the current one, and as an older one while a later refresh runs.
  function pageViews(canonical, env) {
    return [true, 'pending'].map(slot => retainedDisplay(canonical, env, null, null, false, true, slot)?.data);
  }
  // An older full picture stands before a saved picture whose load ended after it was made, with older figures, and, as an earlier full
  // picture does, before a newer one that is withheld (not a scoped one: retainedDisplay serves that before a full picture too).
  function datedFirst(dated, picture) {
    return !!dated && !!picture && (evidenceDayNewer(dated.data, picture)
      || ObservationMemory.displayWithheld(picture.data) && picture.data.liveOverlay.scopedCardRefresh !== true);
  }
  // The one picture the page shows now, or none, for the phone's widget (scripts/widget.js). From memory: it starts and notes nothing.
  function pageShown(canonical, env) {
    const dated = heldDatedView(canonical, env), picture = retainedDisplay(canonical, env, null, null, false, true, true);
    return (picture && !datedFirst(dated, picture) ? picture : dated)?.data || null;
  }
  // The page without any picture is worked out at every status poll, and its few words need a whole recommendation. That one is kept while
  // there is no picture: its evaluation compares the complete input each time (plan, day, options, saved periods), so another question is
  // asked anew, and hands out copies. The document itself is built afresh for each poll. Dropped with the first picture.
  let noPictureEvaluation = null;
  // Does the page's refresh still run? Answered as soon as it has ended, or after `limitMs`: a page that waits for its figures hears at once.
  async function pageRefreshRuns(limitMs) {
    const request = pageRefresh;
    if (!request) return false;
    let timer;
    await Promise.race([request.over.promise, new Promise(resolve => { timer = setTimeout(resolve, limitMs); })]);
    clearTimeout(timer);
    return pageRefresh !== null;
  }
  function servePage(canonical, env, options = {}) {
    const Live = require('./live-plan');
    if (Live.overlayModeFromEnv(env) !== 'live') return serve(canonical, env, options);
    if (activeWrites && options.forceRefresh) return Promise.reject(unavailable('live-refresh-invalidated'));
    const dated = signedOut.has(options.browserActor) ? null : heldDatedView(canonical, env);
    let picture = retainedDisplay(canonical, env, null, null, false, true,
      options.forceRefresh || pageRefresh ? 'pending' : true);
    if (datedFirst(dated, picture)) picture = null;
    // Same authenticated session only. This delivery is never used on
    // ordinary open, in source replay, or as the last complete publication.
    if (options.refreshStatusOnly && !pageRefresh && options.onPageAdmission) {
      const status = readPageAdmission(canonical, env, options.browserActor);
      if (status) options.onPageAdmission(status.admission,
        () => readPageAdmission(canonical, env, options.browserActor) === status, status.unchangedFrom);
    }
    if (options.refreshStatusOnly) {
      const delivery = readBrowserDisplay(canonical, env, options.browserActor);
      // Only the same actor's newly qualified scoped result can displace
      // an older picture. Prior-day and incomplete deliveries remain cold-only.
      // TL s22 ruling 4: never on the worker's word alone; the delivery must be newer evidence.
      if (delivery && (!picture || (delivery.scopedDelivery
          && Date.parse(delivery.checkedAt) > Date.parse(picture.checkedAt)
          && !ObservationMemory.olderEvidence(delivery, picture)))) {
        options.onCheck?.({ ...delivery.check, source: 'provider', qualified: false,
          // Settlement/attachment may await after this read. Publish only if
          // the same response could still be selected at that boundary.
          displayWitness: () => readBrowserDisplay(canonical, env, options.browserActor) === delivery });
        options.onServedPath?.('retained'); // stored response, not a new job or source replay
        const data = structuredClone(delivery.data);
        if (data.liveOverlay?.applied === false && data.liveOverlay.operatingPlan === 'unavailable'
          && !data.liveOverlay.observedAsOf && !data.liveOverlay.fetchedAt) data.liveOverlay.calendarAsOf = financialDay();
        logPageSlot('none', 'stored-browser-delivery', data.liveOverlay?.retainedRefresh?.attempt?.reason, env);
        return data;
      }
    }
    const retry = pageRetry?.canonical === canonical && pageRetry.env === env && pageRetry.generation === generation
      && pageRetry.day === financialDay() ? pageRetry : null;
    if (!options.refreshStatusOnly && !pageRefresh && !activeWrites && (options.forceRefresh
      || (!picture?.current && !recentFailedProviderCheck(picture?.check) && (!retry || Date.now() >= retry.until)))) {
      const started = { canonical, env, generation, day: financialDay() };
      const request = { actor: options.browserActor, at: Date.now(), over: Promise.withResolvers() };
      let receipt = null;
      pageDisplay = null;
      pageAdmission = null;
      pageRefresh = request;
      let admission = null;
      const rememberAdmission = () => {
        if (!request.actor || !admission || pageRefresh !== request || activeWrites
          || admission.epoch !== observationEpoch || admission.generation !== generation
          || admission.day !== financialDay()) return;
        const status = { ...admission, actor: request.actor, completedAt: Date.now() };
        pageAdmission = status;
        setTimeout(() => { if (pageAdmission === status) pageAdmission = null; }, PAGE_DISPLAY_WINDOW_MS).unref();
      };
      const remember = reason => {
        // Preserve only known status, never a partial candidate or an error body.
        const allowed = Live.RETAINED_ATTEMPT_REASONS.includes(reason) || [
          'live-observation-unavailable', 'live-account-map-invalid', 'missing-required-cash-mapping',
          'invalid-atlas-account-id', 'duplicate-provider-account-id', 'unsupported-atlas-role',
          'provider-request-timeout',
        ].includes(reason);
        pageRetry = { ...started, at: request.at, reason: allowed ? reason : null, until: Date.now() + FAILED_CHECK_RETRY_GAP_MS };
      };
      void new Promise(resolve => setImmediate(resolve))
        .then(() => saves.finishingSave()) // the page keeps its dated picture and the refresh stays pending
        .then(() => serve(canonical, env, { timeoutMs: options.timeoutMs,
          [pageDisplayReceipt]: value => { receipt = value; },
          [pageAdmissionReceipt]: value => { admission = value; },
          [pageRefreshOver]: options.onRefreshOver }))
        .then(data => {
          remember(data?.liveOverlay?.reason);
          if (!request.actor || !receipt || receipt.generation !== generation || receipt.epoch !== observationEpoch
            || receipt.day !== financialDay() || activeWrites || pageRefresh !== request) return;
          const token = Symbol('browser-display-expiry');
          pageDisplay = { ...receipt, token, actor: request.actor, completedAt: Date.now(), data,
            check: receipt.displayCheck || { checkedAt: receipt.checkedAt } };
          setTimeout(() => { if (pageDisplay?.token === token) pageDisplay = null; }, PAGE_DISPLAY_WINDOW_MS).unref();
        }, error => remember(error?.code))
        .finally(() => {
          rememberAdmission();
          if (pageRefresh === request) pageRefresh = null;
          request.over.resolve();
        });
    }
    if (pageRefresh) options.onBackgroundRefresh?.();
    if (picture || dated) noPictureEvaluation = null;
    if (picture) {
      options.onCheck?.(picture.current ? picture.check : { ...picture.check, retained: true });
      options.onServedPath?.(picture.current ? 'replay' : 'retained');
      logPageSlot(picture.pageSlot.slot, picture.pageSlot.reason,
        picture.current ? null : picture.check?.reason, env);
      return picture.data;
    }
    if (dated) {
      options.onDatedView?.();
      // The time of the last try places it in the calendar: after a payday it is the ended period's, never the new one's.
      const { observedAt, attempt: made } = dated.data.liveOverlay.retainedRefresh;
      const tried = Math.max(Date.parse(made.attemptedAt), pageRefresh?.at || 0, retry?.at || 0);
      const attempt = { ...made, attemptedAt: new Date(tried).toISOString() };
      options.onCheck?.({ ...attempt, retained: true });
      options.onServedPath?.('retained');
      logPageSlot('newest', 'dated-view', attempt.reason, env);
      return Live.withLatestCompleteRefresh({ data: dated.data, checkedAt: observedAt }, attempt);
    }
    // A pending persisted picture cannot be served before the provider has
    // confirmed its household, even on cold boot. Render an unavailable shell.
    options.onServedPath?.('canonical');
    const data = Live.withoutCompleteRefresh(Live.failedOverlay(canonical, retry?.reason || 'current-observation-unavailable', { quiet: true,
      operatingEvaluation: noPictureEvaluation ||= require('./operating-answer').createRefreshEvaluation() }));
    // A cold shell's calendar is not an observation. Keep the canonical
    // opening/evidence dates untouched, and give the page a separate day.
    data.liveOverlay.calendarAsOf = financialDay();
    logPageSlot('none', 'no-compatible-picture', null, env);
    return data;
  }

  // Explicit diagnostic read for the already-authorized assistant route.
  // It neither starts nor waits for a worker/restore, and has no figures.
  // Missing/incompatible/cold state is unavailable, never a new observation.
  function readRetainedStatus(canonical, env) {
    try {
      const Live = require('./live-plan');
      if (activeWrites || Live.overlayModeFromEnv(env) !== 'live' || !Credentials.envToken(env)) return null;
      const context = displayKey(canonical, env);
      const retained = observations.readClearDisplay(context);
      if (!retained || retained.credentialSource !== 'env'
        || retained.lastBudgetAccountId !== retained.householdAccountId) return null;
      const asOf = retained.data?.meta?.asOf;
      if (typeof asOf !== 'string' || Forecast.financialDate(asOf) !== asOf) return null;
      const newest = observations.readDisplay(context);
      const compatible = newest && newest.credentialSource === 'env'
        && newest.householdAccountId === retained.householdAccountId
        && newest.lastBudgetAccountId === retained.householdAccountId;
      const displayHolds = compatible ? ObservationMemory.displayHoldCodes(newest.data) : [];
      return {
        schema: 'atlas-assistant-retained-status/v1',
        status: 'retained-picture-available', current: false, retainedAsOf: asOf,
        displayHold: !displayHolds.length ? 'not-observed'
          : newest.data.liveOverlay.scopedCardRefresh === true && displayHolds.length === 1
            && displayHolds[0] === 'card-purchase-coverage-unconfirmed' ? 'scoped-card' : 'whole-display',
        displayHolds,
      };
    } catch (_) { return null; }
  }
  // Unserved private settlement acquisition. Memory-replay only: the
  // retained source observation for this exact context is re-evaluated
  // by a distinct private job through the same worker lifecycle, caps,
  // ownership, deadlines and publication barriers as serve(). Held,
  // unreadable, superseded or missing memory is unavailable — an
  // acquisition never starts a provider (live) job, never joins one,
  // and is never returned to a serve caller. Each call reacquires; no
  // acquisition is retained after its waiters settle.
  // A deployment can change inode and build SHA without changing the
  // evidence rules. Bind the optional display to the rules' meaning, not
  // either artifact identifier. Array order is significant; object key
  // order and whitespace are not. Never return or log the rules themselves.
  function displayIdentityDigest() {
    try {
      const raw = fs.readFileSync(Observer.DEFAULT_IDENTITY, 'utf8');
      if (Buffer.byteLength(raw) > 1024 * 1024) return null;
      const parsed = JSON.parse(raw);
      if (!parsed || !Array.isArray(parsed.rules) || !Array.isArray(parsed.billPaymentPayees)) return null;
      const stable = value => Array.isArray(value) ? value.map(stable)
        : value && typeof value === 'object' ? Object.fromEntries(Object.keys(value).sort().map(key => [key, stable(value[key])])) : value;
      return crypto.createHash('sha256').update(JSON.stringify(stable(parsed))).digest('hex');
    } catch (_) { return null; }
  }
  // Display-only binding; never asks the provider, saves, or restores a source observation.
  function lastDisplayBinding(canonical, env, { at } = {}) {
    try {
      if (env.ATLAS_LAST_DISPLAY_CACHE !== 'on' || activeWrites || !Credentials.envToken(env)
        || require('./live-plan').overlayModeFromEnv(env) !== 'live') return null;
      const context = displayKey(canonical, env), plan = displayPlanFingerprint(canonical), identity = displayIdentityDigest();
      if (!identity) return null;
      const period = Forecast.spendingCycle(canonical.plan, financialDay());
      if (!period || !period.start || !period.end) return null;
      let who;
      if (at) {
        const clear = observations.readClearDisplay(context);
        if (!clear || clear.credentialSource !== 'env' || clear.checkedAt !== at || clear.lastBudgetAccountId !== clear.householdAccountId
          || clear.planFingerprint !== planFingerprint(canonical) || clear.data?.liveOverlay?.fetchedAt !== at
          || ObservationMemory.displayWithheld(clear.data) || clear.data?.liveOverlay?.retainedRefresh
          || clear.data?.liveOverlay?.scopedCardRefresh) return null;
        const proof = lastDisplayAdmitted;
        if (!proof || proof.at !== at || proof.account !== clear.householdAccountId || proof.plan !== plan
          || proof.identity !== identity || !isDeepStrictEqual(proof.context, context)) return null;
        who = clear.householdAccountId;
      } else {
        const proof = lastDisplayIdentity;
        if (!proof?.current() || proof.plan !== plan || proof.identity !== identity || !isDeepStrictEqual(proof.context, context)) return null;
        who = proof.account;
      }
      if (typeof who !== 'string' || !who) return null;
      const hash = value => crypto.createHash('sha256').update(JSON.stringify(contextValue(value))).digest('hex');
      return { household: hash(['last-page/v1', who]), fingerprint: hash(['last-page-binding/v3', plan, context, identity]),
        start: period.start, end: period.end };
    } catch (_) { return null; }
  }
  function acquireSettlement(canonical, env, options = {}) {
    const Live = require('./live-plan');
    if (Live.overlayModeFromEnv(env) !== 'live') return Promise.reject(unavailable('live-refresh-unavailable'));
    const signal = options.signal;
    if (signal?.aborted) return Promise.reject(unavailable('live-refresh-cancelled'));
    if (activeWrites) return Promise.reject(unavailable('live-refresh-invalidated'));
    // Shorter budgets support bounded callers/tests; no caller can raise the cap.
    const requested = options.timeoutMs;
    const budget = Number.isFinite(requested) && requested > 0
      ? Math.min(requested, LIVE_REFRESH_TIMEOUT_MS) : LIVE_REFRESH_TIMEOUT_MS;
    let context, evidence = null, input, workerEnv;
    const metadata = { readable: true };
    try {
      input = structuredClone(canonical);
      workerEnv = Object.fromEntries(Object.entries(env || process.env).map(([name, value]) => [name, String(value)]));
      context = jobKey(input, workerEnv, metadata);
      if (!metadata.readable || replayHeld || jobs.has(context + ':live')) {
        return Promise.reject(unavailable('live-refresh-unavailable'));
      }
      evidence = observations.read(context);
      if (!evidence) return Promise.reject(unavailable('live-refresh-unavailable'));
    } catch (_) { return Promise.reject(unavailable('live-refresh-unavailable')); }
    const key = context + ':acquire';
    let job = jobs.get(key);
    const fresh = !job;
    // Equivalent callers can join even when the distinct-worker cap is full.
    if (fresh && noRoom()) return Promise.reject(unavailable('live-refresh-busy'));
    if (fresh) {
      job = { key, context, evidence, acquire: true, cacheable: metadata.readable, day: financialDay(), generation, observationEpoch,
        started: performance.now(), waiters: new Set(), waiterCount: 0,
        peakWaiters: 0, cancelledWaiters: 0, timedOutWaiters: 0, settled: false, hadForcedWaiter: false };
      jobs.set(key, job);
    }
    return new Promise((resolve, reject) => {
      const waiter = { resolve, reject, signal };
      const leave = code => {
        if (!job.waiters.has(waiter)) return;
        if (code === 'live-refresh-cancelled') job.cancelledWaiters++;
        else job.timedOutWaiters++;
        const error = unavailable(code);
        settleWaiter(job, waiter, error);
        if (!job.waiters.size) finishJob(job, error);
      };
      waiter.cancelled = () => leave('live-refresh-cancelled');
      waiter.timer = setTimeout(() => leave('live-refresh-timeout'), budget);
      job.waiters.add(waiter);
      job.waiterCount++;
      job.peakWaiters = Math.max(job.peakWaiters, job.waiters.size);
      signal?.addEventListener('abort', waiter.cancelled, { once: true });
      if (signal?.aborted) waiter.cancelled();
      if (fresh) startJob(job, input, workerEnv);
    });
  }
  // Unserved private write-admission acquisition: the identical
  // memory-replay lifecycle as acquireSettlement (same singleton state,
  // jobs discipline, caps, deadlines and publication barriers — never a
  // second lifecycle or cache), except each waiter additionally receives
  // its own synchronous freshness witness minted inside the publication
  // continuation and paired with exactly its acquisition clone:
  // acquireSettlementWithWitness(...) -> { acquisition, witness }.
  // options.contextReader is a REQUIRED trusted synchronous reader
  // returning the current canonical/environment inputs and a monotonic
  // contextRevision; it is supplied only by a trusted composition (in
  // tests, a labelled synthetic fixture) — no production authority reader
  // is wired anywhere. Without a valid reader the acquisition still
  // resolves, but its witness can never admit (B1). The witness is a
  // private capability for the settlement store's admission fence: it is
  // never served, logged, serialized or attached to the acquisition
  // itself.
  function acquireSettlementWithWitness(canonical, env, options = {}) {
    const Live = require('./live-plan');
    if (Live.overlayModeFromEnv(env) !== 'live') return Promise.reject(unavailable('live-refresh-unavailable'));
    const signal = options.signal;
    if (signal?.aborted) return Promise.reject(unavailable('live-refresh-cancelled'));
    if (activeWrites) return Promise.reject(unavailable('live-refresh-invalidated'));
    // Shorter budgets support bounded callers/tests; no caller can raise the cap.
    const requested = options.timeoutMs;
    const budget = Number.isFinite(requested) && requested > 0
      ? Math.min(requested, LIVE_REFRESH_TIMEOUT_MS) : LIVE_REFRESH_TIMEOUT_MS;
    let context, evidence = null, input, workerEnv;
    const metadata = { readable: true };
    try {
      input = structuredClone(canonical);
      workerEnv = Object.fromEntries(Object.entries(env || process.env).map(([name, value]) => [name, String(value)]));
      context = jobKey(input, workerEnv, metadata);
      if (!metadata.readable || replayHeld || jobs.has(context + ':live')) {
        return Promise.reject(unavailable('live-refresh-unavailable'));
      }
      evidence = observations.read(context);
      if (!evidence) return Promise.reject(unavailable('live-refresh-unavailable'));
    } catch (_) { return Promise.reject(unavailable('live-refresh-unavailable')); }
    // B2: capture this caller's current context/revision NOW, in the
    // synchronous entry, before the asynchronous worker runs; the
    // publication continuation rechecks it per waiter (see mintWitness).
    const entryCapture = captureEntryContext(options.contextReader, context);
    const key = context + ':acquire-witness';
    let job = jobs.get(key);
    const fresh = !job;
    // Equivalent callers can join even when the distinct-worker cap is full.
    if (fresh && noRoom()) return Promise.reject(unavailable('live-refresh-busy'));
    if (fresh) {
      job = { key, context, evidence, acquire: true, admission: true, cacheable: metadata.readable,
        day: financialDay(), generation, observationEpoch,
        contextInput: input, contextEnv: workerEnv,
        // The issuing stamp (B2 joined case): the creating waiter's
        // reader domain and entry capture. Joining waiters are bound to
        // it at minting; see mintWitness.
        issuingReader: options.contextReader, issuingCapture: entryCapture,
        started: performance.now(), waiters: new Set(), waiterCount: 0,
        peakWaiters: 0, cancelledWaiters: 0, timedOutWaiters: 0, settled: false, hadForcedWaiter: false };
      jobs.set(key, job);
    }
    return new Promise((resolve, reject) => {
      const waiter = { resolve, reject, signal, contextReader: options.contextReader, entryCapture };
      const leave = code => {
        if (!job.waiters.has(waiter)) return;
        if (code === 'live-refresh-cancelled') job.cancelledWaiters++;
        else job.timedOutWaiters++;
        const error = unavailable(code);
        settleWaiter(job, waiter, error);
        if (!job.waiters.size) finishJob(job, error);
      };
      waiter.cancelled = () => leave('live-refresh-cancelled');
      waiter.timer = setTimeout(() => leave('live-refresh-timeout'), budget);
      job.waiters.add(waiter);
      job.waiterCount++;
      job.peakWaiters = Math.max(job.peakWaiters, job.waiters.size);
      signal?.addEventListener('abort', waiter.cancelled, { once: true });
      if (signal?.aborted) waiter.cancelled();
      if (fresh) startJob(job, input, workerEnv);
    });
  }
  module.exports = { serve, servePage, pageViews, pageShown, pageRefreshRuns, lendEngine: () => engine.take(), displayKey, closeKnown, noteOpenRows, discardBrowserDisplay, readRetainedStatus, lastDisplayBinding, acquireSettlement, acquireSettlementWithWitness, withProviderWrite, LIVE_REFRESH_TIMEOUT_MS, MAX_ACTIVE_LIVE_REFRESHES,
    FAILED_CHECK_RETRY_GAP_MS, PAGE_SLOT_MILESTONES };
}
