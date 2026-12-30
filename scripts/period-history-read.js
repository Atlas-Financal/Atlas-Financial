'use strict';
// Read side of the hosted period-history archive (#818). Attaches captured
// period records to the browser's /data.json as `periodHistory`, so Forecast
// can reprint a completed pay period as it closed.
//
// Reads whenever the archive is configured. ATLAS_PERIOD_HISTORY_CAPTURE blocks
// every write unless it is exactly 'on'. Exactly 'hold' also shows every past
// period as unavailable and opens no archive; any other value still shows what
// was already saved. This module only ever reads. withHistory() is synchronous, never throws and never waits on
// the store: it serves the last completed read (or nothing) and, when that
// read is older than REFRESH_MS, starts one background read. A failed or slow
// read leaves the served document exactly as it would be without history.
// A save that added a record has the list read again at once (reread, #2513).
// Only the fields Forecast reprints leave the archive.
const SessionGate = require('./period-history-session-gate');
const Forecast = require('../public/forecast');
const { paydayCorrection, paydayTransferAmount, surplusMissing } = require('./private-period-history');

const FLAG = 'ATLAS_PERIOD_HISTORY_CAPTURE';
const URL_ENV = 'ATLAS_PERIOD_HISTORY_DATABASE_URL';
const readable = env => !!env && env[FLAG] !== 'hold' && (env[FLAG] === 'on' || (typeof env[URL_ENV] === 'string' && env[URL_ENV].trim() !== ''));
const REFRESH_MS = 10 * 60 * 1000;
const READ_TIMEOUT_MS = 60000;
const PROVISIONAL_TRUST = ['balanceAfterDeductionsTrust', 'afterBillsTrust', 'budgetHoldTrust', 'incomeTrust',
  'periodBillLoadTrust', 'plannedPeriodCloseTrust'];
// Until the saved periods are there for the first time (askUntilRead): four times a minute for five minutes, then every other minute.
const ASK_MS = 15000, ASK_OFTEN = 20, ASK_RARELY_MS = 120000;
const waits = { pause: ms => new Promise(resolve => { setTimeout(resolve, ms).unref?.(); }) };
// Leave room within the browser's initial-load deadline after a live refresh.
const BUDGET_RECOVERY_WAIT_MS = 25000;

// The saved bank block, rebuilt key by key (the archive's closed projection already guarantees its shape; this keeps the
// served copy closed too).
function bankBlock(block) {
  if (!block || typeof block !== 'object') return null;
  return { status: block.status, reason: block.reason ?? null,
    edge: block.edge ? { rule: block.edge.rule, end: block.edge.end, tz: block.edge.tz } : null,
    accounts: (Array.isArray(block.accounts) ? block.accounts : []).map(row => ({ id: row.id, balance: row.balance,
      evidenceDate: row.evidenceDate })) };
}
// No figure of a close saved as provisional is served as settled ("calculated"). A payday transfer it proves is the exception:
// that transfer is posted whatever else is still open. Display only; the row is unchanged. A close saved as complete is served
// exactly as it was saved, also one that may still be completed (private-period-history.js closeNotFinal).
function provisional(content) {
  const publication = { ...content.publication }, surplus = publication.closeStackSurplus;
  if (surplus && surplus.basis !== 'posted-payday-transfer' && surplus.trust === 'calculated') {
    publication.closeStackSurplus = { ...surplus, trust: 'estimated' };
  }
  if (paydayTransferAmount(content) === null) for (const key of PROVISIONAL_TRUST) {
    if (publication[key] === 'calculated') publication[key] = 'estimated';
  }
  return { ...content, publication };
}
function served(record) {
  let c = record && record.content;
  if (!c || !c.period || !c.publication) return null;
  if (c.kind === 'closing' && c.closingState === 'provisional') c = provisional(c);
  return {
    schema: record.schema, capturedAt: record.capturedAt,
    content: { period: c.period, kind: c.kind, asOf: c.asOf ?? null, closingState: c.closingState ?? null,
      planBasis: c.planBasis ?? null,
      provenance: { policyFingerprint: c.provenance && c.provenance.policyFingerprint || null },
      // The saved chequing balances of a closing record (owner decision, Dale, 2026-11-15: "yes, save the balances"), read by
      // Forecast.periodBankCheck as the next period's opening. Figures, dates, counts and fixed codes only, copied field by
      // field; nothing renders it until the page PR. Absent on every record that does not carry it.
      ...(c.kind === 'closing' && c.periodBankBalances ? { periodBankBalances: bankBlock(c.periodBankBalances) } : {}),
      publication: c.publication },
  };
}

// The saved records behind `list`, as the page is given them: a complete close replaces a provisional one, and a payday
// correction is merged into its close. A row whose record is empty or not what the list says is left out, unless `whole`: then it is refused.
// A list read `withRecords` brings every record from the one reading that checked the whole archive. Asked for one by one, each
// would read and check all of it again; a store that gives only the list still is.
async function recordsFrom(store, list, { whole = false } = {}) {
  const out = [];
  const closes = new Map();
  const check = (meta, content) => {
    if (whole && !(content?.publication && content.kind === meta.kind && content.period?.start === meta.period.start
      && content.period.end === meta.period.end)) throw Object.assign(new Error('history-record-invalid'), { code: 'history-record-invalid' });
  };
  const recordOf = meta => Object.hasOwn(meta, 'record') ? meta.record : store.read({ revisionId: meta.revisionId });
  for (const meta of list) {
    if (meta?.kind === 'actual-correction') {
      const correction = (await recordOf(meta))?.content;
      check(meta, correction);
      const close = correction && closes.get(correction.period.start);
      if (close && close.content.period.end === correction.period.end && paydayCorrection(correction)) {
        const { balanceAfterDeductions, paydayTransferDate } = correction.publication;
        // CORE1-r4 R48 (B): the merged correction moves paydayTransferReadAt to the correction's read. The close's own
        // read time travels as budgetCloseReadAt (the first one, across several corrections), so the page can tell an
        // archived revision of a posted close from the close itself after a restart, as it does in memory before one.
        // What the close itself took off travels as originalClose (the first one), for the next period's early card payments.
        const { budgetCloseReadAt, paydayTransferReadAt, originalClose, ...was } = close.content.publication;
        close.content.publication = { ...close.content.publication, balanceAfterDeductions,
          afterHouseholdBudget: balanceAfterDeductions, balanceAfterDeductionsTrust: 'calculated',
          predictedEndingBalanceTerms: null, paydayTransferDate, paydayTransferReadAt: correction.provenance.fetchedAt,
          originalClose: originalClose ?? { balanceAfterDeductions: was.balanceAfterDeductions, predictedEndingBalanceTerms: was.predictedEndingBalanceTerms },
          ...(budgetCloseReadAt ?? paydayTransferReadAt ? { budgetCloseReadAt: budgetCloseReadAt ?? paydayTransferReadAt } : {}) };
      }
      continue;
    }
    if (!meta || !['closing', 'original', 'first-observed', 'reconstructed', 'plan-amendment'].includes(meta.kind)) continue;
    const record = await recordOf(meta);
    check(meta, record?.content);
    const row = served(record);
    if (row) {
      // A complete close appended after a provisional one is the period's close.
      const prior = row.content.kind === 'closing' ? closes.get(row.content.period.start) : null;
      const follows = prior && prior.content.period.end === row.content.period.end;
      // After a final close that lacked only its Surplus (#2561) it fills that in: what the older one saved, and its own day, stand.
      if (follows && surplusMissing(prior.content)) {
        const { closeStackSurplus, predictedEndingBalanceTerms } = row.content.publication;
        prior.content.publication = { ...row.content.publication, ...prior.content.publication, closeStackSurplus, predictedEndingBalanceTerms,
          ...(record.content.provenance?.fetchedAt ? { paydayTransferReadAt: record.content.provenance.fetchedAt } : {}) };
        continue;
      }
      if (follows) out.splice(out.indexOf(prior), 1);
      out.push(row);
      if (row.content.kind === 'closing') {
        closes.set(row.content.period.start, row);
        if (record.content.provenance?.fetchedAt) row.content.publication = {
          ...row.content.publication, paydayTransferReadAt: record.content.provenance.fetchedAt };
      }
    }
  }
  return out;
}
// The earlier closes for a capture writer. One that is listed but cannot be read stops the save: skipped, this period would be saved
// as if that one had taken every early card payment off. A period that was never saved is simply not here.
const earlierCloses = (store, rows) => recordsFrom(store, rows.filter(row => ['closing', 'actual-correction'].includes(row.kind)), { whole: true });

function create({ env = process.env, openStore, clock = () => Date.now(), log = line => console.log(line), gate = SessionGate.shared,
  onFirstRead = () => {} } = {}) {
  const open = openStore || (() => require('./private-period-history-postgres').openPeriodHistoryPostgres({ env }));
  let records = null, loadedAt = -Infinity, loading = null, lastFailure = null;
  async function load(afterSave) {
    let store = null;
    try {
      store = await open();
      const list = await store.read({ withRecords: true });
      const out = await recordsFrom(store, list);
      records = out; lastFailure = null;
      log(JSON.stringify({ type: 'period-history-read', outcome: 'read', records: out.length }));
    } catch (error) {
      const code = error && typeof error.code === 'string' && /^history-[a-z-]+$/.test(error.code) ? error.code : 'history-read-failed';
      // The reading after a save is an extra one. If it fails the page stays as it is, and the next one asks again.
      if (afterSave) loadedAt = -Infinity; else lastFailure = code;
      log(JSON.stringify({ type: 'period-history-read', outcome: code, records: records ? records.length : 0 }));
    } finally {
      if (store && typeof store.retire === 'function') { try { await store.retire(); } catch (_) { /* owner retires */ } }
    }
  }
  function refresh(afterSave = false) {
    if (loading || clock() - loadedAt < REFRESH_MS) return loading;
    // The archive role allows one session, shared with the capture writer. If a
    // capture holds it, skip this round without spending the refresh window;
    // the next served page asks again.
    const release = gate.tryAcquire();
    if (!release) return null;
    loadedAt = clock();
    let timer;
    // The session is released when the read itself settles (its own timeouts
    // are bounded), not when the 60 s wait below gives up.
    const reading = load(afterSave).catch(() => {}).finally(release);
    loading = Promise.race([reading, new Promise(resolve => { timer = setTimeout(resolve, READ_TIMEOUT_MS); if (timer.unref) timer.unref(); })])
      .catch(() => {}).finally(() => { clearTimeout(timer); loading = null; });
    return loading;
  }
  // A save added a record, so the list is old from now on. Read it again when no refresh runs and whoever waits for the
  // session has had it, so that the next page is served the saved period. A page opened before that asks for it itself.
  async function reread() {
    if (!readable(env)) return;
    loadedAt = -Infinity;
    for (;;) {
      await new Promise(resolve => setImmediate(resolve));
      const busy = gate.afterRefresh() || gate.currentRelease();
      if (!busy) break;
      await busy;
    }
    refresh(true);
  }
  gate.onRecord?.(reread);
  async function prepareBudgetHold(data) {
    if (!readable(env) || records || !Forecast.budgetIncomeHoldWithoutPicture(data)) return;
    let timer, expired = false;
    const prepare = async () => {
      const reading = refresh();
      if (reading) return reading;
      if (clock() - loadedAt < REFRESH_MS) return;
      const holder = gate.currentRelease();
      if (!holder) return;
      await holder;
      if (!expired) return refresh();
    };
    try {
      await Promise.race([prepare(), new Promise(resolve => {
        timer = setTimeout(() => { expired = true; resolve(); }, BUDGET_RECOVERY_WAIT_MS);
        timer.unref?.();
      })]);
    } catch (_) { /* The existing history status and unavailable figure still apply. */ }
    finally { clearTimeout(timer); }
  }
  // Called as the server starts to listen: no page, refresh or save of its own wants the archive yet. Without it the first page
  // after a restart had no saved period (#2557). If this reading fails, the next page asks at once, and the server goes on asking by itself.
  function readAtStart() {
    if (!readable(env)) return;
    Promise.resolve(refresh()).then(() => {
      if (records) return onFirstRead();
      loadedAt = -Infinity; lastFailure = null;
      return askUntilRead();
    }).catch(() => {});
  }
  // The server that goes away can still hold the archive's one connection when its successor starts, and an archive can stay away for longer
  // (#2797). Nobody has to open a page for the next try. It waits for whoever has the session here; a save is never stopped for it.
  async function askUntilRead() {
    for (let tries = 0; !records; tries++) {
      await waits.pause(tries < ASK_OFTEN ? ASK_MS : ASK_RARELY_MS);
      await gate.currentRelease();
      if (records) break;
      loadedAt = -Infinity;
      await refresh();
    }
    onFirstRead();
  }
  function withHistory(data, { deferRefresh = false } = {}) {
    try {
      if (env?.[FLAG] === 'hold' && data && typeof data === 'object') {
        const held = { ...data, periodHistoryStatus: { status: 'unavailable', reason: 'history-held' } };
        delete held.periodHistory;
        return held;
      }
      if (!readable(env) || !data || typeof data !== 'object') return data;
      // A cold browser response must not race the owned refresh for the
      // archive session. Previously loaded records remain safe to attach.
      if (!deferRefresh) refresh();
      // The archive is in use, so a saved close is expected for a completed period. When it
      // cannot be read (first load after a restart, a failed read, an integrity failure) the
      // document says so, by a sanitized code only, instead of letting Forecast rebuild the
      // period from today's plan with no sign it is not the saved close.
      const unavailable = !records || lastFailure
        ? { status: 'unavailable', reason: lastFailure || 'history-not-loaded' } : null;
      if (!records) return { ...data, periodHistoryStatus: unavailable };
      return { ...data, periodHistory: JSON.parse(JSON.stringify(records)),
        ...(unavailable ? { periodHistoryStatus: unavailable } : {}) };
    } catch (_) { return data; }
  }
  return Object.freeze({ withHistory, prepareBudgetHold, readAtStart });
}

module.exports = { FLAG, REFRESH_MS, waits, create, served, recordsFrom, earlierCloses };
