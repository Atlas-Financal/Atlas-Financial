'use strict';
/* Read-only live plan overlay.
 *
 * Lunch Money observation → reconcile → in-memory current account state
 * → Forecast. Historical openings and snapshots stay on disk. When a
 * trusted overlay advances past a Seaspan payday, the in-memory opening
 * retains paydaySnapshot from Forecast.establishPaydaySnapshot on the
 * pre-overlay dated plan only when that figure is a recorded snapshot
 * or a completeness-proven household-cash walk. When the observation
 * household date is that payday, or the canonical opening as-of is that
 * payday, live-plan also retains Forecast.paydayBoundaryAccountObservation
 * for canonical chequing-a. That packet is posted-balance-observed-on-
 * household-date, not payday-morning opening, not pooled A+B, and not a
 * canonical write. The walk evidence is
 * the incumbent sanitized currentPeriodActuals packet, passed as
 * paydayGapCash. provider-observe earns paydayGapComplete from
 * opening-to-payday household-cash coverage; a paginated-complete
 * current-period window is not gap completeness. Scheduled-only
 * reconstruction is not retained. Missing, truncated, unattested,
 * or incomplete gap coverage withholds the opening. That is not
 * today's live cash walked backward. On a Dale/Seaspan payday, before
 * posted chequing-a is replaced, live-plan also retains
 * plan.opening.prePaydayBillsBase from Forecast.prePaydayBillsAccountCash
 * on that same pre-overlay plan. Incomplete gap-day coverage stores
 * nothing. That retain is the immediately pre-payday BILLS stock, in
 * memory only: not today's refreshed balance, not a new cash store,
 * and not a canonical write.
 * This command never writes data.json, positions.csv, or snapshots/.
 *
 *   node scripts/live-plan.js --fixture <file>
 *   node scripts/live-plan.js --live
 *
 * Overlay is today's live plan only: posted household-cash and debt
 * balances, plus revolving pending, plus an in-memory Forecast start
 * equal to a freshness-qualified observation date. fetchedAt alone
 * does not advance that start. MATCH is not freshness: required
 * spendable cash identities need acceptable evidence for the live
 * date, and required revolving pending must be known/current, or the
 * overlay fails closed and keeps the dated opening. Freshness-qualified
 * posted cash is still attached as sanitized liveOverlay.observedCash
 * so current chequing availability can report without rewriting the
 * Forecast opening. Owner policy,
 * bills, income rules, and commitments stay on canonical Atlas data.
 * Same-day CHANGE may overlay a current observation; that is not a
 * canonical write. Scheduled joint-cash occurrences in
 * (historicalOpeningAsOf, liveAsOf] are accounted for before as-of
 * advances: posting/representation evidence names them on in-memory
 * representedEvents. Existing opening names that still qualify as
 * in-window, carried-once, or prepaid for the new liveAsOf are merged
 * into that list; identity rediscovery stays additive. A duplicate
 * id/date prefers currently applicable proof over an inactive deferred
 * or invalid entry and retains the earlier truthful qualification.
 * Unrepresented
 * joint-cash outflows stay reserved
 * via plan.opening.priorAsOf so Forecast does not drop them.
 * Unrepresented recurring card-paid reserved bills use that same
 * priorAsOf carry boundary as reserved gravity; they do not become
 * joint-cash withdrawals. Any once
 * joint-cash occurrence still carried as unresolved remains eligible
 * for identity-based settlement lookup even when its permitted posting
 * date has aged out of the ordinary 14-day current-state transaction
 * window; the live fetch then extends that same posted window back to
 * the oldest still-carried occurrence plus its permitted posting-date
 * relation, capped at the incumbent 120-day reconcile horizon. Wider
 * historical evidence is settlement-only for currently carried
 * occurrences and does not authorize generic historical opening
 * backfill. A complete
 * freshness-qualified household-cash observation remains the Forecast
 * opening when a same-day inbound is unproven or ambiguous: Forecast
 * omits that inbound from actionable cash via in-memory
 * opening.notReliedUponEvents without claiming it posted. A later
 * same-date refresh rebuilds those same-day inbound guards independently
 * of a prior hold and retains the suppression until applicable posting
 * proof resolves it; it does not require as-of to advance.
 * Incomplete or
 * untrusted current cash still fails closed. Same-day unposted
 * joint-cash bills stay still due and do not fail the overlay. Triangle/MBNA
 * statement cadence may keep canonical posted values. Unknown, stale,
 * conflicting, unmapped, credit-capacity, and transfer-as-income
 * evidence fail closed. Historical data.json and snapshots stay
 * byte-identical. After a trusted overlay, the CLI projects the household
 * operating answer from Forecast.recommend; it does not recalculate those
 * values. A fail-closed overlay keeps the dated opening and cannot raise
 * remaining-claim precision. When the observation's household date is later
 * than that opening, the dated sheet is not the current operating plan:
 * liveOverlay.operatingPlan is unavailable so Forecast withholds current
 * spend permission, current-period action, extra-debt instruction, and the
 * current spending-cycle label rather than publishing the opening's cycle
 * as today. Do not pair a later payday cycle with the unadvanced opening.
 * Zero/no-change is a valid Forecast result.
 * Served data also carries a sanitized household refresh-trust packet
 * copied from incumbent observation, reconciliation, canonical-preview,
 * overlay, and Forecast remaining-claim results. The page renders that
 * packet; this module does not invent freshness or settlement.
 *
 * Production /data.json stays the dated opening unless ATLAS_LIVE_OVERLAY
 * is explicitly `fixture` or `live`. Owner-authorized production read-only
 * Lunch Money access uses ATLAS_LIVE_OVERLAY=live plus owner-supplied
 * Render secrets. Unattended canonical writes remain unauthorized.
 */

const fs = require('fs');
const path = require('path');
const O = require('./provider-observe.js');
const SalaryDiagnostic = require('./salary-match-diagnostic.js');
const C = require('./canonical-refresh.js');
const OA = require('./operating-answer.js');
const RT = require('./refresh-trust.js');
const ObservationMemory = require('./server-observation-memory.js');
const CoverageDiagnostics = require('./coverage-diagnostics.js');
const StageTiming = require('./refresh-stage-timing.js');
const { isDeepStrictEqual } = require('node:util');
const Forecast = require('../public/forecast.js');

const ROOT = path.join(__dirname, '..');
const SCHEMA = 'atlas-live-plan-overlay/v1';
const DEFAULT_DATA = path.join(ROOT, 'data.json');
const DEFAULT_IDENTITY = path.join(ROOT, 'docs', 'connectivity', 'transaction-identity.json');
const SNAPSHOT_DIR = path.join(ROOT, 'snapshots');
const EPSILON = 0.005;
const POSTED_CASH = new Set(['chequing-a', 'chequing-b', 'savings']);
const CREDIT_CAPACITY_FACTS = new Set([
  'limit', 'available-credit', 'confirmed-payment', 'scheduled-payment',
]);
const TRANSFER_INCOME_FACTS = new Set([
  'employment-deposit', 'household-transfer', 'coaching-receipt',
  'business-obligation', 'internal-transfer', 'household-available',
]);
const BACKFILL_FACTS = new Set(['posting', 'settlement']);
const OPERATING_PLAN_LIVE = 'live';
const OPERATING_PLAN_DATED = 'dated-opening';
const OPERATING_PLAN_UNAVAILABLE = 'unavailable';
const OPERATING_PLAN_UNAVAILABLE_NOTE =
  'Current plan unavailable. The dated opening is stale.';

function fail(message, cashEvidenceRefusal) {
  const err = new Error(message);
  err.code = 'live-plan-failed';
  if (cashEvidenceRefusal) err.cashEvidenceRefusal = cashEvidenceRefusal;
  throw err;
}

function clone(value) {
  return JSON.parse(JSON.stringify(value));
}

function near(a, b) {
  return Math.abs(Number(a) - Number(b)) <= EPSILON;
}

function round2(value) {
  return Math.round(Number(value) * 100) / 100;
}

function loadJson(file) {
  return JSON.parse(fs.readFileSync(file, 'utf8'));
}

function sanitizeLiveFailureReason(message) {
  const raw = String(message || 'overlay-failed');
  if (/timeout/i.test(raw)) return 'provider-request-timeout';
  if (/duplicate-provider-account-id/.test(raw)) return 'duplicate-provider-account-id';
  if (/missing-required-cash-mapping|live-account-map-missing/.test(raw)) {
    return 'missing-required-cash-mapping';
  }
  if (/unsupported-atlas-role/.test(raw)) return 'unsupported-atlas-role';
  if (/invalid-atlas-account-id/.test(raw)) return 'invalid-atlas-account-id';
  if (/live-account-map-invalid/.test(raw)) return 'live-account-map-invalid';
  if (/Fixture account map/.test(raw)) return 'fixture-map-not-live';
  if (/rejected the access token|HTTP 401|HTTP 403|is not set/i.test(raw)) {
    return 'live-observation-unavailable';
  }
  if (/HTTP \d+|request failed|ENOTFOUND|ECONNREFUSED|provider unavailable/i.test(raw)) {
    return 'provider-unavailable';
  }
  const known = raw.match(/^(missing-live-cash-evidence|stale-live-cash-evidence|unknown-live-cash-evidence|conflicting-live-cash-evidence|pending-freshness-unproven|same-day-event-representation-unknown)(?::|\s|$)/);
  if (known) return known[1];
  if (/token|Bearer|LUNCHMONEY|Authorization|ATLAS_PROVIDER_ACCOUNT_MAP_JSON/i.test(raw)) {
    return 'live-observation-unavailable';
  }
  return raw.replace(/\b\d{4,}\b/g, '[id]').slice(0, 200);
}

function logLiveFailure(reason) {
  console.error('live overlay failed:', reason);
}

function observationNow(env) {
  const source = env || process.env;
  const pinned = source && source.ATLAS_LIVE_OVERLAY_NOW;
  if (pinned == null || String(pinned).trim() === '') return new Date().toISOString();
  try {
    O.lunchMoneyApiBase(source);
  } catch (e) {
    fail('ATLAS_LIVE_OVERLAY_NOW is only valid with a loopback Lunch Money API base.');
  }
  const base = source[O.API_BASE_ENV];
  if (base == null || String(base).trim() === '') {
    fail('ATLAS_LIVE_OVERLAY_NOW is only valid with a loopback Lunch Money API base.');
  }
  return String(pinned).trim();
}

function overlayModeFromEnv(env) {
  const raw = env && env.ATLAS_LIVE_OVERLAY != null
    ? env.ATLAS_LIVE_OVERLAY : process.env.ATLAS_LIVE_OVERLAY;
  const v = String(raw == null ? '' : raw).trim().toLowerCase();
  if (v === 'fixture' || v === 'live') return v;
  return 'off';
}

function actualsPacketLooksSanitized(packet) {
  return O.currentPeriodActualsLooksSanitized(packet);
}

function reconRows(report) {
  return (report && report.reconciliation && report.reconciliation.rows) || [];
}

function cashRow(data, id) {
  const cash = (data.plan && data.plan.startingCash) || {};
  const rows = (cash.breakdown || []).concat(cash.heldElsewhere || []);
  return rows.find(row => row && row.id === id) || null;
}

function debtRow(data, id) {
  return ((data.debts || []).find(row => row && row.id === id)) || null;
}

function hasPendingState(debt) {
  if (!debt) return false;
  if (debt.pendingUnknown === true || debt.unknownPending === true) return true;
  if (!Object.prototype.hasOwnProperty.call(debt, 'pending')) return false;
  return debt.secured === false;
}

function pendingCoverageComplete(report) {
  const cov = report && report.pendingCoverage;
  if (cov && cov.complete === true && cov.basis === O.PENDING_COVERAGE_BASIS) return true;
  const classified = O.classifyPendingCoverage(
    cov ? { pendingCoverage: cov } : (report || {})
  );
  return classified.complete === true
    && classified.basis === O.PENDING_COVERAGE_BASIS;
}

function dateAllowsOverlay(row) {
  return row && (row.dateRelation === 'canonical-older' || row.dateRelation === 'same-day');
}

function liveEvidenceDate(row) {
  return Forecast.financialDate(row && (row.evidenceDate || row.observedAsOf));
}

function postedBalanceRow(row) {
  if (!row) return false;
  if (row.fact && CREDIT_CAPACITY_FACTS.has(row.fact)) return false;
  if (row.fact && TRANSFER_INCOME_FACTS.has(row.fact)) return false;
  if (row.fact && BACKFILL_FACTS.has(row.fact)) return false;
  if (row.fact === 'pending') return false;
  return !row.fact || row.fact === 'posted-balance';
}

function trustworthyNumeric(row) {
  return !!(row
    && row.unknown !== true
    && row.status !== 'CONFLICT'
    && row.status !== 'MISSING'
    && row.evidenceValue != null
    && isFinite(row.evidenceValue));
}

function postedFreshForLiveAsOf(row, liveAsOf) {
  if (!trustworthyNumeric(row) || !liveAsOf) return false;
  const evidenceDate = liveEvidenceDate(row);
  if (evidenceDate === liveAsOf) return true;
  const parsed = C.parseLocator(row.canonicalTarget);
  return !!(parsed && C.statementCadenceAccepts(parsed.id, evidenceDate, liveAsOf));
}

function pendingFreshForLiveAsOf(row, report, liveAsOf) {
  if (!trustworthyNumeric(row) || !liveAsOf) return false;
  if (liveEvidenceDate(row) !== liveAsOf) return false;
  if (row.status !== 'MATCH' && row.status !== 'CHANGE') return false;
  if (near(row.evidenceValue, 0) && !pendingCoverageComplete(report)) return false;
  return true;
}

// An advancing live day normally needs a known, fresh pending figure for each
// mapped card. The one exception: the card's single pending observation says
// its exposure is unknown for exactly one reason, that a pending row may
// already be a posted row the provider does not link (no unusable, conflicting
// or second pending evidence for the card), on the live day, under complete
// pending coverage. Every part is checked on the exact card, fact, date and
// observation reference; anything else stays refused. The card is then marked
// pending-unknown by markUnknownPending, so the advance keeps the fresh posted
// facts and Forecast holds what depends on the pending exposure.
function unresolvedReplacementUnknownForDebt(debt, pendingRows, report, liveAsOf) {
  if (!debt || !debt.id || !liveAsOf || !Array.isArray(pendingRows) || pendingRows.length !== 1) return false;
  const row = pendingRows[0];
  const locator = `debts:${debt.id}#pending`;
  if (!row || row.fact !== 'pending' || row.cardId !== debt.id || row.canonicalTarget !== locator
    || typeof row.observationId !== 'string' || row.observationId === ''
    || row.unknown !== true || row.status !== 'MISSING' || row.evidenceValue != null
    || liveEvidenceDate(row) !== liveAsOf) return false;
  if (!pendingCoverageComplete(report)) return false;
  const observations = ((report && report.observations) || []).filter(o => o && typeof o === 'object');
  const forCard = observations.filter(o => o.fact === 'pending' && (o.cardId === debt.id
    || (o.canonical && o.canonical.collection === 'debts' && o.canonical.id === debt.id)));
  const byReference = observations.filter(o => o.observationId === row.observationId);
  if (forCard.length !== 1 || byReference.length !== 1 || forCard[0] !== byReference[0]) return false;
  const obs = forCard[0];
  return obs.cardId === debt.id
    && !!obs.canonical && obs.canonical.collection === 'debts' && obs.canonical.id === debt.id
    && obs.canonical.field === 'pending'
    && obs.unknown === true && obs.unknownReason === 'pending-replacement-unresolved'
    && obs.evidenceValue == null && obs.invalidPendingCount == null
    && liveEvidenceDate(obs) === liveAsOf;
}

function rowFreshForLiveAsOf(row, report, liveAsOf) {
  if (!row || !liveAsOf) return false;
  if (row.fact === 'pending') return pendingFreshForLiveAsOf(row, report, liveAsOf);
  if (!postedBalanceRow(row)) return false;
  return postedFreshForLiveAsOf(row, liveAsOf);
}

function postedRowsForLocator(report, locator) {
  return reconRows(report).filter(row => (
    row && row.canonicalTarget === locator && postedBalanceRow(row)
  ));
}

function pendingRowsForDebt(report, id) {
  const locator = `debts:${id}#pending`;
  return reconRows(report).filter(row => row && row.fact === 'pending' && (
    row.cardId === id || row.canonicalTarget === locator
  ));
}

// #1714: an untrustworthy required-cash row fails under its own code, so
// the reason no longer misleads. A conflicting row is a conflict; anything
// else untrustworthy (unknown, missing value) is unknown.
function cashEvidenceFailureCode(row) {
  if (row && row.status === 'CONFLICT') return 'conflicting-live-cash-evidence';
  return 'unknown-live-cash-evidence';
}

function assertFreshLivePacket(data, report, liveAsOf) {
  if (!liveAsOf) fail('Live overlay is missing a household financial date.');
  // #1714: a new day's reading is no longer all or nothing for cash. An
  // account with a trustworthy reading dated the previous household day lags
  // by one day: the overlay keeps the accounts that did read today, and the
  // lagging account keeps its dated opening value — its item shows to
  // confirm through the incumbent stale-cash evidence failures, and the
  // refresh-trust packet reads partially-current. OD-068 freshness still
  // holds for the lagging account: its yesterday balance is never treated
  // as today's. A lag is tolerated only when at least one required account
  // did read today; a cohort with no fresh reading keeps the incumbent
  // refusal, so a coherent previous-day cohort still reaches the OD-068
  // previous-day view. A missing account still refuses the whole overlay,
  // and an unknown or conflicting row now fails under its own code instead
  // of the misleading `stale-live-cash-evidence`.
  const previousDay = Forecast.addDays(liveAsOf, -1);
  const required = [];
  for (const id of POSTED_CASH) {
    if (id === 'savings' && !O.savingsCashRequired(data && data.plan, liveAsOf)) continue;
    required.push(id);
  }
  let freshCount = 0;
  const lagging = [];
  for (const id of required) {
    const locator = `cash:${id}`;
    const rows = postedRowsForLocator(report, locator);
    const fresh = rows.find(row => (
      trustworthyNumeric(row) && liveEvidenceDate(row) === liveAsOf
    ));
    if (fresh) { freshCount++; continue; }
    const previous = rows.find(row => (
      trustworthyNumeric(row) && previousDay && liveEvidenceDate(row) === previousDay
    ));
    if (previous) { lagging.push({ id, evidenceDate: previousDay }); continue; }
    const sample = rows.find(row => trustworthyNumeric(row)) || rows[0];
    // The observer does not assign either balance from a colliding source.
    // Preserve the existing conflict verdict rather than calling it absent.
    if (!sample && report.ambiguousCashTargets?.includes(id)) fail(`conflicting-live-cash-evidence: ${locator}`);
    if (!sample) fail(`missing-live-cash-evidence: ${locator}`);
    const dated = liveEvidenceDate(sample) || 'unknown (no usable balance date)';
    if (!trustworthyNumeric(sample)) {
      // Keep the cohort refusal used by currentness and replay. The trust
      // projector can explain the particular evidence refusal separately.
      fail(`${cashEvidenceFailureCode(sample)}: ${locator} dated ${dated}`, postedRefuseReason(sample));
    }
    // Keep the cohort refusal used by currentness and replay. The trust
    // projector can explain the particular evidence refusal separately.
    fail(`stale-live-cash-evidence: ${locator} dated ${dated}; MATCH is not freshness`);
  }
  // A cohort with no fresh reading is not a partial advance: the incumbent
  // refusal (and the OD-068 previous-day view behind it) still owns it.
  if (freshCount === 0 && lagging.length) {
    const first = lagging[0];
    fail(`stale-live-cash-evidence: cash:${first.id} dated ${first.evidenceDate}; MATCH is not freshness`);
  }
  // #1714 finish line: exactly ONE required account one day behind. A second
  // lagging account is outside the bounded case and keeps the incumbent
  // refusal (Atlas, #2196 blocker 2).
  if (lagging.length > 1) {
    const second = lagging[1];
    fail(`stale-live-cash-evidence: cash:${second.id} dated ${second.evidenceDate}; MATCH is not freshness`);
  }
  const mappedDebts = new Set(((report && report.mapped) || [])
    .filter(row => row && row.collection === 'debts' && row.atlasId)
    .map(row => row.atlasId));
  for (const debt of (data && data.debts) || []) {
    if (!hasPendingState(debt)) continue;
    const pendingRows = pendingRowsForDebt(report, debt.id);
    if (!mappedDebts.has(debt.id) && !pendingRows.length) continue;
    const locator = `debts:${debt.id}#pending`;
    const fresh = pendingRows.find(row => pendingFreshForLiveAsOf(row, report, liveAsOf))
      || unresolvedReplacementUnknownForDebt(debt, pendingRows, report, liveAsOf);
    if (!fresh) fail(`pending-freshness-unproven: ${locator}`);
  }
  return lagging;
}

// A same-day refresh is withheld when a required cash balance it reads is a
// trustworthy value dated before the live household day and no fresh row
// replaces it: one lagging sibling (a transfer seen on one side only) is
// withheld, never served with a caution. Missing, unknown and conflicting
// rows keep their existing refusals (the opening value stands); the
// missing-savings and pending rules stay advancing-only.
function assertSameDayCashFresh(data, report, liveAsOf, freshFrom) {
  for (const id of POSTED_CASH) {
    if (id === 'savings' && !O.savingsCashRequired(data && data.plan, liveAsOf)) continue;
    const locator = `cash:${id}`;
    const known = postedRowsForLocator(report, locator).filter(row => trustworthyNumeric(row) && liveEvidenceDate(row));
    if (!known.length || known.some(row => liveEvidenceDate(row) >= freshFrom && liveEvidenceDate(row) <= liveAsOf)) continue;
    const stale = known.find(row => liveEvidenceDate(row) < freshFrom);
    if (stale) fail(`stale-live-cash-evidence: ${locator} dated ${liveEvidenceDate(stale)}; MATCH is not freshness`);
  }
}

function sanitizedUnmapped(entry) {
  return {
    locator: null,
    fact: null,
    reason: 'unmapped-provider-account',
    accountLabel: entry && entry.accountLabel ? String(entry.accountLabel)
      : (entry && entry.displayName ? String(entry.displayName) : null),
  };
}

function refuseRow(row, reason) {
  return {
    locator: (row && row.canonicalTarget) || null,
    fact: (row && row.fact) || null,
    status: (row && row.status) || null,
    dateRelation: (row && row.dateRelation) || null,
    currentValue: row && row.canonicalValue != null && isFinite(row.canonicalValue)
      ? round2(row.canonicalValue) : null,
    observedValue: row && row.unknown === true ? null
      : (row && row.evidenceValue != null && isFinite(row.evidenceValue)
        ? round2(row.evidenceValue) : null),
    evidenceDate: (row && (row.evidenceDate || row.observedAsOf)) || null,
    reason,
  };
}

function postedOverlayEligible(row) {
  if (!C.eligiblePosted(row)) return false;
  if (!row || row.status !== 'CHANGE') return false;
  if (row.unknown === true) return false;
  if (row.evidenceValue == null || !isFinite(row.evidenceValue)) return false;
  if (row.canonicalValue == null || !isFinite(row.canonicalValue)) return false;
  return dateAllowsOverlay(row);
}

function pendingOverlayEligible(row, report) {
  if (!row || row.fact !== 'pending') return false;
  if (row.status !== 'CHANGE') return false;
  if (row.unknown === true) return false;
  if (row.evidenceValue == null || !isFinite(row.evidenceValue)) return false;
  if (!dateAllowsOverlay(row)) return false;
  if (near(row.evidenceValue, 0) && !pendingCoverageComplete(report)) return false;
  const parsed = C.parseLocator(row.canonicalTarget);
  if (!parsed || parsed.collection !== 'debts' || parsed.field !== 'pending') return false;
  return true;
}

function postedRefuseReason(row) {
  const fact = row && row.fact;
  if (fact && CREDIT_CAPACITY_FACTS.has(fact)) return 'credit-capacity-not-cash';
  if (fact && TRANSFER_INCOME_FACTS.has(fact)) return 'transfer-not-income';
  if (fact && BACKFILL_FACTS.has(fact)) return 'historical-opening-backfill';
  if (row && row.status === 'CONFLICT') return 'conflicting-observations';
  if (row && row.status === 'MISSING') return 'unknown-value';
  if (fact === 'pending' && (row.unknown === true || row.evidenceValue == null)) {
    return 'unresolved-pending';
  }
  if (row && (row.unknown === true || row.evidenceValue == null || !isFinite(row.evidenceValue))) {
    return 'unknown-value';
  }
  if (row && row.dateRelation === 'canonical-newer') {
    const parsed = C.parseLocator(row.canonicalTarget);
    const id = parsed && parsed.id;
    const evidenceDate = row.evidenceDate || row.observedAsOf || null;
    const asOf = row.canonicalAsOf
      || (row && row._canonicalAsOf)
      || null;
    if (id && evidenceDate && asOf && C.statementCadenceAccepts(id, evidenceDate, asOf)) {
      return 'statement-cadence-keep-canonical';
    }
    return 'stale-not-current';
  }
  if (row && row.dateRelation === 'incomparable') return 'incomparable-freshness';
  if (row && row.dateRelation === 'same-day' && row.status !== 'CHANGE') {
    return 'same-day-no-winner';
  }
  if (!C.eligiblePosted(row) && fact !== 'pending') return 'not-posted-current-state';
  return 'not-proposed';
}

function evidenceAfterLive(row, liveAsOf) {
  const evidenceDate = liveEvidenceDate(row);
  return !!(evidenceDate && liveAsOf && evidenceDate > liveAsOf);
}

function proposeOverlay(report, canonicalAsOf, liveAsOf) {
  const proposed = [];
  const refused = [];
  const seen = new Set();
  for (const row of reconRows(report)) {
    const locator = row && row.canonicalTarget;
    const key = String(locator || '') + '|' + String(row && row.fact || '');
    if (!locator || seen.has(key)) continue;
    seen.add(key);
    const annotated = Object.assign({}, row, { _canonicalAsOf: canonicalAsOf });
    if (row.status === 'MATCH') {
      if (liveAsOf && (row.fact === 'pending' || postedBalanceRow(annotated))
        && !rowFreshForLiveAsOf(annotated, report, liveAsOf)) {
        const zeroUnproven = row.fact === 'pending'
          && row.unknown !== true
          && row.evidenceValue != null
          && isFinite(row.evidenceValue)
          && near(row.evidenceValue, 0)
          && !pendingCoverageComplete(report);
        refused.push(refuseRow(annotated, zeroUnproven
          ? 'unproven-zero-pending'
          : 'stale-not-current'));
      }
      continue;
    }
    // Freshness qualification does not depend on an as-of advance. A
    // same-day refresh skips assertFreshLivePacket, so a value dated after
    // the live household date (or one the observer marked unknown) must be
    // refused here; it can never improve cash, debt or pending precision.
    if (liveAsOf && (row.unknown === true || evidenceAfterLive(row, liveAsOf))) {
      refused.push(refuseRow(annotated, row.unknown === true
        ? (row.fact === 'pending' ? 'unresolved-pending' : 'unknown-value')
        : 'future-not-current'));
      continue;
    }
    if (row.fact === 'pending') {
      if (pendingOverlayEligible(annotated, report)) {
        const parsed = C.parseLocator(locator);
        proposed.push({
          locator,
          collection: 'debts',
          id: parsed.id,
          field: 'pending',
          currentValue: row.canonicalValue == null ? null : round2(row.canonicalValue),
          proposedValue: round2(row.evidenceValue),
          evidenceDate: row.evidenceDate || row.observedAsOf || null,
          dateRelation: row.dateRelation,
          source: 'provider-observe:lunchmoney',
          reason: 'reconcile pending CHANGE; overlay current pending onto today\'s live plan',
        });
        continue;
      }
      const zeroUnproven = row.status === 'CHANGE'
        && row.unknown !== true
        && row.evidenceValue != null
        && isFinite(row.evidenceValue)
        && near(row.evidenceValue, 0)
        && !pendingCoverageComplete(report);
      refused.push(refuseRow(row, zeroUnproven
        ? 'unproven-zero-pending'
        : (row.dateRelation === 'canonical-newer'
          ? 'stale-not-current'
          : postedRefuseReason(annotated))));
      continue;
    }
    if (postedOverlayEligible(annotated)) {
      const parsed = C.parseLocator(locator);
      proposed.push({
        locator,
        collection: parsed.collection,
        id: parsed.id,
        field: parsed.collection === 'cash' ? 'value' : 'balance',
        currentValue: round2(row.canonicalValue),
        proposedValue: round2(row.evidenceValue),
        evidenceDate: row.evidenceDate || row.observedAsOf || null,
        dateRelation: row.dateRelation,
        source: 'provider-observe:lunchmoney',
        reason: row.dateRelation === 'same-day'
          ? 'reconcile CHANGE; same-day observation overlays today\'s live plan only'
          : 'reconcile CHANGE; evidence newer than canonical opening',
      });
      continue;
    }
    refused.push(refuseRow(annotated, postedRefuseReason(annotated)));
  }
  for (const entry of (report && report.unmapped) || []) {
    refused.push(sanitizedUnmapped(entry));
  }
  proposed.sort((a, b) => String(a.locator).localeCompare(String(b.locator))
    || String(a.field).localeCompare(String(b.field)));
  refused.sort((a, b) => String(a.locator || a.reason).localeCompare(String(b.locator || b.reason))
    || String(a.reason).localeCompare(String(b.reason)));
  return { proposed, refused };
}

function applyPostedOverlay(data, change) {
  const parsed = C.parseLocator(change.locator);
  if (!parsed) fail(`Unsupported overlay locator: ${change.locator}`);
  if (parsed.collection === 'cash' && change.field === 'value' && POSTED_CASH.has(parsed.id)) {
    const row = cashRow(data, parsed.id);
    if (!row) fail(`Missing cash row ${parsed.id}`);
    row.value = round2(change.proposedValue);
    // #1742: a dated row's value is now the overlaying reading, so its date
    // is that reading's date, never the opening's. An undated row stays
    // undated, and an overlay with no usable date leaves the row's date.
    const evidenceDate = Forecast.financialDate(change.evidenceDate);
    if (row.evidenceDate != null && evidenceDate) row.evidenceDate = evidenceDate;
    return;
  }
  if (parsed.collection === 'debts' && change.field === 'balance' && !parsed.field) {
    const row = debtRow(data, parsed.id);
    if (!row) fail(`Missing debt row ${parsed.id}`);
    row.balance = round2(change.proposedValue);
    return;
  }
  fail(`Refusing overlay of ${change.locator} field ${change.field}`);
}

// The live opening advances to today, but a card balance is only as recent
// as its evidence. Stamp the date each card's balance was true on its debt
// row so Forecast can tag a balance older than the card's statement cycle as
// estimated (lead dispatch T2). Applied overlay: its evidence date. Otherwise
// a same-value observation dated no later than today, else the canonical
// opening the balance was recorded at. Only cards with a statement close day.
function stampCardBalanceDates(data, report, proposed, historicalOpeningAsOf, liveAsOf) {
  const overlayDate = new Map();
  for (const change of proposed || []) {
    if (change.collection === 'debts' && change.field === 'balance') overlayDate.set(change.id, change.evidenceDate || null);
  }
  const matches = new Map();
  for (const row of reconRows(report)) {
    const parsed = C.parseLocator(row && row.canonicalTarget);
    if (!parsed || parsed.collection !== 'debts' || parsed.field) continue;
    if (!postedBalanceRow(row) || row.status !== 'MATCH' || !trustworthyNumeric(row)) continue;
    const date = liveEvidenceDate(row);
    if (date && (!liveAsOf || date <= liveAsOf)) {
      const prior = matches.get(parsed.id);
      const exact = row.fact === 'posted-balance' && row.balanceIncludesPending !== true && row.canonicalValue != null
        && Number(row.evidenceValue) === Number(row.canonicalValue);
      if (!prior || date > prior.date) matches.set(parsed.id, { date, exact });
      else if (date === prior.date && !exact) prior.exact = false;
    }
  }
  const opening = Forecast.financialDate(historicalOpeningAsOf);
  // #1849: a marker from any earlier evaluation is never carried; only this reading's proof stamps it below.
  for (const debt of data.debts || []) if (debt) delete debt.balanceMatchProven;
  for (const debt of data.debts || []) {
    if (!debt || debt.statementCloseDay == null) continue;
    let date = overlayDate.has(debt.id) ? Forecast.financialDate(overlayDate.get(debt.id)) : null;
    if (!overlayDate.has(debt.id)) {
      const match = matches.get(debt.id);
      const useMatch = match && (!opening || match.date >= opening);
      date = useMatch ? match.date : opening;
      // The Credit snapshot reads this stock's own evidence date. A posted
      // reading at exactly the stored amount can date it without an overlay.
      if (useMatch && match.exact) {
        const existing = Forecast.financialDate(debt.evidenceDate);
        if (!existing || match.date > existing) debt.evidenceDate = match.date;
        // #1849 (LEAD 15 ruling on Revised A1): the proven date of this exact posted-balance MATCH, bound to the
        // amount it proves. The card-period date gate accepts only this marker when the card has no overlay row.
        debt.balanceMatchProven = { date: match.date, amount: debt.balance };
      }
    }
    // An undatable card balance is stale, never quietly current: Forecast
    // would otherwise fall back to the advanced (today's) opening.
    debt.balanceAsOf = date || null;
    if (date) delete debt.balanceAsOfUnknown;
    else debt.balanceAsOfUnknown = true;
  }
}

// #1769: a dated posted-cash row whose value today's reading confirms unchanged (a reconcile MATCH, so no overlay
// applies) is dated by that reading, as #1742 dates a row an overlay replaced. Only an exact, trustworthy posted
// balance that excludes pending, dated no later than the live day and later than the row's own date, qualifies. An
// undated row stays undated, and a row an overlay replaced keeps the overlay's date.
function stampCashBalanceDates(data, report, proposed, liveAsOf) {
  const overlaid = new Set((proposed || []).filter(change => change.field === 'value').map(change => change.locator));
  const matches = new Map();
  for (const row of reconRows(report)) {
    const parsed = C.parseLocator(row && row.canonicalTarget);
    if (!parsed || parsed.collection !== 'cash' || parsed.field || !POSTED_CASH.has(parsed.id)) continue;
    if (!postedBalanceRow(row) || row.status !== 'MATCH' || !trustworthyNumeric(row)) continue;
    const date = liveEvidenceDate(row);
    if (!date || !liveAsOf || date > liveAsOf) continue;
    const exact = row.balanceIncludesPending !== true && row.canonicalValue != null
      && Number(row.evidenceValue) === Number(row.canonicalValue);
    const prior = matches.get(parsed.id);
    if (!prior || date > prior.date) matches.set(parsed.id, { date, exact, value: Number(row.evidenceValue) });
    else if (date === prior.date && (!exact || Number(row.evidenceValue) !== prior.value)) prior.exact = false;
  }
  for (const [id, match] of matches) {
    if (!match.exact || overlaid.has('cash:' + id)) continue;
    const row = cashRow(data, id);
    if (!row || row.evidenceDate == null || Number(row.value) !== match.value) continue;
    const existing = Forecast.financialDate(row.evidenceDate);
    if (existing && match.date > existing) row.evidenceDate = match.date;
  }
}

function applyPendingOverlay(data, change) {
  const parsed = C.parseLocator(change.locator);
  if (!parsed || parsed.collection !== 'debts' || parsed.field !== 'pending'
    || change.field !== 'pending') {
    fail(`Refusing pending overlay of ${change && change.locator}`);
  }
  const row = debtRow(data, parsed.id);
  if (!row) fail(`Missing debt row ${parsed.id}`);
  if (row.secured !== false) fail(`Pending overlay refused for secured debt ${parsed.id}`);
  if (!hasPendingState(row)) fail(`Pending overlay refused for debt without pending state ${parsed.id}`);
  if (change.proposedValue == null || !isFinite(Number(change.proposedValue))) {
    fail(`Pending overlay refused unknown proposed value for ${change.locator}`);
  }
  row.pending = round2(change.proposedValue);
  row.pendingUnknown = false;
  if (Object.prototype.hasOwnProperty.call(row, 'unknownPending')) row.unknownPending = false;
}

// Today's observation found the card's pending exposure unknown (for
// example a pending row with an unusable amount). The dated pending figure
// is not carried forward as known, and unknown is never zero: the live plan
// marks the exposure unknown instead, so known owed, headroom, over-limit and
// the pay-down order keep their withheld answer.
// OD-045 (#1727 item 1; lead ruling 7278152521): the last known pending is
// still the last reading. When the dated opening knew it and nothing current
// contradicts it (today's posted balance equals the opening's to the cent, so
// nothing has posted since), the card also carries pendingCarriedAsOf, the
// opening's date. Forecast reads that date only for the consumer-debt series,
// estimated, and the page shows the date.
function markUnknownPending(data, report, liveAsOf, opening, openingAsOf) {
  const marked = [];
  for (const row of reconRows(report)) {
    if (!row || row.fact !== 'pending' || row.unknown !== true) continue;
    if (!liveAsOf || liveEvidenceDate(row) !== liveAsOf) continue;
    const parsed = C.parseLocator(row.canonicalTarget);
    const id = row.cardId || (parsed && parsed.collection === 'debts' && parsed.field === 'pending'
      ? parsed.id : null);
    const debt = id ? debtRow(data, id) : null;
    if (!debt || debt.secured !== false || !hasPendingState(debt)) continue;
    if (marked.includes(id)) continue;
    debt.pendingUnknown = true;
    delete debt.pendingCarriedAsOf;
    const carriedFrom = carriedPendingDate(debt, opening ? debtRow(opening, id) : null, openingAsOf, liveAsOf);
    if (carriedFrom) debt.pendingCarriedAsOf = carriedFrom;
    marked.push(id);
  }
  return marked;
}

// The opening's date when its known pending still stands for this card
// (OD-045), else null: the opening knew a finite pending, the opening is not
// dated after today, and today's posted balance is the opening's own.
function carriedPendingDate(debt, openingDebt, openingAsOf, liveAsOf) {
  const date = Forecast.financialDate(openingAsOf);
  if (!openingDebt || !date || !liveAsOf || date > liveAsOf) return null;
  if (openingDebt.pendingUnknown === true || openingDebt.unknownPending === true) return null;
  if (openingDebt.pending == null || !isFinite(Number(openingDebt.pending))) return null;
  if (Number(openingDebt.pending) !== Number(debt.pending)) return null;
  const cents = v => (v == null || !isFinite(Number(v)) ? null : Math.round(Number(v) * 100));
  if (cents(debt.balance) === null || cents(debt.balance) !== cents(openingDebt.balance)) return null;
  return date;
}

// Owner policy is never rewritten by a refresh. One narrow exception (S2,
// owner decision #821 6956651970): on a bill whose reviewed Lunch Money
// recurring item supplied its schedule (`scheduledBills`), its cadence and
// phase fields (frequency, day, month, anchor, lastDue) may differ (the item
// leads; owner decision, Dale 2026-11-18) and `dateConfidence` may become
// 'confirmed'.
// Every other field of that bill, and every other bill, must still match the
// canonical plan.
function assertOwnerPolicyUntouched(before, after, scheduledBills, scheduledObligations) {
  const keys = ['income', 'bills', 'obligations', 'commitments', 'budget', 'actions', 'nextDollar', 'savingsEarmarks', 'cardPurchaseCoverage'];
  const scheduled = scheduledBills instanceof Set ? scheduledBills : new Set();
  const canonicalTiming = (beforeBills, afterBills) => {
    if (!scheduled.size || !Array.isArray(beforeBills) || !Array.isArray(afterBills)
      || beforeBills.length !== afterBills.length) return afterBills;
    return afterBills.map((row, i) => {
      const was = beforeBills[i];
      if (!row || !was || row.id !== was.id || !scheduled.has(row.id)) return row;
      // The product rule exactly: the reviewed item's cadence and day lead
      // (frequency and its phase fields, and an end date), and the date tag
      // may only become 'confirmed'.
      const out = { ...row };
      for (const field of O.RECURRING_TIMING_FIELDS) {
        if (Object.hasOwn(was, field)) out[field] = was[field]; else delete out[field];
      }
      if (row.dateConfidence === 'confirmed') {
        if (Object.hasOwn(was, 'dateConfidence')) out.dateConfidence = was.dateConfidence; else delete out.dateConfidence;
      }
      // Compare in the canonical row's key order; any extra key still differs.
      const ordered = {};
      for (const key of Object.keys(was)) if (Object.hasOwn(out, key)) ordered[key] = out[key];
      for (const key of Object.keys(out)) if (!Object.hasOwn(ordered, key)) ordered[key] = out[key];
      return ordered;
    });
  };
  // E1: on a scheduled obligation only its kind's fields may differ (a card:
  // day, timingBefore; the HELOC: cashDay, cashTimingBefore); no tag may.
  const obligationsScheduled = scheduledObligations instanceof Map ? scheduledObligations : new Map();
  const obligationTiming = (beforeRows, afterRows) => {
    if (!obligationsScheduled.size || !Array.isArray(beforeRows) || !Array.isArray(afterRows)
      || beforeRows.length !== afterRows.length) return afterRows;
    return afterRows.map((row, i) => {
      const was = beforeRows[i];
      if (!row || !was || row.id !== was.id || !obligationsScheduled.has(row.id)) return row;
      const out = { ...row };
      for (const field of O.RECURRING_OBLIGATION_FIELDS[obligationsScheduled.get(row.id)] || []) {
        if (Object.hasOwn(was, field)) out[field] = was[field]; else delete out[field];
      }
      const ordered = {};
      for (const key of Object.keys(was)) if (Object.hasOwn(out, key)) ordered[key] = out[key];
      for (const key of Object.keys(out)) if (!Object.hasOwn(ordered, key)) ordered[key] = out[key];
      return ordered;
    });
  };
  // amountFixed is derived on every bill and obligation (applyDerivedAmountFixed),
  // never the canonical row's: that one key is set aside on both sides; nothing else may differ.
  const withoutAmountFixed = rows => (Array.isArray(rows) ? rows.map(row => {
    if (!row || typeof row !== 'object' || !Object.hasOwn(row, 'amountFixed')) return row;
    const { amountFixed, ...rest } = row;
    return rest;
  }) : rows);
  for (const key of keys) {
    const afterValue = key === 'bills'
      ? withoutAmountFixed(canonicalTiming((before.plan || {}).bills, (after.plan || {}).bills))
      : key === 'obligations' ? withoutAmountFixed(obligationTiming((before.plan || {}).obligations, (after.plan || {}).obligations))
      : (after.plan || {})[key];
    const beforeValue = key === 'bills' || key === 'obligations' ? withoutAmountFixed((before.plan || {})[key]) : (before.plan || {})[key];
    if (JSON.stringify(beforeValue) !== JSON.stringify(afterValue)) {
      fail(`Live overlay must not rewrite plan.${key}.`);
    }
  }
}

function schedulePlan(plan) {
  return {
    income: (plan && plan.income) || [],
    obligations: (plan && plan.obligations) || [],
    bills: (plan && plan.bills) || [],
    commitments: (plan && plan.commitments) || [],
    startingCash: plan && plan.startingCash,
    opening: plan && plan.opening,
  };
}

// Same-day inbound guards must see currently held receipts. Forecast
// omitRepresented treats notReliedUponEvents as absence; that prior
// suppression cannot be the input to rebuilding the hold.
function schedulePlanForSameDayGuards(plan) {
  const scheduled = schedulePlan(plan);
  if (scheduled.opening) {
    scheduled.opening = Object.assign({}, scheduled.opening, {
      notReliedUponEvents: [],
    });
  }
  return scheduled;
}

function scheduledCashEventsOn(plan, date) {
  if (!plan || !date) return [];
  return Forecast.expandEvents(schedulePlanForSameDayGuards(plan), date, date, {})
    .filter(event => event && event.date === date && event.kind !== 'noncash');
}

function scheduledCashEventsIn(plan, afterExclusive, throughInclusive) {
  if (!plan || !afterExclusive || !throughInclusive) return [];
  if (throughInclusive <= afterExclusive) return [];
  const from = Forecast.addDays(afterExclusive, 1);
  if (!from || from > throughInclusive) return [];
  return Forecast.expandEvents(schedulePlan(plan), from, throughInclusive, {})
    .filter(event => event && event.date > afterExclusive
      && event.date <= throughInclusive
      && event.kind !== 'noncash');
}

// Unrepresented same-day inbound cash would double-count if Forecast
// still added it on top of live posted balances. Unposted same-day
// bills do not: live cash does not include them, and Forecast keeps
// them still due because they are not named on representedEvents.
function sameDayUnrepresentedWouldDoubleCount(event) {
  if (!event || event.kind === 'noncash') return false;
  if (event.kind === 'income') return true;
  return Number(event.amount) > 0;
}

function liveAsOfFrom(report, historicalOpeningAsOf) {
  const observed = Forecast.financialDate(report && report.fetchedAt)
    || Forecast.financialDate(report && report.observedAsOf);
  return observed || historicalOpeningAsOf || null;
}

// A scheduled cash OUTFLOW dated exactly on the historical opening date. The
// engine's carried window includes that date (a bill due then has no payment
// proof in the opening cash), so a posting that pays it must be named
// represented or the walk would count the bill a second time. Outflows only:
// income on the opening date is a separate question and is not touched here.
// The schedule is read with the plan's own represented names cleared: on the
// opening date those names are exactly what hides the paid occurrence, so
// reading through them would drop the existing proof at the next cutover.
function scheduledOutflowsOnOpeningDate(plan, date) {
  if (!plan || !date) return [];
  const scheduled = schedulePlanForSameDayGuards(plan);
  if (scheduled.opening) scheduled.opening = Object.assign({}, scheduled.opening, { representedEvents: [] });
  return Forecast.expandEvents(scheduled, date, date, {})
    .filter(event => event && event.date === date && event.kind !== 'noncash' && Number(event.amount) < 0);
}

function openingDateOutflowFor(plan, historicalOpeningAsOf, id, date) {
  if (!plan || !historicalOpeningAsOf || date !== historicalOpeningAsOf || !id) return false;
  return scheduledOutflowsOnOpeningDate(plan, date).some(event => event.id === id);
}

function representedCandidateAllowed(candidate, historicalOpeningAsOf, liveAsOf, plan) {
  if (!candidate || !candidate.id || !candidate.date || !liveAsOf) return false;
  if (!Forecast.representedEventEffectiveBy(candidate, liveAsOf)) return false;
  if (openingDateOutflowFor(plan, historicalOpeningAsOf, candidate.id, candidate.date)) return true;
  const inLiveWindow = !!(historicalOpeningAsOf
    && candidate.date > historicalOpeningAsOf
    && candidate.date <= liveAsOf);
  // Same-date refresh has an empty (prior, live] window, but current-opening
  // posting proof must still resolve an unproven-income hold.
  const currentOpeningProof = candidate.date === liveAsOf;
  return inLiveWindow
    || currentOpeningProof
    || Forecast.carriedOnceJointCashOutflow(plan, candidate.id, candidate.date, liveAsOf)
    || Forecast.prepaidJointCashOutflow(plan, candidate.id, candidate.date, liveAsOf)
    || earlyIncomeReceipt(candidate, liveAsOf, plan);
}

// An identity-linked income receipt that posted on or before this live
// opening for a scheduled occurrence after it. Its cash is already in the
// observed balances, so the walk must not add it again. Fails closed: no
// posting date, or a posting after the opening, is not early-receipt proof.
function earlyIncomeReceipt(candidate, liveAsOf, plan) {
  if (!candidate || !liveAsOf) return false;
  const posted = candidate.postingDate || candidate.postedOn || null;
  if (!posted || posted > liveAsOf) return false;
  return Forecast.prepaidIncomeOccurrence(plan, candidate.id, candidate.date, liveAsOf);
}

function representedCandidatesFor(report, historicalOpeningAsOf, liveAsOf, plan) {
  return ((report && report.representedEventCandidates) || [])
    .map(candidate => O.classifyRepresentedCandidate(candidate, liveAsOf))
    .filter(candidate => representedCandidateAllowed(
      candidate, historicalOpeningAsOf, liveAsOf, plan));
}

function sortRepresented(a, b) {
  return String(a.date).localeCompare(String(b.date))
    || String(a.id).localeCompare(String(b.id));
}

function copyRepresented(row) {
  return { id: row.id, date: row.date,
    ...(Object.prototype.hasOwnProperty.call(row, 'effectiveAsOf')
      ? { effectiveAsOf: row.effectiveAsOf } : {}),
    ...(typeof row.postedOn === 'string' ? { postedOn: row.postedOn } : {}) };
}

function representedQualificationDate(row) {
  if (!row || !Object.prototype.hasOwnProperty.call(row, 'effectiveAsOf')) return null;
  return typeof row.effectiveAsOf === 'string' ? row.effectiveAsOf : null;
}

function copyNotRelied(row) {
  return {
    id: row.id,
    date: row.date,
    reason: row.reason,
    candidateCount: Number(row.candidateCount) > 0 ? Number(row.candidateCount) : 0,
  };
}

function mergeSameDayIncomeGuards(existing, rebuilt, representedKeys, liveAsOf) {
  const byKey = new Map();
  const take = (row, prefer) => {
    if (!row || !row.id || !row.date || row.date !== liveAsOf) return;
    const key = String(row.id) + '@' + String(row.date);
    if (representedKeys.has(key)) return;
    if (!prefer && byKey.has(key)) return;
    byKey.set(key, copyNotRelied(row));
  };
  for (const row of existing || []) take(row, false);
  for (const row of rebuilt || []) take(row, true);
  const out = Array.from(byKey.values());
  out.sort(sortRepresented);
  return out;
}

function preferRepresented(kept, incoming, liveAsOf) {
  const keptActive = Forecast.representedEventEffectiveBy(kept, liveAsOf);
  const incomingActive = Forecast.representedEventEffectiveBy(incoming, liveAsOf);
  if (incomingActive !== keptActive) return incomingActive ? incoming : kept;
  if (keptActive && incomingActive) {
    const keptFrom = representedQualificationDate(kept);
    const incomingFrom = representedQualificationDate(incoming);
    if (keptFrom == null) return kept;
    if (incomingFrom == null) return incoming;
    if (incomingFrom < keptFrom) return incoming;
  }
  return kept;
}

function mergeRepresented(existing, added, liveAsOf) {
  const byKey = new Map();
  for (const row of (existing || []).concat(added || [])) {
    if (!row || !row.id || !row.date) continue;
    const next = copyRepresented(row);
    const key = String(next.id) + '@' + String(next.date);
    const prev = byKey.get(key);
    byKey.set(key, prev ? preferRepresented(prev, next, liveAsOf) : next);
  }
  const out = Array.from(byKey.values());
  out.sort(sortRepresented);
  return out;
}

function refuseNonLiveRepresented(report, historicalOpeningAsOf, liveAsOf, plan) {
  const refused = [];
  for (const candidate of (report && report.representedEventCandidates) || []) {
    const classified = O.classifyRepresentedCandidate(candidate, liveAsOf);
    if (representedCandidateAllowed(classified, historicalOpeningAsOf, liveAsOf, plan)) continue;
    refused.push({
      locator: 'plan.opening.representedEvents',
      fact: 'posting',
      eventId: classified.id || null,
      evidenceDate: classified.date || null,
      reason: classified.date && historicalOpeningAsOf
        && classified.date <= historicalOpeningAsOf
        ? 'historical-opening-backfill'
        : 'not-live-as-of',
    });
  }
  return refused;
}

// Competing candidates for one occurrence, or one unassigned deposit
// spanning two possible paydays. Observed cash already holds the receipt.
function earlyIncomeAmbiguityGuards(report, liveAsOf, plan, representedKeys) {
  const out = [];
  const seen = new Set();
  const candidates = report?.sameDayInboundAmbiguity || [];
  for (const row of candidates.concat(report?.uncertainPaydays || [], report?.uncertainNextPayroll || [])) {
    if (!row || !row.id || !row.date || !(row.date > liveAsOf)) continue;
    // Only a credit already in the observed opening can be counted twice.
    if (!row.earliestPostingDate || !(row.earliestPostingDate <= liveAsOf)) continue;
    const key = String(row.id) + '@' + String(row.date);
    if (seen.has(key) || representedKeys.has(key)) continue;
    if (!Forecast.prepaidIncomeOccurrence(plan, row.id, row.date, liveAsOf)) continue;
    seen.add(key);
    out.push({ id: row.id, date: row.date, reason: 'early-inbound-ambiguous',
      candidateCount: Number(row.candidateCount) > 0 ? Number(row.candidateCount) : 0 });
  }
  out.sort(sortRepresented);
  return out;
}

// Owner rule 2 stands: a name-only bill payment (provider-observe nameOnlyBillPayments) does not settle its bill, so the
// occurrence is not named represented and stays unpaid. Its cash is nonetheless in the observed opening, so the walk is told
// not to take the same occurrence out of it again. Rebuilt from the current report every refresh; nothing is carried over.
function nameOnlyBillPaymentGuards(report, liveAsOf, representedKeys) {
  const out = [];
  const seen = new Set();
  for (const row of (report && report.nameOnlyBillPayments) || []) {
    if (!row || !row.id || !row.date || !(row.date <= liveAsOf) || !row.postingDate || !(row.postingDate <= liveAsOf)) continue;
    const key = String(row.id) + '@' + String(row.date);
    if (seen.has(key) || representedKeys.has(key)) continue;
    seen.add(key);
    out.push({ id: row.id, date: row.date, reason: 'bill-payment-in-opening' });
  }
  out.sort(sortRepresented);
  return out;
}

function sameDayInboundAmbiguityFor(report, event) {
  const rows = (report && report.sameDayInboundAmbiguity) || [];
  return rows.find(row => row && row.id === event.id && row.date === event.date) || null;
}

function applyLiveCutover(next, report, historicalOpeningAsOf) {
  const liveAsOf = liveAsOfFrom(report, historicalOpeningAsOf);
  if (!liveAsOf) fail('Live overlay is missing a household financial date.');
  const windowEvents = scheduledCashEventsIn(next.plan, historicalOpeningAsOf, liveAsOf)
    .slice()
    .sort((a, b) => String(a.date).localeCompare(String(b.date))
      || String(a.id).localeCompare(String(b.id)));
  // Same-date refresh: (historicalOpeningAsOf, liveAsOf] is empty, but
  // liveAsOf scheduled inbounds still sit on top of observed cash.
  const seenWindow = new Set(windowEvents.map(event =>
    String(event.id) + '@' + String(event.date)));
  for (const event of scheduledCashEventsOn(next.plan, liveAsOf)) {
    const key = String(event.id) + '@' + String(event.date);
    if (seenWindow.has(key)) continue;
    windowEvents.push(event);
    seenWindow.add(key);
  }
  // Scheduled outflows dated on the historical opening date itself: the
  // engine carries them as unresolved unless a posting names them.
  if (historicalOpeningAsOf) {
    for (const event of scheduledOutflowsOnOpeningDate(next.plan, historicalOpeningAsOf)) {
      const key = String(event.id) + '@' + String(event.date);
      if (seenWindow.has(key)) continue;
      windowEvents.push(event);
      seenWindow.add(key);
    }
  }
  const candidates = representedCandidatesFor(
    report, historicalOpeningAsOf, liveAsOf, next.plan);
  const represented = [];
  const notReliedUpon = [];
  for (const candidate of candidates) {
    if (Forecast.carriedOnceJointCashOutflow(
      next.plan, candidate.id, candidate.date, liveAsOf)
      || Forecast.prepaidJointCashOutflow(
        next.plan, candidate.id, candidate.date, liveAsOf)
      || earlyIncomeReceipt(candidate, liveAsOf, next.plan)) {
      represented.push({ id: candidate.id, date: Forecast.statementOccurrenceIdentity(next.plan, candidate.id, candidate.date), effectiveAsOf: liveAsOf,
        ...(earlyIncomeReceipt(candidate, liveAsOf, next.plan) ? { postedOn: candidate.postingDate } : {}) });
    }
  }
  for (const event of windowEvents) {
    const hit = candidates.find(candidate => candidate.id === event.id
      && candidate.date === event.date);
    if (hit) {
      represented.push({ id: event.id, date: event.scheduledDate || event.date, effectiveAsOf: liveAsOf });
      continue;
    }
    if (event.date !== liveAsOf || !sameDayUnrepresentedWouldDoubleCount(event)) continue;
    const ambiguous = sameDayInboundAmbiguityFor(report, event);
    notReliedUpon.push({
      id: event.id,
      date: event.date,
      reason: ambiguous ? 'same-day-inbound-ambiguous' : 'same-day-inbound-unproven',
      candidateCount: ambiguous && Number(ambiguous.candidateCount) > 0
        ? Number(ambiguous.candidateCount)
        : 0,
    });
  }
  const uniqueRepresented = mergeRepresented([], represented, liveAsOf);
  const advances = !!(historicalOpeningAsOf && liveAsOf > historicalOpeningAsOf);
  if (historicalOpeningAsOf && liveAsOf < historicalOpeningAsOf) {
    return {
      liveAsOf: historicalOpeningAsOf,
      representedEvents: mergeRepresented(
        (next.plan.opening && next.plan.opening.representedEvents) || [],
        [],
        historicalOpeningAsOf
      ),
      notReliedUponEvents: [],
      advanced: false,
    };
  }
  const existing = (next.plan.opening && next.plan.opening.representedEvents) || [];
  // Advancing as-of used to replace the opening list with identity
  // hits only. That dropped Dale-gated prepaid names the live packet
  // had not rediscovered (tdcc chequing TFR-TO C/C is not identity).
  // Keep existing names that still qualify for this liveAsOf; identity
  // candidates remain additive. Historical cash replay names still drop;
  // independently qualified minimum receipt knowledge is retained below.
  // Explicit deferred evidence stays attached but inactive; stripping
  // its effective date would turn it into an opening-date legacy assertion.
  // Duplicate id/date cannot let that inactive row shadow fresh applicable
  // proof, and a later live date cannot overwrite an earlier truthful one.
  // Minimum receipt knowledge survives its due date; replay eligibility still
  // belongs to Forecast. Preserve the original identity and earliest attached
  // opening of a legacy proof before replacing that opening with fresh stock.
  const durableExisting = existing.map(row => {
    const original = Forecast.cardMinimumReceiptIdentity(next.plan, row);
    return original && historicalOpeningAsOf ? { ...row, date: original,
      ...(!Object.prototype.hasOwnProperty.call(row, 'effectiveAsOf')
        ? { effectiveAsOf: historicalOpeningAsOf } : {}) } : row;
  });
  const keptExisting = advances
    ? durableExisting.filter(row => Forecast.cardMinimumReceiptIdentity(next.plan, row)
      || representedCandidateAllowed(
      row, historicalOpeningAsOf, liveAsOf, next.plan)
      || (row && Object.prototype.hasOwnProperty.call(row, 'effectiveAsOf')
        && !Forecast.representedEventEffectiveBy(row, liveAsOf)))
    : durableExisting;
  const nextRepresented = mergeRepresented(keptExisting, uniqueRepresented, liveAsOf);
  const representedKeys = new Set(nextRepresented.filter(row =>
    Forecast.representedEventEffectiveBy(row, liveAsOf)).map(row =>
    String(row.id) + '@' + String(row.date)));
  // Rebuild from occurrences still visible without prior holds, then
  // keep any same-day hold that applicable proof has not resolved.
  const nextNotRelied = mergeSameDayIncomeGuards(
    (next.plan.opening && next.plan.opening.notReliedUponEvents) || [],
    notReliedUpon,
    representedKeys,
    liveAsOf
  ).concat(earlyIncomeAmbiguityGuards(report, liveAsOf, next.plan, representedKeys))
    .concat(nameOnlyBillPaymentGuards(report, liveAsOf, representedKeys));
  const nextOpening = Object.assign({}, next.plan.opening || {}, {
    asOf: liveAsOf,
    representedEvents: nextRepresented,
    notReliedUponEvents: nextNotRelied,
  });
  if (advances) nextOpening.priorAsOf = historicalOpeningAsOf;
  next.plan.opening = nextOpening;
  if (!next.meta) next.meta = {};
  next.meta.asOf = liveAsOf;
  return {
    liveAsOf,
    representedEvents: nextOpening.representedEvents,
    notReliedUponEvents: nextOpening.notReliedUponEvents,
    advanced: advances,
  };
}

function recordedPaydaySnapshot(snap, periodStart) {
  if (!snap || !periodStart) return null;
  if (String(snap.periodStart) !== String(periodStart)) return null;
  if (String(snap.asOf) !== String(periodStart)) return null;
  if (typeof snap.opening === 'number') {
    return Number.isFinite(snap.opening) ? snap : null;
  }
  if (typeof snap.opening === 'string' && snap.opening.trim() !== '') {
    return Number.isFinite(Number(snap.opening)) ? snap : null;
  }
  return null;
}

// Incumbent live evidence for the opening-to-payday household-cash gap.
// currentPeriodActuals amounts stay Lunch Money signed (positive debit /
// outflow, negative credit / inflow). Forecast paydayGapCash movements
// are household-cash signed (in +, out −), so each posted household-cash
// debit is negated here. Account identity is preserved so Forecast can
// restrict the reconstructed spendable opening to the chequing-only pool;
// designated savings remains household-cash evidence, not ordinary spendable.
// A current-period window being paginated-complete
// is not gap completeness: that packet's claim is the current payday
// period, not "unscheduled pre-payday spend was zero." complete:true
// requires the observer-earned paydayGapComplete attestation plus a
// fetch-complete window that actually covers the gap.
function paydayGapCashFromReport(report, canonicalPlan, paydayDate) {
  const explicit = report && report.paydayGapCash;
  if (explicit && typeof explicit === 'object' && Array.isArray(explicit.movements)) {
    return explicit;
  }
  const packet = report && report.currentPeriodActuals;
  const window = (report && report.transactionWindow) || {};
  const openingAsOf = canonicalPlan && canonicalPlan.opening && canonicalPlan.opening.asOf;
  const coverageStart = (packet && packet.coverageStart) || window.startDate || null;
  const coverageThrough = (packet && packet.coverageThrough) || window.endDate || null;
  const empty = {
    complete: false,
    coverageStart,
    coverageThrough,
    movements: [],
  };
  if (!packet || !Array.isArray(packet.transactions) || !openingAsOf || !paydayDate) {
    return empty;
  }
  const windowComplete = window.complete === true
    && window.truncated !== true
    && window.hasMore !== true;
  const txCoverage = packet.transactionCoverage;
  const packetComplete = txCoverage !== 'truncated'
    && txCoverage !== 'incomplete'
    && !(txCoverage && typeof txCoverage === 'object'
      && (txCoverage.truncated === true || txCoverage.complete === false));
  const fromMorning = !Object.hasOwn(canonicalPlan.opening, 'cashReconstructionAnchor')
    && !!recordedPaydaySnapshot(canonicalPlan.opening.paydaySnapshot, openingAsOf);
  let coversGap = String(openingAsOf) === String(paydayDate);
  if (!coversGap) {
    const firstGapDay = fromMorning ? openingAsOf : Forecast.addDays(openingAsOf, 1);
    const lastGapDay = Forecast.addDays(paydayDate, -1);
    if (firstGapDay && lastGapDay && String(lastGapDay) < String(firstGapDay)) {
      coversGap = true;
    } else if (firstGapDay && lastGapDay && coverageStart && coverageThrough) {
      coversGap = String(coverageStart) <= String(firstGapDay)
        && String(coverageThrough) >= String(lastGapDay);
    }
  }
  const hasUnmapped = packet.transactions.some(tx => tx && tx.accountRole === 'unmapped');
  const movements = [];
  let amountsTrusted = true;
  let pendingGapUnproven = false;
  let splitGapUnproven = false;
  const withinGap = row => !!row?.date
    && (row.date > openingAsOf || (fromMorning && row.date === openingAsOf))
    && String(row.date) < String(paydayDate);
  for (const tx of packet.transactions) {
    if (!tx || !tx.date) continue;
    const inGap = withinGap(tx);
    if (tx.accountRole === 'household-cash'
      && tx.pending === true
      // A bill's pending copy (provider-observe pendingBillCopyIds) still
      // leaves the gap unproven, as it did before it was paired.
      && (tx.pendingPostedDuplicate !== true || tx.pendingBillCopy === true)
      && inGap) {
      pendingGapUnproven = true;
    }
    if (tx.pending === true) continue;
    if (tx.accountRole !== 'household-cash') continue;
    const debit = Number(tx.amount);
    if (!Number.isFinite(debit)) {
      amountsTrusted = false;
      break;
    }
    // The observer attests group cents, not which side of payday each
    // component belongs to. Do not publish an exact walk for a split that
    // straddles either boundary of this gap.
    if (tx.id != null && String(tx.id) && Forecast.classifyCurrentPeriodTransaction.skipSplitParent(tx, packet)) {
      const children = packet.transactions.filter(row => row?.parentId != null && String(row.parentId) === String(tx.id));
      if (inGap ? !children.every(row => withinGap(row) && row.pending !== true) : children.some(withinGap)) {
        splitGapUnproven = true;
      }
      if (inGap) continue;
    }
    const atlasAccountId = tx.atlasAccountId || tx.account || tx.accountId || null;
    const movement = {
      date: String(tx.date),
      amount: Math.round((-debit) * 100) / 100,
      accountRole: 'household-cash',
    };
    if (atlasAccountId) movement.atlasAccountId = String(atlasAccountId);
    movements.push(movement);
  }
  const gapAttested = packet.paydayGapComplete === true;
  return {
    complete: !!(gapAttested && windowComplete && packetComplete && coversGap
      && !hasUnmapped && amountsTrusted && !pendingGapUnproven && !splitGapUnproven),
    coverageStart,
    coverageThrough,
    movements,
  };
}

// Presence guard for the original opening's spendable rows. Scope follows
// Forecast.startingCashAmount; this does not calculate a cash amount.
function paydayOpeningCashKnown(plan) {
  const finite = value => typeof value === 'number' ? Number.isFinite(value)
    : typeof value === 'string' && value.trim() !== '' && Number.isFinite(Number(value));
  const cash = plan && plan.startingCash;
  // Forecast's opening gate is the one rule for an explicit breakdown (both
  // operating accounts exactly once, each known); this mirror never decides
  // it separately. The aggregate-only form additionally needs a recorded
  // amount: never Number(null/blank) -> zero.
  if (!cash || typeof cash !== 'object') return false;
  if (!Object.hasOwn(cash, 'breakdown')) return finite(cash.amount);
  return Forecast.openingCashState(plan).status === 'ready';
}

// Retain Forecast's payday-morning figure on the live clone. Use the
// pre-overlay dated plan, never the post-overlay live cash. An already
// matching snapshot stays frozen. A walk is retained only when
// Forecast can prove the opening-to-payday gap is cash-complete from
// incumbent live actuals / transaction-window evidence.
function retainPaydaySnapshot(next, canonicalPlan, liveAsOf, report) {
  if (!next || !next.plan || !canonicalPlan || !liveAsOf) return;
  const cycle = Forecast.spendingCycle(canonicalPlan, liveAsOf);
  if (!cycle || !cycle.start) return;
  const existing = recordedPaydaySnapshot(
    next.plan.opening && next.plan.opening.paydaySnapshot, cycle.start)
    || recordedPaydaySnapshot(
      canonicalPlan.opening && canonicalPlan.opening.paydaySnapshot, cycle.start);
  if (existing) {
    next.plan.opening = Object.assign({}, next.plan.opening || {}, {
      paydaySnapshot: {
        periodStart: String(existing.periodStart),
        asOf: String(existing.asOf),
        opening: Math.round(Number(existing.opening) * 100) / 100,
      },
    });
    return;
  }
  // Earn from recorded original cash, never Number(null/blank) -> zero.
  // A valid frozen snapshot above remains independently usable.
  if (!paydayOpeningCashKnown(canonicalPlan)) return;
  const snap = Forecast.establishPaydaySnapshot(canonicalPlan, cycle.start, {
    representedEvents: (next.plan.opening && next.plan.opening.representedEvents) || [],
    paydayGapCash: paydayGapCashFromReport(report, canonicalPlan, cycle.start),
  });
  if (!snap) return;
  next.plan.opening = Object.assign({}, next.plan.opening || {}, {
    paydaySnapshot: {
      periodStart: snap.periodStart,
      asOf: snap.asOf,
      opening: snap.opening,
    },
  });
}

function stampPaydayAccountObservation(next, obs, payday) {
  if (!next || !next.plan || !obs || !payday) return;
  if (String(obs.accountId) !== 'chequing-a') return;
  if (obs.temporalClaim !== 'posted-balance-observed-on-household-date') return;
  if (obs.isPaydayMorningOpening === true || obs.isPooledChequing === true) return;
  next.plan.opening = Object.assign({}, next.plan.opening || {}, {
    paydayAccountObservations: {
      periodStart: String(payday),
      asOf: String(payday),
      accounts: [{
        id: 'chequing-a',
        value: obs.value,
        evidenceDate: obs.evidenceDate,
        temporalClaim: obs.temporalClaim,
        source: obs.source,
      }],
    },
  });
}

// Retain account-specific posted-balance evidence for canonical chequing-a
// when the observation household date, or the pre-overlay canonical opening
// as-of, is the current Seaspan payday. Not a payday-morning opening, not
// pooled A+B, not a previous-observation store, and not a canonical write.
// A canonical plan.opening.paydayAccountObservations row, when already
// recorded by the earned persist write, is kept on the overlay clone.
function retainPaydayAccountObservations(next, canonicalPlan, liveAsOf, report) {
  if (!next || !next.plan || !canonicalPlan || !liveAsOf) return;
  const cycle = Forecast.spendingCycle(canonicalPlan, liveAsOf);
  if (!cycle || !cycle.start) return;
  const payday = cycle.start;
  const recorded = next.plan.opening && next.plan.opening.paydayAccountObservations;
  if (recorded) {
    const existing = Forecast.paydayBoundaryAccountObservation(
      next.plan, 'chequing-a', payday);
    if (existing) {
      stampPaydayAccountObservation(next, existing, payday);
      return;
    }
  }
  const obs = Forecast.paydayBoundaryAccountObservation(
    canonicalPlan, 'chequing-a', payday, {
      observedCash: collectObservedCash(report, liveAsOf),
    });
  if (!obs) return;
  stampPaydayAccountObservation(next, obs, payday);
}

// Immediately pre-payday chequing-a, walked on the pre-overlay plan
// before the same-day BILLS row is replaced. The cutoff is the day before
// payday: this stock does not include payday postings. Forecast counts a
// same-day chequing-a inflow only when it is positively labelled
// non-income. A refund category within 1% of planned payroll fails
// closed. A proven household transfer inside that window is still
// counted. One unlabelled inflow within 1% of planned payroll is the
// unrecognised deposit and is excluded. Any other inflow, and a retain
// with no transaction packet, fails closed.
// Forecast.prePaydayBillsAccountCash is the only walk. A null walk,
// including incomplete coverage of any gap day, stores nothing. The
// refreshed balance is not an input.
function retainPrePaydayBillsBase(next, canonicalPlan, liveAsOf, report) {
  if (!next || !next.plan || !canonicalPlan || !liveAsOf) return;
  const cycle = Forecast.spendingCycle(canonicalPlan, liveAsOf);
  if (!cycle || cycle.start !== liveAsOf) return;
  const payday = String(cycle.start);
  const openingAsOf = Forecast.financialDate(
    canonicalPlan.opening && canonicalPlan.opening.asOf);
  if (!openingAsOf || !(openingAsOf < payday)) return;
  const through = Forecast.addDays(payday, -1);
  if (!through || through < openingAsOf) return;
  const amount = Forecast.prePaydayBillsAccountCash(canonicalPlan, payday, {
    currentPeriodActuals: (report && report.currentPeriodActuals) || null,
  });
  if (amount == null || !Number.isFinite(Number(amount))) return;
  next.plan.opening = Object.assign({}, next.plan.opening || {}, {
    prePaydayBillsBase: {
      payday,
      accountId: 'chequing-a',
      amount: round2(amount),
      fromAsOf: openingAsOf,
      through,
      coverageComplete: true,
      source: 'dated-opening-walk',
    },
  });
}

function collectObservedCash(report, liveAsOf, laggedBillsDate, plan) {
  const accounts = [];
  if (!report || !liveAsOf) {
    return { complete: false, asOf: liveAsOf || null, accounts };
  }
  for (const id of POSTED_CASH) {
    const locator = `cash:${id}`;
    const rows = postedRowsForLocator(report, locator);
    const fresh = rows.find(row =>
      trustworthyNumeric(row) && liveEvidenceDate(row) === liveAsOf);
    if (!fresh) continue;
    accounts.push({
      id,
      value: round2(fresh.evidenceValue),
      evidenceDate: liveEvidenceDate(fresh),
    });
  }
  // #2550: a qualified previous-day reading is display-only. Agreeing rows
  // can attest one value. Conflicting rows cannot attest either value.
  const billsValues = new Set();
  const planRows = laggedBillsDate ? (plan?.startingCash?.breakdown || []).filter(row => row?.id === 'chequing-a') : [];
  const plannedBills = planRows.length === 1 && Number.isFinite(planRows[0].value) && planRows[0].unknown !== true
    ? round2(planRows[0].value) : null;
  if (laggedBillsDate && plannedBills != null && !accounts.some(row => row.id === 'chequing-a')) {
    for (const row of postedRowsForLocator(report, 'cash:chequing-a')) {
      if (trustworthyNumeric(row) && liveEvidenceDate(row) === laggedBillsDate) {
        billsValues.add(Number(row.evidenceValue));
      }
    }
  }
  return {
    ...(billsValues.size === 1 && round2(billsValues.values().next().value) === plannedBills
      ? { lastBills: { value: plannedBills, evidenceDate: laggedBillsDate } } : {}),
    complete: accounts.some(row => row.id === 'chequing-a')
      && accounts.some(row => row.id === 'chequing-b'),
    asOf: liveAsOf,
    accounts,
  };
}

function operatingPlanFromOverlay(applied, historicalOpeningAsOf, liveAsOf) {
  if (applied === true) return OPERATING_PLAN_LIVE;
  // Observation household date, never wall-clock. A later observed date
  // means the unadvanced opening is not the current operating plan.
  if (historicalOpeningAsOf && liveAsOf && liveAsOf > historicalOpeningAsOf) {
    return OPERATING_PLAN_UNAVAILABLE;
  }
  return OPERATING_PLAN_DATED;
}

function operatingPlanNoteFor(status) {
  return status === OPERATING_PLAN_UNAVAILABLE
    ? OPERATING_PLAN_UNAVAILABLE_NOTE
    : null;
}

// Receipt-only identity for Other income (display only). Present on the overlay only as this exact closed shape: a list of
// {id, name?, note?}, one entry per id, text bounded like the observer's own display fields. Anything else is dropped whole,
// so a malformed list can only mean no names on the page, never a throw. It is not part of currentPeriodActuals, so the
// assistant packet, the figures snapshot and the generic transaction payload never read it, and a saved picture strips it.
const RECEIPT_IDENTITY_MAX = 200;
const RECEIPT_IDENTITY_TEXT_MAX = 61;
function otherIncomeReceiptsOrNull(list) {
  if (!Array.isArray(list) || !list.length || list.length > RECEIPT_IDENTITY_MAX) return null;
  const seen = new Set();
  const text = value => typeof value === 'string' && value.length > 0 && Array.from(value).length <= RECEIPT_IDENTITY_TEXT_MAX
    && !/[\u0000-\u001f\u007f]/.test(value) && value === value.trim();
  const out = [];
  for (const entry of list) {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) return null;
    if (Object.keys(entry).some(key => !['id', 'name', 'note'].includes(key))) return null;
    if (typeof entry.id !== 'string' || !entry.id || entry.id.length > 64 || seen.has(entry.id)) return null;
    if (entry.name !== undefined && !text(entry.name)) return null;
    if (entry.note !== undefined && !text(entry.note)) return null;
    if (entry.name === undefined && entry.note === undefined) return null;
    seen.add(entry.id);
    out.push({ id: entry.id, ...(entry.name !== undefined ? { name: entry.name } : {}), ...(entry.note !== undefined ? { note: entry.note } : {}) });
  }
  return out;
}
// The observer's receipt list is only a CANDIDATE list (it names every eligible credit, counted or not). Before the served
// document exists it is intersected with what Forecast publishes as the current period's counted, uniquely joined receipts,
// so no held, unmatched, duplicated or uncounted candidate's text reaches any delivered payload. Nothing eligible, or any
// failure, leaves no identity at all. It reads the one Forecast evaluation the refresh already runs (the operating answer
// behind the refresh-trust packet); it never adds an evaluation. Retained and withheld views never carry it.
function scopeOtherIncomeReceipts(next, advice) {
  const overlay = next && next.liveOverlay;
  if (!overlay || !Object.hasOwn(overlay, 'otherIncomeReceipts')) return;
  let scoped = [], finished = [];
  try {
    if (advice && overlay.applied === true && !overlay.retainedRefresh && Array.isArray(overlay.otherIncomeReceipts)) {
      scoped = Forecast.otherIncomeReceiptScope(advice, overlay.otherIncomeReceipts) || [];
      finished = Forecast.otherIncomeReceiptScope(advice, overlay.otherIncomeReceipts, true) || [];
    }
  } catch (_) { scoped = finished = []; }
  // The receipts of the finished periods, for the page's list alone: no question to Forecast holds them (budgetRecommendInputs),
  // so an answer prepared for the page stays the answer.
  const earlier = otherIncomeReceiptsOrNull(finished);
  if (earlier) overlay.finishedIncomeReceipts = earlier;
  const checked = otherIncomeReceiptsOrNull(scoped);
  if (checked) overlay.otherIncomeReceipts = checked; else delete overlay.otherIncomeReceipts;
}
function overlayMeta(opts) {
  const salaryMatcherDiagnostic = SalaryDiagnostic.project(opts.observationReceipt?.salaryMatcherDiagnostic);
  const operatingPlan = opts.operatingPlan
    || operatingPlanFromOverlay(
      opts.applied === true,
      opts.historicalOpeningAsOf,
      opts.observedAsOf || opts.effectiveAsOf
    );
  return {
    schema: SCHEMA,
    writesCanonicalState: false,
    productionWrite: false,
    unattended: false,
    applied: opts.applied === true,
    historicalOpeningAsOf: opts.historicalOpeningAsOf || null,
    effectiveAsOf: opts.effectiveAsOf || null,
    observedAsOf: opts.observedAsOf || null,
    representedEvents: opts.representedEvents || [],
    notReliedUponEvents: opts.notReliedUponEvents || [],
    overlays: opts.overlays || [],
    refused: opts.refused || [],
    source: 'provider-observe:lunchmoney',
    note: opts.note || 'In-memory overlay for today\'s live plan. Dated openings and snapshots are unchanged.',
    reason: opts.reason || null,
    operatingPlan,
    operatingPlanNote: opts.operatingPlanNote !== undefined
      ? opts.operatingPlanNote
      : operatingPlanNoteFor(operatingPlan),
    currentPeriodActuals: opts.currentPeriodActuals || null,
    ...(opts.paydayViewAsOf ? { paydayViewAsOf: opts.paydayViewAsOf } : {}),
    ...(opts.billPaymentHistory ? { billPaymentHistory: opts.billPaymentHistory } : {}),
    ...(opts.otherIncomeReceipts ? { otherIncomeReceipts: opts.otherIncomeReceipts } : {}),
    observedCash: opts.observedCash || null,
    fetchedAt: opts.fetchedAt || null,
    observedAt: opts.observedAt || opts.fetchedAt || null,
    ...(salaryMatcherDiagnostic ? { observationReceipt: { salaryMatcherDiagnostic } } : {}),
  };
}

// C5 follow-up: the Bills (chequing-a) opening row may carry the owner's
// estimate (confidence 'estimated') from before the bank feed returned the
// account. The stale estimate tag is removed only when the row now HOLDS a
// fresh, trustworthy provider balance: evidence for cash:chequing-a dated this
// refresh (the predicate assertFreshLivePacket uses) whose value equals the
// row's value after the overlay. That covers an applied CHANGE and a MATCH,
// and never a fresh CHANGE the overlay refused (the row would still hold the
// estimate). Otherwise the tag is kept and Forecast keeps publishing an
// estimate (C5).
function clearObservedBillsEstimate(next, report, liveAsOf) {
  const row = cashRow(next, 'chequing-a');
  if (!row || row.confidence !== 'estimated' || !liveAsOf) return;
  const value = Number(row.value);
  if (!isFinite(value)) return;
  const observed = postedRowsForLocator(report, 'cash:chequing-a').some(evidence => (
    trustworthyNumeric(evidence) && liveEvidenceDate(evidence) === liveAsOf
      && near(round2(evidence.evidenceValue), round2(value))
  ));
  if (observed) delete row.confidence;
}

// Rule 17 (#1832): a bill's amountFixed comes only from a Dale-confirmed
// recurring item, never a hand mark and never its payment history -- matching
// history never makes a bill fixed. No such record exists, so the derivation
// (provider-observe derivedAmountFixedBills) names no bill. Every served bill
// loses any amountFixed it carried, then a bill the derivation names gets
// amountFixed: true. Without a complete history read, no bill is fixed.
function applyDerivedAmountFixed(plan, report) {
  const derived = report && report.derivedAmountFixed;
  const complete = derived && derived.status === 'complete';
  const fixed = new Set(complete && Array.isArray(derived.billIds) ? derived.billIds : []);
  for (const bill of (plan && plan.bills) || []) {
    if (!bill) continue;
    delete bill.amountFixed;
    if (fixed.has(bill.id)) bill.amountFixed = true;
  }
  // Obligations too (lead ruling on #1355: the mortgage), from the same derivation.
  const fixedObligations = new Set(complete && Array.isArray(derived.obligationIds) ? derived.obligationIds : []);
  for (const obligation of (plan && plan.obligations) || []) {
    if (!obligation) continue;
    delete obligation.amountFixed;
    if (fixedObligations.has(obligation.id)) obligation.amountFixed = true;
  }
}

// The Lunch Money name of each mapped debt account (owner decision, Dale,
// 2026-11-20; Grok Bot, rule 17: the ledger is the one home for names). It is
// matched by the account map's provider account id only, never by a name, and
// served as debt.ledgerName for the page's labels. It is a label: no figure
// reads it. A debt with no mapped account, or two mapped accounts with
// different names, gets none, and the page keeps its own label.
function applyLedgerNames(debts, report) {
  const names = new Map();
  for (const entry of (report && Array.isArray(report.mapped) ? report.mapped : [])) {
    if (!entry || entry.collection !== 'debts' || typeof entry.atlasId !== 'string' || !entry.atlasId) continue;
    const name = typeof entry.ledgerName === 'string' && entry.ledgerName.trim() ? entry.ledgerName.trim() : null;
    if (!names.has(entry.atlasId)) names.set(entry.atlasId, name);
    else if (names.get(entry.atlasId) !== name) names.set(entry.atlasId, null);
  }
  for (const debt of debts || []) {
    if (!debt || typeof debt !== 'object') continue;
    delete debt.ledgerName;
    const name = names.get(debt.id);
    if (name) debt.ledgerName = name;
  }
}

function overlayLiveState(input) {
  const data = input && input.data;
  if (!data || !data.plan || !Array.isArray(data.debts)) fail('Canonical data is missing plan or debts.');
  const report = input.report;
  if (!report) fail('Observation report is required.');
  if (report.writesCanonicalState !== false) fail('Observer must declare writesCanonicalState false.');
  const historicalOpeningAsOf = (data.plan.opening && data.plan.opening.asOf)
    || (data.meta && data.meta.asOf) || null;
  const liveAsOf = liveAsOfFrom(report, historicalOpeningAsOf);
  const { proposed, refused } = proposeOverlay(report, historicalOpeningAsOf, liveAsOf);
  const postingRefused = refuseNonLiveRepresented(
    report, historicalOpeningAsOf, liveAsOf, data.plan);
  let laggingCash = [];
  if (historicalOpeningAsOf && liveAsOf && liveAsOf > historicalOpeningAsOf) {
    laggingCash = assertFreshLivePacket(data, report, liveAsOf);
  } else if (historicalOpeningAsOf && liveAsOf && liveAsOf === historicalOpeningAsOf) {
    // A period-close capture records the period that just ended: a balance
    // dated its closing day is current for that close.
    const closingDay = typeof input.closingDay === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(input.closingDay)
      && input.closingDay < liveAsOf ? input.closingDay : null;
    assertSameDayCashFresh(data, report, liveAsOf, closingDay || liveAsOf);
  }
  const next = clone(data);
  applyLedgerNames(next.debts, report);
  // Replace, never accumulate, provider-category confirmation on each refresh.
  // It is independent of durable owner-confirmed opening receipts/policy.
  next.plan.cardMinimumCategoryEvidence = clone(report.cardMinimumCategoryEvidence
    || { source: 'lunchmoney-minimum-category', asOf: liveAsOf, payments: [] });
  if (Forecast.savingsEarmarksState(data.plan, liveAsOf).status !== 'setup-unknown') next.plan.savingsPoolObservation = report.savingsPools || { asOf: liveAsOf, accounts: [] };
  // S2 (#821 6956651970): a reviewed Lunch Money recurring item's day for
  // the bill it identifies, served plan only (data.json is never written).
  // Cadence too (owner decision, Dale 2026-11-18): the item's frequency and
  // phase fields lead, and an ended item's end date stops the bill (lastDue).
  // Amount, firstDue and the amount tag stay the plan's; with no schedule
  // the plan's own cadence and day stand. Linked fallbacks carry their own date evidence below.
  const scheduledBills = new Set();
  const bills = next.plan.bills || [];
  // E1: a card minimum or the HELOC cash leg takes its day from its reviewed
  // item (cutover kept in timingBefore / cashTimingBefore); no tag changes.
  const scheduledObligations = new Map();
  const obligations = next.plan.obligations || [];
  for (const schedule of Array.isArray(report.recurringBillSchedules) ? report.recurringBillSchedules : []) {
    if (!schedule.obligationId || !schedule.fields) continue;
    const i = obligations.findIndex(row => row && row.id === schedule.obligationId);
    if (i < 0 || scheduledObligations.has(schedule.obligationId)) continue;
    obligations[i] = O.applyRecurringObligationSchedule(obligations[i], schedule);
    scheduledObligations.set(schedule.obligationId, schedule.kind);
  }
  for (const schedule of Array.isArray(report.recurringBillSchedules) ? report.recurringBillSchedules : []) {
    if (!schedule.billId) continue;
    const i = bills.findIndex(row => row && row.id === schedule.billId);
    if (i < 0 || !schedule.timing || bills[i].frequency === 'once' || scheduledBills.has(bills[i].id)) continue;
    bills[i] = O.applyRecurringSchedule(bills[i], schedule);
    scheduledBills.add(bills[i].id);
  }
  applyDerivedAmountFixed(next.plan, report);
  const cutover = applyLiveCutover(next, report, historicalOpeningAsOf);
  // Rebuild from fresh evidence. Absence on a later fetch is not proof that
  // a previously observed receipt funds an additional future occurrence.
  // Retain unresolved future names until their native date is reached; the
  // incumbent same-day recognition guards then own that day's cash treatment.
  const priorIncome = Forecast.incomeReconciliationState(data.plan, historicalOpeningAsOf);
  delete next.plan.opening.incomeReconciliation;
  if (report.incomeReconciliation?.asOf === cutover.liveAsOf
      && (report.incomeReconciliation.status !== 'ready' || report.incomeReconciliation.issues?.length)) {
    next.plan.opening.incomeReconciliation = clone(report.incomeReconciliation);
  }
  const retainedIncome = priorIncome.issues.filter(row => row.date > cutover.liveAsOf);
  if (retainedIncome.length) {
    const issues = (next.plan.opening.incomeReconciliation?.issues || []).concat(retainedIncome);
    next.plan.opening.incomeReconciliation = { asOf: cutover.liveAsOf, status: 'unavailable',
      issues: issues.filter((row, i) => issues.findIndex(other => other.id === row.id && other.date === row.date) === i) };
  }
  retainPaydaySnapshot(next, data.plan, cutover.liveAsOf || liveAsOf, report);
  retainPaydayAccountObservations(next, data.plan, cutover.liveAsOf || liveAsOf, report);
  retainPrePaydayBillsBase(next, data.plan, cutover.liveAsOf || liveAsOf, report);
  for (const change of proposed) {
    if (change.field === 'pending') applyPendingOverlay(next, change);
    else applyPostedOverlay(next, change);
  }
  stampCardBalanceDates(next, report, proposed, historicalOpeningAsOf, cutover.liveAsOf || liveAsOf);
  stampCashBalanceDates(next, report, proposed, cutover.liveAsOf || liveAsOf);
  markUnknownPending(next, report, cutover.liveAsOf || liveAsOf, data, historicalOpeningAsOf);
  clearObservedBillsEstimate(next, report, liveAsOf);
  assertOwnerPolicyUntouched(data, next, scheduledBills, scheduledObligations);
  // A refused or missing review supplies no date. Keep the canonical timing and its pre-link history;
  // after the recorded link date Forecast can publish only estimated timing for this occurrence.
  // Rebuild this observation's fallback provenance even when the previous served plan is reused.
  for (const bill of bills) if (bill) delete bill.dateFallbackFrom;
  for (const fallback of Array.isArray(report.recurringBillDateFallbacks) ? report.recurringBillDateFallbacks : []) {
    if (!fallback?.fallbackFrom) continue;
    const i = bills.findIndex(row => row && row.id === fallback.billId);
    if (i >= 0 && !scheduledBills.has(fallback.billId)) {
      const timed = O.applyRecurringSchedule(bills[i], fallback);
      if (timed !== bills[i]) bills[i] = { ...timed, dateFallbackFrom: fallback.fallbackFrom };
    }
  }
  // Amounts from Lunch Money (owner, Dale 2026-11-21): a scheduled bill takes its reviewed item's amount, applied
  // after the owner-policy guard as the budget targets are (derived input, served plan only).
  for (const schedule of Array.isArray(report.recurringBillSchedules) ? report.recurringBillSchedules : []) {
    if (!schedule.billId || !scheduledBills.has(schedule.billId)) continue;
    const i = bills.findIndex(row => row && row.id === schedule.billId);
    if (i >= 0) bills[i] = O.applyRecurringAmount(bills[i], schedule);
  }
  // CORE1-r4 R9 (B5a): a reviewed Lunch Money item's own bill (provider-observe recurringItemBillsFrom), served plan only,
  // after the owner-policy guard (data.json is never written). Added, never replacing: a bill whose id or name the plan
  // already has is skipped. Only the fields the Bills row needs.
  const BILL_FIELDS = ['id', 'label', 'account', 'payingAccount', 'amount', 'frequency', 'day', 'month', 'anchor', 'firstDue', 'confidence'];
  const nameOf = s => (typeof s === 'string' ? s.trim().replace(/\s+/g, ' ').toLowerCase() : '');
  for (const bill of Array.isArray(report.recurringItemBills) ? report.recurringItemBills : []) {
    if (!bill || typeof bill.id !== 'string' || !/^lm-recurring-[0-9a-f]{12}$/.test(bill.id) || !next.plan.bills
      || bills.some(row => row && (row.id === bill.id || (nameOf(row.label) && nameOf(row.label) === nameOf(bill.label))))) continue;
    bills.push(Object.fromEntries(BILL_FIELDS.filter(key => Object.hasOwn(bill, key)).map(key => [key, bill[key]])));
  }
  // Budget targets from Lunch Money budgets (owner decision #821, 2026-11-18).
  // Forecast derives the dated targets; a row Lunch Money does not resolve
  // keeps its plan target. Applied after the owner-policy guard, which checks
  // the overlay against the canonical plan, not this derived input.
  next.plan = Forecast.withLunchMoneyBudgets(next.plan,
    report.currentPeriodActuals && report.currentPeriodActuals.lunchMoneyBudgets, cutover.liveAsOf || liveAsOf);
  // The opening write rule (lead ruling, option B), judged by Forecast's
  // opening gate, never by the numeric seed: an overlay that takes a
  // complete opening to incomplete is refused; one that leaves an
  // already-incomplete opening incomplete applies and reads no starting
  // cash (Forecast publishes none); a complete result must be consumable.
  const openingReady = plan => Forecast.openingCashState(plan).status === 'ready';
  const overlaidReady = openingReady(next.plan);
  if (openingReady(data.plan) && !overlaidReady) {
    fail('The overlay would leave the opening cash incomplete: a household chequing opening balance known before is missing, duplicated or unknown after it.');
  }
  if (overlaidReady) {
    const cash = Forecast.startingCashAmount(next.plan);
    if (typeof cash !== 'number' || !Number.isFinite(cash)) fail('Forecast cannot consume the overlaid starting cash.');
  }
  // #1714 / Atlas, #2196 blocker 1: the lagging account's dated balance may
  // still hold money that a transfer already moved into the account that
  // read today, so adding the two counts that money twice. Its balance is
  // therefore unknown for the new day (its date stays, so the item still
  // shows to confirm): Forecast's own unknown-opening rule then withholds
  // the combined spendable cash and every figure built on it, in the served
  // page and in any retained picture, while figures that do not depend on the
  // cash total keep printing. Applied after the opening write rule above,
  // which guards every other overlay.
  // The marker carries the PROVIDER's qualified reading date (never a date for the canonical
  // row, which keeps whatever date it had, dated or not), so the lag proof does not depend on it.
  for (const lag of laggingCash) {
    const row = cashRow(next, lag.id);
    if (row) { row.value = null; row.laggedBehind = true; row.laggedEvidenceDate = lag.evidenceDate; }
  }
  const allRefused = refused.concat(postingRefused).sort((a, b) =>
    String(a.locator || a.reason).localeCompare(String(b.locator || b.reason))
    || String(a.reason).localeCompare(String(b.reason)));
  next.liveOverlay = overlayMeta({
    applied: true,
    operatingPlan: Forecast.incomeReconciliationState(next.plan, cutover.liveAsOf).status === 'unavailable'
      ? OPERATING_PLAN_UNAVAILABLE : undefined,
    operatingPlanNote: Forecast.incomeReconciliationState(next.plan, cutover.liveAsOf).reason || undefined,
    historicalOpeningAsOf,
    effectiveAsOf: cutover.liveAsOf,
    observedAsOf: liveAsOf || historicalOpeningAsOf,
    representedEvents: cutover.representedEvents,
    notReliedUponEvents: cutover.notReliedUponEvents || [],
    overlays: proposed.map(row => ({
      locator: row.locator,
      field: row.field,
      currentValue: row.currentValue,
      proposedValue: row.proposedValue,
      evidenceDate: row.evidenceDate,
      reason: row.reason,
    })),
    refused: allRefused.map(row => ({
      locator: row.locator || null,
      fact: row.fact || null,
      reason: row.reason,
      evidenceDate: row.evidenceDate || null,
    })),
    currentPeriodActuals: report.currentPeriodActuals || null,
    otherIncomeReceipts: otherIncomeReceiptsOrNull(report.otherIncomeReceipts),
    paydayViewAsOf: input.paydayViewAsOf,
    // The bill sheet's "Last 6 months" series (Dale, 2026-11-18): present only
    // when the history read was asked for (server live, CLI --live).
    ...(report.billPaymentHistory ? { billPaymentHistory: ObservationMemory.billPaymentHistory(report.billPaymentHistory) } : {}),
    observationReceipt: report.observationReceipt,
    observedCash: collectObservedCash(report, liveAsOf || cutover.liveAsOf,
      laggingCash.find(row => row.id === 'chequing-a')?.evidenceDate,
      data.plan),
    fetchedAt: report.fetchedAt || null,
    observedAt: report.fetchedAt || null,
  });
  if (!C.identityProofLooksSanitized(next.liveOverlay)
    || !O.identityProofLooksSanitized(next.liveOverlay)) {
    fail('Live overlay metadata is not sanitized.');
  }
  if (next.liveOverlay.currentPeriodActuals
    && !actualsPacketLooksSanitized(next.liveOverlay.currentPeriodActuals)) {
    fail('Current-period actuals packet is not sanitized.');
  }
  let evaluatedAdvice = null;
  RT.attachTo(next, { report, canonical: data, operatingEvaluation: input.operatingEvaluation, onAdvice: advice => { evaluatedAdvice = advice; } });
  if (!RT.looksSanitized(next.refreshTrust)) fail('Refresh-trust packet is not sanitized.');
  scopeOtherIncomeReceipts(next, evaluatedAdvice);
  return {
    data: next,
    overlays: proposed,
    refused: allRefused,
    writesCanonicalState: false,
    historicalOpeningAsOf,
    effectiveAsOf: cutover.liveAsOf,
  };
}

function observeInput(opts) {
  const identity = opts.identity || (
    fs.existsSync(opts.identityPath || DEFAULT_IDENTITY)
      ? loadJson(opts.identityPath || DEFAULT_IDENTITY)
      : { rules: [], billPaymentPayees: [] }
  );
  return {
    provider: 'lunchmoney',
    payload: opts.payload,
    accountMap: opts.accountMap,
    data: opts.data,
    identity,
    fetchedAt: opts.payload && opts.payload.fetchedAt,
    priorPostedBillReceipts: opts.priorPostedBillReceipts,
  };
}

// The plain observation (ledger-edit effects proof, simulator replay, period-close writers, the CLI). It judges the
// reading by the one rule (`judgeReading`, #1718) and throws the incumbent refusal when nothing qualifies. The
// period-history captures say so (`periodCapture`): a capture takes the previous-day view only as the close itself
// (`previousDayClosing` with its `closingDay`, #1776). A correction and an opening keep their incumbent refusal; how an
// opening is dated from a previous-day balance is #1718 item 6, not this rule.
function fromObservation(opts, { previousDayClosing = false, periodCapture = false } = {}) {
  const input = observeInput(opts);
  const report = O.observe({ ...input,
    ...(opts && Object.hasOwn(opts, 'provedPayerReceipts') ? { provedPayerReceipts: opts.provedPayerReceipts } : {}) });
  const judged = judgeReading(opts.data, opts.payload, opts.accountMap, report, {
    provedPayerReceipts: opts.provedPayerReceipts, postedBillReceipts: opts.priorPostedBillReceipts,
    identity: input.identity, closingDay: opts.closingDay,
    previousDay: periodCapture ? !!(previousDayClosing && opts.closingDay) : !opts.closingDay });
  if (judged.error) throw judged.error;
  const { cashEvidence, error, ...overlaid } = judged;
  return overlaid;
}

function forecastFrom(data, opts) {
  const plan = data && data.plan;
  const operatingAnswer = OA.fromRefreshedState(data, Object.assign({
    mode: 'live-overlay',
    writesCanonicalState: false,
  }, opts || {}));
  const asOf = operatingAnswer.asOf;
  if (!plan || !asOf) fail('Overlaid data is missing a Forecast opening.');
  const used = Forecast.utilisation(data.debts, data.revolvingExtra, plan);
  const permission = operatingAnswer.currentSpendingPermission || {};
  const limits = operatingAnswer.limitations || {};
  return {
    asOf,
    // Published spendable figure: null (Unknown) for an unknown chequing row.
    startingCash: Forecast.spendableHouseholdCash(plan),
    weekly: permission.weekly,
    mode: operatingAnswer.recommendMode || permission.mode,
    utilisation: {
      totalAvailable: used.totalAvailable,
      totalPending: used.totalPending,
      overLimitCount: used.overLimitCount,
    },
    writesCanonicalState: false,
    currentPeriod: {
      mode: permission.mode,
      remainingClaim: limits.remainingClaim,
      nextPayday: permission.nextPayday,
      noMovementToday: permission.noMovementToday,
      coverage: limits.coverage,
    },
    operatingAnswer,
  };
}

// A failed provider account connection is already a sanitized, per-account
// observation (not a missing clock or an old balance). Keep only uniquely
// mapped credit identities for the existing display marker. No transaction,
// balance, raw provider status, or permission to spend crosses this path.
const creditConnectionId = id => typeof id === 'string' && /^[a-zA-Z][a-zA-Z0-9_-]{0,63}$/.test(id);
function failedCreditConnections(report) {
  const rows = report?.currentPeriodActuals?.syncEvidence;
  if (!Array.isArray(rows)) return [];
  return rows.filter(row => ['revolving-credit', 'heloc'].includes(row?.role)
    && row.syncEvidence === 'failed' && row.reason === 'sync-status-failure' && row.fields?.status === true
    && creditConnectionId(row.id) && rows.filter(other => other?.id === row.id).length === 1)
    .map(row => row.id);
}

function failedOverlay(canonical, reason, extra) {
  const sanitized = sanitizeLiveFailureReason(reason);
  if (extra?.quiet !== true) logLiveFailure(sanitized);
  const next = clone(canonical);
  if (next.plan) delete next.plan.cardMinimumCategoryEvidence;
  if (next.plan) applyDerivedAmountFixed(next.plan, null);
  const historicalOpeningAsOf = (canonical.plan && canonical.plan.opening && canonical.plan.opening.asOf)
    || (canonical.meta && canonical.meta.asOf) || null;
  const report = extra && extra.report;
  const cashReport = extra?.withholdCashEvidence ? null : report;
  const liveAsOf = report ? liveAsOfFrom(report, historicalOpeningAsOf) : null;
  if (Forecast.savingsEarmarksState(canonical.plan, liveAsOf).status !== 'setup-unknown') {
    next.plan.savingsPoolObservation = report && report.savingsPools || { asOf: liveAsOf, accounts: [] };
  }
  const operatingPlan = operatingPlanFromOverlay(false, historicalOpeningAsOf, liveAsOf);
  next.liveOverlay = overlayMeta({
    applied: false,
    historicalOpeningAsOf,
    effectiveAsOf: null,
    observedAsOf: liveAsOf,
    representedEvents: [],
    notReliedUponEvents: [],
    overlays: [],
    refused: [],
    reason: sanitized,
    operatingPlan,
    operatingPlanNote: operatingPlanNoteFor(operatingPlan),
    note: operatingPlan === OPERATING_PLAN_UNAVAILABLE
      ? 'Live overlay failed closed. Current plan unavailable; dated opening is stale.'
      : 'Live overlay failed closed. Dated opening is unchanged.',
    observedCash: cashReport ? collectObservedCash(cashReport, liveAsOf) : null,
    observationReceipt: report?.observationReceipt,
    fetchedAt: report && report.fetchedAt || null,
    observedAt: report && report.fetchedAt || null,
  });
  // A failed opening has no transaction packet. Its own checked connection
  // identities are harmless display evidence, even with all figures held.
  const failedCredits = failedCreditConnections(report);
  if (failedCredits.length) next.liveOverlay.failedCreditConnections = failedCredits;
  RT.attachTo(next, {
    canonical,
    report: extra && extra.report,
    cashEvidenceRefusal: extra && extra.cashEvidenceRefusal,
    operatingEvaluation: extra && extra.operatingEvaluation,
  });
  if (cashReport) {
    retainPaydayAccountObservations(next, canonical.plan, liveAsOf, cashReport);
  }
  return next;
}

function livePostedHistoryDays(canonical, now, identity, accountMap) {
  return O.postedHistoryDaysForCarriedSettlement({
    now,
    plan: canonical && canonical.plan,
    debts: canonical && canonical.debts,
    identity: identity || loadIdentity(),
    savingsLinks: accountMap && accountMap.savingsLinks && accountMap.savingsLinks.links,
  });
}

function loadIdentity() {
  if (!fs.existsSync(DEFAULT_IDENTITY)) return { rules: [], billPaymentPayees: [] };
  return loadJson(DEFAULT_IDENTITY);
}

function fixturePathsFromEnv(env) {
  const fixture = (env && env.ATLAS_LIVE_OVERLAY_FIXTURE)
    || process.env.ATLAS_LIVE_OVERLAY_FIXTURE;
  const mapPath = (env && env.ATLAS_LIVE_OVERLAY_MAP)
    || process.env.ATLAS_LIVE_OVERLAY_MAP
    || O.FIXTURE_MAP;
  return { fixture, mapPath };
}

function observeForOverlay(canonical, payload, accountMap, onCoverageDiagnostic, priorPostedBillReceipts, provedPayerReceipts,
  identity = loadIdentity(), pendingListAcquiredAt) {
  return O.observe({ ...observeInput({
    data: canonical,
    payload,
    accountMap,
    identity,
    priorPostedBillReceipts,
  }), onCoverageDiagnostic, pendingListAcquiredAt,
    // Explicit server list only. A field on the provider payload is not proof.
    ...(provedPayerReceipts !== undefined ? { provedPayerReceipts } : {}) });
}

function observeForSettlementAcquisition(canonical, payload, accountMap, priorPostedBillReceipts) {
  return O.observeWithSettlementCrosswalk({ ...observeInput({
    data: canonical,
    payload,
    accountMap,
    identity: loadIdentity(),
    priorPostedBillReceipts,
  }), ...(payload && Object.hasOwn(payload, 'provedPayerReceipts')
    ? { provedPayerReceipts: payload.provedPayerReceipts } : {}) });
}

function applyObservedOverlay(canonical, report, operatingEvaluation) {
  try {
    return overlayLiveState({ data: canonical, report, operatingEvaluation }).data;
  } catch (err) {
    const message = err && err.message ? err.message : 'overlay-failed';
    return failedOverlay(canonical, message, { report, cashEvidenceRefusal: err?.cashEvidenceRefusal });
  }
}

function applyFixtureOverlay(canonical, env) {
  const { fixture, mapPath } = fixturePathsFromEnv(env);
  if (!fixture) fail('ATLAS_LIVE_OVERLAY=fixture requires ATLAS_LIVE_OVERLAY_FIXTURE.');
  const report = observeForOverlay(canonical, loadJson(fixture), loadJson(mapPath));
  return applyObservedOverlay(canonical, report);
}

function serveCanonicalOrFixture(canonical, env) {
  const mode = overlayModeFromEnv(env);
  if (mode === 'off') {
    const next = clone(canonical);
    return RT.attachTo(next, { canonical: next });
  }
  if (mode !== 'fixture') fail('serveCanonicalOrFixture handles fixture overlay only.');
  try {
    return applyFixtureOverlay(canonical, env);
  } catch (err) {
    const message = err && err.message ? err.message : 'overlay-failed';
    return failedOverlay(canonical, message);
  }
}

// The closed set of reasons a retained picture's attempt may carry (the
// attempt receipt). The Budget page prints no reason line (OD-025, Dale
// 2026-11-19: no banner). 'current-plan-withheld': today's refresh completed
// but its plan is withheld as a whole (Dale, 2026-11-18).
const RETAINED_ATTEMPT_REASONS = Object.freeze(['stale-live-cash-evidence', 'missing-live-cash-evidence',
  'unknown-live-cash-evidence', 'conflicting-live-cash-evidence',
  'pending-freshness-unproven', 'posted-window-truncated', 'posted-window-unproven',
  'provider-unavailable', 'provider-request-timeout', 'live-refresh-unavailable',
  'live-refresh-timeout', 'live-refresh-invalidated', 'live-refresh-busy', 'current-observation-unavailable',
  'current-plan-withheld']);

function projectRetainedAttempt(raw) {
  const timestamp = value => typeof value === 'string' && /^\d{4}-\d{2}-\d{2}T/.test(value)
    && Number.isFinite(Date.parse(value)) ? value : null;
  const reasons = new Set(RETAINED_ATTEMPT_REASONS);
  const failedCredits = raw?.source === 'provider' && timestamp(raw.checkedAt)
    && Array.isArray(raw.failedCreditConnections) ? raw.failedCreditConnections.filter(id => creditConnectionId(id)
      && raw.failedCreditConnections.filter(other => other === id).length === 1) : [];
  return raw ? { source: raw.source === 'provider' ? 'provider' : null,
    qualified: false, checkedAt: timestamp(raw.checkedAt), attemptedAt: timestamp(raw.attemptedAt),
    reason: reasons.has(raw.reason) ? raw.reason : 'current-observation-unavailable',
    ...(failedCredits.length ? { failedCreditConnections: failedCredits } : {}) } : null;
}

// Display only: preserve one complete worker publication wholesale. A failed
// attempt contributes provenance, never balances, transactions or coverage.
// The retained original financial date remains Forecast's sole planning basis.
function withLatestCompleteRefresh(retained, attempt, estimated = false) {
  const receipt = projectRetainedAttempt(attempt || retained.attempt);
  const next = clone(retained.data);
  delete next.liveOverlay.otherIncomeReceipts;
  delete next.liveOverlay.finishedIncomeReceipts;
  next.liveOverlay.retainedRefresh = {
    schema: 'atlas-latest-complete-refresh/v1',
    observedAt: retained.checkedAt,
    asOf: next.liveOverlay.effectiveAsOf || next.meta.asOf,
    attempt: receipt,
    ...(estimated ? { figureTrust: 'estimated' } : {}),
  };
  next.refreshTrust = RT.withRetainedRefresh(next.refreshTrust, next.liveOverlay.retainedRefresh);
  return next;
}

function withoutCompleteRefresh(data) {
  const next = clone(data);
  delete next.liveOverlay.otherIncomeReceipts;
  delete next.liveOverlay.finishedIncomeReceipts;
  next.liveOverlay.operatingPlan = OPERATING_PLAN_UNAVAILABLE;
  next.liveOverlay.operatingPlanNote = 'Current refresh is incomplete and no complete refresh is retained. Figures are unavailable.';
  return next;
}

// G2 (#725): a failed refresh keeps the last good dated Savings evidence.
// `served` is the document a failed refresh produces (liveOverlay.applied
// false); `lastGood` is the last document whose live overlay applied with a
// Savings pool observation. The dated observation is carried with its own
// as-of and evidence dates, marked carried and not pending-clear, so Forecast
// shows the reported amount "as of" that date while its current-backing path
// withholds (Unknown). It never becomes a current balance. A failed refresh
// that carries its own dated Savings report, or no last good evidence, is
// returned unchanged. Pure: inputs are never mutated.
// True only when `doc` holds a complete Savings observation Forecast accepts
// as reported stock (both pool accounts, valid dated cents) and it is not
// itself carried. A successful cash overlay alone is not evidence that
// Savings was observed, so only such a document may become the last good.
function savingsEvidenceComplete(plan, observation) {
  if (!plan || !observation || observation.carried || typeof observation.asOf !== 'string') return false;
  const stock = Forecast.savingsInventory({ ...plan, savingsPoolObservation: observation }, observation.asOf).reportedStock;
  return !!stock && stock.status === 'ready';
}
function retainableSavingsEvidence(doc) {
  return !!(doc && doc.liveOverlay && doc.liveOverlay.applied === true && doc.plan
    && savingsEvidenceComplete(doc.plan, doc.plan.savingsPoolObservation));
}
// G2 (#725): a refresh that rejects (the controller's forced-refresh or
// timeout failure, which the route would answer 503) is served as the failed
// overlay with the carried evidence, but only when complete last good Savings
// evidence exists and is actually carried. Otherwise null: the 503 stays.
function failedRefreshWithCarriedSavings(canonical, reason, lastGood) {
  if (!canonical || !retainableSavingsEvidence(lastGood)) return null;
  const served = withCarriedSavingsEvidence(failedOverlay(canonical, reason), lastGood);
  return served && served.plan && served.plan.savingsPoolObservation
    && served.plan.savingsPoolObservation.carried ? served : null;
}
function withCarriedSavingsEvidence(served, lastGood) {
  if (!served || !served.liveOverlay || served.liveOverlay.applied !== false || !served.plan) return served;
  // A failed refresh that still carries its own complete dated report keeps it.
  if (savingsEvidenceComplete(served.plan, served.plan.savingsPoolObservation)) return served;
  if (!retainableSavingsEvidence(lastGood)) return served;
  const prior = lastGood.plan.savingsPoolObservation;
  if (Forecast.savingsEarmarksState(served.plan, prior.asOf).status === 'setup-unknown') return served;
  const next = clone(served);
  next.plan.savingsPoolObservation = {
    asOf: prior.asOf,
    carried: 'last-good-refresh',
    accounts: prior.accounts.map(row => ({ ...clone(row), pendingState: 'carried' })),
  };
  return next;
}

// OD-2 (#821, owner 2026-11-11): the plan's as-of follows the provider's own
// evidence, never the request clock or process memory. When the provider's
// answer is refused only because its required cash balances are dated before
// the request day, and every one of them is trustworthy, timed and dated on
// ONE household day, the same answer is evaluated as of that day through the
// unchanged observer, overlay and Forecast, and served with the incumbent
// latest-complete-refresh descriptor. Display only: it is never qualified,
// never published for replay or retention, and never admits a write.
// #1716: Required balances on one household day can still straddle a transfer.
// A cohort has a usable instant only if its original balance times are within
// 60 minutes. The newest such instant also times the display precedence rule.
const REQUIRED_CASH_READ_SPAN_MS = 60 * 60 * 1000;

// The required cash accounts and the bank's own time of each of their balances, read from the balances alone.
function requiredCashTimes(canonical, payload, accountMap, requestDay) {
  const required = new Set(POSTED_CASH);
  if (!O.savingsCashRequired(canonical && canonical.plan, requestDay)) required.delete('savings');
  const seen = new Set();
  const instants = [];
  for (const raw of O.collectLunchMoneyAccounts(payload)) {
    if (raw?.id == null) continue;
    const target = O.mappingFor(accountMap || {}, raw.id)?.canonical;
    if (target?.collection !== 'cash' || !required.has(target.id)) continue;
    seen.add(target.id);
    instants.push(O.cashBalanceEvidenceInstant(O.normalizeLunchMoneyAccount(raw)));
  }
  return { required, seen, instants };
}

function requiredCashEvidence(canonical, report, payload, accountMap) {
  const requestDay = liveAsOfFrom(report, null);
  if (!requestDay) return null;
  const { required, seen, instants } = requiredCashTimes(canonical, payload, accountMap, requestDay);
  // Replay keeps the original acquisition. A future balance disqualifies
  // the reading even if another account has no usable time or a different day.
  const acquiredAt = Date.parse(payload?.fetchedAt);
  for (const value of instants) {
    // Other calendar days already have their own refusal and dated-display
    // paths. This cutoff distinguishes instants within the acquisition day.
    if (Forecast.financialDate(value) === requestDay &&
        (!Number.isFinite(acquiredAt) || Date.parse(value) > acquiredAt)) {
      return { day: null, instant: null, unprovedAtAcquisition: true };
    }
  }
  let day = null;
  for (const id of required) {
    const rows = postedRowsForLocator(report, `cash:${id}`);
    if (rows.length !== 1 || !trustworthyNumeric(rows[0])) return null;
    const rowDay = liveEvidenceDate(rows[0]);
    if (!rowDay || (day && rowDay !== day)) return null;
    day = rowDay;
  }
  if (!day || day > requestDay) return null;
  // The observer proved the cohort's date but still needs semantic instants
  // to prove that the balances belong to the same reading.
  const incoherent = { day, instant: null };
  // #1863: judge every timed instant on this day first. Two known instants more
  // than the approved span apart prove a straddle whatever the other balances
  // carry, so a date-only or missing sibling cannot mask it.
  let earliest = Infinity;
  let latest = -Infinity;
  let untimed = false;
  for (const value of instants) {
    const at = typeof value === 'string' && value.includes('T') && Forecast.financialDate(value) === day
      ? Date.parse(value) : NaN;
    if (!Number.isFinite(at)) { untimed = true; continue; }
    earliest = Math.min(earliest, at);
    latest = Math.max(latest, at);
  }
  // Provably more than the approved span apart: not one reading, for every
  // caller. Distinguished from a cohort whose reading time is merely unproven
  // (no instant), which only the page withholds (below).
  // Only the request day's cohort is the #1863 case; an earlier day keeps its incumbent dated-view answer.
  if (latest - earliest > REQUIRED_CASH_READ_SPAN_MS && day === requestDay) return { day, instant: null, spanExceeded: true };
  if (untimed || latest - earliest > REQUIRED_CASH_READ_SPAN_MS || seen.size !== required.size) return incoherent;
  return { day, instant: new Date(latest).toISOString() };
}

const ISO_DAY = /^\d{4}-\d{2}-\d{2}$/;
function sourceWindowEndsBefore(payload, day) {
  const end = payload && payload.transactionWindow && payload.transactionWindow.endDate;
  return typeof end === 'string' && ISO_DAY.test(end) && end < day;
}
// OD-068: the original posted window must be complete and span BOTH the
// evidence day and the request day before the absence of newer rows can mean
// anything. A replay or a hand-built source whose window stops earlier (or
// starts later) is not proof of what happened since the balance.
function sourceWindowCoversEvidenceAndRequest(payload, evidenceDay, requestDay) {
  const window = payload && payload.transactionWindow;
  return !!window && window.complete === true && window.hasMore !== true && window.truncated !== true
    && typeof window.startDate === 'string' && ISO_DAY.test(window.startDate) && window.startDate <= evidenceDay
    && typeof window.endDate === 'string' && ISO_DAY.test(window.endDate) && window.endDate >= requestDay;
}

// The one evaluation of the provider's answer as of its own evidence day.
// Shared by the display-only dated view (OD-2) and the previous-day current
// view (OD-068), so both read the same observer, overlay and Forecast.
function evidenceDayEvaluation(canonical, payload, accountMap, report, provedPayerReceipts, evidence, postedBillReceipts,
  { identity, paydayViewAsOf, operatingEvaluation, pendingListAcquiredAt, early } = {}) {
  const dated = { ...payload, fetchedAt: evidence.instant, acquiredAt: payload.acquiredAt || payload.fetchedAt,
    // Rows dated after the evidence day did not exist as of that day.
    transactions: (Array.isArray(payload.transactions) ? payload.transactions : [])
      .filter(tx => !(tx && typeof tx.date === 'string' && tx.date.slice(0, 10) > evidence.day)),
    // Narrowing never extends the source: a window that already ends before the
    // evidence day keeps its own end, so no coverage is claimed past what was read.
    transactionWindow: { ...payload.transactionWindow, endDate: sourceWindowEndsBefore(payload, evidence.day)
      ? payload.transactionWindow.endDate : evidence.day } };
  // The prior proved posted bill receipts follow the evaluation, so a bill paid before the balance and renamed
  // since stays paid (the same continuity the full-day read has); never dropped for the dated read.
  // `early`: these same rows may already be prepared for this very view (previousDayFromBalances).
  const datedReport = early?.report || observeForOverlay(canonical, dated, accountMap, early?.noteCoverage, postedBillReceipts,
    provedPayerReceipts, identity, pendingListAcquiredAt);
  if (early) early.report = datedReport;
  // #1843: the caller's one-operation evaluation when it has one, so the source-replay check of the same previous-day
  // reading reuses Forecast's answer for an identical input (the evaluation compares the complete input and asks Forecast
  // again on any difference) instead of computing the whole plan a second time.
  const overlaid = overlayLiveState({ data: canonical, report: datedReport, paydayViewAsOf,
    operatingEvaluation: operatingEvaluation || OA.createRefreshEvaluation() });
  const data = overlaid.data;
  if (data.liveOverlay?.applied !== true || datedReport.observationReceipt?.readyForReconciliation !== true
    || data.meta?.asOf !== evidence.day) return null;
  // "Last updated" (OD-1) is the same answer's newest bank contact, judged
  // against the true request instant rather than the evidence instant.
  const actuals = data.liveOverlay.currentPeriodActuals;
  if (actuals) {
    delete actuals.lastSuccessfulSyncAt;
    const at = report.currentPeriodActuals && report.currentPeriodActuals.lastSuccessfulSyncAt;
    if (at) actuals.lastSuccessfulSyncAt = at;
  }
  return { report: datedReport, ...overlaid };
}

function evidenceDayView(canonical, payload, accountMap, report, evidence, provedPayerReceipts, postedBillReceipts) {
  if (!evidence?.instant || evidence.day >= liveAsOfFrom(report, null)) return null;
  const evaluated = evidenceDayEvaluation(canonical, payload, accountMap, report, provedPayerReceipts, evidence, postedBillReceipts);
  if (!evaluated) return null;
  return withLatestCompleteRefresh({ data: evaluated.data, checkedAt: evidence.instant }, { source: 'provider', qualified: false,
    checkedAt: report.fetchedAt || null, attemptedAt: report.fetchedAt || null, reason: 'stale-live-cash-evidence' });
}

// OD-068 (Dale, 2026-11-28; #821 7244263113): Lunch Money gives one bank
// update a day, so a complete, coherent required cash cohort dated the
// PREVIOUS household day is current. Coherent means exactly what OD-2 already
// requires (requiredCashEvidence: every required balance trustworthy, timed
// and dated on ONE household day within the approved read span); the household day is
// Forecast's own (America/Vancouver), never the UTC date of the instant.
// Anything older, mixed, future, unknown or conflicting keeps the incumbent
// refusal. The plan is evaluated as of the balance's own day, so every
// evidence date stays actual and nothing posted after the balance is read
// into it: a scheduled payment not yet in the balance stays still due once
// and the later bank copy is counted when the balance includes it.
//
// A row the bank dates after the balance's day is NOT proof it sits outside that balance: a bank can
// date an overnight posting ahead of the balance it already sits in (a late-evening sync). An exact
// occurrence and amount prove the identity and the Forecast effect, not stock inclusion, and the dated
// evaluation drops the row and replays the scheduled flow, so an included row would be counted twice
// under a current verdict. Any row dated after the evidence day (or with no usable id or date) therefore
// keeps the incumbent dated, never-current view. "Nothing new since the balance" stays current.
// The dated evaluation reads the answer as of the evidence day, so any other mapped
// balance (a card, a loan, a savings account that is not required) that the bank
// already updated AFTER that day is a future reading to it: the overlay refuses it
// and leaves the canonical opening value standing, under an applied overlay. OD-068
// says one account behind the others is stale, so such a cohort is not current.
function laterDatedReading(report, evidenceDay) {
  // A household-reserve (purpose-reserve) balance emits no operating-cash observation: its only
  // evidence is the Savings pool row, dated by its own balance instant. Such a row already updated
  // after the evidence day is the same future reading, and it leaves the Savings Funds denominator
  // Unknown under a current verdict, so it holds the cohort too.
  const reserveRows = (report && report.savingsPools && Array.isArray(report.savingsPools.accounts)) ? report.savingsPools.accounts : [];
  return reserveRows.some(row => row && typeof row.evidenceDate === 'string' && row.evidenceDate > evidenceDay)
    || ((report && report.observations) || []).some(row => row && row.canonical
      && (row.canonical.collection === 'cash' || row.canonical.collection === 'debts')
      && row.fact !== 'pending' && !!liveEvidenceDate(row) && liveEvidenceDate(row) > evidenceDay);
}

function rowAfterEvidence(payload, evidenceDay) {
  const rows = Array.isArray(payload && payload.transactions) ? payload.transactions : [];
  return rows.some(tx => {
    if (!tx || typeof tx !== 'object' || tx.id == null) return true;
    const day = Forecast.financialDate(tx.date);
    return !day || day > evidenceDay;
  });
}

function previousDayCurrentView(canonical, payload, accountMap, report, evidence, provedPayerReceipts, postedBillReceipts,
  { identity, forBudget, operatingEvaluation, early } = {}) {
  const requestDay = liveAsOfFrom(report, null);
  if (!requestDay || !evidence?.instant || evidence.day !== Forecast.addDays(requestDay, -1)) return null;
  if (!sourceWindowCoversEvidenceAndRequest(payload, evidence.day, requestDay)) return null;
  if (rowAfterEvidence(payload, evidence.day)) return null;
  if (laterDatedReading(report, evidence.day)) return null;
  // The qualified bank stock and actuals keep the evidence day. Only the
  // live Budget can select the new calendar window on the next payday.
  const paydayViewAsOf = forBudget && Forecast.spendingCycle(canonical.plan, requestDay)?.start === requestDay
    ? requestDay : undefined;
  const evaluated = evidenceDayEvaluation(canonical, payload, accountMap, report, provedPayerReceipts, evidence, postedBillReceipts,
    { identity, paydayViewAsOf, operatingEvaluation, pendingListAcquiredAt: payload.fetchedAt, early });
  if (!evaluated || !ObservationMemory.completeTransactionCohort(evaluated.data)) return null;
  return evaluated;
}

// #1718: the one freshness rule. Every caller that judges a bank reading (the page's server entry, the plain
// observation the ledger-edit effects proof, the simulator replay and the period-close writers read, and
// settlement acquisition) asks this function, so none can call a reading current that another refuses.
// Live acquisition and replay use the same original balance times before either can qualify the overlay or the
// previous-day current view (OD-068). Returns { data, report, cashEvidence } plus, when nothing qualified, `error`:
// the incumbent refusal, so a caller that throws on refusal throws exactly what it did before.
//
// A period-close capture passes its `closingDay`: a balance dated that day is current for the reading, and a
// previous-day view counts only when its evidence day is that closing day or later (archive admission,
// private-period-history.js, then saves a close only from evidence dated after it). It never selects the next calendar window; only the live Budget does.
function judgeReading(canonical, payload, accountMap, report,
  { operatingEvaluation, provedPayerReceipts, postedBillReceipts, identity, closingDay, previousDay = true,
    withholdIncoherentSameDay = false, early } = {}) {
  const cashEvidence = requiredCashEvidence(canonical, report, payload, accountMap);
  const refuse = (error, extra) => ({ report, cashEvidence, error,
    data: failedOverlay(canonical, error && error.message ? error.message : 'overlay-failed', { report, ...extra }) });
  // #1863: a same-day cohort whose required balances were provably read more than the approved
  // span apart (spanExceeded: two timed balances on the request day too far apart, whatever the siblings carry) is not one reading
  // for any caller — the page, the observation proof and settlement alike. A cohort whose reading
  // time is merely unproven (no timed instant) keeps the page-only withholding below: the other
  // callers' incumbent answer for it is unchanged.
  if (cashEvidence?.unprovedAtAcquisition || cashEvidence?.spanExceeded ||
      (withholdIncoherentSameDay && cashEvidence && !cashEvidence.instant && cashEvidence.day === liveAsOfFrom(report, null))) {
    return refuse(new Error('stale-live-cash-evidence'), { withholdCashEvidence: true });
  }
  let error = null;
  try {
    const overlaid = overlayLiveState({ data: canonical, report, operatingEvaluation, closingDay });
    return { ...overlaid, report, cashEvidence };
  } catch (err) {
    error = err || new Error('overlay-failed');
  }
  if (previousDay && sanitizeLiveFailureReason(error.message) === 'stale-live-cash-evidence') {
    let view = null;
    try {
      view = previousDayCurrentView(canonical, payload, accountMap, report, cashEvidence, provedPayerReceipts, postedBillReceipts,
        { identity, forBudget: !closingDay, operatingEvaluation, early });
    } catch (_) { view = null; }
    if (view && (!closingDay || view.effectiveAsOf >= closingDay)) return { ...view, cashEvidence };
  }
  return refuse(error, { cashEvidenceRefusal: error?.cashEvidenceRefusal });
}

// From midnight to the bank's first delivery the balances are yesterday's: preparing every row as of today ends in the
// stale-cash refusal and only the evaluation as of yesterday is shown (OD-068). The balances alone tell, so ask the same
// functions with a report that has no rows. Null: not that case, or no answer to show; the caller then goes the whole way.
function previousDayFromBalances(canonical, payload, accountMap, operatingEvaluation, provedPayerReceipts, postedBillReceipts, early) {
  try {
    const requestDay = liveAsOfFrom(payload, null), day = Forecast.addDays(requestDay, -1);
    const { instants } = requiredCashTimes(canonical, payload, accountMap, requestDay);
    if (!instants.length || instants.some(value => Forecast.financialDate(value) !== day)) return null;
    if (!sourceWindowCoversEvidenceAndRequest(payload, day, requestDay) || rowAfterEvidence(payload, day)) return null;
    // A pending payment is presumed settled from one age on. On the day a row reaches it, today's coverage counts are not yesterday's.
    const turns = Forecast.addDays(day, -O.BILL_PAYMENT_PENDING_DAYS);
    if (payload.transactions.some(tx => tx.is_pending === true && Forecast.financialDate(tx.date) === turns)) return null;
    const balances = StageTiming.sync('normalizeMs', () => O.observe(observeInput({ data: canonical, accountMap,
      identity: { rules: [], billPaymentPayees: [] }, payload: { ...payload, transactions: [], recurringItems: undefined,
        lunchMoneyBudgets: undefined, amountHistory: undefined, billPaymentHistory: undefined, billPieces: undefined } })));
    const cashEvidence = requiredCashEvidence(canonical, balances, payload, accountMap);
    if (!cashEvidence?.instant || cashEvidence.day !== day) return null;
    return StageTiming.sync('overlayMs', () => {
      try { overlayLiveState({ data: canonical, report: balances }); return null; }
      catch (error) { if (sanitizeLiveFailureReason(error?.message) !== 'stale-live-cash-evidence') return null; }
      const view = previousDayCurrentView(canonical, payload, accountMap, balances, cashEvidence, provedPayerReceipts,
        postedBillReceipts, { forBudget: true, operatingEvaluation, early });
      return view && { data: view.data, report: view.report, cashEvidence, request: balances };
    });
  } catch (_) { return null; }
}

// `request` is the report as of the request itself: its fetch time, its day and the banks' last contact.
function evaluateObservation(canonical, payload, accountMap, operatingEvaluation, provedPayerReceipts, postedBillReceipts, noteCoverage) {
  let counts = null;
  const early = { report: null, noteCoverage: value => { counts = value; } };
  const shown = previousDayFromBalances(canonical, payload, accountMap, operatingEvaluation, provedPayerReceipts, postedBillReceipts, early);
  if (shown) { if (counts) noteCoverage?.(counts); return shown; }
  const request = StageTiming.sync('normalizeMs', () => observeForOverlay(
    canonical, payload, accountMap, noteCoverage, postedBillReceipts, provedPayerReceipts));
  const { data, report, cashEvidence } = StageTiming.sync('overlayMs', () => judgeReading(canonical, payload, accountMap, request,
    { operatingEvaluation, provedPayerReceipts, postedBillReceipts, withholdIncoherentSameDay: true, early }));
  return { data, report, cashEvidence, request };
}

async function applyForServer(canonical, env, options) {
  let householdAccountId = null, credentialSource = null;
  const coverageDiagnostics = {};
  const noteCoverage = counts => {
    CoverageDiagnostics.merge(coverageDiagnostics, counts);
    try { options?.onCoverageDiagnostic?.(counts); } catch (_) { /* Diagnostic-only sink. */ }
  };
  const mode = overlayModeFromEnv(env);
  if (mode === 'off' || mode === 'fixture') {
    return serveCanonicalOrFixture(canonical, env);
  }
  try {
    const accountMap = O.loadLiveAccountMap(env || process.env, canonical);
    const payload = options?.evidence?.schema === ObservationMemory.SCHEMA
      ? StageTiming.sync('sourceReplayMs', () => ObservationMemory.sourceInputs(options.evidence.payload))
       : await StageTiming.async('providerAcquireMs', () => acquireServerObservation(canonical, env, {
        ...options, accountMap, onCoverageDiagnostic: noteCoverage,
        onCredentialSource(value) { credentialSource = value; }, onHouseholdIdentity(value) {
          householdAccountId = value;
          options?.onHouseholdIdentity?.(value);
        },
      }));
    const fromEvidence = options?.evidence?.schema === ObservationMemory.SCHEMA;
    const priorProofs = fromEvidence
      ? (Object.hasOwn(payload, 'provedPayerReceipts') ? payload.provedPayerReceipts : undefined)
      : (options && Object.hasOwn(options, 'provedPayerReceipts') ? options.provedPayerReceipts : undefined);
    const prior = options?.priorPostedBillReceipts;
    const receipts = options?.evidence?.postedBillReceipts
      || (householdAccountId && prior?.householdAccountId === householdAccountId ? prior.receipts : undefined);
    // Give only a fresh acquisition to the server's comparison. The replay
    // projection below deliberately omits inputs such as the history rows.
    if (!fromEvidence && options?.beforeLiveEvaluation) {
      await options.beforeLiveEvaluation({ payload, accountMap, householdAccountId, credentialSource, receipts, priorProofs });
    }
    const operatingEvaluation = OA.createRefreshEvaluation();
    const first = evaluateObservation(canonical, payload, accountMap, operatingEvaluation, priorProofs, receipts, noteCoverage);
    const { data, request: report } = first;
    // OD-068: a previous-day cohort is judged and replayed on its own dated
    // report; every other answer is the incumbent one on the full report.
    const judged = first.report;
    if (data.liveOverlay?.applied !== true) noteCoverage(CoverageDiagnostics.overlayFailure(data.liveOverlay?.reason));
    let qualified = data.liveOverlay?.applied === true
      && judged.observationReceipt?.readyForReconciliation === true;
    // OD-2: display only. `qualified` stays false and no replay evidence is kept.
    let datedView = null;
    if (data.liveOverlay?.applied !== true && data.liveOverlay?.reason === 'stale-live-cash-evidence') {
      try { datedView = StageTiming.sync('overlayMs', () => evidenceDayView(canonical, payload, accountMap, report, first.cashEvidence, priorProofs, receipts)); }
      catch (_) { datedView = null; }
    }
    // Display-precedence metadata only: the retained cohort's balance instant.
    const cashEvidenceAt = qualified ? first.cashEvidence?.instant : null;
    let evidence = null;
    // #1715: whether this observation itself qualified, before the replay
    // check below. A row the replay record cannot hold (an unreadable amount)
    // makes it unreplayable, never untrue; the server may still show a cohort
    // whose only gap is that held-out row, and keeps nothing of it.
    const observedReady = qualified;
    if (qualified && !options?.evidence && options?.onObservation) {
      try {
        StageTiming.sync('sourceReplayMs', () => {
          // The fixed-amount derivation replays as its outcome record only (#1355):
          // the 200-day history rows are never kept.
          // So does the bill sheet's payment history: its clean per-row series only.
          const nextProofs = Forecast.nextProvedPayerReceipts(
            judged.currentPeriodActuals && judged.currentPeriodActuals.transactions, priorProofs);
          const body = { ...payload,
            ...(judged.derivedAmountFixed ? { amountFixedDerivation: judged.derivedAmountFixed } : {}),
            ...(judged.billPaymentHistory ? { billPaymentHistory: judged.billPaymentHistory } : {}) };
          // Replace any provider-supplied list. An empty result stores nothing.
          delete body.billPieces;
          if (judged.billPieces) body.billPieces = judged.billPieces;
          if (nextProofs.length) body.provedPayerReceipts = nextProofs;
          else delete body.provedPayerReceipts;
          const inputs = ObservationMemory.sourceInputs(body);
          // A field projection cannot change qualification or a single figure.
          // Future observer inputs therefore cause a cache miss until supported.
          const postedBillReceipts = judged.postedBillReceipts;
          const replayProofs = nextProofs.length ? nextProofs : undefined;
          const replayed = evaluateObservation(canonical, inputs, accountMap, operatingEvaluation, replayProofs, postedBillReceipts).data;
          if (isDeepStrictEqual(data, replayed)) evidence = { schema: ObservationMemory.SCHEMA, payload: inputs,
            ...(postedBillReceipts ? { postedBillReceipts } : {}) };
        });
      } catch (error) {
        // Capacity refusal is a cache miss, not a failed provider observation.
        if (error.code !== 'observation-input-too-large') qualified = false;
      }
    }
    let purchaseSeals = null; // what this reading knows of split purchases (split-purchase.js): never part of what is served
    try { if (qualified) purchaseSeals = require('./split-purchase').read(payload); } catch (_) { /* Then a missing purchase stays missing. */ }
    const failedCredits = options?.evidence ? [] : failedCreditConnections(report);
    options?.onObservation?.({ qualified, checkedAt: report.fetchedAt || null, evidence, coverageDiagnostics,
      ...(failedCredits.length ? { failedCreditConnections: failedCredits } : {}),
      ...(purchaseSeals ? { purchaseSeals } : {}),
      ...(observedReady && !qualified ? { observedReady: true } : {}),
      ...(householdAccountId ? { householdAccountId } : {}),
      ...(credentialSource ? { credentialSource } : {}),
      ...(datedView ? { evidenceDayView: true } : {}),
      ...(cashEvidenceAt ? { cashEvidenceAt } : {}) });
    return datedView || data;
  } catch (err) {
    if (err?.code === 'live-refresh-enough') throw err; // the bank said nothing new and the reading before stands: no picture is made
    const message = err && err.message ? err.message : 'overlay-failed';
    noteCoverage(CoverageDiagnostics.overlayFailure(sanitizeLiveFailureReason(message)));
    // /me may have proved the household before a later provider leg failed.
    if (householdAccountId || credentialSource) options?.onObservation?.({ qualified: false, checkedAt: null, evidence: null,
      coverageDiagnostics,
      ...(householdAccountId ? { householdAccountId } : {}), ...(credentialSource ? { credentialSource } : {}) });
    return StageTiming.sync('overlayMs', () => failedOverlay(canonical, message));
  }
}

// Private settlement acquisition composition. Memory-replay only: the
// retained source observation is re-evaluated through the observer's
// paired entry, and the incumbent overlay qualification on that same
// report decides whether the pass's own acquisition may be returned.
// The paired result is consumed exactly once — no second observation,
// no provider fetch and no fallback. Missing, malformed or unqualified
// memory returns null; the dated check is still reported so the refresh
// lifecycle can apply its incumbent clearing rule. Nothing here is
// served, and ordinary applyForServer behaviour is untouched.
async function acquireSettlementForServer(canonical, env, options) {
  const notify = value => {
    if (options && options.onObservation) options.onObservation(value);
  };
  if (overlayModeFromEnv(env) !== 'live'
    || !options || !options.evidence
    || options.evidence.schema !== ObservationMemory.SCHEMA) {
    notify({ qualified: false, checkedAt: null, evidence: null });
    return null;
  }
  try {
    const accountMap = O.loadLiveAccountMap(env || process.env, canonical);
    const payload = StageTiming.sync('sourceReplayMs',
      () => ObservationMemory.sourceInputs(options.evidence.payload));
    const paired = StageTiming.sync('normalizeMs',
      () => observeForSettlementAcquisition(canonical, payload, accountMap, options.evidence.postedBillReceipts));
    if (!paired || !paired.report) {
      notify({ qualified: false, checkedAt: null, evidence: null });
      return null;
    }
    const operatingEvaluation = OA.createRefreshEvaluation();
    // #1718: the page's own rule, so a previous-day reading the page shows as current qualifies here too (and
    // its refusal no longer clears the retained reading the page is still showing).
    const judged = StageTiming.sync('overlayMs', () => judgeReading(canonical, payload, accountMap, paired.report,
      { operatingEvaluation, provedPayerReceipts: Object.hasOwn(payload, 'provedPayerReceipts') ? payload.provedPayerReceipts : undefined,
        postedBillReceipts: options.evidence.postedBillReceipts }));
    const data = judged.data;
    const qualified = data.liveOverlay?.applied === true
      && judged.report.observationReceipt?.readyForReconciliation === true;
    notify({ qualified, checkedAt: paired.report.fetchedAt || null, evidence: null });
    return qualified ? paired.acquisition : null;
  } catch (err) {
    // Mirrors applyForServer's failure path: no observation is
    // reported, so the lifecycle check stays undated and unqualified.
    return null;
  }
}

async function acquireServerObservation(canonical, env, options) {
  const now = observationNow(env || process.env);
  const credential = await O.resolveLiveCredential({ env: env || process.env, signal: options && options.signal });
  options?.onCredentialSource?.(credential.source);
  return O.withEarlierGroupMembers(O.withEarlierBenefitDeposits(await O.fetchLunchMoneyLive(
    credential.token,
    now,
    livePostedHistoryDays(canonical, now, undefined, options && options.accountMap),
    { env: env || process.env, signal: options && options.signal, amountHistory: true,
      onHouseholdIdentity: options?.onHouseholdIdentity,
      onCoverageDiagnostic: options?.onCoverageDiagnostic }
  ), canonical?.plan, options?.accountMap));
}

function snapshotPaths() {
  if (!fs.existsSync(SNAPSHOT_DIR)) return [];
  return fs.readdirSync(SNAPSHOT_DIR)
    .filter(name => name.endsWith('.json'))
    .map(name => path.join(SNAPSHOT_DIR, name));
}

function parseArgs(argv) {
  const args = {
    live: false,
    fixture: null,
    map: null,
    data: DEFAULT_DATA,
    help: false,
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--live') args.live = true;
    else if (a === '--fixture') args.fixture = argv[++i];
    else if (a === '--map') args.map = argv[++i];
    else if (a === '--data') args.data = argv[++i];
    else if (a === '--help' || a === '-h') args.help = true;
    else fail(`Unknown argument: ${a}`);
  }
  return args;
}

function summary(result, baseline) {
  const figures = forecastFrom(result.data, baseline ? { baseline } : {});
  return {
    schema: SCHEMA,
    writesCanonicalState: false,
    historicalOpeningAsOf: result.historicalOpeningAsOf,
    effectiveAsOf: result.effectiveAsOf
      || (result.data.liveOverlay && result.data.liveOverlay.effectiveAsOf)
      || null,
    overlayCount: result.overlays.length,
    refusedCount: result.refused.length,
    overlays: result.data.liveOverlay && result.data.liveOverlay.overlays,
    refused: result.data.liveOverlay && result.data.liveOverlay.refused,
    forecast: figures,
    operatingAnswer: figures.operatingAnswer,
  };
}

async function run(argv) {
  const args = parseArgs(argv);
  if (args.help) {
    process.stdout.write(
      'Usage: node scripts/live-plan.js --fixture <file>\n'
      + '       node scripts/live-plan.js --live\n'
      + 'Read-only. Never writes data.json or snapshots.\n'
    );
    return 0;
  }
  if (args.live && args.fixture) fail('Use either --fixture or --live, not both.');
  if (!args.live && !args.fixture) fail('Pass --fixture <file> or --live.');
  const data = loadJson(args.data);
  const baseline = clone(data);
  const identity = loadIdentity();
  let result;
  if (args.live) {
    const mapPath = args.map
      || (fs.existsSync(O.LOCAL_MAP) ? O.LOCAL_MAP : O.DEFAULT_MAP);
    const accountMap = loadJson(mapPath);
    O.assertLiveMap(accountMap, { data });
    const now = new Date().toISOString();
    const payload = await O.fetchLunchMoneyLive(
      await O.resolveLiveToken(),
      now,
      livePostedHistoryDays(data, now, identity, accountMap),
      { amountHistory: true }
    );
    result = fromObservation({ data, payload, accountMap, identity });
  } else {
    const mapPath = args.map || O.FIXTURE_MAP;
    result = fromObservation({
      data,
      payload: loadJson(args.fixture),
      accountMap: loadJson(mapPath),
      identity,
    });
  }
  const printed = summary(result, baseline);
  if (!C.identityProofLooksSanitized(printed) || !O.identityProofLooksSanitized(printed)) {
    fail('Live plan output is not sanitized.');
  }
  process.stdout.write(`${JSON.stringify(printed, null, 2)}\n`);
  return 0;
}

const api = {
  SCHEMA,
  POSTED_CASH,
  OPERATING_PLAN_LIVE,
  OPERATING_PLAN_DATED,
  OPERATING_PLAN_UNAVAILABLE,
  OPERATING_PLAN_UNAVAILABLE_NOTE,
  overlayModeFromEnv,
  paydayOpeningCashKnown,
  sanitizeLiveFailureReason,
  proposeOverlay,
  overlayLiveState,
  applyLedgerNames,
  assertOwnerPolicyUntouched,
  paydayGapCashFromReport,
  collectObservedCash,
  fromObservation,
  forecastFrom,
  liveAsOfFrom,
  scheduledCashEventsOn,
  serveCanonicalOrFixture,
  applyForServer,
  withLatestCompleteRefresh,
  RETAINED_ATTEMPT_REASONS,
  projectRetainedAttempt,
  withoutCompleteRefresh,
  retainableSavingsEvidence,
  failedRefreshWithCarriedSavings,
  withCarriedSavingsEvidence,
  acquireSettlementForServer,
  livePostedHistoryDays,
  failedOverlay,
  snapshotPaths,
  parseArgs,
  run,
};

if (require.main === module) {
  run(process.argv.slice(2)).then((code) => {
    process.exit(code);
  }).catch((err) => {
    process.stderr.write(`${err.message}\n`);
    process.exit(1);
  });
} else {
  module.exports = api;
}
