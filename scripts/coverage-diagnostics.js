'use strict';
// Diagnostic transport only. These fixed codes and bounded counts never decide
// qualification, coverage, figures, retention or write admission.
const OVERLAY_FAILURE_CODES = new Set([
  'provider-unavailable', 'provider-request-timeout', 'stale-live-cash-evidence',
  'missing-live-cash-evidence', 'unknown-live-cash-evidence', 'conflicting-live-cash-evidence',
  'pending-freshness-unproven',
  'posted-window-truncated', 'posted-window-unproven',
  'live-observation-unavailable', 'duplicate-provider-account-id',
  'missing-required-cash-mapping', 'unsupported-atlas-role', 'invalid-atlas-account-id',
  'live-account-map-invalid', 'fixture-map-not-live', 'same-day-event-representation-unknown',
]);
const CODES = new Set([
  'posted-duplicate', 'posted-duplicate-conflict', 'sync-evidence-stale',
  'sync-evidence-failed', 'sync-evidence-invalid', 'currency-unconfirmed',
  'cash-currency-unconfirmed', 'card-coverage-unconfirmed', 'dropped-row',
  'unmapped-account', 'posting-status-unconfirmed', 'split-unreconciled',
  'transactions-missing', 'window-bounds-missing', 'window-completion-unproven',
  'window-truncated', 'pending-coverage-incomplete', 'has-more-missing',
  'has-more-invalid', 'transactions-array-malformed', 'empty-page-with-more',
  'page-limit-reached', 'sanitization-failed', 'diagnostic-unavailable',
  ...OVERLAY_FAILURE_CODES, 'overlay-failure-unclassified',
]);
const MAX_COUNT = 1000000000;
function merge(target, source) {
  if (!source || typeof source !== 'object' || Array.isArray(source)) return target;
  for (const code of CODES) {
    const count = source[code];
    if (!Number.isSafeInteger(count) || count <= 0) continue;
    const before = Number.isSafeInteger(target[code]) && target[code] > 0 ? target[code] : 0;
    target[code] = Math.min(MAX_COUNT, before + Math.min(MAX_COUNT, count));
  }
  return target;
}
function record(source) {
  const reasons = merge({}, source || { 'diagnostic-unavailable': 1 });
  return { type: 'live-refresh-coverage', reasons };
}
// sanitizeLiveFailureReason also serves the incumbent UI/legacy error path and
// may return free-form text. It must never expand this log's closed vocabulary.
function overlayFailure(reason) {
  return { [OVERLAY_FAILURE_CODES.has(reason) ? reason : 'overlay-failure-unclassified']: 1 };
}
// Display admission is downstream of source qualification. These enums are
// not evidence and never return refs, raw card identities, dates, amounts or text.
const DISPLAY_KINDS = ['operating-plan-unavailable', 'card-purchase-coverage-unconfirmed'];
const CARD_KINDS = [
  'coverage-account-unconfirmed', 'coverage-bills-backing-unconfirmed',
  'coverage-currency-or-amount-unconfirmed', 'coverage-date-unconfirmed',
  'coverage-history-incomplete', 'coverage-identity-ambiguous',
  'coverage-minimum-amount-unknown', 'coverage-opening-entry-invalid',
  'coverage-opening-not-pay-period-start', 'coverage-opening-unconfirmed',
  'coverage-pay-down-card-activity-unexpected', 'coverage-payment-account-unconfirmed',
  'coverage-payment-destination-unconfirmed', 'coverage-payment-group-unconfirmed',
  'coverage-payment-intent-or-pair-unconfirmed', 'coverage-payment-or-credit-purpose-unconfirmed',
  'coverage-payment-pair-ambiguous', 'coverage-payment-reversal-unresolved',
  'coverage-payment-scheduled-overlap-unresolved', 'coverage-payment-source-unconfirmed',
  'coverage-pending-before-opening-unconfirmed', 'coverage-pending-status-unconfirmed',
  'coverage-period-unavailable', 'coverage-purchase-purpose-unconfirmed',
  'coverage-records-invalid', 'coverage-refund-unconfirmed', 'coverage-replacement-ambiguous',
  'coverage-reversal-unconfirmed', 'coverage-weekly-funded-payment-unmodeled',
];
// Only exact, closed Atlas plan keys receive a neutral code. No arbitrary
// account key, provider ID, label, hash or per-attempt order enters the log.
const CARD_CODES = new Map([
  ['cashback', 'card-01'], ['tdcc', 'card-02'], ['mbna', 'card-03'],
  ['travelvisa', 'card-04'], ['triangle', 'card-05'], ['heloc', 'card-06'],
]);
function closedCardHolds(value) {
  const rows = Array.isArray(value) ? value : [];
  return [...CARD_CODES.values()].flatMap(cardCode => CARD_KINDS
    .filter(kind => rows.some(row => row?.cardCode === cardCode && row.kind === kind))
    .map(kind => ({ cardCode, kind })));
}
function displayHoldDetail(coverage) {
  const issues = Array.isArray(coverage?.issues) ? coverage.issues : [];
  const cardKinds = CARD_KINDS.filter(code => issues.some(row => row?.code === code));
  const local = Array.isArray(coverage?.unconfirmedCards) ? coverage.unconfirmedCards : [];
  const knownCardKinds = CARD_KINDS.filter(code => local.some(row => Array.isArray(row?.codes) && row.codes.includes(code)));
  const replacement = 'coverage-replacement-ambiguous';
  const scoped = Array.isArray(coverage?.refreshHoldCards) ? coverage.refreshHoldCards : [];
  if (cardKinds.length === 1 && cardKinds[0] === replacement && scoped.length) knownCardKinds.push(replacement);

  const localHolds = local.flatMap(row => Array.isArray(row?.codes)
    ? row.codes.map(kind => ({ cardCode: CARD_CODES.get(row.cardId), kind }))
    : []);
  // A certified refresh scope is specifically replacement evidence. Other
  // cohort issues, including an unassigned payment, never inherit its card.
  const scopedHolds = cardKinds.includes(replacement)
    ? scoped.map(row => ({ cardCode: CARD_CODES.get(row?.cardId), kind: replacement }))
    : [];
  return { cardKinds, knownCardKinds, cardHolds: closedCardHolds([...localHolds, ...scopedHolds]) };
}
function displayHold(kinds, detail, scoped) {
  const holds = Array.isArray(kinds) ? DISPLAY_KINDS.filter(kind => kinds.includes(kind)) : [];
  if (!holds.length) return null;
  const line = { type: 'live-refresh-display-hold', kind: scoped === true ? 'scoped-card' : 'whole-display', holds };
  if (holds.includes('card-purchase-coverage-unconfirmed')) {
    // Re-project after worker transport. Only the fixed neutral codes and
    // closed reasons survive; unmapped reasons stay in the cohort aggregate.
    for (const key of ['cardKinds', 'knownCardKinds']) {
      const values = Array.isArray(detail?.[key]) ? CARD_KINDS.filter(code => detail[key].includes(code)) : [];
      line[key] = values.length ? values : ['unclassified'];
    }
    line.cardHolds = closedCardHolds(detail?.cardHolds);
  }
  return line;
}
module.exports = { merge, record, overlayFailure, displayHoldDetail, displayHold };
