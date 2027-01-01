'use strict';
/* Sanitized read-only Atlas packet for an assistant consumer.
 *
 * This module DERIVES a machine-readable snapshot from incumbent authorities:
 *   - Forecast (sole planning / calculation authority)
 *   - scripts/live-plan.js (already-served overlay or fail-closed opening)
 *   - generated public/periods.json (historical actuals)
 *   - docs/01_OPEN_QUESTIONS.md (OPEN / ASKED / BLOCKED status)
 *   - data.json plan.decisionPosture (owner-stated policy labels only;
 *     Forecast does not apply that row in this slice)
 *
 * It is not a planner, not a second Forecast, not a transaction store, and
 * not a copy of household facts. If an incumbent has no answer, the packet
 * records unavailable/unknown. It never writes.
 *
 * HTTP consumers: GET /assistant/current (Bearer ATLAS_ASSISTANT_TOKEN).
 * POST /assistant/mcp exposes that
 * same packet as one OAuth-protected, read-only MCP tool. Auth and transport
 * stay outside this projection; do not import either here.
 */

const fs = require('fs');
const path = require('path');
const Forecast = require('../public/forecast.js');
const { stackBillRows, billPaymentMark } = require('../public/stack-cards.js');
const SalaryDiagnostic = require('./salary-match-diagnostic.js');
const { transactionCoverageCauses } = require('./transaction-coverage-causes.js');

const ROOT = path.join(__dirname, '..');
const SCHEMA = 'atlas-assistant-packet/v1';
const DEFAULT_PERIODS = path.join(ROOT, 'public', 'periods.json');
const DEFAULT_QUESTIONS = path.join(ROOT, 'docs', '01_OPEN_QUESTIONS.md');
const CANONICAL_STATUSES = ['OPEN', 'ASKED', 'ANSWERED', 'BLOCKED'];
const UNRESOLVED = new Set(['OPEN', 'ASKED', 'BLOCKED']);
const TOKEN_MIN_LENGTH = 32;

function round2(value) {
  if (value == null || !isFinite(Number(value))) return value;
  return Math.round(Number(value) * 100) / 100;
}

function clone(value) {
  return JSON.parse(JSON.stringify(value));
}

function unavailable(reason) {
  return { status: 'unavailable', reason: reason || 'unknown' };
}

// ATLAS-080 publication gating: the settlement evidence loader's
// tri-state outcome reaches this surface as a status carried ALONGSIDE
// the evidence on the served data (data.settlementEvidenceStatus /
// data.settlementEvidence) — never inside the evidence. The reason
// vocabulary is the loader's stable set (settlement-evidence-loader.js
// REASONS); anything outside it is malformed. A malformed status, a
// qualified status without valid effective evidence, or evidence
// presented under any non-qualified status fails closed as
// unavailable('invalid-configuration') — never as unconfigured, so a
// configured-but-broken store can never masquerade as "never
// configured" and publish settlement-dependent figures.
const SETTLEMENT_EVIDENCE_REASONS = new Set([
  'invalid-configuration', 'pin-unavailable', 'pin-invalid',
  'document-unavailable', 'document-missing', 'document-malformed',
  'household-mismatch', 'revision-mismatch', 'document-ahead-of-pin',
  'digest-mismatch', 'document-invalid', 'document-changed',
]);

// The effective projection's structural contract, mirrored from
// planned-obligation-settlement-contract.js (goalId, operation and
// txRef formats, positive safe-integer cents, real calendar dates,
// sha256 evidence digests, reversal records). Forecast's settlement
// index silently SKIPS entries and links that fail these shapes
// while still applying the rest — under a qualified label that
// would publish legacy figures as if the evidence were whole. The
// projection is keyed one entry per goal with unique operation
// identities, so duplicates are malformed too. A shared txRef
// across goals is NOT malformed: the contract budgets one payment
// across split assignments.
function settlementDateValid(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const parsed = new Date(value + 'T00:00:00Z');
  return Number.isFinite(parsed.getTime())
    && parsed.toISOString().slice(0, 10) === value;
}

function settlementEvidenceValid(evidence) {
  if (!evidence || typeof evidence !== 'object' || Array.isArray(evidence)) return false;
  if (!Array.isArray(evidence.commitments)) return false;
  const goals = new Set();
  const operations = new Set();
  for (const entry of evidence.commitments) {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) return false;
    if (typeof entry.goalId !== 'string'
      || !entry.goalId.startsWith('commitment:')
      || !/^[a-z0-9][a-z0-9-]{0,127}$/.test(entry.goalId.slice('commitment:'.length))) return false;
    if (goals.has(entry.goalId)) return false;
    goals.add(entry.goalId);
    if (!Array.isArray(entry.links) || entry.links.length === 0) return false;
    for (const link of entry.links) {
      if (!link || typeof link !== 'object' || Array.isArray(link)) return false;
      if (typeof link.operationId !== 'string'
        || !/^operation-[a-f0-9]{32}$/.test(link.operationId)) return false;
      if (operations.has(link.operationId)) return false;
      operations.add(link.operationId);
      if (typeof link.txRef !== 'string' || !/^tx-[a-f0-9]{32}$/.test(link.txRef)) return false;
      if (!Number.isSafeInteger(link.assignedCents) || link.assignedCents <= 0) return false;
      if (!settlementDateValid(link.effectiveDate) || !settlementDateValid(link.asOf)) return false;
      if (typeof link.evidenceDigest !== 'string'
        || !/^[a-f0-9]{64}$/.test(link.evidenceDigest)) return false;
      if (!Array.isArray(link.reversals)) return false;
      for (const reversal of link.reversals) {
        if (!reversal || typeof reversal !== 'object' || Array.isArray(reversal)) return false;
        if (typeof reversal.operationId !== 'string'
          || !/^operation-[a-f0-9]{32}$/.test(reversal.operationId)) return false;
        if (operations.has(reversal.operationId)) return false;
        operations.add(reversal.operationId);
        if (typeof reversal.counterTxRef !== 'string'
          || !/^tx-[a-f0-9]{32}$/.test(reversal.counterTxRef)) return false;
        if (!Number.isSafeInteger(reversal.cents) || reversal.cents <= 0) return false;
        if (!settlementDateValid(reversal.date)) return false;
      }
    }
  }
  return true;
}

function settlementOutcomeOf(data) {
  const status = data ? data.settlementEvidenceStatus : undefined;
  const evidence = data ? data.settlementEvidence : undefined;
  const invalid = { kind: 'unavailable', reason: 'invalid-configuration' };
  // A published null status is a malformed outcome, not an omitted
  // one: omitted (undefined) is the unconfigured seam, while null is
  // a configured outcome that failed to serialize — fail closed
  // rather than equate it with inactivity.
  if (status === null) return invalid;
  const hasStatus = status !== undefined;
  const hasEvidence = evidence !== undefined && evidence !== null;
  if (!hasStatus && !hasEvidence) return { kind: 'unconfigured' };
  if (!hasStatus || typeof status !== 'object' || Array.isArray(status)) return invalid;
  if (status.status === 'unconfigured') {
    return hasEvidence ? invalid : { kind: 'unconfigured' };
  }
  if (status.status === 'qualified') {
    return hasEvidence && settlementEvidenceValid(evidence)
      ? { kind: 'qualified', evidence }
      : invalid;
  }
  if (status.status === 'unavailable') {
    if (hasEvidence) return invalid;
    return SETTLEMENT_EVIDENCE_REASONS.has(status.reason)
      ? { kind: 'unavailable', reason: status.reason }
      : invalid;
  }
  return invalid;
}

function loadJson(file) {
  return JSON.parse(fs.readFileSync(file, 'utf8'));
}

function loadPeriods(file) {
  const target = file || DEFAULT_PERIODS;
  if (!fs.existsSync(target)) return null;
  return loadJson(target);
}

function parseOpenQuestions(markdown) {
  const text = String(markdown || '');
  const questions = [];
  const seen = new Set();
  const headingRe = /^###\s+(Q\d+[a-zA-Z]?)\.\s+(.+?)\s*$/gm;
  let match;
  while ((match = headingRe.exec(text))) {
    const id = match[1].toUpperCase();
    if (seen.has(id)) continue;
    seen.add(id);
    const title = match[2].replace(/\s*[—–-]\s*ANSWERED\b.*$/i, '').trim();
    const rest = text.slice(match.index + match[0].length);
    const nextHeading = rest.search(/\n###\s+/);
    const body = nextHeading >= 0 ? rest.slice(0, nextHeading) : rest;
    const statusLine = /\*\*Status:\*\*\s*([^\n]+)/.exec(body);
    let status = null;
    if (statusLine) {
      const raw = statusLine[1].trim();
      if (!/^PARTIALLY\b/i.test(raw)) {
        const tok = new RegExp(`^(${CANONICAL_STATUSES.join('|')})\\b`, 'i').exec(raw);
        status = tok ? tok[1].toUpperCase() : null;
      }
    } else if (/\bANSWERED\b/i.test(match[2])) {
      status = 'ANSWERED';
    }
    const ownerLine = /\*\*Owner:\*\*\s*([^\n]+)/.exec(body);
    const owner = ownerLine ? ownerLine[1].replace(/\s*·.*$/, '').trim() : null;
    questions.push({ id, title, status, owner });
  }
  return questions;
}

function unresolvedQuestions(markdown) {
  return parseOpenQuestions(markdown)
    .filter(q => UNRESOLVED.has(q.status))
    .map(q => ({
      id: q.id,
      title: q.title,
      status: q.status,
      owner: q.owner || null,
    }));
}

function versionIdentifier(env) {
  const sourceEnv = env || {};
  const render = sourceEnv.RENDER_GIT_COMMIT;
  const override = sourceEnv.ATLAS_GIT_SHA;
  const sha = render || override || null;
  if (sha && /^[0-9a-f]{7,40}$/i.test(String(sha))) {
    return {
      gitSha: String(sha),
      source: render ? 'RENDER_GIT_COMMIT' : 'ATLAS_GIT_SHA',
    };
  }
  return { gitSha: null, source: 'unknown' };
}

// The page's own PA-5 (#775) verdict, owned by Forecast (finish-line audit
// finding 12): a refresh rejected before any household date was observed
// reads unavailable here exactly as it does on the Budget page. Card coverage
// withholding stays an additional packet gate.
function operatingPlanUnavailable(data, advice) {
  const overlay = data && data.liveOverlay;
  return Forecast.liveOperatingPlanUnavailable(advice, overlay)
    || (advice && advice.cardCoverageUnavailable === true);
}

// The card-coverage issue codes behind a withheld operating answer, so a
// reader can see which check is holding without reconstructing it. Only the
// closed code vocabulary passes: lowercase words joined by hyphens under the
// `coverage-` prefix. No transaction ref, amount, date, account or note can
// pass that shape. Forecast already strips refs before publishing; this is
// the packet's own check, not a trust in that upstream shape.
const CARD_COVERAGE_ISSUE_CODE = /^coverage-[a-z]+(?:-[a-z]+)*$/;
function cardCoverageIssueCodes(advice) {
  if (!advice || advice.cardCoverageUnavailable !== true) return null;
  const issues = advice.cardPurchaseCoverage && advice.cardPurchaseCoverage.issues;
  if (!Array.isArray(issues)) return null;
  const codes = [...new Set(issues.map(issue => issue && issue.code)
    .filter(code => typeof code === 'string' && code.length <= 80 && CARD_COVERAGE_ISSUE_CODE.test(code)))].sort();
  return codes.length ? codes.slice(0, 32) : null;
}

// #1727 item 4: beside a hold for incomplete card history, the observer's
// causes for that stamp, so a reader can see which check failed. Only the
// closed words in scripts/transaction-coverage-causes.js pass.
function historyCoverageCauses(data, advice) {
  const codes = cardCoverageIssueCodes(advice);
  if (!codes || !codes.includes('coverage-history-incomplete')) return null;
  const actuals = data && data.liveOverlay && data.liveOverlay.currentPeriodActuals;
  return transactionCoverageCauses(actuals && actuals.transactionCoverageCauses);
}
// The card coverage issue codes and, with them, the history causes.
function cardCoverageIssueFields(data, advice) {
  const cardCoverageIssues = cardCoverageIssueCodes(advice);
  const historyCauses = historyCoverageCauses(data, advice);
  return { ...(cardCoverageIssues ? { cardCoverageIssues } : {}), ...(historyCauses ? { historyCoverageCauses: historyCauses } : {}) };
}

// Lead ruling on #1358 (B2): card coverage published as an ESTIMATE (a card
// payment's card, or a card credit's purpose, is unconfirmed). Only the closed
// basis, a fixed reason and a count leave Forecast here: no ref, date, amount
// or note.
// One fixed reason per closed basis: Forecast owns the basis and its reason.
function cardCoverageEstimate(advice) {
  const coverage = advice && advice.cardPurchaseCoverage;
  const basis = Forecast.cardCoverageEstimateBasis(coverage);
  if (!basis) return null;
  const reason = Object.hasOwn(Forecast.CARD_STRICT_ESTIMATE_REASONS, basis)
    ? Forecast.CARD_STRICT_ESTIMATE_REASONS[basis] : Forecast.CARD_ESTIMATE_REASONS[basis];
  return { basis, reason,
    toConfirmCount: Array.isArray(coverage.toConfirm) ? coverage.toConfirm.length : 0 };
}
// A published section under the estimate: a graded tag (or none) becomes
// estimated; unknown or unavailable stays as it is (never more certain).
function tagCardEstimate(section, estimate) {
  if (!section || typeof section !== 'object' || section.status === 'unavailable') return section;
  const trust = section.trust == null || section.trust === 'calculated' ? 'estimated' : section.trust;
  return { ...section, trust, cardCoverageEstimate: estimate };
}
// Projections that walk forward at the weekly cap: withheld under the estimate.
function withheldForCardEstimate(source, estimate, reason) {
  return { status: 'unavailable', source, reason, cardCoverageEstimate: estimate };
}
function applyCardEstimate(packet, advice) {
  const estimate = cardCoverageEstimate(advice);
  if (!estimate) return packet;
  const strictEstimate = Object.hasOwn(Forecast.CARD_STRICT_ESTIMATE_REASONS, estimate.basis);
  const projectionReason = strictEstimate ? estimate.reason : 'Projection waits until the card payment is confirmed. ' + estimate.reason;
  const current = packet.current || {};
  for (const key of ['spendableHouseholdCash', 'nextSignificantObligations', 'creditRepayments']) {
    if (current[key]) current[key] = tagCardEstimate(current[key], estimate);
  }
  const forecast = packet.forecast;
  if (forecast && forecast.status !== 'unavailable') {
    for (const key of ['recommendation', 'currentPeriodAction', 'budgetCap', 'paydayAllocation',
      'predictedEndingBalance', 'upcomingModeledCommitments', 'majorPlanFunding']) {
      if (forecast[key]) forecast[key] = tagCardEstimate(forecast[key], estimate);
    }
    if (forecast.horizon && forecast.horizon.status !== 'unavailable') {
      forecast.horizon = { ...forecast.horizon, minBalance: null, minDate: null,
        minReason: strictEstimate ? estimate.reason : 'The projected low point waits until the card payment is confirmed.',
        cardCoverageEstimate: estimate };
    }
    if (forecast.facilityCrossings) forecast.facilityCrossings = withheldForCardEstimate('Forecast.projectDebts', estimate, projectionReason);
    if (forecast.payPeriodTotals) forecast.payPeriodTotals = tagPayPeriodTotalsEstimate(forecast.payPeriodTotals, estimate);
    // An unresolved purchase twin can sit on either side of its category's
    // allowance: Balance After Deductions is not published from it here.
    if (estimate.basis === Forecast.CARD_PURCHASE_TWIN_ESTIMATE_BASIS) {
      for (const [key, source] of [['predictedEndingBalance', 'Forecast.calendarPeriodWaterfalls'],
        ['payPeriodTotals', 'Forecast.payPeriodViews']]) {
        if (forecast[key]) forecast[key] = withheldForCardEstimate(source, estimate, estimate.reason);
      }
    }
    packet.forecast = { ...forecast, trust: 'estimated', cardCoverageEstimate: estimate };
  }
  return packet;
}

// The packet never says a Surplus that the page leaves out (#2810). The page itself is asked, once for all periods here
// (public/stack-shell.js unshown): the running one while the server has not read the saved pay periods since it started, for what a bill cost
// beyond what its saved period took then comes off nowhere and it could be too high; and one that a kept reading never saw.
const PERIODS_MISSING = 'saved-periods-not-read';
function withholdUnshown(packet, data) {
  if (data.periodHistoryStatus?.status !== 'unavailable' && !data.liveOverlay?.retainedRefresh) return;
  const rules = require('./page-answer').pageRules(), periods = packet.forecast?.payPeriodTotals?.periods || [];
  const list = periods.map(period => ({ start: period.periodStart, end: period.periodEnd, role: period.offset === 0 ? 'active' : 'future' }));
  for (const { start, periodsMissing } of rules.unshown(data, list)) {
    const period = periods.find(row => row.periodStart === start);
    for (const [key, reason] of [['balanceAfterDeductions', 'balance-after-deductions-unavailable'], ['stackSurplus', 'stack-surplus-unavailable']]) {
      if (period[key].status !== 'unavailable') period[key] = unavailable(periodsMissing ? PERIODS_MISSING : reason);
    }
  }
  if (!rules.periodsMissing(data)) return;
  packet.metadata.savedPeriods = { status: 'unavailable', reason: PERIODS_MISSING };
  const { forecast, actuals, uncertainty } = packet, reason = PERIODS_MISSING;
  if (forecast?.predictedEndingBalance && forecast.predictedEndingBalance.status !== 'unavailable') {
    forecast.predictedEndingBalance = { ...unavailable(reason), source: 'Forecast.calendarPeriodWaterfalls' };
  }
  for (const part of [forecast?.currentPeriodAction, actuals?.exclusionsCoverageConfidence, uncertainty?.incompleteCategoryCoverage]) {
    if (part?.categoryRemainingClaim === 'precise') part.categoryRemainingClaim = 'classified-incomplete';
  }
}

function operatingPlanNote(data, advice) {
  const overlay = data && data.liveOverlay;
  return (advice && advice.operatingPlanNote)
    || (overlay && overlay.operatingPlanNote)
    || 'Current plan unavailable. The dated opening is stale.';
}

// ATLAS-077: Forecast's named scheduled-amount state. recommend
// attaches it to its result only when unavailable, and projectDebts
// carries its own for the debt-walk window; either way, an attached
// unavailable state names dated amounts the packet's claims may
// depend on. This is NOT the operatingPlan gate: publications the
// unknowns do not touch stay ready, and only the affected claims
// below are qualified.
function scheduledAmountsOf(result) {
  const state = result && result.scheduledAmounts;
  return state && state.status === 'unavailable' ? state : null;
}

function scheduledAmountsProjection(state) {
  return {
    status: 'unavailable',
    reason: state.reason || 'scheduled-amount-unknown',
    unknowns: (Array.isArray(state.unknowns) ? state.unknowns : []).map(u => ({
      carrier: u.carrier || null,
      id: u.id || null,
      date: u.date || null,
      reason: u.reason || 'scheduled-amount-unknown',
    })),
  };
}

// An unknown dated on or before a claim's date sits where the
// claim asserts order or completeness: an earlier dated amount the
// packet cannot quantify means the "next" obligation or the day
// total built past it is not certifiable, however well-known the
// later rows are. The state's unknowns are unresolved by
// construction — waived, settled, excused and known rows never
// reach it — and a once outflow dated before the as-of is still
// owed (Forecast carries it at the opening), so no as-of lower
// bound applies here: an overdue unknown is an earlier obligation
// a "next" claim cannot skip.
function scheduledUnknownOnOrBefore(state, date) {
  if (!state || !date) return false;
  return (Array.isArray(state.unknowns) ? state.unknowns : [])
    .some(u => u.date && u.date <= date);
}

// The nearBoundary total is a sum over its own dated window
// [as-of, until]: only an unknown dated inside that window enters
// the sum's completeness. An overdue unknown is not an item of
// that window and does not qualify it.
function scheduledUnknownWithin(state, asOf, date) {
  if (!state || !date) return false;
  return (Array.isArray(state.unknowns) ? state.unknowns : [])
    .some(u => u.date && u.date >= asOf && u.date <= date);
}

function canonicalAsOf(data) {
  const overlay = data && data.liveOverlay;
  if (overlay && overlay.historicalOpeningAsOf) return overlay.historicalOpeningAsOf;
  return (data && data.plan && data.plan.opening && data.plan.opening.asOf)
    || (data && data.meta && data.meta.asOf)
    || null;
}

function money(value) {
  if (value == null || !isFinite(Number(value))) return null;
  return round2(value);
}

function allocatedMoney(row) {
  if (!row || typeof row !== 'object' || Array.isArray(row)) return null;
  return money(row.allocated);
}

function closedPeriodBillConfidence(tag) {
  return tag === 'confirmed' || tag === 'estimated' || tag === 'planned' ? tag : null;
}

function closedPeriodBillSettlement(tag) {
  return tag === 'upcoming' || tag === 'unverified' || tag === 'represented'
    ? tag
    : null;
}

function clipPacketText(value, max) {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  if (!trimmed) return null;
  return trimmed.length > max ? trimmed.slice(0, max) : trimmed;
}

// Copy one Forecast current-period bill. Settlement is Forecast-owned
// (represented | upcoming | unverified). Talk does not date-filter this
// list, invent paid rows, or treat unverified as unpaid.
function projectCurrentPeriodBill(item) {
  if (!item || typeof item !== 'object' || Array.isArray(item)) return null;
  const id = clipPacketText(item.id, 80);
  const label = clipPacketText(item.label, 120);
  if (!id && !label) return null;
  const row = {
    id,
    label,
    date: clipPacketText(item.date, 40),
    planned: money(item.planned),
    remaining: money(item.remaining),
    actual: item.actual == null ? null : money(item.actual),
    settlement: closedPeriodBillSettlement(item.settlement),
    confidence: closedPeriodBillConfidence(item.confidence),
  };
  // The owner's schedule-trust rule settled it on its due date; no bank
  // transaction was seen. Talk must not describe it as an observed payment.
  if (item.settlementBasis === 'schedule-trust-on-due') row.settlementBasis = 'schedule-trust-on-due';
  return row;
}

// The packet carries at most CURRENT_PERIOD_BILLS_MAX rows of the pay period
// it names (periodStart..periodEnd). Forecast's currentPeriodAction.bills is
// expanded from the cash lookback origin, which can reach back across several
// pay periods, so the rows are selected first and capped second: a long
// lookback must not crowd the named period's own rows out of the list.
// Selection is a projection of choices Forecast already made, not a rule of
// the packet's own: a row dated inside the period is kept, whatever its kind;
// a row dated before it is kept only when Forecast's current pay-period view
// itself lists that occurrence (id@date) on this period (its carry of an
// unproven earlier bill). Every other earlier row is lookback history the
// page does not name on this period either. billsTotal counts the selected
// rows and billsTruncated says the carried list is not all of them (capped,
// or a row could not be projected), so Talk never reads a short list as the
// whole pay period.
const CURRENT_PERIOD_BILLS_MAX = 32;

const billOccurrenceKey = item => (item.id || item.label || '') + '@' + item.date;

function currentViewBillKeys(advice) {
  const views = advice && Array.isArray(advice.payPeriodViews) ? advice.payPeriodViews : [];
  const current = views.find(view => view && view.timelineRole === 'current');
  const keys = new Set();
  for (const row of (current && Array.isArray(current.bills) ? current.bills : [])) {
    if (row && typeof row === 'object' && typeof row.date === 'string') keys.add(billOccurrenceKey(row));
  }
  return keys;
}

function selectCurrentPeriodBills(action, advice) {
  const items = action.bills;
  if (!Array.isArray(items)) return null;
  const start = typeof action.periodStart === 'string' ? action.periodStart : null;
  const end = typeof action.periodEnd === 'string' ? action.periodEnd : null;
  // Without both bounds there is no named period to select; the list is
  // published as Forecast gives it (capped), as before.
  if (!start || !end) return items;
  const listed = currentViewBillKeys(advice);
  return items.filter(item => {
    if (!item || typeof item !== 'object' || typeof item.date !== 'string') return false;
    if (item.date > end) return false;
    return item.date >= start || listed.has(billOccurrenceKey(item));
  });
}

// The Stack Bills card has a different membership from the action's obligations.
function projectStackBills(advice) {
  const view = advice.payPeriodViews?.find(period => period?.timelineRole === 'current');
  if (!Array.isArray(view?.bills)) return null;
  return stackBillRows(view).map(row => {
    const mark = billPaymentMark(row);
    // The active fixed-bill row keeps its scheduled amount. Its posted
    // partial is already in the action's actual and remaining fields.
    // Keep the existing evidence vocabulary and never claim a full payment.
    const postedPartial = view.role === 'active' && !view.capturedClose && row.kind === 'bill'
      && row.stackBillPaymentEvidence === 'pending' && row.stackBillPaid === false
      && row.paymentState === 'partly-paid' && row.partlyPaidRemainder === true
      && row.settlement === 'represented' && row.shortfallTrust === 'calculated' && !row.paymentPending
      && Number.isFinite(row.actual) && row.actual > 0 && Number.isFinite(row.remaining) && row.remaining > 0;
    return {
      id: clipPacketText(row.id, 80),
      label: clipPacketText(row.label || row.name, 120),
      date: clipPacketText(row.date, 40),
      amount: Number.isFinite(row.stackBillAmount) ? row.stackBillAmount : null,
      amountTrust: row.stackBillAmountTrust ?? null,
      stackBillPaid: typeof row.stackBillPaid === 'boolean' ? row.stackBillPaid : null,
      stackBillPaymentEvidence: postedPartial ? 'posted-differs' : row.stackBillPaymentEvidence ?? null,
      paidCheck: mark === null ? null : mark === 'paid',
    };
  });
}

function projectCurrentPeriodBills(items) {
  if (!Array.isArray(items)) return null;
  const out = [];
  for (const item of items) {
    if (out.length >= CURRENT_PERIOD_BILLS_MAX) break;
    const row = projectCurrentPeriodBill(item);
    if (row) out.push(row);
  }
  return out;
}

function currentPeriodBillsCompleteness(items, listed) {
  if (!Array.isArray(items) || !Array.isArray(listed)) return {};
  return {
    billsTotal: items.length,
    billsTruncated: listed.length < items.length,
  };
}

function currentPeriodBillsSection(action, advice) {
  if (action.unavailable === true) return { bills: null };
  const selected = selectCurrentPeriodBills(action, advice);
  const bills = projectCurrentPeriodBills(selected);
  if (action.scheduledActionsOnly && bills) {
    for (const bill of bills) {
      if (bill.settlement === 'represented') continue;
      const due = action.thisPaydayDue?.find(item => item.id === bill.id && item.date === bill.date);
      bill.actual = money(due?.actual);
    }
  }
  return { bills, ...currentPeriodBillsCompleteness(selected, bills) };
}

// Current-pay-period Balance After Deductions. Copies the active calendar
// waterfall remainder (income − bills − Household Budget). Talk leftover
// reprints this Forecast identity; it does not reconstruct one from
// paydayAllocation.runningLeftover. Packet path stays
// forecast.predictedEndingBalance for Talk allowlist continuity.
function projectPredictedEndingBalance(advice) {
  const periods = advice && advice.defaultView && advice.defaultView.calendarPeriods;
  const active = Array.isArray(periods)
    ? periods.find(row => row && row.role === 'active')
    : null;
  const amount = active && (active.balanceAfterDeductions != null
    ? active.balanceAfterDeductions
    : active.afterHouseholdBudget);
  if (amount == null || !Number.isFinite(Number(amount))) {
    return unavailable('balance-after-deductions-unavailable');
  }
  // Forecast's own qualification of this figure travels with it (Atlas #923
  // finding 1): null is calculated, 'estimated' stays estimated, and any
  // other value (unavailable, unknown) withholds the amount. Talk never
  // publishes BAD more strongly than Forecast does.
  const forecastTrust = active.balanceAfterDeductionsTrust == null
    ? 'calculated' : active.balanceAfterDeductionsTrust;
  if (forecastTrust !== 'calculated' && forecastTrust !== 'estimated') {
    return unavailable('balance-after-deductions-unavailable');
  }
  return {
    status: 'ok',
    source: 'Forecast.calendarPeriodWaterfalls',
    identity: 'balance-after-deductions',
    trust: forecastTrust,
    amount: money(amount),
    periodStart: active.start || null,
    periodEnd: active.end || null,
  };
}


// The pay-period totals Talk prints for the current and the next two pay
// periods, each with the terms Forecast already computed for it, so a reader
// can reproduce every total to the cent from what is published beside it.
// Copied from Forecast.payPeriodViews (timelineOffset 0, 1, 2); the packet
// adds no calculation, does not re-derive a term, and never publishes a
// figure more strongly than Forecast tags it.
//   balanceAfterDeductions = periodIncome - assignedBills - householdBudgetHold
//     - savingsItemSpending - heldOutflowSpending - manualCardPaymentBeyondMinimum
//     (Forecast's predictedEndingBalanceTerms; an absent adjustment is 0)
//   stackSurplus = income - bills - household - mortgage - credit
//     - savingsItemSpending - unexplainedPostedCash (Forecast's stackSummary.surplus terms)
//   billsEndingBalance = observedCash + futureIncome - remainingBills
//     - householdRemaining - otherOutflows - additionalCardCash
//     (Forecast.billsAccountPeriodBalance, which Forecast publishes for the
//     current pay period only; otherwise its reason)
// Each figure is published only when its published terms reproduce it to the
// cent (the packet checks that sum; it derives nothing from it), and is
// otherwise withheld with a reason rather than shown without its terms.
const PAY_PERIOD_TOTAL_OFFSETS = [0, 1, 2];
const BAD_TERM_KEYS = ['periodIncome', 'assignedBills', 'householdBudgetHold',
  'savingsItemSpending', 'heldOutflowSpending', 'manualCardPaymentBeyondMinimum',
  // Desk ruling (E) (#1573): the card targets less the minimums the bills hold, signed, copied as published.
  'cardRepaymentAdjustment'];
const SURPLUS_TERM_KEYS = ['income', 'bills', 'household', 'mortgage', 'credit', 'savingsItemSpending', 'unexplainedPostedCash'];
const BILLS_ENDING_TERM_KEYS = ['observedCash', 'futureIncome', 'remainingBills', 'householdRemaining',
  'otherOutflows', 'additionalCardCash'];
// Lead ruling on PR 2: these rows are new packet paths, so they publish at
// most 'estimated' (the stop-2 guard's ceiling for a new path), never more
// certain than Forecast tags them. A calculated Forecast figure therefore
// reads estimated here; an estimated one stays estimated.
const capNewPathTrust = trust => (trust === 'calculated' ? 'estimated' : trust);
const cents = value => Math.round(Number(value) * 100);
// The identity each published total satisfies: sum of signed terms (absent = 0).
const reproduces = (amount, terms, plus, minus) => cents(amount) === plus.reduce((s, k) => s + cents(terms[k] || 0), 0)
  - minus.reduce((s, k) => s + cents(terms[k] || 0), 0);

function copyTerms(terms, keys) {
  if (!terms || typeof terms !== 'object' || Array.isArray(terms)) return null;
  const out = {};
  for (const key of keys) {
    if (terms[key] == null) continue;
    const value = money(terms[key]);
    if (value == null) return null;
    out[key] = value;
  }
  return out;
}

function periodBalanceAfterDeductions(view) {
  const trust = view.balanceAfterDeductionsTrust == null ? 'calculated' : view.balanceAfterDeductionsTrust;
  const terms = view.predictedEndingBalanceTerms;
  const amount = money(view.balanceAfterDeductions);
  if (amount == null || (trust !== 'calculated' && trust !== 'estimated') || !terms
      || terms.identity !== 'balance-after-deductions' || terms.closes !== true
      || money(terms.balanceAfterDeductions) !== amount) {
    return unavailable('balance-after-deductions-unavailable');
  }
  const copied = copyTerms(terms, BAD_TERM_KEYS);
  if (!copied || copied.periodIncome == null || copied.assignedBills == null
      || copied.householdBudgetHold == null
      || !reproduces(amount, copied, ['periodIncome'], BAD_TERM_KEYS.slice(1))) {
    return unavailable('balance-after-deductions-terms-unavailable');
  }
  return { status: 'ok', identity: 'balance-after-deductions', trust: capNewPathTrust(trust), amount, terms: copied };
}

function periodStackSurplus(view) {
  const surplus = view.stackSummary && view.stackSummary.surplus;
  if (!surplus || typeof surplus !== 'object') return unavailable('stack-surplus-unavailable');
  const amount = money(surplus.amount);
  const trust = surplus.trust;
  if (amount == null || (trust !== 'calculated' && trust !== 'estimated')) {
    return unavailable('stack-surplus-unavailable');
  }
  const copied = copyTerms(surplus.terms, SURPLUS_TERM_KEYS);
  if (!copied || ['income', 'bills', 'household', 'mortgage', 'credit'].some(key => copied[key] == null)
      || !reproduces(amount, copied, ['income'], SURPLUS_TERM_KEYS.slice(1))) {
    return unavailable('stack-surplus-terms-unavailable');
  }
  return { status: 'ok', identity: 'stack-surplus', trust: capNewPathTrust(trust), amount, terms: copied };
}

function periodBillsEndingBalance(view) {
  const row = view.billsAccountPeriodBalance;
  if (!row || typeof row !== 'object' || row.source !== 'Forecast.billsAccountPeriodBalance') {
    return unavailable(view.timelineOffset === 0
      ? 'bills-ending-balance-unavailable' : 'bills-ending-balance-current-period-only');
  }
  const amount = money(row.amount);
  const trust = row.trust;
  if (row.status !== 'ready' || amount == null || (trust !== 'calculated' && trust !== 'estimated')) {
    return unavailable('bills-ending-balance-unavailable');
  }
  const terms = copyTerms({
    observedCash: row.observedCash, futureIncome: row.futureIncome, remainingBills: row.remainingBills,
    householdRemaining: row.household && row.household.remaining, otherOutflows: row.otherOutflows,
    additionalCardCash: row.additionalCardCash,
  }, BILLS_ENDING_TERM_KEYS);
  if (!terms || BILLS_ENDING_TERM_KEYS.some(key => terms[key] == null)
      || !reproduces(amount, terms, ['observedCash', 'futureIncome'], BILLS_ENDING_TERM_KEYS.slice(2))) {
    return unavailable('bills-ending-balance-terms-unavailable');
  }
  return { status: 'ok', identity: 'bills-ending-balance', source: 'Forecast.billsAccountPeriodBalance',
    trust: capNewPathTrust(trust), amount, terms };
}

function projectPayPeriodTotals(advice) {
  const views = advice && Array.isArray(advice.payPeriodViews) ? advice.payPeriodViews : [];
  const periods = [];
  for (const offset of PAY_PERIOD_TOTAL_OFFSETS) {
    const view = views.find(row => row && row.timelineOffset === offset);
    if (!view) continue;
    periods.push({
      offset,
      role: clipPacketText(view.timelineRole, 16),
      periodStart: clipPacketText(view.start, 40),
      periodEnd: clipPacketText(view.end, 40),
      projected: view.evidenceState === 'projected',
      balanceAfterDeductions: periodBalanceAfterDeductions(view),
      stackSurplus: periodStackSurplus(view),
      billsEndingBalance: periodBillsEndingBalance(view),
    });
  }
  if (!periods.length) return unavailable('pay-period-totals-unavailable');
  return { status: 'ok', source: 'Forecast.payPeriodViews', periods };
}

// Under a card coverage estimate (lead ruling on PR 2): the Bills ending
// balance is withheld with the estimate disclosure when a card payment or
// credit can affect Bills deductions; Balance After Deductions and the
// Stack surplus stay, already at most estimated.
// Owner decision A (#821 / #2234, 2026-12-07; Grok Bot Plan #6, 2026-12-06):
// when the only card-coverage estimate is an unconfirmed card-payment source
// (Forecast.CARD_PAYMENT_SOURCE_ESTIMATE_BASIS), the unclear receipt stays
// flagged on its own card only and the assistant publishes Forecast's Bills
// closing balance as the page does, tagged estimated with the estimate
// disclosure.
function tagPayPeriodTotalsEstimate(section, estimate) {
  if (!section || section.status !== 'ok') return section;
  const publishBillsEnding = estimate.basis === Forecast.CARD_PAYMENT_SOURCE_ESTIMATE_BASIS;
  return { ...section, trust: 'estimated', cardCoverageEstimate: estimate, periods: section.periods.map(period => ({
    ...period,
    billsEndingBalance: period.billsEndingBalance && period.billsEndingBalance.status === 'ok'
      ? (publishBillsEnding ? tagCardEstimate(period.billsEndingBalance, estimate)
        : withheldForCardEstimate('Forecast.billsAccountPeriodBalance', estimate, estimate.reason))
      : period.billsEndingBalance,
  })) };
}

// Why Savings is or is not published (lead, 2026-11-20: read the live reason
// privately next time). Statuses and reason codes only, copied from Forecast's
// savingsFunding and the current period's Stack Savings; no amount, date,
// name or account. A Forecast reason sentence is copied only when it holds no
// digit (a reason that ever carried a figure or date is replaced by a code).
const SAVINGS_REASON_WITHHELD = 'reason-withheld-contains-digits';
function savingsReason(value) {
  if (value == null) return null;
  if (typeof value !== 'string') return SAVINGS_REASON_WITHHELD;
  return /\d/.test(value) ? SAVINGS_REASON_WITHHELD : value;
}
function savingsStatusWord(value) {
  return typeof value === 'string' && /^[a-z][a-z-]*$/.test(value) ? value : null;
}
function savingsPart(part) {
  if (!part || typeof part !== 'object') return null;
  return { status: savingsStatusWord(part.status), reason: savingsReason(part.reason) };
}
function projectSavingsStatus(advice) {
  const funding = advice && advice.savingsFunding;
  if (!funding || typeof funding !== 'object') return unavailable('savings-funding-unavailable');
  // The transaction diagnostic is a two-part closed vocabulary, not a
  // provider role, row field, or free-form reason. Scope it to the funding
  // section and its identical period hold; do not change any other reason.
  const diagnostic = funding.status === 'unavailable' && typeof funding.transactionDiagnostic === 'string'
    && /^row-(?:identity-unavailable|date-unavailable|amount-unavailable|currency-unavailable|group-unproven|role-unavailable):(?:household-cash|household-reserve|revolving-credit|household-external|heloc|mortgage|unmapped|unknown)$/.test(funding.transactionDiagnostic)
    ? funding.transactionDiagnostic : null;
  const reported = funding.stock && funding.stock.reportedStock;
  const current = (Array.isArray(advice.payPeriodViews) ? advice.payPeriodViews : [])
    .find(view => view && view.timelineRole === 'current');
  const stack = current && current.stackSummary && current.stackSummary.savings;
  const codes = list => (Array.isArray(list) ? list : []).map(savingsStatusWordOrCode).filter(Boolean);
  return {
    status: 'ok',
    source: 'Forecast.savingsFunding',
    funding: diagnostic ? { ...savingsPart(funding), reason: diagnostic } : savingsPart(funding),
    period: diagnostic && funding.period?.status === 'unavailable' && funding.period.reason === funding.reason
      ? { ...savingsPart(funding.period), reason: diagnostic } : savingsPart(funding.period),
    backing: savingsPart(funding.backing),
    goalAllocation: savingsPart(funding.goalAllocation),
    stock: savingsPart(funding.stock),
    reportedStock: reported && typeof reported === 'object'
      ? { ...savingsPart(reported), freshness: savingsStatusWord(reported.freshness) } : null,
    stackSavings: stack && typeof stack === 'object'
      ? { goals: Array.isArray(stack.items) ? stack.items.length : 0,
        reasons: codes(stack.totals && stack.totals.reasons) }
      : null,
  };
}
// A Stack Savings reason code (for example 'balance-current' or
// 'owner-rule:balance-poured-nearest-due-first'); anything else is dropped.
function savingsStatusWordOrCode(value) {
  return typeof value === 'string' && /^[a-z][a-z-]*(:[a-z][a-z-]*)?$/.test(value) ? value : null;
}

// The Savings card's Completed badge for a row the packet already lists (#2430, Dale 2026-12-10 21:54 UTC on #821: "The assistant
// gets the Completed fact only"). Like the card, expose it whenever Forecast publishes completion.
function completedFact(detail) {
  const done = detail && detail.completed && typeof detail.completed === 'object' ? detail.completed : null;
  if (!done) return null;
  return { trust: savingsStatusWord(done.trust) };
}
// Item answers are a separate bounded projection. Keep savingsStatus
// status-only and do not read the ledger or derive a new funding basis.
function projectSavingsItems(data, advice) {
  if (advice.currentPeriodAction?.scheduledActionsOnly) return unavailable('scheduled-actions-only');
  const view = advice.payPeriodViews?.find(row => row?.timelineRole === 'current');
  const savings = view?.stackSummary?.savings;
  if (!Array.isArray(savings?.items)) return unavailable('stack-savings-unavailable');
  const details = new Map((savings.details || []).map(row => [row.key, row]));
  const rows = [
    ...savings.items.filter(row => row?.label).map(row => [row, details.get(row.id)]),
    ...Array.from(details.values()).filter(row => row.ownerPaid).map(row => [null, row]),
  ];
  return { status: 'ok', source: 'Forecast.stackSummary.savings', items: rows.map(([row, published]) => {
    // #1798 (Atlas's scope ruling, #2307 7621519937): a yearly-bill or reserve item's tally and what follows from it (Spent, Remaining,
    // funding basis) are shown on the authenticated Savings sheet only. The assistant keeps exactly the projection it had for these
    // items: Forecast marks that tally sheet-only and the assistant reads the detail without it. Nothing is recomputed here, and
    // commitment and group items (never marked) are projected unchanged.
    const sheetOnly = published?.commitmentCost?.taggedSpend?.sheetOnly === true;
    const detail = sheetOnly ? { key: published.key, label: published.label, ownerPaid: published.ownerPaid } : published;
    const id = detail?.key ?? row?.id;
    // Funded is the figure the card row and its sheet print (itemFunding.funded), a sheet-only item's too; null where they print a dash.
    const fundedFigure = published?.itemFunding ? published.itemFunding.funded : { amount: row?.saved, trust: row?.trust };
    const amount = published?.ownerPaid ? null : fundedFigure?.amount;
    const trust = fundedFigure?.trust;
    // The Goal those surfaces print beside it (stack-sheet.js savingsHtml, same order): a group's open members only (goalDisplay), else the
    // published basis, original cost, the goal's own plan amount or the row's need. A finished (tally-only), owner-closed or
    // paid goal gives no planned amount here, though its sheet prints one (owner decision, issue 821, Dec 10).
    const planned = detail?.commitmentCost?.originalCost?.status === 'known' ? detail.commitmentCost.originalCost.amount : null;
    const over = detail?.ownerPaid || detail?.linkedPaid || detail?.tallyOnly;
    const goal = sheetOnly || over ? null
      : detail?.goalDisplay ? detail.goalDisplay.plannedCost
      : [detail?.fundingBasis?.plannedCost, planned, detail && data.plan?.commitments?.find(entry =>
        Number.isFinite(entry?.amount) && [detail.key, detail.key.replace(/^commitment:/, '')].includes(entry.id))?.amount,
      (view.stackSummary.savingsAtBalance || savings).items.find(entry => entry.id === id)?.needed].find(Number.isFinite);
    const spend = detail && Forecast.savingsLinkTarget.displaySpend(detail, Forecast.budgetAsOf(data), data.liveOverlay);
    const spent = spend?.status === 'known' && Number.isFinite(spend.amount)
      ? { status: 'known', amount: spend.amount,
        ...(spend.retainedAsOf ? { retainedAsOf: spend.retainedAsOf } : {}) }
      : { status: spend?.status === 'withheld' ? 'withheld' : 'unpublished', amount: null };
    if (spend?.breakdown) spent.breakdown = { ...spend.breakdown };
    // A completed sheet has its own qualified Remaining, independent of
    // the open funding basis. Use exactly that value/trust, including zero
    // or a withheld amount, without borrowing allocation from today's pool.
    const remaining = detail?.completed
      ? { amount: detail.completed.remaining, trust: detail.completed.remainingTrust }
      : !detail?.ownerPaid && (spend?.status === 'known' || spend?.status === 'withheld')
        ? detail?.itemFunding?.remaining : null;
    const remainingKnown = Number.isFinite(remaining?.amount);
    return {
      id: clipPacketText(id, 120),
      label: clipPacketText(detail?.label ?? row?.label, 120),
      fundedAmount: Number.isFinite(amount) ? amount : null,
      fundedTrust: Number.isFinite(amount) ? savingsStatusWord(trust) : null,
      // funded is Forecast's published verdict; null (not known, never "not funded") where it publishes none.
      fundingBasis: Number.isFinite(goal) ? { plannedCost: goal, funded: detail?.fundingBasis?.funded ?? null } : null,
      spent,
      remaining: {
        status: remainingKnown ? 'known' : remaining ? 'withheld' : 'unpublished',
        amount: remainingKnown ? remaining.amount : null,
        trust: savingsStatusWord(remaining?.trust),
      },
      // The card's Completed badge on this row, at its published trust; null where the card shows none (#2430).
      completed: completedFact(detail),
    };
  }) };
}

// Smallest operating-picture projection: copy Forecast leftover stages plus
// the leftover-consuming allocated amounts Talk reprints. Talk does not
// reconstruct a stage by subtracting. This is not a payday calculator.
function projectPaydayAllocation(advice) {
  if (advice?.currentPeriodAction?.scheduledActionsOnly) return unavailable('scheduled-actions-only');
  const alloc = advice && advice.paydayAllocation;
  const leftover = alloc && alloc.runningLeftover;
  if (!leftover || typeof leftover !== 'object' || Array.isArray(leftover)) {
    return unavailable('payday-leftover-unavailable');
  }
  // N3: the remainder chain is Unknown (null) while this period's spending is incomplete; the
  // block says so with Forecast's reason instead of reading as a complete answer.
  const estimate = alloc.coverageEstimate && alloc.coverageEstimate.status === 'estimated'
    ? alloc.coverageEstimate : null;
  return {
    status: estimate ? 'estimated' : 'ok',
    ...(estimate ? { reason: estimate.reason } : {}),
    source: 'Forecast.paydayAllocation',
    runningLeftover: {
      currentBalance: money(leftover.currentBalance),
      afterBills: money(leftover.afterBills),
      afterHouseholdBudget: money(leftover.afterHouseholdBudget),
      afterDebtRepayment: money(leftover.afterDebtRepayment),
      afterBigPurchases: money(leftover.afterBigPurchases),
    },
    obligations: { allocated: allocatedMoney(alloc.obligations) },
    essentials: { allocated: allocatedMoney(alloc.essentials) },
    extraDebt: { allocated: allocatedMoney(alloc.extraDebt) },
  };
}


// Finish-line audit finding 12 (lead ruling (a), repair after #1081
// 6798337483): the packet carries Forecast's own trust tag only where
// Forecast publishes one for that exact figure, and never borrows a tag from
// a different figure because the amounts happen to match. Forecast tags
// neither spendable household cash (the sum of every household cash row;
// currentBalancePublication describes the Bills account alone) nor the weekly
// recommendation, so both read unknown until Forecast tags them natively
// (BACKLOG, After 1.0).
const UNTAGGED = { trust: 'unknown', trustSource: 'not-tagged-by-Forecast' };

const SOURCE_CONFIDENCE = new Set(['confirmed', 'estimated', 'planned']);
const CONFIDENCE_RANK = {
  unknown: 0,
  planned: 1,
  estimated: 2,
  confirmed: 3,
};

function sourceConfidence(event) {
  const tag = event && event.confidence;
  return SOURCE_CONFIDENCE.has(tag) ? tag : 'unknown';
}

function conservativeConfidence(tags) {
  const list = Array.isArray(tags) ? tags : [];
  if (!list.length) return 'unknown';
  let weakest = Infinity;
  for (const tag of list) {
    const normalized = SOURCE_CONFIDENCE.has(tag) ? tag : 'unknown';
    const rank = CONFIDENCE_RANK[normalized];
    if (rank < weakest) weakest = rank;
  }
  if (weakest === CONFIDENCE_RANK.unknown) return 'unknown';
  if (weakest === CONFIDENCE_RANK.planned) return 'planned';
  if (weakest === CONFIDENCE_RANK.estimated) return 'estimated';
  return 'confirmed';
}

function isNamedOutflow(event) {
  return !!(event && event.amount < 0 && event.kind !== 'noncash');
}

function isJointCashOutflow(event) {
  return isNamedOutflow(event) && event.jointCash !== false;
}

// The source event behind Forecast.nextDue, found by the same due-day rule
// (Forecast.dueOnOrAfter): an overdue outflow the walk still carries is due
// at as-of, so its own confidence tags the claim instead of 'unknown'.
function earliestNamedOutflow(events, asOf) {
  let best = null;
  let bestDate = null;
  for (const event of events || []) {
    if (!isNamedOutflow(event)) continue;
    const due = Forecast.dueOnOrAfter(event, asOf);
    if (due == null) continue;
    if (!best || due < bestDate) { best = event; bestDate = due; }
  }
  return best ? Object.assign({}, best, { date: bestDate }) : null;
}

function sameDayJointCashOutflows(events, asOf, date) {
  if (!date) return [];
  return (events || []).filter(event =>
    isJointCashOutflow(event) && Forecast.dueOnOrAfter(event, asOf) === date
  );
}

function eventByIdDate(events, id, date) {
  if (id == null || date == null) return null;
  for (const event of events || []) {
    if (event && event.id === id && event.date === date) return event;
  }
  return null;
}

// On payday the schedule can advance ahead of the cash walk. Forecast owns
// today's payable rows and their remaining amounts. Its walk supplies each
// row's cash-account classification for the next-payment-out total.
function scheduledPaymentEvents(action, events) {
  if (!Array.isArray(action.todayActions) || !Array.isArray(events)) return null;
  const result = [];
  const seen = new Set();
  for (const item of action.todayActions) {
    if (item.kind !== 'pay' || !item.id || seen.has(item.id) || item.date !== action.asOf || !Number.isFinite(item.amount)) return null;
    const matches = events.filter(event => event.id === item.id && event.date === item.date && isNamedOutflow(event));
    if (matches.length !== 1) return null;
    const [source] = matches;
    seen.add(item.id);
    result.push({ ...source, label: item.label, amount: -item.amount });
  }
  return result;
}

// The Budget page's own Forecast call (finish-line audit finding 12): one
// shared input builder, so the packet and the page give the same figures for
// the same served data.
function forecastAdvice(data, asOf, periods, settlementEvidence) {
  const plan = data && data.plan;
  if (!plan || !asOf) return null;
  // collectHeldTransactions only adds currentPeriodAction.heldTransactions
  // (projected by heldCurrentPeriodProjection below); every figure is the page's.
  return Forecast.recommend(plan, asOf, Object.assign(
    Forecast.budgetRecommendInputs(data, { periods, settlementEvidence }),
    { collectHeldTransactions: true }));
}

function projectDebtsFromAdvice(data, asOf, advice) {
  if (!advice || !data || !asOf) return null;
  return Forecast.projectDebts(data.plan, data.debts, asOf, Object.assign({},
    advice.simOptions || {}, {
      weeklyVariable: advice.weekly,
      extraFacilities: data.revolvingExtra,
    }));
}

// Bounded source-check receipt (metadata.sourceCheck). Projects only the
// serve lifecycle result the server captured for this read: whether the
// provider check behind the packet qualified, when its evidence was
// originally fetched, and when the serve completed. It never derives
// qualification from generatedAt, transport success, or the freshness block,
// and it never republishes raw overlay reason/error text — outcomes, sources
// and reasons come from the closed sets below, and any malformed or
// contradictory capture fails closed to the unavailable form.
const SOURCE_CHECK_SOURCES = new Set(['provider', 'memory']);
const SOURCE_CHECK_CACHE_NOTE =
  'Source evidence is process-local warm reuse; it can disappear on restart, sleep or deploy.';

function sourceCheckTimestamp(value) {
  if (typeof value !== 'string') return null;
  const match = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.(\d+))?(Z|[+-]\d{2}:?\d{2})$/.exec(value);
  if (!match) return null;
  const [, year, month, day, hour, minute, second, fraction, zone] = match;
  let offsetMs = 0;
  if (zone !== 'Z') {
    const sign = zone.startsWith('-') ? -1 : 1;
    const digits = zone.slice(1).replace(':', '');
    const offsetHour = Number(digits.slice(0, 2));
    const offsetMinute = Number(digits.slice(2, 4));
    if (offsetHour > 23 || offsetMinute > 59) return null;
    offsetMs = sign * (offsetHour * 60 + offsetMinute) * 60000;
  }
  // Date.parse/Date.UTC normalize impossible calendar dates (2026-02-29
  // becomes March 1), so validity is proven by a component round-trip:
  // rebuild the instant and read every field back in the stated offset.
  const utcMs = Date.UTC(
    Number(year), Number(month) - 1, Number(day),
    Number(hour), Number(minute), Number(second),
    fraction ? Number((fraction + '000').slice(0, 3)) : 0) - offsetMs;
  if (!Number.isFinite(utcMs)) return null;
  const back = new Date(utcMs + offsetMs);
  const coherent =
    back.getUTCFullYear() === Number(year)
    && back.getUTCMonth() === Number(month) - 1
    && back.getUTCDate() === Number(day)
    && back.getUTCHours() === Number(hour)
    && back.getUTCMinutes() === Number(minute)
    && back.getUTCSeconds() === Number(second);
  return coherent ? value : null;
}

function projectSourceCheck(input) {
  const raw = input && typeof input === 'object' ? input : null;
  const attemptedAt = sourceCheckTimestamp(raw && raw.attemptedAt);
  const unavailable = reason => ({
    outcome: 'unavailable',
    source: null,
    qualified: false,
    evidenceCheckedAt: null,
    attemptedAt,
    reason,
    cacheNote: null,
  });
  // No captured check means no provider check was attempted by this serve
  // (off/fixture/canonical modes): attemptedAt stays null and the packet's
  // generatedAt remains the serve time. A captured check — coherent or not —
  // keeps the serve-completion stamp, so an attempt is never confused with
  // evidence and a non-attempt is never dressed up as one.
  if (!raw || raw.check == null) {
    return {
      outcome: 'unavailable',
      source: null,
      qualified: false,
      evidenceCheckedAt: null,
      attemptedAt: null,
      reason: 'no-provider-check',
      cacheNote: null,
    };
  }
  const check = raw.check;
  if (typeof check !== 'object') return unavailable('invalid-source-check');
  if (check.retained === true && check.source === null && check.qualified === false && check.checkedAt === null) {
    return unavailable('refresh-not-started');
  }
  const source = SOURCE_CHECK_SOURCES.has(check.source) ? check.source : null;
  const evidenceCheckedAt = sourceCheckTimestamp(check.checkedAt);
  const cacheNote = source === 'memory' ? SOURCE_CHECK_CACHE_NOTE : null;
  if (check.qualified === true) {
    // Qualified requires a coherent capture: an allowed source AND the
    // check's valid original evidence timestamp AND the strict flag.
    if (source && evidenceCheckedAt) {
      return {
        outcome: 'qualified', source, qualified: true,
        evidenceCheckedAt, attemptedAt, reason: null, cacheNote,
      };
    }
    return unavailable('invalid-source-check');
  }
  if (check.qualified === false) {
    // The negative outcomes also require a coherent capture: an unlisted
    // source means no legitimate check ran, so fail closed like the
    // qualified branch instead of claiming unqualified/failed.
    if (!source) return unavailable('invalid-source-check');
    if (evidenceCheckedAt) {
      return {
        outcome: 'unqualified', source, qualified: false,
        evidenceCheckedAt, attemptedAt, reason: 'reconciliation-not-ready', cacheNote,
      };
    }
    if (check.checkedAt === null) {
      return {
        outcome: 'failed', source, qualified: false,
        evidenceCheckedAt: null, attemptedAt, reason: 'provider-check-failed', cacheNote,
      };
    }
    return unavailable('invalid-source-check');
  }
  return unavailable('invalid-source-check');
}

function retainedRefreshMetadata(retained, check) {
  const attempt = require('./live-plan').projectRetainedAttempt(retained.attempt);
  // Join the worker's rejection only to its own served receipt, including after a cold restore.
  if (attempt?.reason === 'current-plan-withheld' && retained.attempt.qualified === false
    && check?.retained === true && check.qualified === false && Array.isArray(check.displayHolds)
    && check.reason === attempt.reason && check.source === attempt.source
    && check.checkedAt === attempt.checkedAt && check.attemptedAt === attempt.attemptedAt) {
    const codes = ['operating-plan-unavailable', 'card-purchase-coverage-unconfirmed']
      .filter(code => check.displayHolds.includes(code));
    if (codes.length) attempt.displayHolds = codes;
  }
  return { schema: retained.schema, observedAt: retained.observedAt, asOf: retained.asOf, attempt,
    ...(retained.figureTrust === 'estimated' ? { figureTrust: 'estimated' } : {}) };
}

function metadataBlock(data, asOf, advice, settlement) {
  const salaryMatcherDiagnostic = SalaryDiagnostic.project(
    data?.liveOverlay?.observationReceipt?.salaryMatcherDiagnostic);
  const overlay = data && data.liveOverlay;
  const applied = !!(overlay && overlay.applied === true);
  const liveAsOf = applied
    ? (overlay.observedAsOf || overlay.effectiveAsOf || null)
    : null;
  let confidence = 'canonical-opening';
  if (overlay?.retainedRefresh) confidence = 'dated-opening';
  else if (applied) confidence = 'live';
  else if (overlay && overlay.applied === false) confidence = 'canonical-opening';
  const coverage = Array.isArray(data && data.coverage)
    ? data.coverage.map(row => ({
      source: row.source || null,
      what: row.what || null,
      status: row.status || null,
    }))
    : unavailable('no-coverage-rows');
  return {
    // Preserve wire order. finishPacket fills the request-specific fields.
    generatedAt: null,
    canonicalAsOf: canonicalAsOf(data),
    liveObservationAsOf: liveAsOf,
    effectiveAsOf: asOf,
    version: null,
    ...(salaryMatcherDiagnostic ? { observationReceipt: { salaryMatcherDiagnostic } } : {}),
    sourceCheck: null,
    // ATLAS-080: the loader outcome, projected as status + reason
    // only — never the evidence, the document, or its history. The
    // key is absent entirely when unconfigured, so an unconfigured
    // packet stays byte-identical to one built before this field
    // existed.
    ...(settlement && settlement.kind !== 'unconfigured' ? {
      settlementEvidence: settlement.kind === 'qualified'
        ? { status: 'qualified', reason: null }
        : { status: 'unavailable', reason: settlement.reason },
    } : {}),
    freshness: {
      liveOverlayApplied: applied,
      liveOverlayReason: overlay && overlay.reason ? overlay.reason : null,
      confidence,
      writesCanonicalState: false,
    },
    coverage: {
      summary: (data && data.meta && data.meta.coverage) || null,
      sources: coverage,
      knowledgeHorizonDays: advice && advice.knowledge ? advice.knowledge.days : null,
    },
  };
}

function datedOpeningCash(data, allocation, openingCash, note) {
  const basis = allocation?.cashBasis;
  const day = Forecast.financialDate(basis?.asOf);
  // Even on the same day, an applied refresh can replace the original cash.
  // Only the intact opening can support a historical balance.
  if (data.liveOverlay?.applied === true || !day || basis.datedOpening !== true
    || day !== openingCash.asOf || day !== canonicalAsOf(data) || !Number.isFinite(allocation.opening)) {
    return { status: 'unavailable', current: false, value: null, reason: 'historical-opening-cash-unavailable' };
  }
  return { status: 'dated-opening', current: false, value: money(allocation.opening), asOf: day,
    ...UNTAGGED, source: 'Forecast.paydayAllocation.opening', note };
}

function facilityBalanceFields(row, balance, creditUnavailable) {
  const posted = money(row.posted);
  // A missing or mismatched stock cannot establish the usage or room derived
  // from it. The limit and an independently observed pending amount still stand.
  if (creditUnavailable || (balance && (posted === null || posted !== balance.amount
      || !['calculated', 'estimated'].includes(balance.trust)))) {
    return { posted: null, used: null, available: null, overLimit: null, utilizationPct: null,
      trust: 'unknown', balanceAsOf: null };
  }
  if (balance) {
    // The date and trust belong to Credit's stock, including a retained reading.
    const trust = row.balanceTrust === 'estimated' ? 'estimated' : balance.trust;
    return {
      posted, trust: row.pendingUnknown ? 'unknown' : trust, balanceAsOf: balance.asOf,
      ...(trust === 'estimated' ? { trustReason: balance.reasons?.[0] || row.balanceReason || null } : {}),
    };
  }
  // Facilities outside Credit, including overdrafts, use Forecast.utilisation.
  return {
    posted,
    trust: row.pendingUnknown || posted === null ? 'unknown' : row.balanceTrust === 'estimated' ? 'estimated' : 'calculated',
    ...(row.balanceTrust === 'estimated' ? { balanceAsOf: row.balanceAsOf || null, trustReason: row.balanceReason || null } : {}),
  };
}

function currentCreditRepayments(credit) {
  const lines = credit?.lines;
  if (!Array.isArray(lines)) return unavailable('current-credit-lines-unavailable');
  // Count the notices the Credit sheet shows without publishing their rows.
  const unconfirmedPaymentCount = Array.isArray(credit.unconfirmedPayments)
    ? credit.unconfirmedPayments.filter(row => row && row.silentDestination !== true).length : 0;
  return {
    status: 'ok',
    source: 'Forecast.payPeriodViews.stackSummary.credit.lines',
    ...(unconfirmedPaymentCount ? { unconfirmedPaymentCount } : {}),
    lines: lines.map(line => {
      const { id, label, paidBack, target, confirmedPaymentSent } = line;
      // The current Credit row prints Forecast's one pair, creditRow (stack-credit.js creditRowHtml), a held card's included. State
      // that pair to the cent, null only where the row prints a dash. The words beside it say what backs it: a $0 printed for an
      // unknown side reads unavailable, and a held card's figures stay to-confirm at their own date, never a new reading.
      const pair = line.creditRow, held = line.cardActivityHold === true;
      const card = id !== 'heloc' && line.state !== 'not-a-spend-card';
      const printed = line.paidFromAnyAccount || line[line.creditDisplay?.paid || (card ? 'currentPurchaseRepayment' : 'paidBack')];
      // A payment noted to this card by amount prints from paidBack, at most the row's total.
      const paidFigure = printed?.amount === pair?.paid ? printed : pair?.paid > 0 ? paidBack : null;
      const charges = line.creditDisplay?.spent === 'displaySpent' ? line.displaySpent : line.spent;
      return {
        id, label,
        paidBack: money(pair?.paid),
        paidBackTrust: paidFigure?.trust || 'unavailable',
        paidBackIncludesPending: !card && paidBack?.reasons?.includes('includes-pending') === true,
        target: money(pair?.total),
        newChargesUnavailable: held || (card
          ? !Number.isFinite(charges?.amount) || ['unknown', 'unavailable'].includes(charges.trust)
          : target?.reasons?.includes('new-charges-unavailable') === true),
        ...(held ? { status: 'to-confirm' } : {}),
        ...(held && confirmedPaymentSent?.trust === 'calculated' && Number.isFinite(confirmedPaymentSent.amount)
          && confirmedPaymentSent.amount > 0 ? { confirmedPaymentSent: money(confirmedPaymentSent.amount) } : {}),
        // Only where the opened card prints "As of" (stack-credit.js holdNote).
        ...(held && line.cardActivityAsOf && !line.independentSpend && !line.independentPurchaseProgress ? { retainedAsOf: line.cardActivityAsOf } : {}),
      };
    }),
  };
}

function currentBlock(data, asOf, advice, used, settlement) {
  const plan = data && data.plan;
  if (!plan || !asOf) {
    return {
      spendableHouseholdCash: unavailable('missing-opening'),
      pending: unavailable('missing-opening'),
      debts: unavailable('missing-opening'),
      creditRepayments: unavailable('missing-opening'),
      nextSignificantObligations: unavailable('missing-opening'),
    };
  }
  const planUnavailable = operatingPlanUnavailable(data, advice);
  const unavailableReason = operatingPlanNote(data, advice);
  // The one published spendable figure: null (Unknown) when a household
  // chequing opening row has no numeric evidence. The internal walk seed
  // (startingCashAmount) is never published, dated or current.
  const spendable = Forecast.spendableHouseholdCash(plan);
  const openingCash = Forecast.openingCashState(plan);
  const events = advice && advice.sim && advice.sim.events
    ? advice.sim.events
    : null;
  const action = advice?.currentPeriodAction;
  const scheduleOnly = action?.scheduledActionsOnly === true;
  const dueDay = scheduleOnly ? action.asOf : asOf;
  // A bill its pending payment has paid is not due again (Forecast's own list, OD-089).
  const dueEvents = scheduleOnly ? scheduledPaymentEvents(action, events) : events && (advice.eventsToPay || events);
  const nextDue = dueEvents ? Forecast.nextDue(dueEvents, dueDay) : null;
  const nextOut = dueEvents ? Forecast.nextPaymentOut(dueEvents, dueDay) : null;
  const active = advice?.payPeriodViews?.find(view => view.timelineRole === 'current');
  const creditLines = active?.stackSummary?.credit?.lines;
  const rows = used && Array.isArray(used.rows)
    ? used.rows.map(row => ({
      id: row.id,
      label: row.label,
      pending: row.pendingUnknown ? null : money(row.pending),
      pendingUnknown: row.pendingUnknown === true,
      // #1884: Forecast could not read this card's balance, so its used
      // amount and room are unknown, never the whole limit.
      ...(row.balanceUnknown === true ? { balanceUnknown: true } : {}),
      used: money(row.used),
      limit: money(row.limit),
      available: money(row.available),
      overLimit: row.overLimit,
      utilizationPct: row.pct == null ? null : round2(row.pct),
      ...facilityBalanceFields(row, creditLines?.find(line => line.id === row.id)?.balance,
        !creditLines && data.debts?.some(debt => debt?.id === row.id)),
    }))
    : null;
  // Packet projection can withhold an otherwise readable balance. Do not let
  // Forecast.utilisation publish that same hidden balance through either total.
  const projectedBalanceHolds = rows?.filter(row => row.posted === null && !row.balanceUnknown)
    .map(row => row.id) || [];
  const availableUnknownFrom = [...new Set([...(used?.totalAvailableUnknownFrom || []), ...projectedBalanceHolds])];
  const overLimitUnknownFrom = [...new Set([...(used?.overLimitUnknownFrom || []), ...projectedBalanceHolds])];
  const snapshot = data.debts
    ? Forecast.compactSnapshot(data.debts, data.helocHistory)
    : null;
  const pendingUnknownCount = rows
    ? rows.filter(row => row.pendingUnknown).length
    : 0;
  const nextDueSource = earliestNamedOutflow(dueEvents, dueDay);
  const nextDueConfidence = nextDue && nextDueSource
    && nextDueSource.date === nextDue.due
    && nextDueSource.label === nextDue.what
    ? sourceConfidence(nextDueSource)
    : (nextDue ? 'unknown' : null);
  const nextOutConfidence = nextOut
    ? conservativeConfidence(
      sameDayJointCashOutflows(dueEvents, dueDay, nextOut.date).map(sourceConfidence)
    )
    : null;
  const nearBoundaryItems = !scheduleOnly && advice && advice.nearBoundary
    && Array.isArray(advice.nearBoundary.items)
    ? advice.nearBoundary.items.map(item => {
      const source = eventByIdDate(events, item.id, item.date);
      return {
        date: item.date || null,
        id: item.id || null,
        label: item.label || null,
        amount: money(item.amount),
        confidence: sourceConfidence(source),
      };
    })
    : null;
  // ATLAS-077 (B1a): a scheduled amount unknown dated on or before a
  // next-obligation claim makes that claim an ordering/completeness
  // assertion the packet cannot certify — the unknown row emits no
  // event, so the earliest KNOWN event is not thereby the next
  // obligation. Withhold only the affected claims and carry the
  // named state on the block; claims the unknowns postdate, and the
  // independently known stocks above, stay published. A carried
  // overdue unknown (dated before the as-of, still owed) qualifies
  // the next-obligation claims the same way; the dated nearBoundary
  // sum is qualified only by unknowns inside its own window.
  const schedAmounts = scheduledAmountsOf(advice);
  const nextDueWithheld = !!schedAmounts && !!nextDue
    && scheduledUnknownOnOrBefore(schedAmounts, nextDue.due);
  const nextOutWithheld = !!schedAmounts && !!nextOut
    && scheduledUnknownOnOrBefore(schedAmounts, nextOut.date);
  const nearBoundaryWithheld = !!schedAmounts && !!nearBoundaryItems
    && !!(advice.nearBoundary && advice.nearBoundary.until)
    && scheduledUnknownWithin(schedAmounts, asOf, advice.nearBoundary.until);
  const nextClaimsQualified = nextDueWithheld || nextOutWithheld || nearBoundaryWithheld;
  return {
    spendableHouseholdCash: (advice?.cardCoverageUnavailable === true || advice?.cardPurchaseCoverage?.unidentifiedReturn === true)
      && !(data.liveOverlay && data.liveOverlay.operatingPlan === 'unavailable')
      ? { status: 'unavailable', value: null, reason: advice.cardCoverageUnavailable === true ? unavailableReason : 'A credit into Bills is not identified yet.',
        ...cardCoverageIssueFields(data, advice),
        observedCash: Number.isFinite(spendable) ? money(spendable) : null,
        asOf: openingCash.asOf, source: 'Forecast.recommend' }
      : openingCash.status === 'unavailable'
      ? { status: 'unavailable', value: null, reason: openingCash.reason,
        asOf: canonicalAsOf(data), source: 'Forecast.spendableHouseholdCash' }
      : Number.isFinite(spendable)
      ? (planUnavailable
        ? datedOpeningCash(data, advice?.paydayAllocation, openingCash, unavailableReason)
        : {
          status: 'ok',
          value: money(spendable),
          ...UNTAGGED,
          source: 'Forecast.spendableHouseholdCash',
        })
      : unavailable('starting-cash-not-finite'),
    creditRepayments: settlement && settlement.kind === 'unavailable'
      ? unavailable(settlement.reason) : currentCreditRepayments(active?.stackSummary?.credit),
    pending: used
      ? {
        status: 'ok',
        totalKnownPending: money(used.totalPending),
        unknownFacilityCount: pendingUnknownCount,
        freshness: pendingUnknownCount > 0 ? 'incomplete' : 'known',
        source: 'Forecast.utilisation',
      }
      : unavailable('utilisation-unavailable'),
    debts: rows
      ? {
        status: 'ok',
        source: 'Forecast.utilisation',
        totalAvailableCredit: availableUnknownFrom.length ? null : money(used.totalAvailable),
        ...(availableUnknownFrom.length ? { totalAvailableCreditUnknownFrom: availableUnknownFrom } : {}),
        ...(used.totalAvailableTrust === 'estimated' && !projectedBalanceHolds.length
          ? { totalAvailableCreditTrust: 'estimated', totalAvailableCreditEstimatedFrom: used.totalAvailableEstimatedFrom || [] } : {}),
        overLimitCount: overLimitUnknownFrom.length ? null : used.overLimitCount,
        // #1884: the count over the still-readable rows is qualified and
        // carried beside the IDs that leave the full count unknown.
        ...(overLimitUnknownFrom.length
          ? { overLimitKnownCount: rows.filter(row => row.overLimit === true).length, overLimitUnknownFrom } : {}),
        securedDebt: snapshot ? money(snapshot.secured) : null,
        monthlyInterest: snapshot ? money(snapshot.monthlyInterest) : null,
        helocDirection: snapshot && snapshot.heloc ? snapshot.heloc : null,
        facilities: rows,
      }
      : unavailable('utilisation-unavailable'),
    nextSignificantObligations: settlement && settlement.kind === 'unavailable'
      ? { status: 'unavailable', reason: settlement.reason }
      : (planUnavailable
      ? unavailable(unavailableReason)
      : dueEvents
      ? {
        status: 'ok',
        ...(scheduleOnly ? { asOf: dueDay, scheduledActionsOnly: true } : {}),
        source: 'Forecast.nextDue / Forecast.nextPaymentOut / Forecast.recommend.nearBoundary',
        ...(nextClaimsQualified
          ? { scheduledAmounts: scheduledAmountsProjection(schedAmounts) }
          : {}),
        nextDue: nextDueWithheld ? null : nextDue ? {
          date: nextDue.due,
          label: nextDue.what,
          amount: money(nextDue.amount),
          daysUntil: nextDue.daysUntil,
          confidence: nextDueConfidence,
          ...(nextDue.overdue ? { overdue: true, scheduledDate: nextDue.scheduledDate } : {}),
        } : null,
        nextPaymentOut: nextOutWithheld ? null : nextOut ? {
          date: nextOut.date,
          label: nextOut.label,
          amount: money(nextOut.amount),
          count: nextOut.count,
          daysUntil: nextOut.daysUntil,
          confidence: nextOutConfidence,
          ...(nextOut.overdueCount ? { overdueCount: nextOut.overdueCount, overdueSince: nextOut.overdueSince } : {}),
        } : null,
        nearBoundary: nearBoundaryWithheld ? null : nearBoundaryItems
          ? {
            payday: advice.nearBoundary.payday || null,
            until: advice.nearBoundary.until || null,
            total: money(advice.nearBoundary.total),
            confidence: conservativeConfidence(nearBoundaryItems.map(item => item.confidence)),
            items: nearBoundaryItems,
          }
          : null,
      }
      : unavailable('forecast-events-unavailable')),
  };
}

function forecastBlock(data, asOf, advice, debtProj, periods, settlement) {
  // ATLAS-080: configured-but-unavailable settlement evidence
  // withholds the whole Forecast block wholesale — every key becomes
  // the same named unavailable shape, so no settlement-dependent
  // figure (recommendation, funding need, allocation, ending
  // balance) can survive anywhere inside it. The block is replaced,
  // never decomposed.
  if (settlement && settlement.kind === 'unavailable') {
    const reason = settlement.reason;
    return {
      status: 'unavailable',
      reason,
      source: 'settlement-evidence',
      recommendation: unavailable(reason),
      horizon: unavailable(reason),
      upcomingModeledCommitments: unavailable(reason),
      facilityCrossings: unavailable(reason),
      majorPlanFunding: unavailable(reason),
      currentPeriodAction: unavailable(reason),
      budgetCap: unavailable(reason),
      paydayAllocation: unavailable(reason),
      predictedEndingBalance: unavailable(reason),
      payPeriodTotals: unavailable(reason),
      savingsStatus: unavailable(reason),
      savingsItems: unavailable(reason),
    };
  }
  if (!advice) return unavailable('forecast-unavailable');
  if (operatingPlanUnavailable(data, advice)) {
    const reason = operatingPlanNote(data, advice);
    const overlay = data.liveOverlay;
    // The card-only gate withholds actionable cash advice, not the Bills card
    // that Stack still renders. Keep its existing projection, not the wider
    // obligations list. Never substitute a live row for a retained picture.
    const stackBills = advice.cardCoverageUnavailable === true
      && overlay?.applied === true && overlay.operatingPlan === 'live' && !overlay.retainedRefresh
      && !Forecast.liveOperatingPlanUnavailable(advice, overlay)
      ? projectStackBills(advice) : null;
    return {
      status: 'unavailable',
      reason,
      ...cardCoverageIssueFields(data, advice),
      source: 'Forecast.recommend',
      recommendation: unavailable(reason),
      horizon: unavailable(reason),
      upcomingModeledCommitments: unavailable(reason),
      facilityCrossings: unavailable(reason),
      majorPlanFunding: unavailable(reason),
      currentPeriodAction: {
        ...unavailable(reason),
        ...(stackBills?.length ? { stackBills } : {}),
      },
      budgetCap: unavailable(reason),
      paydayAllocation: unavailable(reason),
      predictedEndingBalance: unavailable(reason),
      payPeriodTotals: unavailable(reason),
      savingsStatus: unavailable(reason),
      savingsItems: unavailable(reason),
    };
  }
  const horizon = advice.knowledge || Forecast.knowledgeHorizon(data.plan, asOf);
  const capMonthly = advice.weekly == null
    ? null
    : money(Forecast.monthlyFromWeekly(advice.weekly));
  const budget = periods
    ? Forecast.budgetBreakdown(data.plan, periods,
      Forecast.budgetBreakdownInputs(data, advice, { weekly: advice.weekly, asOf: Forecast.budgetAsOf(data) }))
    : null;
  const infeasible = advice.infeasible
    ? {
      date: advice.infeasible.date || null,
      label: advice.infeasible.label || advice.infeasible.what || null,
      shortfall: money(advice.infeasible.shortfall || advice.infeasible.amount),
    }
    : null;
  const major = Array.isArray(advice.majorPlans)
    ? advice.majorPlans.map(item => ({
      id: item.id,
      label: item.label,
      date: item.date || null,
      verdict: item.verdict || null,
      ...(item.verdictTrust ? { verdictTrust: item.verdictTrust } : {}),
      ...(item.verdict == null && item.fundingReason ? { fundingReason: item.fundingReason } : {}),
      flexibility: item.flexibility || null,
      confidence: item.confidence || null,
      need: money(item.need),
      amountMin: money(item.amountMin),
      amountMax: money(item.amountMax),
      margin: money(item.margin),
      remaining: money(item.remaining),
    }))
    : [];
  // N3: verdicts computed while this period's spending is incomplete are estimates, said so
  // with the Forecast-published reason; never 'ok'.
  const coverageEstimate = advice.coverageEstimate && advice.coverageEstimate.status === 'estimated'
    ? advice.coverageEstimate : null;
  const majorStatus = coverageEstimate ? 'estimated' : 'ok';
  const majorReason = coverageEstimate ? { reason: coverageEstimate.reason } : {};
  const crossings = debtProj && Array.isArray(debtProj.crossings)
    ? debtProj.crossings.map(row => ({
      id: row.id,
      label: row.label,
      date: row.date,
      day: row.day,
      limit: money(row.limit),
      alreadyOver: row.alreadyOver === true,
      ...(row.pendingUnknown === true ? { pendingUnknown: true } : {}),
      ...(row.onOrBefore === true ? { onOrBefore: true } : {}),
    }))
    : [];
  const debtSchedAmounts = scheduledAmountsOf(debtProj);
  // A card whose pending is unknown has an unknown crossing: Forecast
  // withholds it and names the card. The packet carries that qualifier;
  // an empty list is then unavailable, not a complete set of zero.
  const crossingsUnknownFrom = debtProj && Array.isArray(debtProj.crossingsUnknownFrom)
    && debtProj.crossingsUnknownFrom.length ? debtProj.crossingsUnknownFrom.slice() : null;
  const crossingQualifiers = {
    ...(debtSchedAmounts ? { scheduledAmounts: scheduledAmountsProjection(debtSchedAmounts) } : {}),
    ...(crossingsUnknownFrom ? { pendingUnknownFrom: crossingsUnknownFrom } : {}),
    // Crossings walked from a stale card balance are estimates.
    ...(debtProj && debtProj.trust === 'estimated'
      ? { trust: 'estimated', staleBalances: (debtProj.staleBalances || []).map(row => ({ id: row.id, balanceAsOf: row.balanceAsOf })) } : {}),
  };
  const action = advice.currentPeriodAction || null;
  // #1727 (withholding map, part 2 gate 6): an unknown scheduled amount or date withholds the figures that
  // depend on it while the block stays `ok` (publications it does not touch stay ready). The block names why,
  // with Forecast's own reason and unknowns, so a reader of the block alone is not left with blanks and `ok`.
  const blockSchedAmounts = scheduledAmountsOf(advice) || debtSchedAmounts;
  // Amendment 3.3, decision 4: beside an unidentified credit into Bills, whether the plan holds is not known.
  const unidentifiedCredit = advice.cardPurchaseCoverage?.unidentifiedReturn === true;
  return {
    status: 'ok',
    source: 'Forecast.recommend',
    ...(blockSchedAmounts ? { reason: blockSchedAmounts.reason || 'scheduled-amount-unknown',
      scheduledAmounts: scheduledAmountsProjection(blockSchedAmounts) } : {}),
    recommendation: unidentifiedCredit ? unavailable('A credit into Bills is not identified yet.') : {
      weekly: money(advice.weekly),
      monthlyEquivalent: capMonthly,
      mode: advice.mode || null,
      // A withheld feasibility verdict is null (unknown) upstream;
      // collapsing it to boolean false would publish a definite
      // "does not hold" the forecast never reached (ATLAS-077 B1a).
      holds: advice.holds == null ? null : advice.holds === true,
      infeasible,
      ...UNTAGGED,
    },
    horizon: horizon
      ? {
        start: horizon.start || null,
        end: horizon.end || null,
        days: horizon.days || null,
        visibleWindowDays: (data.plan && data.plan.windowDays) || null,
        minBalance: advice.knowledge && advice.knowledge.min
          ? money(advice.knowledge.min.balance)
          : null,
        minDate: advice.knowledge && advice.knowledge.min
          ? advice.knowledge.min.date
          : null,
      }
      : unavailable('knowledge-horizon-unavailable'),
    upcomingModeledCommitments: major.length
      ? { status: majorStatus, source: 'Forecast.majorPlans', ...majorReason, items: major }
      : unavailable('no-major-plans'),
    // ATLAS-077 (B1a): when the debt walk withheld uncertain
    // crossings under the named state, an empty list is an
    // unavailable result, not a complete set of zero crossings —
    // it must not be promoted to {ok, []}. Crossings the walk did
    // publish (all established before the first unknown) stay
    // published, with the named state carried as the qualifier.
    facilityCrossings: (debtSchedAmounts || crossingsUnknownFrom) && !crossings.length
      ? { status: 'unavailable',
        reason: debtSchedAmounts ? debtSchedAmounts.reason || 'scheduled-amount-unknown' : 'pending-unknown',
        source: 'Forecast.projectDebts', ...crossingQualifiers }
      : crossings.length || (debtProj && Array.isArray(debtProj.crossings))
      ? { status: 'ok', source: 'Forecast.projectDebts', items: crossings, ...crossingQualifiers }
      : unavailable('debt-projection-unavailable'),
    majorPlanFunding: major.length
      ? { status: majorStatus, source: 'Forecast.majorPlans', ...majorReason, items: major }
      : unavailable('no-major-plans'),
    currentPeriodAction: action
      ? {
        status: 'ok',
        source: 'Forecast.currentPeriodAction',
        ...(action.scheduledActionsOnly ? {
          asOf: action.asOf,
          scheduledActionsOnly: true,
          todayActions: action.todayActions?.map(({ kind, id, label, date, amount }) =>
            ({ kind, id, label, date, amount: money(amount) })) ?? null,
        } : {}),
        mode: action.mode || null,
        periodStart: action.periodStart || null,
        periodEnd: action.periodEnd || null,
        nextPayday: action.nextPayday || null,
        remainingClaim: action.remainingClaim || null,
        categoryRemainingClaim: action.categoryRemainingClaim || null,
        essentialRemaining: money(action.essentialRemaining),
        weeklyCap: money(action.weeklyCap),
        noMovementToday: action.noMovementToday ?? null,
        currentShortfall: action.currentShortfall ?? null,
        ...currentPeriodBillsSection(action, advice),
        stackBills: projectStackBills(advice),
      }
      : unavailable('current-period-action-unavailable'),
    paydayAllocation: projectPaydayAllocation(advice),
    predictedEndingBalance: projectPredictedEndingBalance(advice),
    payPeriodTotals: projectPayPeriodTotals(advice),
    savingsStatus: projectSavingsStatus(advice),
    savingsItems: projectSavingsItems(data, advice),
    budgetCap: budget && budget.cap
      ? {
        status: 'ok',
        source: 'Forecast.budgetBreakdown.cap',
        weekly: money(budget.cap.weekly),
        monthlyEquivalent: money(budget.cap.monthly),
        hasDiscretionaryRoom: budget.cap.hasDiscretionaryRoom === true,
        discretionaryRoomWeekly: money(budget.cap.discretionaryRoomWeekly),
        essentialShortfallWeekly: money(budget.cap.essentialShortfallWeekly),
        inCapMonthly: money(budget.cap.inCapMonthly),
      }
      : unavailable('budget-cap-unavailable'),
  };
}

// The window's completeness and category claim never say more than the
// history source (scripts/periods.js metadata) does. A window holding a
// posted row periods.js could not read is incomplete; otherwise the window
// inherits the source: complete only when the source reports its coverage
// (window and HELOC) complete and reports malformed rows (the Lunch Money
// basis), false when the source is otherwise incomplete, and null (unknown)
// for a basis that reports neither.
function historyWindowClaim(source, window) {
  const malformed = Number(window.malformedTransactions) || 0;
  if (window.complete === false || malformed > 0) {
    return { complete: false, categoryClaim: 'incomplete', malformedTransactions: malformed };
  }
  const reportsMalformed = !!(source && source.malformedByMonth && typeof source.malformedByMonth === 'object');
  // A source that reports malformed rows also reports its coverage alone;
  // its own complete:false may come only from malformed rows elsewhere.
  // The fetch must also span this window (periods.js periodCoverage).
  const coverage = reportsMalformed && typeof source.coverageComplete === 'boolean'
    ? (source.coverageComplete && window.coverageComplete === true ? true
      : source.coverageComplete === false || window.coverageComplete === false ? false : null)
    : null;
  const complete = coverage === false ? false
    : source && source.complete === false && coverage !== true ? false
    : coverage === true ? true
    : null;
  let categoryClaim = source && typeof source.categoryClaim === 'string' ? source.categoryClaim : null;
  // The source's 'incomplete' may come only from malformed rows outside this
  // window; uncategorised rows are not attributed by window, so they keep it.
  if (categoryClaim === 'incomplete' && reportsMalformed
      && !(Number(source.uncategorisedTransactions) > 0)) {
    categoryClaim = 'precise';
  }
  return { complete, categoryClaim, malformedTransactions: reportsMalformed ? 0 : null };
}

function currentStackBudgetCategories(advice, action) {
  const rows = advice?.payPeriodViews?.find(view => view.role === 'active')?.householdBudget;
  if (!Array.isArray(rows)) return unavailable('current-period-categories-unavailable');
  const details = new Map((action?.categories || []).map(row => [row.id, row]));
  return rows.filter(row => row && row.label && !row.informational).map(row => {
    const detail = row.withheldReason === 'card-purchase-coverage' ? null : details.get(row.id);
    return {
      id: row.id, label: row.label, class: detail?.class || null,
      planned: money(row.planned), spent: money(row.spent),
      posted: money(detail?.posted), pending: money(detail?.pending),
      remaining: money(row.remaining),
      ...(row.plannedTrust === 'estimated' || (!row.plannedTrust && row.trust === 'estimated')
        ? { plannedTrust: 'estimated', estimateReason: row.estimateReason || null } : {}),
    };
  });
}

function actualsBlock(data, periods, advice, settlement) {
  const settlementWithheld = settlement && settlement.kind === 'unavailable'
    ? { status: 'unavailable', reason: settlement.reason }
    : null;
  const budget = data.plan && periods?.periods
    ? Forecast.budgetBreakdown(data.plan, periods,
      Forecast.budgetBreakdownInputs(data, advice, { weekly: advice && advice.weekly, asOf: Forecast.budgetAsOf(data) }))
    : null;
  const basis = (budget && budget.basis)
    || (data.plan && data.plan.budget && data.plan.budget.basis)
    || 'ytd';
  const window = periods?.periods?.[basis] || periods?.periods?.all;
  const action = advice && advice.currentPeriodAction;
  const uncategorised = window?.spending?.find(row => row && /uncategor/i.test(row.label));
  const history = window ? {
    status: 'ok',
    source: 'public/periods.json / Forecast.budgetBreakdown / Forecast.currentPeriodAction',
    window: {
      periodsAsOf: periods.asOf || null,
      thisMonth: periods.thisMonth || null,
      lastMonth: periods.lastMonth || null,
      basis,
      basisLabel: window.label || (budget && budget.basisLabel) || null,
      months: window.months || (budget && budget.months) || null,
      ...historyWindowClaim(periods.source, window),
    },
    totalsByCategory: (window.spending || []).map(row => ({
      label: row.label,
      total: money(row.total),
      type: row.type || null,
      types: row.types || null,
    })),
    spendingTotal: money(window.spendingTotal),
    feesTotal: money(window.feesTotal),
    interestTotal: money(window.interestTotal),
    budgetCategories: settlementWithheld
      ? settlementWithheld
      : budget && Array.isArray(budget.categories)
      ? budget.categories.map(row => ({
        id: row.id,
        label: row.label,
        class: row.class || null,
        historicalMonthly: money(row.historical),
        plannedMonthly: money(row.planned),
        source: row.source || null,
        // A carried-forward Lunch Money budget is an estimate (Q2).
        ...(row.targetTrust === 'estimated' ? { plannedTrust: 'estimated', estimateReason: row.targetEstimateReason || null } : {}),
      }))
      : unavailable('budget-breakdown-unavailable'),
  } : unavailable(periods?.periods ? 'actuals-window-unavailable' : 'periods-unavailable');
  const actuals = {
    ...history,
    currentPeriodCategories: settlementWithheld
      ? settlementWithheld
      : Forecast.liveOperatingPlanUnavailable(advice, data.liveOverlay)
      ? unavailable(operatingPlanNote(data, advice))
      : currentStackBudgetCategories(advice, action),
    exclusionsCoverageConfidence: {
      uncategorisedTotal: uncategorised ? money(uncategorised.total) : (window ? 0 : null),
      remainingClaim: action ? action.remainingClaim : null,
      categoryRemainingClaim: action ? action.categoryRemainingClaim : null,
      unclassifiedCount: action && action.unclassified ? action.unclassified.count : null,
    },
  };
  if (window) return actuals;
  // Only the current budget and remaining amounts are independent of this historical report.
  const categories = actuals.currentPeriodCategories;
  return { ...history, currentPeriodCategories: Array.isArray(categories)
    ? categories.map(({ posted, pending, ...budget }) => budget)
    : categories };
}

// Held current-period transactions: the to-do list behind
// unclassified.count, so the morning Lunch Money sort can clear prompts.
// Closed vocabulary only. Each item carries a packet-local key, its date,
// its Atlas account role, its Atlas budget row (a plan category id or
// 'uncategorised', else null), a coarse reason class, one fixed plain
// sentence, and its place among rows with the same date and role. Never an
// amount, payee, bank description, note, raw provider or category id, or
// Forecast's raw reason code. Nothing here reaches the page or the snapshot:
// only this packet asks Forecast for the list.
const HELD_REASONS = {
  'missing': ['data', 'Lunch Money gave Atlas too little about this transaction to place it.'],
  'unmapped-account': ['account', 'It is on an account Atlas has no mapping for.'],
  'unmapped-label': ['category', 'Its Lunch Money category matches no Atlas budget row.'],
  'no-category': ['category', 'It has no Lunch Money category.'],
  'ambiguous-category': ['category', 'Its Lunch Money category matches more than one Atlas budget row.'],
  'lunchmoney-label-unbudgeted-merchant-row': ['category', 'Its category points to a row Atlas does not budget for.'],
  'no-target-category-spend': ['category', 'It is filed to a category with no Atlas target.'],
  'non-calendar-category-spend': ['category', 'It is filed to a category Atlas does not budget by pay period.'],
  'no-row-category-refund': ['category', 'It looks like a refund but is not linked to a budget row.'],
  'income-category-debit': ['category', 'It is filed as income, but money went out.'],
  'transfer-debit-unproven': ['category', 'It is filed as a transfer or payment, but no other side was found.'],
  'transfer-debit-minimum-unknown': ['category', 'It is filed as a transfer or payment and may be a card minimum Atlas cannot confirm.'],
  'payee-category-contradiction': ['merchant', 'Its payee and its Lunch Money category disagree.'],
  'fuel-merchant-missing': ['merchant', 'It is filed as fuel but has no merchant to confirm it.'],
  'convenience-store-unconfirmed-fuel': ['merchant', 'It is filed as fuel at a store that may not sell fuel.'],
  'canadian-tire-unconfirmed': ['merchant', 'Atlas cannot tell which budget row this store purchase belongs to.'],
  'grocery-merchant-missing': ['merchant', 'It is filed as groceries but has no merchant to confirm it.'],
  'grocery-merchant-unconfirmed': ['merchant', 'It is filed as groceries at a store Atlas has not confirmed.'],
  'pets-not-dog-food': ['merchant', 'It is filed as pets but is not from a confirmed pet-food store.'],
  'personal-unassigned': ['owner', 'It is personal spending not yet assigned to one person.'],
  'bills-only-unmatched': ['bill', 'It is filed to a bills-only category but matches no planned bill.'],
  'beyond-late-bill': ['bill', 'It is the part of a late bill payment that the bill\'s own pay period did not take.'],
  'possible-card-paid-bill-new-price': ['bill', 'It may be a card-paid bill at a new price.'],
};
const HELD_DEFAULT = ['other', 'Atlas could not place it in a budget row.'];
const HELD_UNCATEGORISED = ['category', 'It is filed as uncategorised.'];
const HELD_ROLES = new Set(['household-cash', 'household-reserve', 'revolving-credit', 'heloc', 'mortgage',
  'household-external', 'unmapped']);
const HELD_MAX = 50;

function heldCurrentPeriodProjection(data, advice) {
  const action = advice && advice.currentPeriodAction;
  const rows = action && Array.isArray(action.heldTransactions) ? action.heldTransactions : null;
  if (!rows) return unavailable('held-transactions-unavailable');
  const categories = data && data.plan && data.plan.budget && Array.isArray(data.plan.budget.categories)
    ? data.plan.budget.categories : [];
  const budgetRows = new Set(categories.map(row => row && row.id).filter(id => typeof id === 'string'));
  const groups = new Map();
  const items = rows.slice(0, HELD_MAX).map((row, index) => {
    const date = typeof row.date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(row.date) ? row.date : null;
    const accountRole = HELD_ROLES.has(row.accountRole) ? row.accountRole : null;
    const budgetRow = row.budgetRow === 'uncategorised' || row.budgetRow === 'other-spend'
      || budgetRows.has(row.budgetRow) ? row.budgetRow : null;
    const [reasonClass, reason] = Object.hasOwn(HELD_REASONS, row.reason) ? HELD_REASONS[row.reason]
      : row.reason == null && row.budgetRow === 'uncategorised' ? HELD_UNCATEGORISED : HELD_DEFAULT;
    const group = date + '|' + accountRole;
    groups.set(group, (groups.get(group) || 0) + 1);
    return { key: 'held-' + (index + 1), date, accountRole, budgetRow, reasonClass, reason,
      ordinal: groups.get(group), group };
  });
  return {
    status: 'ok',
    source: 'Forecast.currentPeriodAction (held rows behind unclassified.count)',
    count: rows.length,
    listed: items.length,
    complete: action.unclassified ? items.length === action.unclassified.count : false,
    lookup: 'Search get_lunchmoney_transactions on each row\'s date and account. The ordinal counts held rows only, grouped by account role; it is not a locator. That search also returns rows Atlas is not holding, and two accounts can share one role. When more rows match than this list holds for that date and role, leave the row unresolved or ask, rather than guess.',
    items: items.map(({ group, ordinal, ...item }) => ({ ...item,
      ordinal: { n: ordinal, of: groups.get(group) } })),
  };
}

// Part (b) (lead dispatch 2026-11-17, Option S): each reviewed Lunch Money
// recurring item Atlas did not apply, from the one review provider-observe
// ran (currentPeriodActuals.lunchMoneyRecurring.refused). Each closed reason
// code reads as one fixed sentence; the Atlas row is re-checked against the
// plan. A refusal publishes no Lunch Money id, amount, payee or date.
// Read-only: it builds no matching or reconciliation logic.
//
// The `unnamed` list (lead dispatch, 2026-11-20) is the one place a Lunch Money
// recurring id is published: the reviewed items no identity rule names, so the
// links can be written. Each carries the numeric id (a string of digits),
// granularity, quantity, anchor, start and end dates, the Atlas role of its
// account and the dates of the transactions Lunch Money found for it, and
// nothing else; an item that did not read is {recurringId, status:'unavailable'}.
const RECURRING_REFUSALS = Object.freeze({
  'not-started': ['schedule', 'It has not started yet.'],
  'rule-names-no-event': ['link', 'The rule that names it points at no Atlas bill.'],
  'several-rules': ['link', 'More than one rule names it, so Atlas cannot tell which bill it is.'],
  'several-items': ['link', 'More than one recurring item names this bill.'],
  'no-plan-row': ['link', 'The bill it names is not in the plan.'],
  'plan-row-ambiguous': ['link', 'More than one plan row has the id it names.'],
  'plan-row-unsupported': ['row', 'This kind of plan row does not take its schedule from Lunch Money.'],
  'once-bill': ['row', 'The plan has this bill as a one-time payment.'],
  'account-mismatch': ['account', 'The plan row and the item are not both paid from household chequing.'],
  'date-invalid': ['schedule', 'One of its dates is not a real calendar day.'],
  'item-ended': ['schedule', 'It has ended, and this kind of plan row does not take an end date.'],
  'cadence-unmapped': ['schedule', 'Atlas cannot follow how often it repeats.'],
  'cadence-amount-unconfirmed': ['amount', 'It repeats on a different cadence from the plan, and its expected amount does not confirm the plan\'s.'],
  'day-after-statement-due': ['schedule', 'Its day would fall later than Atlas can confirm against the card statement.'],
  'cutover-unsafe': ['schedule', 'Moving to its day would skip or double a payment in one cycle.'],
  'expected-dates-mismatch': ['schedule', 'The dates Lunch Money expects do not fit how often it repeats.'],
  'link-anchor-missing': ['link', 'The link has no recorded start month (linkedFrom), so Atlas keeps the plan\'s dates.'],
  'link-anchor-conflict': ['link', 'Its links record different start months (linkedFrom), so Atlas keeps the plan\'s dates.'],
});
const RECURRING_REFUSAL_DEFAULT = ['other', 'Atlas did not apply its schedule.'];
const RECURRING_REFUSALS_MAX = 50;
// Closed fields only, copied one by one (never the entry object itself), and each value checked against its closed domain
// again here (the observation-time sanitizer is the first line, this is the second): an enumerated cadence word, a positive
// safe integer, real calendar days, an enumerated account role, strictly increasing found dates. An entry that fails is shown
// as unavailable (its id only), never copied. Ordered by numeric id; a row whose id is not all digits is skipped.
const UNNAMED_GRANULARITIES = Object.freeze(['day', 'week', 'month', 'year']);
const UNNAMED_ROLES = Object.freeze(['household-cash', 'household-reserve', 'revolving-credit', 'heloc', 'mortgage',
  'household-external', 'unmapped']);
function unnamedRecurringProjection(rows) {
  if (!Array.isArray(rows)) return unavailable('unnamed-list-unavailable');
  const day = v => {
    if (typeof v !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(v)) return false;
    const d = new Date(v + 'T00:00:00Z');
    return Number.isFinite(d.getTime()) && d.toISOString().slice(0, 10) === v;
  };
  const closed = row => row.status === 'read'
    && UNNAMED_GRANULARITIES.includes(row.granularity)
    && Number.isSafeInteger(row.quantity) && row.quantity >= 1
    && day(row.anchorDate)
    && (row.startDate === null || day(row.startDate)) && (row.endDate === null || day(row.endDate))
    && (row.accountRole === null || UNNAMED_ROLES.includes(row.accountRole))
    && Array.isArray(row.foundDates) && row.foundDates.every(day)
    && row.foundDates.every((d, i) => i === 0 || row.foundDates[i - 1] < d);
  const entries = [];
  for (const row of rows) {
    if (!row || typeof row.recurringId !== 'string' || !/^\d+$/.test(row.recurringId)) continue;
    if (!closed(row)) {
      entries.push({ recurringId: row.recurringId, status: 'unavailable', reason: 'schedule-unreadable' }); continue;
    }
    entries.push({ recurringId: row.recurringId, status: 'read', granularity: row.granularity, quantity: row.quantity,
      anchorDate: row.anchorDate, startDate: row.startDate, endDate: row.endDate, accountRole: row.accountRole,
      foundDates: row.foundDates.slice() });
  }
  entries.sort((a, b) => (BigInt(a.recurringId) < BigInt(b.recurringId) ? -1 : BigInt(a.recurringId) > BigInt(b.recurringId) ? 1 : 0));
  const items = entries.slice(0, RECURRING_REFUSALS_MAX);
  return { status: 'ok', count: entries.length, listed: items.length, complete: items.length === entries.length, items,
    note: 'Reviewed Lunch Money recurring items that no identity rule names, so a rule can name them by id. Schedule and the dates of the transactions Lunch Money found only; no payee, description, amount, notes or category. An item whose schedule did not read is listed as unavailable.' };
}
function recurringRefusalsProjection(data) {
  const actuals = data && data.liveOverlay && data.liveOverlay.currentPeriodActuals;
  const block = actuals && actuals.lunchMoneyRecurring;
  if (!block || block.status !== 'read' || !Array.isArray(block.refused) || !block.dropped) {
    return unavailable('recurring-review-unavailable');
  }
  const plan = (data && data.plan) || {};
  const ids = rows => new Set((Array.isArray(rows) ? rows : []).map(row => row && row.id).filter(id => typeof id === 'string'));
  const bills = ids(plan.bills), obligations = ids(plan.obligations);
  const items = block.refused.slice(0, RECURRING_REFUSALS_MAX).map((row, i) => {
    const [reasonClass, reason] = Object.hasOwn(RECURRING_REFUSALS, row && row.reasonCode)
      ? RECURRING_REFUSALS[row.reasonCode] : RECURRING_REFUSAL_DEFAULT;
    return { key: 'refused-' + (i + 1),
      billId: row && bills.has(row.billId) ? row.billId : null,
      obligationId: row && obligations.has(row.obligationId) ? row.obligationId : null,
      reasonClass, reason };
  });
  const dropped = key => Number.isSafeInteger(block.dropped[key]) && block.dropped[key] >= 0 ? block.dropped[key] : null;
  return { status: 'ok', source: 'provider-observe:lunchmoney', unnamed: unnamedRecurringProjection(block.unnamed),
    count: block.refused.length, listed: items.length, complete: items.length === block.refused.length,
    items,
    notApplied: { notReviewed: dropped('not-reviewed'), notNamed: dropped('not-named'), scheduleInvalid: dropped('schedule-invalid') },
    note: 'Reviewed Lunch Money recurring items Atlas did not apply; the plan\'s own schedule stands for each. notApplied counts items set aside before review: suggestions, items no rule names, and items whose schedule did not read.' };
}

function uncertaintyBlock(data, periods, questionsMarkdown, advice) {
  const overlay = data && data.liveOverlay;
  const refused = Array.isArray(overlay && overlay.refused)
    ? overlay.refused.map(row => ({
      locator: row.locator || null,
      fact: row.fact || null,
      reason: row.reason || null,
      evidenceDate: row.evidenceDate || null,
    }))
    : [];
  const used = data && data.debts
    ? Forecast.utilisation(data.debts, data.revolvingExtra, data.plan)
    : null;
  const staleOrManual = [];
  if (used && Array.isArray(used.rows)) {
    for (const row of used.rows) {
      if (row.pendingUnknown) {
        staleOrManual.push({
          id: row.id,
          label: row.label,
          kind: 'unknown-pending',
        });
      }
      if (row.balanceUnknown) {
        staleOrManual.push({
          id: row.id,
          label: row.label,
          kind: 'unknown-balance',
          note: 'The balance could not be read, so the credit used and the credit left on this card are unknown; the limit is not money available to spend.',
        });
      }
      if (row.balanceTrust === 'estimated') {
        staleOrManual.push({
          id: row.id,
          label: row.label,
          kind: 'stale-balance',
          balanceAsOf: row.balanceAsOf || null,
          trust: 'estimated',
        });
      }
    }
  }
  const window = periods && periods.periods
    ? (periods.periods[(data.plan && data.plan.budget && data.plan.budget.basis) || 'ytd']
      || periods.periods.all)
    : null;
  const uncategorised = window && Array.isArray(window.spending)
    ? window.spending.find(row => row && /uncategor/i.test(row.label))
    : null;
  const action = advice && advice.currentPeriodAction;
  const providerGaps = refused.filter(row => row.reason);
  const ownerQuestions = unresolvedQuestions(questionsMarkdown);
  return {
    staleOrManualAccounts: staleOrManual,
    incompleteCategoryCoverage: {
      uncategorisedTotal: uncategorised ? money(uncategorised.total) : null,
      unclassifiedCurrentPeriod: action && action.unclassified
        ? {
          posted: money(action.unclassified.posted),
          pending: money(action.unclassified.pending),
          count: action.unclassified.count,
        }
        : null,
      categoryRemainingClaim: action ? action.categoryRemainingClaim : null,
      heldCurrentPeriod: heldCurrentPeriodProjection(data, advice),
    },
    providerGaps,
    recurringScheduleRefusals: recurringRefusalsProjection(data),
    liveOverlayFailed: overlay && overlay.applied === false
      ? { reason: overlay.reason || 'overlay-failed' }
      : null,
    // ATLAS-077: the named scheduled-amount unknowns behind any
    // qualified claim above, with Forecast's reason — an affected
    // claim's absence from the packet is never left unexplained.
    ...(scheduledAmountsOf(advice)
      ? { scheduledAmounts: scheduledAmountsProjection(scheduledAmountsOf(advice)) }
      : {}),
    ownerQuestions,
  };
}

const DECISION_POSTURE_FIELDS = [
  'posture',
  'velocity',
  'resilience',
  'breathingRoom',
  'knownCommitments',
  'cheapestWhenBrittle',
  'numericThreshold',
  'forecastApplication',
  'provenance',
  'provenanceDate',
  'provenanceNote',
  'note',
];

function projectDecisionPosture(data) {
  const row = data && data.plan && data.plan.decisionPosture;
  if (!row || typeof row !== 'object' || Array.isArray(row)) {
    return unavailable('decision-posture-unavailable');
  }
  const projected = {
    status: 'ok',
    source: 'data.json plan.decisionPosture',
  };
  for (const key of DECISION_POSTURE_FIELDS) {
    const value = row[key];
    if (typeof value === 'string' && value) projected[key] = value;
    else projected[key] = null;
  }
  return projected;
}

function looksSanitized(packet) {
  const blob = JSON.stringify(packet == null ? {} : packet);
  if (/"providerAccountId"\s*:/.test(blob)) return false;
  if (/"providerTransactionId"\s*:/.test(blob)) return false;
  if (/"accountId"\s*:/.test(blob)) return false;
  if (/"payee"\s*:/.test(blob)) return false;
  if (/"original_name"\s*:/.test(blob)) return false;
  if (/"account_id"\s*:/.test(blob)) return false;
  if (/"plaid_account_id"\s*:/.test(blob)) return false;
  if (/"transactions"\s*:\s*\[/.test(blob)) return false;
  if (/Bearer\s+\S+/.test(blob)) return false;
  if (/LUNCHMONEY_ACCESS_TOKEN/.test(blob)) return false;
  if (/SITE_PASSWORD/.test(blob)) return false;
  if (/SESSION_SECRET/.test(blob)) return false;
  if (/ATLAS_ASSISTANT_TOKEN/.test(blob)) return false;
  if (/ATLAS_TALK_GEMINI_API_KEY/.test(blob)) return false;
  if (/ATLAS_PROVIDER_ACCOUNT_MAP_JSON/.test(blob)) return false;
  if (/\b\d{4}[ -]?\d{4}[ -]?\d{4}[ -]?\d{4}\b/.test(blob)) return false;
  return true;
}

function buildPacket(opts) {
  opts = opts || {};
  const data = opts.data;
  if (!data || !data.plan) {
    throw new Error('Assistant packet requires served Atlas data.');
  }
  const periods = opts.periods !== undefined ? opts.periods : loadPeriods(opts.periodsPath);
  const questionsMarkdown = opts.questionsMarkdown !== undefined
    ? opts.questionsMarkdown
    : (fs.existsSync(opts.questionsPath || DEFAULT_QUESTIONS)
      ? fs.readFileSync(opts.questionsPath || DEFAULT_QUESTIONS, 'utf8')
      : '');
  const asOf = Forecast.budgetAsOf(data);
  // ATLAS-080: normalize the served settlement outcome once. Only a
  // qualified outcome's verified effective evidence is threaded into
  // Forecast; an unavailable outcome withholds below and passes no
  // evidence anywhere.
  const settlement = settlementOutcomeOf(data);
  const qualifiedEvidence = settlement.kind === 'qualified' ? settlement.evidence : null;
  const advice = forecastAdvice(data, asOf, periods, qualifiedEvidence);
  const used = Forecast.utilisation(data.debts, data.revolvingExtra, data.plan);
  const debtProj = projectDebtsFromAdvice(data, asOf, advice);
  const packet = {
    schema: SCHEMA,
    writesCanonicalState: false,
    productionWrite: false,
    unattended: false,
    authority: {
      planner: 'Forecast',
      observation: 'scripts/live-plan.js',
      actuals: 'public/periods.json',
      questions: 'docs/01_OPEN_QUESTIONS.md',
      note: 'This packet exposes Atlas/Forecast results. It is not a second planner.',
    },
    policy: {
      decisionPosture: projectDecisionPosture(data),
    },
    metadata: metadataBlock(data, asOf, advice, settlement),
    current: currentBlock(data, asOf, advice, used, settlement),
    forecast: forecastBlock(data, asOf, advice, debtProj, periods, settlement),
    actuals: actualsBlock(data, periods, advice, settlement),
    uncertainty: uncertaintyBlock(data, periods, questionsMarkdown, advice),
  };
  applyCardEstimate(packet, advice);
  withholdUnshown(packet, data);
  return finishPacket(packet, {
    now: opts.now || new Date().toISOString(),
    version: versionIdentifier(opts.env || process.env),
    sourceCheck: opts.sourceCheck,
    retainedRefresh: data.liveOverlay?.retainedRefresh,
  });
}

// The caller owns this copy. A simultaneous reader can have another clock,
// evidence receipt and matching display holds even for the same calculation.
function finishPacket(packet, { now, version, sourceCheck, retainedRefresh }) {
  const metadata = packet.metadata;
  metadata.generatedAt = now;
  metadata.version = version;
  metadata.sourceCheck = projectSourceCheck(sourceCheck);
  if (retainedRefresh) {
    metadata.freshness.retainedRefresh = retainedRefreshMetadata(retainedRefresh, sourceCheck?.check);
  }
  if (!looksSanitized(packet)) {
    throw new Error('Assistant packet is not sanitized.');
  }
  return packet;
}

// An earlier finished packet as the answer of now: no figure in it moves and its own time stays. It is no longer called live, and the check
// of now is the one that was not begun.
function datePacket(packet, attempt) {
  const { metadata } = packet, { freshness, effectiveAsOf, generatedAt } = metadata, before = freshness.retainedRefresh;
  freshness.confidence = 'dated-opening';
  freshness.retainedRefresh = retainedRefreshMetadata({ schema: 'atlas-latest-complete-refresh/v1',
    observedAt: metadata.sourceCheck.evidenceCheckedAt || generatedAt, asOf: effectiveAsOf, ...before, attempt });
  metadata.sourceCheck = projectSourceCheck({ check: { ...attempt, retained: true }, attemptedAt: attempt.attemptedAt });
  return packet;
}

function tokenConfigured(env) {
  const token = env && env.ATLAS_ASSISTANT_TOKEN;
  return typeof token === 'string' && token.length >= TOKEN_MIN_LENGTH;
}

module.exports = {
  UNNAMED_GRANULARITIES,
  UNNAMED_ROLES,
  recurringRefusalsProjection,
  RECURRING_REFUSALS,
  SCHEMA,
  CURRENT_PERIOD_BILLS_MAX,
  TOKEN_MIN_LENGTH,
  DEFAULT_PERIODS,
  DEFAULT_QUESTIONS,
  DECISION_POSTURE_FIELDS,
  buildPacket,
  finishPacket,
  datePacket,
  parseOpenQuestions,
  unresolvedQuestions,
  versionIdentifier,
  looksSanitized,
  projectDecisionPosture,
  heldCurrentPeriodProjection,
  projectSavingsItems,
  HELD_REASONS,
  loadPeriods,
  tokenConfigured,
  clone,
};
