'use strict';
// One private process-local complete-cohort slot. Current source evidence and
// dated display are separate read capabilities, never a canonical store, planner,
// credential store or restart/deploy survival promise.
const { isDeepStrictEqual } = require('node:util');
const Forecast = require('../public/forecast');
// The refresh key includes loaded modules. Load the comparison before
// taking that key so the first qualified response can be reused.
const PreviousBudget = require('./previous-budget-evidence');
const ClosedPeriods = require('./closed-period-display');
const SplitPurchase = require('./split-purchase');
const pendingCloseTransfer = require('./closing-pending-transfer');
const OpenRows = require('./period-open-rows');
const Ready = require('./ready-answers');
const SCHEMA = 'atlas-provider-observation-memory/v1';
const ACCOUNT = 'id name display_name institution_name institution type subtype type_name currency balance available_balance available credit_limit limit updated_at balance_as_of balance_last_update date_last_fetched last_fetch plaid_last_successful_update status'.split(' ');
const CATEGORY = 'id name display_name is_income exclude_from_totals exclude_from_budget is_group is_group_parent archived is_archived group_id'.split(' ');
// Keep the recurring source identity already consumed by the observer. Dropping
// it changes replay evidence and defeats exact-input Forecast reuse.
const TRANSACTION = 'id account_id plaid_account_id manual_account_id date amount currency payee original_name originalName notes note external_id externalId pending_transaction_id pendingTransactionId plaid_id plaidId plaidTransactionId plaidPendingTransactionId is_group is_group_parent has_children parent_id group_parent_id split_parent_id is_split_parent recurring_id is_pending status kind mcc plaid_mcc category_id category_name categoryName is_income exclude_from_totals exclude_from_budget contradictoryEvidence confirmedSettlement'.split(' ');
const WINDOW = 'startDate endDate complete hasMore truncated'.split(' ');
const PENDING = [...WINDOW, 'basis'];
function pick(row, fields) {
  if (!row || typeof row !== 'object' || Array.isArray(row)) throw new Error('observation-input-invalid');
  const out = {};
  for (const field of fields) if (Object.hasOwn(row, field)) {
    const value = row[field];
    if (value !== null && !['string', 'number', 'boolean'].includes(typeof value)
      || typeof value === 'number' && !Number.isFinite(value)) throw new Error('observation-input-invalid');
    out[field] = value;
  }
  return out;
}
function tag(value) {
  if (typeof value === 'string' || typeof value === 'number' && Number.isFinite(value) || value === null) return value;
  return pick(value, ['id', 'name', 'label']);
}
function category(row) {
  const out = pick(row, CATEGORY);
  if (Object.hasOwn(row, 'children')) out.children = row.children.map(category);
  return out;
}
// Lunch Money recurring items (S1): only the schedule fields the observer's
// sanitizer reads (scripts/provider-observe.js sanitizedRecurringEvidence),
// plus the match dates stampLunchMoneyMatched reads (S3).
// The item's own payee (overrides.payee, criteria.payee) is kept too: it names the item's bill and ties a card charge to it
// (recurringItemBillsFrom, addPostedBillChargeHits), so without it the copy differed and the reading was refused (#2741).
// No description, note, category, served amount or provenance is retained.
// amount: the item's expected amount per occurrence, which the cadence
// consistency check reads (#1289); never a served amount.
const RECURRING_CRITERIA = 'payee startDate endDate granularity quantity anchorDate currency amount plaidAccountId manualAccountId'.split(' ');
function recurring(value) {
  if (value?.status !== 'read') return { status: 'unavailable', reason: 'recurring-read-failed' };
  const read = value.read;
  if (!read || typeof read !== 'object' || !Array.isArray(read.items)) throw new Error('observation-input-invalid');
  const strings = list => list === null ? null : list.map(entry => {
    if (typeof entry !== 'string') throw new Error('observation-input-invalid');
    return entry;
  });
  return { status: 'read', read: {
    unexpectedPaginationEvidence: read.unexpectedPaginationEvidence,
    requestedWindow: pick(read.requestedWindow, ['startDate', 'endDate', 'providerDefault']),
    items: read.items.map(item => ({ ...pick(item, ['providerId', 'status']),
      unavailableFields: strings(item.unavailableFields),
      criteria: item.criteria === null ? null : pick(item.criteria, RECURRING_CRITERIA),
      ...(typeof item.overrides?.payee === 'string' ? { overrides: { payee: item.overrides.payee } } : {}),
      matches: item.matches === null ? null : {
        expectedOccurrenceDates: Array.isArray(item.matches.expectedOccurrenceDates)
          ? strings(item.matches.expectedOccurrenceDates) : null,
        // S3 (LM-matched settlement): the found date and the missing dates
        // decide which occurrences Lunch Money matched; dates and ids only.
        foundTransactions: Array.isArray(item.matches.foundTransactions)
          ? item.matches.foundTransactions.map(found => pick(found, ['date', 'transactionId'])) : null,
        missingTransactionDates: Array.isArray(item.matches.missingTransactionDates)
          ? strings(item.matches.missingTransactionDates) : null,
      } })) } };
}
// Lunch Money budgets (PR A, #821 2026-11-18): only the fields the observer's
// budget reader consumes -- the period settings, and per category its id and
// each period's dates and `budgeted`. Activity, notes and currency text are
// never retained. Any read that is not a clean 'read' replays as unavailable.
const BUDGET_SETTINGS = ['budget_period_granularity', 'budget_period_quantity', 'budget_period_anchor_date'];
// A read budget block keeps its read status even when malformed, so the
// observer's sanitizer gives a replay the same reason as the live read
// (budget-settings-invalid / budget-summary-invalid), not a generic failure.
function budgets(value) {
  if (value?.status !== 'read') return { status: 'unavailable', reason: 'budget-read-failed' };
  const settings = value.settings && typeof value.settings === 'object' && !Array.isArray(value.settings)
    ? pick(value.settings, BUDGET_SETTINGS) : null;
  const rows = value.summary && value.summary.categories;
  // The fetch layer's exact query bounds: two ISO date strings, nothing else. Absent or malformed -> no key.
  // Calendar-valid, exactly as provider-observe.js isoCalendarDay (2026-02-30, 9999-99-99, timestamps -> dropped).
  // Plus the plausibility clamp, years 1900..2200 inclusive (same as plausibleRequestDay there).
  const day = v => typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v)
    && Number.isFinite(Date.parse(v + 'T00:00:00Z')) && new Date(v + 'T00:00:00Z').toISOString().slice(0, 10) === v
    && Number(v.slice(0, 4)) >= 1900 && Number(v.slice(0, 4)) <= 2200;
  const req = value.request;
  const request = req && typeof req === 'object' && !Array.isArray(req) && day(req.start_date) && day(req.end_date)
    ? { request: { start_date: req.start_date, end_date: req.end_date } } : {};
  return { status: 'read', settings, ...request, summary: { categories: Array.isArray(rows)
    ? rows.filter(row => row && typeof row === 'object').map(row => ({
      category_id: row.category_id,
      occurrences: Array.isArray(row.occurrences)
        ? row.occurrences.filter(o => o && typeof o === 'object').map(o => pick(o, ['start_date', 'end_date', 'budgeted']))
        : null,
    })) : null } };
}
// The fixed-amount derivation record (#1355): only its outcome -- source,
// status, the history window's dates and the derived bill and obligation ids. The 200-day
// history rows themselves are never retained. Anything not in exactly this
// clean shape replays as unavailable, so it fixes no bill.
// Rule 17 (#1832): a stored record can only carry ids history promotion
// named -- no Dale-approved fixed-bills authority exists -- so a replay
// drops them all. The record's shape and status stay truthful; it simply
// fixes no bill until that authority exists.
function amountFixedDerivation(value) {
  const day = v => typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v);
  const window = value && value.window;
  const clean = value && typeof value === 'object' && value.source === 'lunchmoney-payment-history'
    && value.status === 'complete' && window && day(window.startDate) && day(window.endDate)
    && Array.isArray(value.billIds) && value.billIds.every(id => typeof id === 'string' && id.length > 0)
    && (value.obligationIds === undefined || (Array.isArray(value.obligationIds)
      && value.obligationIds.every(id => typeof id === 'string' && id.length > 0)));
  if (!clean) return { source: 'lunchmoney-payment-history', status: 'unavailable', window: null, billIds: [], obligationIds: [] };
  return { source: value.source, status: 'complete', window: { startDate: window.startDate, endDate: window.endDate },
    billIds: [], obligationIds: [] };
}
// The bill sheet's payment history (Dale, 2026-11-18): per plan row only its id
// and its payments' dates and amounts, month-level exclusions and the read date.
// Anything not in exactly this clean shape replays as unavailable.
const BILL_HISTORY_REASONS = new Set(['history-unavailable', 'history-incomplete', 'history-too-short']);
function billPaymentHistory(value) {
  const day = v => typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v)
    && new Date(v + 'T00:00:00Z').toISOString().slice(0, 10) === v;
  const month = v => typeof v === 'string' && /^\d{4}-(0[1-9]|1[0-2])$/.test(v);
  const cents = v => typeof v === 'number' && Number.isFinite(v) && v > 0 && Math.abs(Math.round(v * 100) - v * 100) < 1e-6;
  const unavailable = reason => ({ source: 'lunchmoney-payment-history', status: 'unavailable',
    reason: BILL_HISTORY_REASONS.has(reason) ? reason : 'history-unavailable', asOf: null, months: [], bills: [] });
  if (!value || typeof value !== 'object' || value.source !== 'lunchmoney-payment-history') return unavailable();
  if (value.status !== 'complete') return unavailable(value.reason);
  const months = value.months;
  const ids = new Set();
  const cleanBill = row => {
    if (!row || typeof row !== 'object' || typeof row.billId !== 'string' || !row.billId || ids.has(row.billId)
      || !Array.isArray(row.payments)) return null;
    ids.add(row.billId);
    if (row.status === 'unavailable') return ['paid-in-parts', 'duplicate-record'].includes(row.reason) && row.payments.length === 0
      ? { billId: row.billId, status: 'unavailable', reason: row.reason, payments: [] } : null;
    if (row.status !== 'complete' || !row.payments.every(p => p && day(p.date) && cents(p.amount)
      && months.includes(p.date.slice(0, 7)) && p.date <= value.asOf)) return null;
    if ((row.excludedAmbiguous === undefined) !== (row.excludedAmbiguousMonths === undefined)) return null;
    if (row.excludedAmbiguous !== undefined && !(Number.isInteger(row.excludedAmbiguous) && row.excludedAmbiguous > 0
      && Array.isArray(row.excludedAmbiguousMonths) && row.excludedAmbiguousMonths.length > 0
      && row.excludedAmbiguousMonths.length <= row.excludedAmbiguous
      && row.excludedAmbiguousMonths.every((m, i, all) => months.includes(m) && (i === 0 || m > all[i - 1])))) return null;
    const pendingGroups = row.unconfirmedGroupMonths;
    if (pendingGroups !== undefined && !(Array.isArray(pendingGroups) && pendingGroups.length > 0
      && pendingGroups.every((m, i) => months.includes(m) && (i === 0 || m > pendingGroups[i - 1])))) return null;
    return { billId: row.billId, status: 'complete',
      payments: row.payments.map(p => ({ date: p.date, amount: p.amount })),
      ...(row.excludedAmbiguous !== undefined
        ? { excludedAmbiguous: row.excludedAmbiguous, excludedAmbiguousMonths: row.excludedAmbiguousMonths.slice() } : {}),
      ...(pendingGroups !== undefined ? { unconfirmedGroupMonths: pendingGroups.slice() } : {}) };
  };
  if (!day(value.asOf) || !Array.isArray(months) || months.length !== 6 || !months.every(month)
    || months[5] !== value.asOf.slice(0, 7) || !months.every((m, i) => i === 0 || m > months[i - 1])
    || !Array.isArray(value.bills)) return unavailable();
  const bills = value.bills.map(cleanBill);
  if (bills.some(row => !row)) return unavailable();
  return { source: value.source, status: 'complete', asOf: value.asOf, months: months.slice(), bills };
}
// The bills a reading knew from the 200-day history (provider-observe billPiecesAnswer): plan bill, due date, how many pieces it
// usually takes (null: not one in pieces), the last amount paid for it (null: not known by its shop's name), its payments' ids and
// the seal over them. Never a history row. Private to the saved copy. Anything else is refused.
function billPieces(value) {
  const text = v => typeof v === 'string' && v.length > 0 && v.length <= 80;
  if (!Array.isArray(value) || !value.every(row => row && text(row.billId) && /^\d{4}-\d{2}-\d{2}$/.test(row.date)
    && (row.usual === null || Number.isInteger(row.usual) && row.usual >= 0) && (row.paid === null || Number.isFinite(row.paid) && row.paid > 0)
    && Array.isArray(row.ids) && row.ids.length > 0 && row.ids.every(text)
    && /^[a-f0-9]{64}$/.test(row.seal))) throw new Error('observation-input-invalid');
  return value.map(row => ({ billId: row.billId, date: row.date, usual: row.usual, paid: row.paid, ids: row.ids.slice(), seal: row.seal }));
}
// A group parent's children: only their ids, account ids, parent id (provider-observe groupParentAccountId),
// category id and tag ids (groupChildTagIds, #2536). No payee, note, amount or metadata.
const CHILD_ACCOUNT = ['id', 'plaid_account_id', 'manual_account_id', 'group_parent_id', 'category_id'];
// `source` says who wrote the row: a credit entered by hand is never an issuer's fee reversal (normalizeLunchMoneyTransaction, #2741).
const WRITTEN_ROW = [...TRANSACTION, 'source'];
function transaction(row, fetchedAt) {
  const out = pick(row, WRITTEN_ROW);
  // A replay can use the observer's pending absence only on the exact reading
  // it came from. The same stamp on another evidence date never qualifies.
  if (out.is_pending === true && row.atlasPendingAbsentAt === fetchedAt) out.atlasPendingAbsentAt = fetchedAt;
  // #2622: the other side of a move the bank names on both rows (provider-observe markBankNamedMoves). The account digits stay out.
  if (typeof row.atlasNamedMove === 'string') out.atlasNamedMove = row.atlasNamedMove;
  // Which purchase this is a part of (split-purchase.js). Kept only on a part, so every other row is kept as before.
  if (row.split_parent_id != null) Object.assign(out, pick(row, ['split_parent_id']));
  if (Object.hasOwn(row, 'children')) {
    if (!Array.isArray(row.children)) throw new Error('observation-input-invalid');
    out.children = row.children.map(child => ({ ...pick(child, CHILD_ACCOUNT),
      ...(Array.isArray(child.tag_ids) ? { tag_ids: child.tag_ids.map(tag) } : {}) }));
  }
  for (const field of ['tags', 'tag_ids', 'tagIds']) if (Object.hasOwn(row, field)) {
    out[field] = row[field] === null ? null : row[field].map(tag);
  }
  // When Lunch Money first listed the row: a period saved before that cannot hold it (provider-observe firstListedAt, secondPayListing).
  Object.assign(out, pick(row, ['created_at']));
  // Preserve only the settlement source IDs the incumbent observer consumes.
  // Never retain arbitrary provider metadata (including unexpected secrets).
  for (const field of ['plaid_metadata', 'plaidMetadata']) if (Object.hasOwn(row, field)) {
    let value = row[field];
    const encoded = typeof value === 'string';
    if (encoded) value = JSON.parse(value);
    if (value === null) out[field] = null;
    else {
      const ids = ['transaction_id', 'transactionId', 'pending_transaction_id', 'pendingTransactionId'];
      const meta = pick(value, ids);
      if (Object.hasOwn(value, 'transaction')) meta.transaction = pick(value.transaction, ids);
      out[field] = encoded ? JSON.stringify(meta) : meta;
    }
  }
  return out;
}
function provedPayerReceipts(value) {
  if (!Array.isArray(value)) throw new Error('observation-input-invalid');
  const cards = new Set(['cashback', 'travelvisa', 'tdcc', 'triangle', 'mbna', 'heloc']);
  return value.map(proof => {
    if (!proof || typeof proof !== 'object' || Array.isArray(proof)) throw new Error('observation-input-invalid');
    const allowed = ['coverageRef', 'id', 'account', 'amountCents', 'cardId', 'trust', 'reason'];
    if (Object.keys(proof).some(key => !allowed.includes(key))) throw new Error('observation-input-invalid');
    const coverageRef = proof.coverageRef;
    const id = proof.id;
    const hasRef = typeof coverageRef === 'string' && /^pc-[a-f0-9]{24}$/.test(coverageRef);
    const hasId = typeof id === 'string' && /^[A-Za-z0-9:_-]{1,80}$/.test(id);
    if ((coverageRef != null && !hasRef) || (id != null && !hasId) || (!hasRef && !hasId)) {
      throw new Error('observation-input-invalid');
    }
    if (typeof proof.account !== 'string' || !/^[a-z][a-z0-9-]{0,63}$/.test(proof.account)) {
      throw new Error('observation-input-invalid');
    }
    if (!Number.isSafeInteger(proof.amountCents) || proof.amountCents === 0) throw new Error('observation-input-invalid');
    if (!cards.has(proof.cardId)) throw new Error('observation-input-invalid');
    if (proof.trust !== 'calculated' && proof.trust !== 'estimated') throw new Error('observation-input-invalid');
    if (proof.reason != null && (typeof proof.reason !== 'string' || !/^[a-z0-9-]{1,80}$/.test(proof.reason))) {
      throw new Error('observation-input-invalid');
    }
    const out = { account: proof.account, amountCents: proof.amountCents, cardId: proof.cardId, trust: proof.trust };
    if (hasRef) out.coverageRef = coverageRef;
    if (hasId) out.id = id;
    if (proof.reason) out.reason = proof.reason;
    return out;
  });
}
function sourceInputs(payload) {
  if (payload?.provider !== 'lunchmoney' || typeof payload.fetchedAt !== 'string'
    || !Number.isFinite(Date.parse(payload.fetchedAt))) throw new Error('observation-input-invalid');
  const out = { provider: 'lunchmoney', fetchedAt: payload.fetchedAt,
    accounts: payload.accounts.map(row => pick(row, ACCOUNT)),
    categories: payload.categories.map(category), tags: payload.tags.map(tag),
    transactions: payload.transactions.map(row => transaction(row, payload.fetchedAt)),
    transactionWindow: pick(payload.transactionWindow, WINDOW),
    pendingCoverage: pick(payload.pendingCoverage, PENDING),
    ...(Object.hasOwn(payload, 'recurringItems') ? { recurringItems: recurring(payload.recurringItems) } : {}),
    // Private acquire/replay evidence only; the configured name and all
    // provider descriptions stay out. The replay key binds the environment.
    ...(typeof payload.payrollRecurringItemId === 'string' && /^[1-9]\d{0,9}$/.test(payload.payrollRecurringItemId)
      ? { payrollRecurringItemId: payload.payrollRecurringItemId } : {}),
    ...(Object.hasOwn(payload, 'lunchMoneyBudgets') ? { lunchMoneyBudgets: budgets(payload.lunchMoneyBudgets) } : {}),
    ...(Object.hasOwn(payload, 'amountFixedDerivation')
      ? { amountFixedDerivation: amountFixedDerivation(payload.amountFixedDerivation) } : {}),
    ...(Object.hasOwn(payload, 'billPaymentHistory')
      ? { billPaymentHistory: billPaymentHistory(payload.billPaymentHistory) } : {}),
    ...(Object.hasOwn(payload, 'billPieces') ? { billPieces: billPieces(payload.billPieces) } : {}),
    ...(Object.hasOwn(payload, 'provedPayerReceipts')
      ? { provedPayerReceipts: provedPayerReceipts(payload.provedPayerReceipts) } : {}) };
  const numeric = value => typeof value === 'number' && Number.isFinite(value)
    || typeof value === 'string' && /^[+-]?\d+(?:\.\d+)?$/.test(value.trim()) && Number.isFinite(Number(value));
  const id = value => typeof value === 'string' && value.length > 0 || typeof value === 'number' && Number.isFinite(value);
  const date = value => typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value)
    && Number.isFinite(Date.parse(value)) && new Date(value + 'T00:00:00Z').toISOString().slice(0, 10) === value;
  if (!out.accounts.every(row => id(row.id) && numeric(row.balance) && typeof row.currency === 'string')
    || !out.transactions.every(row => id(row.id) && date(row.date) && numeric(row.amount)
      && typeof row.currency === 'string' && typeof row.is_pending === 'boolean')
    || !out.categories.every(row => id(row.id))
    || out.transactionWindow.complete !== true || out.transactionWindow.hasMore !== false
    || out.transactionWindow.truncated !== false || !date(out.transactionWindow.startDate) || !date(out.transactionWindow.endDate)
    || out.pendingCoverage.complete !== true || out.pendingCoverage.hasMore !== false
    || out.pendingCoverage.truncated !== false || out.pendingCoverage.basis !== 'is_pending-unbounded') {
    throw new Error('observation-input-invalid');
  }
  // Bounded memory only. Oversized evidence remains on the incumbent live path.
  if (Buffer.byteLength(JSON.stringify(out)) > 8 * 1024 * 1024) {
    const error = new Error('observation-input-too-large'); error.code = 'observation-input-too-large'; throw error;
  }
  return out;
}
// Consume the observer's earned stamp, not whether every planned figure is
// numeric. Scheduled/card-policy Unknowns outside transaction coverage survive.
function completeTransactionCohort(data) {
  return data?.liveOverlay?.applied === true
    && data.liveOverlay.currentPeriodActuals?.transactionCoverage === 'complete';
}
const listedRows = data => data?.liveOverlay?.currentPeriodActuals?.transactions?.length;
// #1715: a refresh whose only transaction gap is a row the observer held out
// of its one certain budget category (coverageExceptCategories). The stamp
// still reads 'incomplete', so it is never a complete cohort: it is not kept
// in memory and never replaces a retained picture. It is only served in place
// of the whole-plan hold, where Forecast withholds what the row touches.
function heldRowCohort(data) {
  const packet = data?.liveOverlay?.applied === true ? data.liveOverlay.currentPeriodActuals : null;
  return !!packet && packet.transactionCoverage === 'incomplete' && packet.coverageExceptCategories === true
    && Array.isArray(packet.droppedCategoryRows) && packet.droppedCategoryRows.length > 0
    && packet.pendingCoverage === 'complete';
}
function planWithheld(data) {
  return data?.liveOverlay?.operatingPlan === 'unavailable';
}

// A complete source cohort can still leave the whole picture on hold. Refresh
// trust already projects Forecast's card-coverage refusal under its own ID.
// Use it only to choose the picture; ready estimates remain eligible.
function displayHoldCodes(data) {
  const codes = [];
  if (planWithheld(data)) codes.push('operating-plan-unavailable');
  const limits = data?.refreshTrust?.coverageLimits;
  if (data?.liveOverlay?.applied === true && Array.isArray(limits)
    && limits.some(limit => limit?.id === 'card-purchase-coverage-unconfirmed' && limit.paymentDoubtOnly !== true)) codes.push('card-purchase-coverage-unconfirmed');
  return codes;
}

function displayWithheld(data) {
  return displayHoldCodes(data).length > 0;
}

// TL s22 ruling 4: evidence is ordered by the household's observation time only: evidence day, then check
// instant, then bank instant. Plan, job and replay keys play no part. `rows` names the observed rows, so two
// readings with the same check instant are either the same reading or a conflict.
// `answered`: the two figures, where Forecast has already been asked for them.
function evidenceStamp(data, checkedAt, cashEvidenceAt, answered = readingFigures) {
  const rows = (data?.liveOverlay?.currentPeriodActuals?.transactions || [])
    .map(row => [row?.coverageRef ?? null, row?.amount ?? null, row?.pending === true, row?.date ?? null]);
  let figures;
  const read = () => figures || (figures = answered(data));
  return { day: data?.meta?.asOf, checkedAt, cashEvidenceAt: cashEvidenceAt ?? null,
    rows: JSON.stringify(rows.map(row => JSON.stringify(row)).sort()),
    // Forecast's own Surplus and Budget spending for this reading, worked out once, only when a conflict needs them.
    surplus: () => read().surplus, spent: () => read().spent };
}
// Surplus, and the Budget's spent figure, as the page reads them (Forecast recommend, active pay period); each is null
// when Forecast withholds it, publishes only part of it, or fails.
function readingQuestion(data) {
  return { plan: data.plan, asOf: Forecast.budgetAsOf(data), options: Forecast.budgetRecommendInputs(data) };
}
function activeFigures(advice) {
  const view = advice?.payPeriodViews?.find(row => row.role === 'active');
  const amount = view?.stackSummary?.surplus?.amount, actual = view?.budgetProgress?.household?.actual;
  return { surplus: Number.isFinite(amount) ? amount : null,
    spent: actual?.completeness === 'complete' && Number.isFinite(actual.amount) ? actual.amount : null };
}
// Only a direct worker call on the display's own inputs can supply a reading.
// The trust report's similar question is not interchangeable with this one.
function recommendForDisplay(data) {
  const input = readingQuestion(data);
  let question;
  try { question = structuredClone(input); } catch (_) { /* No reuse. */ }
  const advice = Forecast.recommend(input.plan, input.asOf, input.options);
  let reading = null;
  try {
    if (question && isDeepStrictEqual(question, input)) reading = { question, figures: activeFigures(advice) };
  } catch (_) { /* Unsupported inputs take the original path. */ }
  return { advice, reading };
}
// Do two questions have the same Surplus and Budget spending of the running period? Forecast reads `closedPeriods` only for periods
// that have ended (forecast-page-publication.js lastDaySurplus, finishedReads, revisedBudget), so the lists the parent adds move neither.
// `later`: the bank was asked again and nothing changed. That time is compared only with saved closes; here there must be none.
function sameActiveQuestion(before, now, later = false) {
  const { closedPeriods: was, paydayTransferReadAt: wasAt, ...then } = before.options;
  const { closedPeriods: is, paydayTransferReadAt: isAt, ...asked } = now.options;
  // What an ended period waits for, or waited for, decides what the running one holds (forecast-card-rule.js readBooks): those lists are part of the question.
  const waits = lists => [lists?.cardWaits || [], lists?.waitsOver || [], lists?.fiveDeliveredMinimumEnds || [], lists?.unsavedEnds || [], (lists?.waitingPaymentFigures || []).map(row => row.end)];
  if (!isDeepStrictEqual(waits(was), waits(is))) return false;
  if (wasAt !== isAt && !(later && !now.options.periodHistory?.length)) return false;
  const start = Forecast.spendingCycle(now.plan, now.asOf)?.start;
  const ended = [was, is].filter(Boolean).flatMap(lists => [lists.missing, ...(lists.readings || []), ...(lists.reads || []), ...(lists.reviews || [])]);
  return !!start && ended.every(period => !period || period.end < start) && before.asOf === now.asOf
    && isDeepStrictEqual(then, asked) && isDeepStrictEqual(before.plan, now.plan);
}
const NO_ANSWER = Object.freeze({ surplus: null, spent: null }); // Forecast failed; asked again next time.
function figuresFor(question) {
  try { return activeFigures(Forecast.recommend(question.plan, question.asOf, question.options)); } catch (_) { return NO_ANSWER; }
}
function readingFigures(data) {
  try { return figuresFor(readingQuestion(data)); } catch (_) { return NO_ANSWER; }
}
// The two figures of a held picture, or the question they still wait for. Nothing served is made with them: they are only compared, when a
// later reading has lost a purchase. So publication does not wait for Forecast: the calculator that stays loaded answers the question
// afterwards (`waiting`, below), and whoever needs the figures before that asks Forecast here, as publication did.
// `known`: [{ question, held }], questions already put to Forecast. The parent may have joined earlier rows: any difference that counts
// is a question of its own.
function heldFigures(data, known = []) {
  let question;
  try { question = readingQuestion(data); } catch (_) { return { figures: NO_ANSWER, question: null }; }
  try {
    const same = known.find(one => one && one.held.figures !== NO_ANSWER
      && (isDeepStrictEqual(one.question, question) || sameActiveQuestion(one.question, question, one.later)));
    if (same) return same.held;
    question = structuredClone(question);
  } catch (_) { return { figures: figuresFor(question), question: null }; }
  return { figures: null, question };
}
function settled(held, figures = figuresFor(held.question)) {
  if (!held.figures) { held.figures = figures; held.question = null; }
  return held.figures;
}
// TL D104/D107 (F1 b): a purchase missing from every complete reading for this long no longer refuses a reading.
const LOST_PURCHASE_HOLD_MS = 24 * 60 * 60 * 1000;
// True when `next` must not displace `held`. Unreadable or future-dated evidence never displaces a held picture.
// `sameInstant` decides a same-instant conflict (different rows or bank time); by default the pairwise H1 rule.
function evidenceOlder(next, held, sameInstant = (a, b) => !conservativeTie(a, b)) {
  const at = value => typeof value === 'string' ? Date.parse(value) : NaN;
  if (typeof held?.day !== 'string' || !Number.isFinite(at(held.checkedAt))) return false;
  const checked = at(next.checkedAt);
  if (typeof next.day !== 'string' || !Number.isFinite(checked)
    || !(Forecast.financialDate(next.checkedAt) >= next.day)) return true;
  if (next.day !== held.day) return next.day < held.day;
  if (checked !== at(held.checkedAt)) {
    if (checked < at(held.checkedAt)) return true;
    const bank = at(next.cashEvidenceAt), heldBank = at(held.cashEvidenceAt);
    return Number.isFinite(bank) && Number.isFinite(heldBank) && bank < heldBank;
  }
  // The same instant again: an exact repeat changes nothing; different rows or bank time conflict.
  if (next.rows === held.rows && next.cashEvidenceAt === held.cashEvidenceAt) return false;
  return sameInstant(next, held);
}
// LANE-B3: the one card hold whose independent figures a page keeps serving (server-live-refresh retainedDisplay).
function scopedCardHold(data) {
  const holds = displayHoldCodes(data);
  return holds.length === 1 && holds[0] === 'card-purchase-coverage-unconfirmed'
    && data?.liveOverlay?.scopedCardRefresh === true;
}
// LANE-B2 H1 (TL D1), pairwise form for two readings (olderEvidence, noteDelivery): at the same check instant the
// new reading wins only when both Surpluses are known and the new one is lower; equal or unknown keeps the held one.
// Memory's own held pictures decide a same-instant conflict once, against the served picture (create, LANE-B3).
function conservativeTie(next, held) {
  const at = value => typeof value === 'string' ? Date.parse(value) : NaN;
  if (typeof next?.day !== 'string' || next.day !== held?.day || !Number.isFinite(at(next.checkedAt))
    || at(next.checkedAt) !== at(held.checkedAt)) return false;
  if (next.rows === held.rows && next.cashEvidenceAt === held.cashEvidenceAt) return false;
  const mine = next.surplus?.(), theirs = held.surplus?.();
  return Number.isFinite(mine) && Number.isFinite(theirs) && mine < theirs;
}
// The same rule for a caller holding two pictures (the status-only replacement): true when `next` must not
// displace `held`. Each is { data, checkedAt, cashEvidenceAt }.
function olderEvidence(next, held) {
  return evidenceOlder(evidenceStamp(next?.data, next?.checkedAt, next?.cashEvidenceAt),
    evidenceStamp(held?.data, held?.checkedAt, held?.cashEvidenceAt));
}
// TL s22 ruling 3: the purchases a reading counted in its own pay period, by the observer's stable row
// reference (a posted replacement keeps its pending row's reference through the Plaid link). A linked
// reversal (annualFeeReversalOf) explains a missing purchase; amount or date alone never does.
function periodPurchases(data) {
  const asOf = Forecast.budgetAsOf(data);
  const period = Forecast.spendingCycle(data?.plan, asOf);
  const rows = data?.liveOverlay?.currentPeriodActuals?.transactions;
  if (!period || !Array.isArray(rows)) return null;
  return { start: period.start, end: period.end, asOf,
    refs: rows.filter(row => typeof row?.coverageRef === 'string' && Number(row.amount) > 0 && row.isIncome !== true
      && row.excludeFromTotals !== true && typeof row.date === 'string' && row.date >= period.start
      && row.date <= period.end && row.date <= asOf).map(row => row.coverageRef),
    present: new Set(rows.flatMap(row => [row?.coverageRef, row?.annualFeeReversalOf]).filter(Boolean)) };
}
// The same reading, where a purchase that was split, or a split that was undone, counts as there: what stands in its place is listed
// (split-purchase.js, #2801). `seals`: this reading's own; `pictures`: whoever knew the purchase.
function withReplaced(reading, seals, pictures) {
  const there = reading && SplitPurchase.replaced(seals, pictures.map(picture => picture?.purchaseSeals).filter(Boolean));
  return there?.size ? { ...reading, present: new Set([...reading.present, ...there.keys()]) } : reading;
}

// The one rule of both saves (after a refresh, and timed), asked just before a close is written. `known` is what the pay
// period that ended on known.end had shown (shownBefore). A reading of the next period (periodPurchases) that lacks one of
// those purchases, without a linked explanation, must not close it; nor any reading while nobody can say what it had shown.
// A cancelled hold never comes back, so the wait ends CLOSE_WAIT_DAYS after the period does. Null: nothing to wait for.
const CLOSE_WAIT_DAYS = 3;
function closeLacks(known, current) {
  if (!current || current.start !== Forecast.addDays(known.end, 1)
    || current.asOf > Forecast.addDays(known.end, CLOSE_WAIT_DAYS)) return null;
  const refs = known.refs.filter(ref => !current.present.has(ref)).sort();
  return refs.length || known.unseen ? { ...known, refs } : null;
}

function endedBefore(data, start) {
  return Forecast.spendingCycle(data.plan, Forecast.addDays(start, -1));
}

// The pay periods that ended before the one starting on `start`, the last one first.
function endedPeriods(data, start) {
  const periods = [];
  for (let next = endedBefore(data, start); next && periods.length < OpenRows.ENDED_PERIODS; next = endedBefore(data, next.start)) periods.push({ start: next.start, end: next.end });
  return periods;
}

function closeReading(data, seals) {
  const reading = periodPurchases(data);
  if (!reading) return null;
  const { transactionWindow: window, observationAsOf, pendingCoverage, syncEvidence, transactions } = data.liveOverlay.currentPeriodActuals;
  const checkedAt = data.liveOverlay.fetchedAt;
  // The bank's list itself can be whole while a figure of the page is withheld.
  const listed = completeTransactionCohort(data) && pendingCoverage === 'complete' && window?.complete === true
    && !window.hasMore && !window.truncated && window.endDate >= observationAsOf
    && !data.liveOverlay.retainedRefresh && Number.isFinite(Date.parse(checkedAt));
  const whole = listed && !data.liveOverlay.scopedCardRefresh && !displayWithheld(data);
  const synced = new Map();
  for (const account of syncEvidence || []) {
    // Conflicting declarations for an account prove nothing about its sync.
    // Nor does a failed one; one without any sync field (undefined) has none to give.
    synced.set(account.id, synced.has(account.id) ? null : account.transactionSyncDay ?? (account.syncEvidence === 'absent' ? undefined : null));
  }
  const creditAccounts = new Set((syncEvidence || []).filter(row => row.role === 'revolving-credit'
    && (syncEvidence || []).filter(other => other.id === row.id).length === 1).map(row => row.id));
  // Private proof only. The complete list can disprove disappearance when
  // another same-side candidate appears under a new ref (either sign).
  const creditSides = transactions.filter(row => row?.accountRole === 'revolving-credit')
    .map(row => ({ ref: row.coverageRef, account: row.atlasAccountId, date: row.date, amount: Number(row.amount) }));
  return { start: reading.start, asOf: reading.asOf, present: reading.present, checkedAt, synced, creditAccounts, creditSides,
    ...(seals ? { purchaseSeals: seals } : {}), windowStart: whole ? window.startDate : null, listStart: listed ? window.startDate : null,
    rows: OpenRows.listed(data), posted: OpenRows.posted(data), cards: OpenRows.cardRows(data), pending: OpenRows.pendingRefs(data), external: OpenRows.externalRefs(data) };
}

function wholeForClose(period, current) {
  return !!current?.windowStart && current.windowStart <= period.start
    && !current.rows.some(row => row.date >= period.start && row.date <= period.end);
}

function shownPosted(data, period) {
  const packet = data.liveOverlay.currentPeriodActuals;
  const classify = Forecast.classifyCurrentPeriodTransaction;
  const opts = { packet, currentPeriodActuals: packet };
  return packet.transactions.filter(row => row?.date >= period.start && row.date <= period.end
      && row.date <= packet.observationAsOf && typeof row.coverageRef === 'string' && typeof row.atlasAccountId === 'string'
      && !String(row.id).startsWith('kept-') && Number(row.amount) > 0
      // A sent e-transfer still pending is known too: if it leaves the list, the close waits as for a posted purchase.
      && (pendingCloseTransfer(row) || (row.savingsPostingEvidence === 'posted' && !classify.skipSplitParent(row, packet)
        && classify.householdBudgetSupportingSpendEligible(classify(row, data.plan, opts)))))
    .map(row => [row.coverageRef, row.atlasAccountId, null, ...(pendingCloseTransfer(row) ? ['sent'] : [])]);
}

// Each ended period keeps only references, their accounts and first misses. A newer whole picture
// can clear a miss even if the row is back under a category that no longer counts as a purchase.
function mergePurchaseChecks(left, right) {
  if (!left || right?.final) return right;
  if (!right || left.final) return left;
  const [older, newer] = left.at > right.at ? [right, left] : [left, right];
  const posted = new Map([...older.posted, ...newer.posted].map(row => [row[0], row]));
  return { ...newer, posted: [...posted.values()] };
}

function purchaseCheck(period, pictures, seed) {
  let known = seed;
  for (const picture of pictures) {
    const data = picture.data, overlay = data?.liveOverlay;
    if (!overlay) continue;
    const kept = overlay.closedPeriods?.purchaseChecks?.find(row => row.end === period.end);
    if (kept) known = mergePurchaseChecks(known, kept);
    // A retained picture from before this field existed can still prove a late posted purchase.
    const read = !kept && overlay.closedPeriods?.reads?.find(row => row.end === period.end)?.list.at(-1);
    const legacyPosted = read?.ledger?.filter(([, row]) => !row.hold && row.cents > 0)
      .map(([ref, row]) => [ref, row.account, null]);
    if (legacyPosted?.length) known = mergePurchaseChecks(known, { end: period.end, at: read.at, posted: legacyPosted });
    if (known?.final || readingPeriod(data)?.end !== period.end || !completeTransactionCohort(data)) continue;
    const posted = [...(overlay.closedPeriods?.lostPosted || []), ...shownPosted(data, period)];
    if (posted.length) known = mergePurchaseChecks(known, { end: period.end, at: picture.checkedAt, posted });
  }
  return known;
}

function advancePurchaseCheck(period, known, current, data) {
  if (known?.final || !current.windowStart || current.windowStart > period.start || known?.at > current.checkedAt) return known;
  const mayMark = wholeForClose(period, current);
  const posted = new Map(shownPosted(data, period).map(row => [row[0], row]));
  for (const [ref, account, gone, ...sent] of known?.posted || []) {
    if (posted.has(ref)) continue;
    const missedAt = current.present.has(ref) ? null : gone || (mayMark ? current.checkedAt : null);
    posted.set(ref, [ref, account, missedAt, ...sent]);
  }
  return posted.size ? { end: period.end, at: current.checkedAt, posted: [...posted.values()] } : null;
}

function postedLacks(period, known, current) {
  return (known?.posted || []).some(([ref, account, gone]) => !current?.present.has(ref)
    && !(wholeForClose(period, current)
      && current.asOf > Forecast.addDays(period.end, CLOSE_WAIT_DAYS)
      && gone && Date.parse(current.checkedAt) - Date.parse(gone) >= LOST_PURCHASE_HOLD_MS
      && current.synced.get(account) > Forecast.financialDate(gone)));
}

// The rows of a period that the bank has not decided (period-open-rows.js), as these pictures know them, oldest first: each picture's kept
// list, and its own rows, for one from before the list existed.
const listOf = (lists, period) => (Array.isArray(lists) ? lists.find(list => list?.end === period.end && OpenRows.readable(list)) : undefined);
function openList(period, pictures, seed) {
  let list = seed || null;
  for (const picture of [...pictures].sort((a, b) => (a.checkedAt < b.checkedAt ? -1 : 1))) {
    list = OpenRows.join(list, listOf(picture.openRows, period));
    if (list?.at > picture.checkedAt) continue; // same instant also learns a new offset witness from a legacy list
    try { list = OpenRows.advance(list, closeReading(picture.data), period); } catch (_) { /* It says nothing. */ }
  }
  return list;
}

// One proof for the running-page lost-purchase gate, its carried-reference
// memory, and both saves. An earlier genuine posting is never released.
function cancelledPendingOffsets(period, current, pictures) {
  if (!current?.windowStart || current.windowStart > period.start) return new Set();
  try {
    const list = OpenRows.advance(openList(period, pictures), current, period);
    const refs = OpenRows.cancelledRefs(list, current, period);
    for (const [ref] of purchaseCheck(period, pictures)?.posted || []) refs.delete(ref);
    return refs;
  } catch (_) { return new Set(); } // Unreadable old witness never releases a purchase.
}

function inCloseScope(picture, scope) {
  return !scope || (isDeepStrictEqual(picture.context, scope.context)
    && (scope.accountId == null || picture.householdAccountId === scope.accountId));
}

const purchasesIn = picture => { try { return periodPurchases(picture.data); } catch (_) { return null; } }; // null: it says nothing
// `known`, and what these pictures say was shown of the period that ended on known.end: every purchase they list, or had
// already lost (closedPeriods.lost), or a picture of the next period still misses (closedPeriods.missing). `unseen` stays
// only while no picture is from the period's last day or later.
function shownBefore(known, pictures) {
  const refs = new Set(known.refs), end = known.end;
  let seen = !known.unseen;
  for (const picture of pictures) {
    const own = purchasesIn(picture), { lost, missing } = picture.data.liveOverlay?.closedPeriods || {};
    const row = own?.end === end ? { refs: own.refs.concat(Object.keys(lost || {})
      .filter(ref => !(Date.parse(picture.checkedAt) - lost[ref] >= LOST_PURCHASE_HOLD_MS))), unseen: Forecast.financialDate(picture.checkedAt) < end }
      : own && Forecast.addDays(own.start, -1) === end ? missing || { refs: [] } : null;
    if (!row) continue;
    for (const ref of row.refs) refs.add(ref);
    if (!row.unseen) seen = true;
  }
  return { end, refs: [...refs], ...(seen ? {} : { unseen: true }) };
}
// The answer for one save (period-history-refresh-capture.js mustWait). `stored`: the picture the servers share, read just
// before (retained-picture-store.js readShared); another server may have shown what this one never saw. One that cannot be
// read makes every close wait.
function closeGap(known, current, stored) {
  const unread = stored && !stored.data;
  const pictures = stored?.data && inCloseScope(stored, known.scope) ? [stored] : [];
  current = withReplaced(current, current?.purchaseSeals, [known, ...pictures]);
  const posted = known.period && purchaseCheck(known.period, pictures, known.purchaseCheck);
  const open = known.period && current ? openJudged(known, current, stored, known.scope) : null;
  const cancelled = open ? OpenRows.cancelledRefs(open.list, current, known.period) : new Set();
  for (const [ref] of posted?.posted || []) cancelled.delete(ref);
  const seen = unread ? { ...known, unseen: true } : shownBefore(known, pictures);
  const gap = closeLacks({ ...seen, refs: seen.refs.filter(ref => !cancelled.has(ref)) }, current);
  // A sent pending row also enters the purchase census. The timer advances
  // only its canonical open list, not the page's first-miss purchase clock.
  // After five delivered days, that exact absent pending ref is decided here;
  // no genuinely posted row, unknown list, or still-waiting list is released.
  const expired = open?.known && !open.waits && wholeForClose(known.period, current) ? new Set(open.without) : null;
  const remaining = expired && Array.isArray(posted?.posted) ? { ...posted, posted: posted.posted.filter(([ref, , , sent]) => sent !== 'sent' || !expired.has(ref)) } : posted;
  if (postedLacks(known.period, remaining, current)) return 'lost';
  if (open?.stillListed || open?.waitsForMissing) return 'lost';
  // An account that has not shown the period's end is waited for whatever the archive holds. Only where nobody ever read that period before, and
  // every account has delivered since, is there nothing to say what it had shown ('unseen').
  if (open?.unseen && (unread || open.known || open.silent)) return 'lost';
  return gap ? gap.refs.length || unread ? 'lost' : 'unseen' : open?.unseen ? 'unseen' : false;
}
// What the save of known.period must know of the rows the bank has not decided, with the list as this reading leaves it.
function openJudged({ period, openRows, purchaseSeals }, current, stored, scope) {
  const pictures = stored?.data && (!scope || inCloseScope(stored, scope)) ? [stored] : [];
  current = withReplaced(current, current.purchaseSeals, [{ purchaseSeals }, ...pictures]); // a split row is there, as its parts
  const before = openList(period, pictures, openRows), list = OpenRows.advance(before, current, period);
  // A shared picture that cannot be read: what another server saw is not known, so nobody can say that nothing went unseen.
  const unread = stored && !stored.data;
  return { ...OpenRows.judge(unread && list && !list.final ? { ...list, ends: { unread: {} } } : list, current, period), list,
    known: before?.first < current.checkedAt }; // read before this reading, which can be in the shared picture already
}

function olderCloseGap({ older, current, known }, stored) {
  if (!older) return undefined;
  const pictures = stored?.data && inCloseScope(stored, known.scope) ? [stored] : [];
  current = withReplaced(current, current?.purchaseSeals, [known, ...pictures]);
  const check = purchaseCheck(older.period, pictures, older.purchaseCheck), open = openJudged(older, current, stored, known.scope);
  // An account that had not shown this period's end when somebody last looked is waited for here too.
  const unseen = !!older.openRows && open.unseen;
  if (!check?.posted?.length && !OpenRows.undecided(open.list) && !open.stillListed && !unseen) return undefined;
  return (stored && !stored.data) || (check?.posted?.length && postedLacks(older.period, check, current)) || open.stillListed || open.waitsForMissing || unseen ? 'lost' : false;
}
// May the period of this row (closeWaits) be saved for good, as far as the rows the bank has not decided go? Only with an answer: a period
// without a list, or one whose list this reading cannot complete, waits.
function decided(row, current, stored, scope) {
  return !!row?.period && !openJudged(row, current, stored, scope).waits;
}
// Kept with a picture: what the close of its period, and of the one before it, will be asked for, with all that the
// `earlier` pictures say. `lost` has the time each purchase was first missing; one the open period has given up waiting for
// (F1, LOST_PURCHASE_HOLD_MS) stays listed with that time, so no other server's picture makes it new again.
// During a close wait the display is a NEW reading of that same period,
// not its retained amount. Remove only the listed undecided cash rows from
// an otherwise identical current Forecast input; the canonical private list
// supplies their full hold once. Nothing here changes a saver input or sends
// references, seals, identities or a second roster to the page.
function waitingCashFigures(data, lists, current, start, cardWaits = [], recommend = Ready.asked) {
  const waiting = lists.filter(list => list.end < start).map(list => {
    const period = Forecast.spendingCycle(data.plan, list.end);
    return period ? { period, rows: OpenRows.judge(list, current, period).waitingCashRows, unresolved: list.rows.filter(row => !row.done).length } : null;
  }).filter(item => item?.rows.length);
  if (!waiting.length) return [];
  const packet = data.liveOverlay.currentPeriodActuals, rows = packet.transactions || [];
  const refs = new Set(waiting.flatMap(item => item.rows.map(row => row.ref).filter(Boolean)));
  // A payment to a card stays in the reading: the card rule's walk holds it in the period that waits for it, and nothing here adds it again.
  const walked = new Set(cardWaits.filter(row => row.state === 'listed').map(row => row.by));
  const excluded = rows.filter(row => row.pending === true && refs.has(row.coverageRef) && !walked.has(row.id)), ids = new Set(excluded.map(row => String(row.id)));
  const stripped = { ...packet, transactions: rows.filter(row => !excluded.includes(row)),
    ...(Array.isArray(packet.representedActuals) ? { representedActuals: packet.representedActuals.filter(row => row.pending !== true
      || ![row.transactionId, ...(row.transactionIds || [])].some(id => ids.has(String(id)))) } : {}) };
  const opts = { ...Forecast.budgetRecommendInputs(data), currentPeriodActuals: stripped,
    closedPeriods: null, periodHistory: null, periodHistoryStatus: null, waitingEstimateEnds: waiting.map(item => item.period.end),
    ...(cardWaits.length ? { cardWaits } : {}) };
  let fresh;
  try { fresh = recommend(data.plan, Forecast.budgetAsOf(data), opts); } catch (_) { /* no supported formula */ }
  return waiting.map(({ period, rows: held, unresolved }) => {
    const unavailable = { end: period.end, amount: null };
    if (held.some(row => !row.ref || !Number.isSafeInteger(Math.round(row.amount * 100))
        || Math.round(row.amount * 100) / 100 !== row.amount || row.amount <= 0)) return unavailable;
    const freshView = fresh?.payPeriodViews?.find(view => view.start === period.start && view.end === period.end), figure = freshView?.stackSummary?.surplus;
    if (!Number.isFinite(figure?.amount) || !figure.terms || figure.basis || freshView.cardWaitsUnread) return unavailable;
    // A still-listed row carries its present classification. Own movement
    // is not household cash spent; a named Bills card uses Forecast's
    // incumbent pending/posted card overlap ledger, not another matcher.
    // A vanished row has none of this classification: where scheduled
    // terms could overlap it, do not invent an allocation.
    // An ended period lets go of a minimum nobody paid, so its credit term can be 0 while such a minimum is due there: the row may have paid it.
    // What the credit term holds only for card payments this period waits for is known, and is no other row's.
    const mine = cardWaits.filter(row => row.end === period.end), ownHold = mine.reduce((sum, row) => sum + (row.state === 'later' ? 0 : row.cents), 0);
    const overlapPossible = ['bills', 'mortgage', 'credit'].some(key => !Number.isFinite(figure.terms[key])
      || figure.terms[key] !== 0 && !(key === 'credit' && Math.round(figure.terms[key] * 100) === ownHold))
      || (freshView.bills || []).some(bill => bill.kind === 'obligation' && bill.planned > 0 && bill.status !== 'PAID');
    // The incumbent last-reading witness can prove a sole vanished row
    // occupied exactly the ordinary Budget term and nowhere else: its own
    // with/without-one-ref computation changed only that amount. Require
    // today's independent no-row equation to agree with the decided witness;
    // never use the retained Surplus as today's answer.
    const prior = data.liveOverlay.closedPeriods?.readings?.find(r => r.start === period.start && r.end === period.end);
    // The witness was read while the period ran and held a minimum nobody had paid; an ended period lets go of it (RULE.md, 7). So today's figure may be
    // higher by just that much: not more than the unpaid minimums due there, and only in what stands beside the Budget.
    const unpaidMinimums = (freshView?.bills || []).reduce((sum, bill) => sum + (bill.kind === 'obligation' && bill.debtId !== 'mortgage' && bill.status !== 'PAID' && bill.planned > 0 && bill.remaining === bill.planned ? Math.round(bill.planned * 100) : 0), 0);
    const letGo = (amount, beside, was) => { const go = Math.round(amount * 100) - Math.round(was.amount * 100); return go >= 0 && go <= unpaidMinimums && was.beside - beside === go ? go : null; };
    const retainedBudgetOnly = (row, neutral = false) => {
      if (unresolved !== 1 || held.length !== 1 || prior?.open?.length !== 1 || prior.open[0] !== row.ref
          || !prior.decided || !(prior.asOf >= period.start && prior.asOf <= period.end)) return false;
      const cent = v => Number.isFinite(v) ? Math.round(v * 100) : null, delta = neutral ? 0 : cent(row.amount);
      const a = prior, b = prior.decided, currentHeld = cent(figure.terms.household) - cent(freshView.budgetHold);
      const currentBeside = cent(figure.terms.credit) + cent(figure.unassignedPayments || 0) + currentHeld;
      return Number.isFinite(a.amount) && Number.isFinite(b.amount) && cent(b.amount) - cent(a.amount) === delta
        && Number.isFinite(a.budget) && Number.isFinite(b.budget) && cent(a.budget) - cent(b.budget) === delta
        && ['beside','held','unnamed'].every(key => Number.isSafeInteger(a[key]) && a[key] === b[key])
        && letGo(figure.amount, currentBeside, b) !== null && cent(figure.terms.household) === cent(b.budget)
        && Number.isFinite(freshView.budgetHold) && currentHeld === b.held
        && cent(figure.unassignedPayments || 0) === b.unnamed;
    };
    // The existing possible-candidate census may have one new posted
    // debit on the exact old date. For an unplanned held mortgage/income
    // debit or positively identified outgoing person transfer, prove that
    // today's independent equation already deducts the whole former hold, once. This is NOT posting identity: the old
    // reference stays undecided for the ordinary saver wait.
    const sameDayHeldActual = row => {
      if (unresolved !== 1 || held.length !== 1 || row.possible || row.successors?.length !== 1
          || prior?.open?.length !== 1 || prior.open[0] !== row.ref || !prior.decided
          || !current.listStart || current.listStart > period.start || !row.payeeSeal) return false;
      const matches = (current.posted || []).filter(post => post.account === row.account
        && post.date === row.date && post.payeeSeal === row.payeeSeal);
      const post = matches.length === 1 ? matches[0] : null;
      if (!post || post.ref !== row.successors[0] || post.amount !== row.amount || row.separate?.includes(post.ref)) return false;
      const candidates = stripped.transactions.filter(tx => tx.coverageRef === post.ref);
      const actual = candidates.length === 1 ? candidates[0] : null;
      if (!actual || actual.pending !== false || actual.savingsPostingEvidence !== 'posted'
          || actual.currency?.toLowerCase() !== 'cad' || actual.accountRole !== 'household-cash'
          || actual.amount !== row.amount || actual.date !== row.date || actual.atlasAccountId !== row.account
          || actual.pendingPostedAmbiguous || actual.contradictoryEvidence || actual.representedBill
          || actual.pendingBillLink || actual.cardPaymentIdentity || actual.cardPaymentNoteDestination) return false;
      const cls = Forecast.classifyCurrentPeriodTransaction(actual, data.plan, { packet, currentPeriodActuals: packet });
      const heldType = cls?.kind === 'held-outflow' && ['mortgage-labelled-debit','income-category-debit'].includes(cls.reason)
        && !cls.mortgageDueToConfirm;
      const person = cls?.kind === 'transfer' && cls.reason === 'transfer-label'
        && actual.outgoingETransferIdentity === true && actual.eTransferDescriptor === true && actual.internalTransferIdentity !== true;
      if (!heldType && !person) return false;
      const cent = n => Number.isFinite(n) ? Math.round(n * 100) : null, delta = cent(row.amount), a = prior, b = prior.decided;
      if (!(a.asOf >= period.start && a.asOf <= period.end && delta > 0)
          || cent(b.amount) - cent(a.amount) !== delta || cent(a.budget) - cent(b.budget) !== delta
          || !['beside','held','unnamed'].every(k => Number.isSafeInteger(a[k]) && Number.isSafeInteger(b[k]))
          || a.held - b.held !== (heldType ? delta : 0) || a.beside - b.beside !== (heldType ? delta : 0) || a.unnamed !== b.unnamed
          || cent(figure.terms.household) !== cent(a.budget)) return false;
      const go = cent(figure.amount) - cent(a.amount); // an unpaid minimum the ended period lets go of, whole or none
      if (go !== 0 && go !== unpaidMinimums) return false;
      try {
        const without = recommend(data.plan, Forecast.budgetAsOf(data), { ...opts,
          currentPeriodActuals: { ...stripped, transactions: stripped.transactions.filter(tx => tx !== actual) } })
          .payPeriodViews.find(view => view.start === period.start && view.end === period.end)?.stackSummary?.surplus;
        return !!without?.terms && !without.basis && cent(without.amount) === cent(b.amount) + go
          && cent(without.amount) - cent(figure.amount) === delta && cent(without.terms.household) === cent(b.budget)
          && cent(figure.terms.household) - cent(without.terms.household) === delta
          && ['income','bills','mortgage','credit','savingsItemSpending'].every(k => (without.terms[k] ?? 0) === (figure.terms[k] ?? 0))
          && (without.unassignedPayments || 0) === (figure.unassignedPayments || 0);
      } catch (_) { return false; }
    };
    let cents = 0;
    for (const row of held) {
      if (rows.some(tx => tx.coverageRef === row.ref && walked.has(tx.id))) continue;
      const debit = excluded.find(tx => tx.coverageRef === row.ref);
      // The same still-listed native reference can be tracked by an older
      // wait even after the bank moves its date into a later period. Its
      // cash belongs only to the currently dated period. Keep the older
      // wait intact and publish its fresh no-row formula (not a fallback to
      // the last figure that held it). No proof, no release of a hold.
      if (debit && debit.date > period.end && /^\d{4}-\d{2}-\d{2}$/.test(debit.date)
          && debit.pending === true && debit.savingsPostingEvidence === 'pending' && debit.accountRole === 'household-cash'
          && debit.atlasAccountId === row.account && !debit.pendingPostedAmbiguous && !debit.contradictoryEvidence
          && !debit.pendingAmountEstimated && debit.currency?.toLowerCase() === 'cad'
          && excluded.filter(tx => tx.coverageRef === row.ref).length === 1) {
        const listed = current.rows.filter(item => item.ref === row.ref);
        const destination = Forecast.spendingCycle(data.plan, debit.date);
        if (listed.length === 1 && listed[0].date === debit.date && listed[0].account === row.account
            && listed[0].amount === debit.amount && destination?.start > period.end) continue;
      }
      if (!debit) { if (sameDayHeldActual(row)) continue; const inWalk = row.to && mine.some(item => item.state === 'waited' && item.card === row.to.card && item.date === row.date && item.cents === Math.round(row.amount * 100));
        if (inWalk && ['bills', 'mortgage'].every(key => figure.terms[key] === 0) && !(freshView.bills || []).some(bill => bill.kind === 'obligation' && bill.planned > 0)) continue;
        if (overlapPossible && !retainedBudgetOnly(row)) return unavailable;
        if (row.to && !inWalk) continue; // its posted copy stands in this reading, here or in the next period: never both
        cents += Math.round(row.amount * 100); continue; }
      const cls = Forecast.classifyCurrentPeriodTransaction(debit, data.plan, { packet, currentPeriodActuals: packet });
      if (cls?.kind === 'internal-movement' || Forecast.pendingInternalMovementLeg(debit, { currentPeriodActuals: packet }, Forecast.budgetAsOf(data))) continue;
      // A positively identified own-account debit can also have just one
      // visible leg. Its sole retained with/without witness must prove a
      // zero effect, and today's independent equation must agree. A
      // possible outside receiving leg or any payment purpose defeats this.
      if (cls?.kind === 'transfer' && cls.reason === 'transfer-label' && debit.internalTransferIdentity === true
          && debit.outgoingETransferIdentity !== true && !debit.cardPaymentIdentity && !debit.cardPaymentNoteDestination
          && !debit.representedBill && !debit.pendingBillLink && !debit.pendingPostedAmbiguous && !debit.contradictoryEvidence
          && !debit.pendingAmountEstimated && debit.savingsPostingEvidence === 'pending' && debit.currency?.toLowerCase() === 'cad'
          && debit.accountRole === 'household-cash' && debit.atlasAccountId === row.account && debit.date === row.date && debit.amount === row.amount
          && excluded.filter(tx => tx.coverageRef === row.ref).length === 1
          && !rows.some(tx => tx.accountRole === 'household-external' && tx.amount === -row.amount
            && tx.date >= Forecast.addDays(row.date, -5) && tx.date <= Forecast.addDays(row.date, 5))
          && retainedBudgetOnly(row, true)) continue;
      // The same native sorted pending occurrence that operating Bills
      // already reserves: only excess is additional. A note/label alone,
      // or competing rows under a link, proves no such overlap.
      const links = (packet.representedActuals || []).filter(link => link?.pending === true && link.sortedPending === true
        && [link.transactionId, ...(link.transactionIds || [])].some(id => String(id) === String(debit.id)));
      const link = links.length === 1 ? links[0] : null;
      const bills = link ? (freshView.bills || []).filter(bill => bill.id === link.id && bill.date === link.date && bill.kind === 'bill') : [];
      const bill = bills.length === 1 ? bills[0] : null;
      const same = link && (packet.representedActuals || []).filter(entry => entry?.id === link.id && entry.date === link.date);
      const uniqueRow = link && [link.transactionId, ...(link.transactionIds || [])].filter(id => id != null).map(String);
      const reserve = bill && Number.isFinite(bill.planned) && bill.planned > 0 && bill.remaining === bill.planned && bill.actual == null
        && bill.status === 'planned' && bill.settlement === 'unverified' && bill.cardPaid !== true
        && figure.terms.bills >= bill.planned && same.length === 1 && new Set(uniqueRow).size === 1 ? Math.round(bill.planned * 100) : 0;
      cents += Math.max(0, Math.round(row.amount * 100) - reserve);
    }
    if (!Number.isSafeInteger(cents) || !Number.isFinite(figure.terms.household)) return unavailable;
    return { end: period.end, amount: (Math.round(figure.amount * 100) - cents) / 100,
      ...(Number.isFinite(figure.unassignedPayments) && figure.unassignedPayments > 0 ? { unassignedPayments: figure.unassignedPayments } : {}),
      terms: { ...figure.terms, household: (Math.round(figure.terms.household * 100) + cents) / 100 } };
  });
}

// In a worker, before the server publishes `data` (ready-answers.js): the two figures around a payday, worked out as publication will.
// `before`: what the server knows then (create, rehearsal). Where it turns out to know more, its question is another, and it asks Forecast.
function rehearse(data, { last = null, lists = [], readings = [], refs = [] }) {
  const ready = Ready.writer();
  try {
    const own = data && periodPurchases(data);
    // It lost a purchase: its two figures will be compared (lostPurchases).
    if (own && refs.some(ref => !own.present.has(ref))) {
      const { plan, asOf, options } = readingQuestion(data);
      ready.recommend(plan, asOf, options);
    }
    const ended = last && ClosedPeriods.lastReading(last, own ? (data.liveOverlay.paydayViewAsOf
      ? Forecast.spendingCycle(data.plan, data.liveOverlay.paydayViewAsOf) : own).start : '9999', ready.recommend);
    if (own && lists.length) {
      const current = closeReading(data), seen = ended?.surplus ? [...readings.filter(row => row.start !== ended.start), ended.surplus] : readings;
      const advanced = lists.map(list => OpenRows.advance(list, current, Forecast.spendingCycle(data.plan, list.end))).filter(Boolean);
      waitingCashFigures({ ...data, liveOverlay: { ...data.liveOverlay, closedPeriods: { readings: seen } } },
        advanced, current, own.start, OpenRows.cardWaits(advanced, current), ready.recommend);
    }
  } catch (_) { /* What was answered stands; the server asks the rest itself. */ }
  return ready.list;
}

function joinClosedPeriods(picture, earlier, timed = [], recommend = undefined) {
  const seals = picture.purchaseSeals, peersOf = earlier.filter(entry => inCloseScope(entry, { context: picture.context, accountId: picture.householdAccountId }));
  const own = withReplaced(purchasesIn(picture), seals, peersOf), { closedPeriods: kept, ...overlay } = picture.data.liveOverlay;
  if (!own) return;
  const { lost: listed, missing: asked, lostPosted: keptPosted, purchaseChecks: checks, waitingPaymentEnds: _previousWaits, waitingPaymentFigures: _previousFigures, cardWaits: _previousCardWaits, waitsOver: _previousWaitsOver, fiveDeliveredMinimumEnds: _previousFive, unsavedEnds: _previousUnsavedEnds, ...dated } = kept || {};
  const lost = { ...listed }, lostPosted = new Map((keptPosted || []).map(row => [row[0], row]));
  for (const entry of earlier) {
    const theirs = purchasesIn(entry);
    if (theirs?.end !== own.end) continue;
    for (const [ref, at] of Object.entries(entry.data.liveOverlay?.closedPeriods?.lost || {})) lost[ref] ??= at;
    for (const ref of theirs.refs) lost[ref] ??= Date.parse(picture.checkedAt);
  }
  for (const ref of Object.keys(lost)) if (own.present.has(ref)) delete lost[ref];
  for (const entry of earlier) {
    if (!inCloseScope(entry, { context: picture.context, accountId: picture.householdAccountId })
        || readingPeriod(entry.data)?.end !== own.end) continue;
    const check = purchaseCheck({ start: own.start, end: own.end }, [entry]);
    for (const row of check?.posted || []) {
      if (!own.present.has(row[0])) lostPosted.set(row[0], row);
    }
  }
  for (const ref of lostPosted.keys()) if (own.present.has(ref)) lostPosted.delete(ref);
  const current = withReplaced(closeReading(picture.data), seals, peersOf), latest = endedBefore(picture.data, own.start);
  const cancelled = Object.keys(lost).length ? cancelledPendingOffsets({ start: own.start, end: own.end }, current, peersOf) : new Set();
  for (const ref of cancelled) delete lost[ref];
  const priorSeen = shownBefore(asked || { end: Forecast.addDays(own.start, -1), refs: [] }, earlier);
  const cancelledPrior = latest && priorSeen.refs.some(ref => !own.present.has(ref))
    ? cancelledPendingOffsets(latest, current, peersOf) : new Set();
  let missing = closeLacks({ ...priorSeen, refs: priorSeen.refs.filter(ref => !cancelledPrior.has(ref)) }, own);
  const older = latest && endedBefore(picture.data, latest.start);
  const purchaseChecks = [latest, older].filter(Boolean).map(period => {
    const mine = checks?.find(check => check.end === period.end);
    const before = purchaseCheck(period, peersOf, mine);
    return advancePurchaseCheck(period, before, current, picture.data);
  }).filter(Boolean);
  // From the first day of a period, so that a row that vanished early in it is not waited for once it has ended.
  // Every ended period that a save may still try has its list, so that none is saved for good because its list was dropped.
  const openRows = [{ start: own.start, end: own.end }, ...endedPeriods(picture.data, own.start)].map(period => {
    const [mine, theirs] = [picture.openRows, timed].map(lists => listOf(lists, period));
    return OpenRows.advance(openList(period, peersOf, OpenRows.join(mine, theirs)), current, period);
  }).filter(list => list && (list.rows.length || list.read || Object.keys(list.ends || {}).length || list.final));
  // Transient aggregate for this fresh bank read. The private list itself
  // never leaves the server and no saved-close schema changes.
  const cardWaits = OpenRows.cardWaits(openRows, current);
  const waitingPaymentFigures = waitingCashFigures(picture.data, openRows, current, own.start, cardWaits, recommend);
  // An ended period whose wait is over reads as it is saved, also while this page has not read the saved record yet.
  const waitsOver = openRows.filter(list => list.end < own.start && (list.final ? list.waited === true || list.rows.length > 0
    : OpenRows.unpaidAfterWait(Forecast.spendingCycle(picture.data.plan, list.end), { ...OpenRows.judge(list, current, Forecast.spendingCycle(picture.data.plan, list.end)), list, known: list.first < current.checkedAt }, current))).map(list => list.end);
  const fiveDeliveredMinimumEnds = openRows.filter(list => !list.final && list.end < own.start && OpenRows.minimumAbsenceAfterFive(Forecast.spendingCycle(picture.data.plan, list.end), { ...OpenRows.judge(list, current, Forecast.spendingCycle(picture.data.plan, list.end)), list, known: list.first < current.checkedAt }, current)).map(list => list.end);
  // A sent transfer gone from the list is missing for the page too: it keeps the period's last reading, or a dash.
  const sent = latest && own.asOf <= Forecast.addDays(latest.end, CLOSE_WAIT_DAYS)
    ? (purchaseChecks.find(check => check.end === latest.end)?.posted || [])
      .filter(row => row[3] && row[2] && !own.present.has(row[0])).map(row => row[0]) : [];
  if (sent.length) missing = { end: latest.end, ...missing, refs: [...new Set([...(missing?.refs || []), ...sent])].sort() };
  if (seals) picture.purchaseSeals = SplitPurchase.follow(seals, peersOf.map(entry => entry.purchaseSeals).filter(Boolean));
  // An ended period that was read while it ran and is not saved yet: what it leaves unpaid goes on from its first day on.
  const unsavedEnds = openRows.filter(list => !list.final && list.end < own.start && Forecast.financialDate(list.first) <= list.end).map(list => list.end);
  picture.data.liveOverlay = { ...overlay, ...(missing || waitingPaymentFigures.length || cardWaits.length || waitsOver.length || fiveDeliveredMinimumEnds.length || unsavedEnds.length || purchaseChecks.length || lostPosted.size || Object.keys({ ...dated, ...lost }).length
    ? { closedPeriods: { ...dated, ...(Object.keys(lost).length ? { lost } : {}), ...(missing ? { missing } : {}),
      ...(waitingPaymentFigures.length ? { waitingPaymentFigures } : {}), ...(cardWaits.length ? { cardWaits } : {}), ...(waitsOver.length ? { waitsOver } : {}), ...(fiveDeliveredMinimumEnds.length ? { fiveDeliveredMinimumEnds } : {}), ...(unsavedEnds.length ? { unsavedEnds } : {}),
      ...(lostPosted.size ? { lostPosted: [...lostPosted.values()] } : {}), ...(purchaseChecks.length ? { purchaseChecks } : {}) } } : {}) };
  // Beside the data, not in it: only the two saves ask for it, so the page never gets it. What older periods were saved without stays too.
  const ends = new Set(openRows.map(list => list.end)), saved = new Map([...timed, ...[picture, ...peersOf].flatMap(entry => entry.openRows || [])]
    .filter(list => list?.final && OpenRows.readable(list) && list.rows.length && !ends.has(list.end)).map(list => [list.end, list]));
  const lists = [...openRows, ...[...saved.values()].sort((a, b) => (a.end < b.end ? 1 : -1))].slice(0, OpenRows.KEPT_PERIODS);
  if (lists.length) picture.openRows = lists;
}

// LANE-B6: the pay period a reading belongs to (Forecast's own cycle at its budget as-of), or null when unknown.
function readingPeriod(data) {
  const period = Forecast.spendingCycle(data?.plan, Forecast.budgetAsOf(data));
  return period ? { start: period.start, end: period.end } : null;
}

// CROSS-1-P (Amendments 3.1-1, 3.1-3; TL D165): a card whose feed has not answered since the last picture (no sync evidence today, or a
// sync day before today and no later than the one that picture had) keeps the rows that picture showed and this reading lacks, so its
// silence never raises Surplus. Only a row's own reference says that it is still there: equal or larger new rows never stand for it. Once
// the feed has answered, lostPurchases below judges a missing row (F1); a card that never had a feed is never kept.
function withKnownCardRows(held, data, seals) {
  const packet = data?.liveOverlay?.currentPeriodActuals, before = held?.data?.liveOverlay?.currentPeriodActuals;
  if (![packet, before].every(p => Array.isArray(p?.transactions) && Array.isArray(p.syncEvidence)) || data.liveOverlay.retainedRefresh) return data;
  const period = readingPeriod(data), prior = readingPeriod(held.data);
  if (!period || period.start !== prior?.start || period.end !== prior.end) return data;
  const answered = p => p.syncEvidence.filter(row => row.role === 'revolving-credit' && row.syncEvidence === 'proven')
    .map(row => [row.id, Forecast.addDays(p.observationAsOf, -(row.cardLagDays || 0))]);
  const today = new Map(answered(packet)), silent = [...new Map([...(before.answeredCards || []), ...answered(before)])]
    .filter(([id, day]) => !today.has(id) || (today.get(id) < packet.observationAsOf && today.get(id) <= day));
  if (!silent.length) return data;
  // A split purchase is there in its parts: kept beside them it would count twice.
  const now = new Set([...packet.transactions.map(row => row.coverageRef),
    ...SplitPurchase.replaced(seals, held.purchaseSeals ? [held.purchaseSeals] : []).keys()]);
  const kept = silent.flatMap(([id]) => before.transactions.filter(row => row.atlasAccountId === id && row.date >= period.start
    && row.date <= period.end && row.coverageRef && !now.has(row.coverageRef)));
  return { ...data, liveOverlay: { ...data.liveOverlay, currentPeriodActuals: { ...packet, answeredCards: silent,
    transactions: [...packet.transactions, ...structuredClone(kept).map(row => ({ ...row, id: 'kept-' + row.coverageRef }))] } } };
}

function lastKnownCardActivity(previous, display, current) {
  if (!display.householdAccountId || !current) return null;
  const { context, householdAccountId, data, checkedAt } = display;
  const samePeriod = previous?.householdAccountId === householdAccountId && isDeepStrictEqual(previous.context, context)
    && previous.start === current.start && previous.end === current.end;
  const cards = new Map((samePeriod ? previous.cards : []).map(card => [card.id, card]));
  const asOf = Forecast.budgetAsOf(data);
  // Keep the most recent dated balance separately from the last coherent
  // activity row. A newer fetch can return an older account snapshot.
  const balances = new Map((samePeriod ? previous.balances || [] : []).map(row => [row.id, row]));
  for (const { id, balance } of current.balances || []) {
    const prior = balances.get(id);
    if (!prior || (Date.parse(checkedAt) > Date.parse(prior.observedAt) && balance.asOf >= prior.balance.asOf)) {
      balances.set(id, { id, balance: structuredClone(balance), observedAt: checkedAt });
    }
  }
  for (const card of current.cards) {
    const held = cards.get(card.id);
    // A delayed sync may include newer individually posted charges.
    // Its evidence date orders the activity. checkedAt orders observations.
    const through = card.activity?.asOf ?? asOf;
    if (Forecast.financialDate(through) !== through || through < current.start || through > asOf || through > current.end) continue;
    // A newer reading replaces the held line, except one whose Paid back is withheld only for incomplete payer coverage
    // with the same charges and target: the held line stays to be shown in its place (OD-045; Forecast owns the rule).
    if (!held || (Date.parse(checkedAt) > Date.parse(held.observedAt) && through >= held.asOf
      && !Forecast.heldCardLineCoversPayerGap(card, held))) {
      cards.set(card.id, { ...card, asOf: through, observedAt: checkedAt });
    }
  }
  return { context, householdAccountId, start: current.start, end: current.end,
    cards: [...cards.values()], balances: [...balances.values()] };
}

// The dated Savings balances of a picture, each with the posted rows of that account the picture knew (reference, day, cents): Forecast
// rolls the balance forward from them (savingsDayOrder). Nothing from a reading whose own Savings rows are not proved complete.
function savingsReadings(picture) {
  const packet = picture?.data?.liveOverlay?.currentPeriodActuals, observed = picture?.data?.plan?.savingsPoolObservation;
  if (packet?.savingsFetchCoverage?.complete !== true || packet.savingsMovementUnconfirmed?.length !== 0
    || !Array.isArray(packet.transactions) || !Array.isArray(observed?.accounts) || observed.carried) return [];
  return observed.accounts.map(({ accountId, value, evidenceDate: date }) => ({ accountId, value, date,
    rows: packet.transactions.filter(tx => tx.atlasAccountId === accountId && tx.pending === false && tx.amount !== 0)
      .map(tx => [tx.coverageRef, tx.date, Math.round(tx.amount * 100)]) }));
}
// Per account the last fourteen days with a balance, each by its newest reading, which comes first.
function newestSavingsDays(readings) {
  const days = new Map();
  for (const row of readings) if (Forecast.financialDate(row.date) === row.date && !days.has(row.accountId + ' ' + row.date)) days.set(row.accountId + ' ' + row.date, row);
  return [...days.values()].sort((a, b) => a.date < b.date ? 1 : a.date > b.date ? -1 : 0)
    .filter((row, i, all) => all.slice(0, i).filter(other => other.accountId === row.accountId).length < 14);
}
// Each balance with up to four earlier ones beside it, the newest first. An amount that only repeats is one reading, with
// the rows known at its first one. It may stand since the day after the last other amount seen here; with none seen (after a start, say) its
// beginning isn't known: null. At serving time only, so no picture is kept or saved with it.
function withEarlierSavings(readings, data) {
  const observed = data.plan?.savingsPoolObservation;
  if (!Array.isArray(observed?.accounts)) return data;
  return { ...data, plan: { ...data.plan, savingsPoolObservation: { ...observed, accounts: observed.accounts.map(account => {
    const earlier = [];
    for (const { accountId, value, date, rows } of readings) if (accountId === account.accountId && date < account.evidenceDate) {
      const last = earlier[earlier.length - 1];
      if (last?.value === value) Object.assign(last, { first: date, rows });
      else {
        if (last) last.since = Forecast.addDays(date, 1);
        earlier.push({ value, date, since: null, rows });
      }
    }
    return earlier.length ? { ...account, earlier: structuredClone(earlier.slice(0, 4)) } : account;
  }) } } };
}

function compatibleSavingsDisplay(previous, current) {
  return previous && current && previous.version === current.version
    && previous.anchorRevision === current.anchorRevision && previous.asOf <= current.asOf;
}

function lastKnownSavingsDisplay(previous, current, checkedAt) {
  if (!current) return null;
  const prior = compatibleSavingsDisplay(previous, current) ? previous.held : [];
  const held = current.rows.flatMap(row => {
    if (row.spend) return [{ key: row.key, members: row.members, scope: row.scope, spend: row.spend,
      asOf: current.asOf, observedAt: checkedAt }];
    if (!row.coverageGap) return [];
    const match = prior.find(entry => entry.key === row.key && isDeepStrictEqual(entry.members, row.members)
      && isDeepStrictEqual(entry.scope, row.scope));
    return match && Date.parse(match.observedAt) < Date.parse(checkedAt) ? [match] : [];
  });
  return { asOf: current.asOf, version: current.version, anchorRevision: current.anchorRevision, held };
}

function sameSavingsItem(a, b) {
  return a.key === b.key && isDeepStrictEqual(a.members, b.members) && isDeepStrictEqual(a.scope, b.scope);
}

function currentFirstSavingsPurchase(spend) {
  return spend?.status === 'known' && !spend.retainedAsOf
    ? spend.recon?.filter(tx => tx.amount > 0).map(tx => tx.date).sort()[0] || null : null;
}

function resolvedItemOpening(row, candidates, observedActivity, asOf) {
  if (!row.fundingProof || row.spend?.status !== 'known' || row.spend.retainedAsOf) return null;
  // A charge that still belongs to the item establishes its first-spend day.
  const firstPurchase = currentFirstSavingsPurchase(row.spend);
  if (!firstPurchase && (observedActivity || !row.fundingProof.anchorEligible)) return null;
  // Two untouched observations can prove the earlier share as well. Never
  // use an observation as its own opening, even when the tally is zero.
  const opening = candidates.find(candidate => candidate.asOf < (firstPurchase || asOf));
  if (!opening) return null;
  const cents = Forecast.savingsLinkTarget.openingFunding(opening, row.fundingProof, firstPurchase);
  return Number.isSafeInteger(cents) ? { asOf: opening.asOf, amount: cents / 100, trust: opening.trust, firstPurchase } : null;
}

// A qualified reading with no item activity may establish what the item held.
// Keep the preceding day's candidate as well: a purchase has a day, not a time,
// so a second reading on the purchase day cannot establish that day's opening.
function updateItemOpenings(previous, current, checkedAt) {
  if (!current || !Number.isFinite(Date.parse(checkedAt))) return null;
  if (previous && (Date.parse(checkedAt) <= Date.parse(previous.checkedAt) || current.asOf < previous.asOf)) return previous;
  const prior = compatibleSavingsDisplay(previous, current) ? previous.rows : [];
  const rows = current.rows.flatMap(row => {
    const held = prior.find(entry => sameSavingsItem(entry, row));
    let candidates = held?.candidates || [];
    const observedActivity = held?.observedActivity || row.spend?.hasPurchases === true || !!row.spend?.recon?.length;
    const proof = row.fundingProof;
    if (!observedActivity && proof?.anchorEligible && proof.asOf === current.asOf) {
      candidates = [structuredClone(proof), ...candidates.filter(candidate => candidate.asOf < proof.asOf).slice(0, 1)];
    }
    if (!candidates.length && !observedActivity) return [];
    const resolved = resolvedItemOpening(row, candidates, observedActivity, current.asOf);
    // A tally-only row is excluded from today's allocation by design. It can
    // keep an already-proved opening, not qualify a new one. A different first
    // charge date, unknown tally or changed member/link scope breaks the carry.
    const firstPurchase = currentFirstSavingsPurchase(row.spend);
    const opening = row.tallyOnly === true && !proof && firstPurchase && held?.opening?.firstPurchase === firstPurchase
      ? held.opening : resolved;
    return [{ key: row.key, members: row.members, scope: row.scope, candidates, observedActivity,
      observedProof: proof, opening, tallyOnly: row.tallyOnly === true }];
  });
  return { version: current.version, anchorRevision: current.anchorRevision, asOf: current.asOf, checkedAt, rows };
}

function itemOpeningsForDisplay(state, current, checkedAt) {
  if (!compatibleSavingsDisplay(state, current) || state.asOf !== current.asOf || state.checkedAt !== checkedAt) return null;
  const rows = current.rows.flatMap(row => {
    if (row.spend?.status !== 'known' || row.spend.retainedAsOf) return [];
    const item = state.rows.find(entry => sameSavingsItem(entry, row));
    if (!item?.opening || item.tallyOnly !== (row.tallyOnly === true)
        || !isDeepStrictEqual(item.observedProof, row.fundingProof)
        || item.opening.firstPurchase !== currentFirstSavingsPurchase(row.spend)
        || (!row.fundingProof && !item.tallyOnly)) return [];
    const { asOf, amount, trust } = item.opening;
    return [{ key: row.key, members: row.members, asOf, amount, trust,
      ...(item.tallyOnly ? { tallyOnly: true } : {}) }];
  });
  return rows.length ? { asOf: current.asOf, version: current.version, anchorRevision: current.anchorRevision, rows } : null;
}

// The saved picture already holds each completed item's exact membership, link scope and dated Spent.
// Save only its established opening figure, not the live allocation, candidate observations or ledger rows.
function finishedOpeningState(picture, state) {
  const display = picture?.savingsDisplay, entries = state?.rows;
  if (picture?.credentialSource !== 'env' || picture.householdAccountId == null
      || picture.lastBudgetAccountId !== picture.householdAccountId || !display || !state
      || typeof picture.checkedAt !== 'string' || state.checkedAt !== picture.checkedAt || state.asOf !== display.asOf
      || !compatibleSavingsDisplay(state, display) || !Array.isArray(display.held) || !Array.isArray(entries)) return null;
  const rows = entries.flatMap(entry => {
    if (!entry || entries.filter(other => other?.key === entry.key).length !== 1) return [];
    const matches = display.held.filter(row => row && sameSavingsItem(row, entry)
      && row.asOf === display.asOf && row.observedAt === picture.checkedAt && row.spend?.status === 'known'
      && !row.spend.retainedAsOf);
    const row = matches.length === 1 ? matches[0] : null;
    const opening = entry.opening;
    if (!row || !Array.isArray(row.members) || !Array.isArray(row.scope) || !row.scope.length
        || entry.tallyOnly !== true || !opening || !['calculated', 'estimated'].includes(opening.trust)
        || !Number.isFinite(opening.amount) || opening.amount < 0 || !Number.isSafeInteger(Math.round(opening.amount * 100))
        || typeof opening.asOf !== 'string' || Forecast.financialDate(opening.asOf) !== opening.asOf
        || typeof opening.firstPurchase !== 'string' || opening.asOf >= opening.firstPurchase
        || opening.firstPurchase > display.asOf || opening.firstPurchase !== currentFirstSavingsPurchase(row.spend)) return [];
    return [{ key: row.key, members: row.members, scope: row.scope, candidates: [], observedActivity: true,
      opening: { asOf: opening.asOf, amount: opening.amount, trust: opening.trust, firstPurchase: opening.firstPurchase }, tallyOnly: true }];
  });
  return rows.length ? { version: display.version, anchorRevision: display.anchorRevision,
    asOf: display.asOf, checkedAt: picture.checkedAt, rows } : null;
}

function create() {
  let slot = null;
  // The open rows as the timed save's own readings left them (noteTimedOpen).
  let timedRows = null;
  const sameScope = (a, b) => isDeepStrictEqual(a.context, b.context) && (a.accountId == null || b.accountId == null || a.accountId === b.accountId);
  const timedOpen = (scope, period) => (timedRows && sameScope(timedRows.scope, scope) && timedRows.lists.find(row => row.end === period.end)) || null;
  // Independent of the display: a qualified incomplete cohort can reach
  // capture without installing a picture. A failed write must not let
  // earlier evidence through on the next retry.
  const captureTimes = new Map();
  let captureDay;
  // A picture restored at boot (restoreClear) has no history in this process: it is not served, and not exported, until a
  // current read confirms the same household account (observeBudget). A different account drops it for good.
  let pending = null, restoredAt = null;
  const unconfirmed = entry => !!pending && !!entry && (entry === pending.display || entry === pending.clear);
  // TL s22 rulings 3 and 4: the newest session-only delivery (shown to its caller, never kept as a picture).
  let accepted = null;
  // LANE-B3 (TL s22 ruling 3, D1): purchases observed earlier in this pay period that the held picture no longer
  // carries, because a lower reading that lost them was installed. They stay remembered until a reading shows them
  // again (or links them), the pay period ends, or memory is cleared. Process-local, like `accepted`.
  let carried = null;
  // TL D104/D107 (F1 b): when each purchase was first missing from a complete reading of this pay period. A complete
  // reading that shows the purchase again drops its entry. Process-local, like `carried`: a restart loses it. With a
  // restored picture the clock starts again at the first reading that misses the purchase, so it ends later, never
  // earlier; with no restored picture nothing is held, so nothing is refused (as before this clock).
  let missing = null;
  let lastKnown = null;
  // What a worker answered for the next publication (ready-answers.js).
  const ready = Ready.create();
  const readyFigures = data => {
    try {
      const { plan, asOf, options } = readingQuestion(data);
      return activeFigures(ready.recommend(plan, asOf, options));
    } catch (_) { return NO_ANSWER; }
  };
  let lastAnswered = null; // the clear picture whose last reading is among it
  // The two figures of a held picture. A refresh that found nothing new keeps them and asks Forecast nothing.
  const figuresOf = new WeakMap();
  const known = entry => {
    try { return figuresOf.has(entry) ? { question: readingQuestion(entry.data), held: figuresOf.get(entry), later: true } : null; }
    catch (_) { return null; }
  };
  // Pictures newer than `lastKnown` whose figures are not known yet, oldest first: the newest one with both figures becomes `lastKnown`.
  // Each keeps its question, a whole plan with its rows, so no more than two wait.
  let owed = [];
  const settleOwed = (all = true) => {
    while (owed.length) {
      const newest = owed.findLastIndex(one => one.held.figures);
      if (newest >= 0) {
        const { held: { figures: f }, known: row } = owed[newest];
        if ([f.surplus, f.spent].every(Number.isFinite)) { lastKnown = { ...row, ...f }; owed = owed.slice(newest + 1); }
        else owed.splice(newest, 1);
      } else if (all) settled(owed.at(-1).held);
      else break;
    }
  };
  const rememberKnown = (entry, prepared, before) => {
    if (entry?.credentialSource !== 'env') return;
    const held = heldFigures(entry.data, [prepared && { question: prepared.question, held: { figures: prepared.figures } }, known(before)]);
    const p = purchasesIn(entry);
    figuresOf.set(entry, held);
    if (!p) return;
    owed.push({ held, known: { context: structuredClone(entry.context), householdAccountId: entry.householdAccountId,
      start: p.start, end: p.end, planFingerprint: entry.planFingerprint, count: new Set(p.refs).size } });
    settleOwed(owed.length > 2);
  };
  // When this process published its first reading. What the household was shown before that is known from a restored picture only.
  let firstReadAt = null;
  // The last dated Savings balances (newestSavingsDays). Evidence for one question, never a figure to show, so a dated view
  // that drops the pictures (clear) keeps them. Process-local; a restored picture brings its own back.
  let savingsDays = null;
  const noteSavings = picture => {
    const readings = savingsReadings(picture), { context, householdAccountId } = picture;
    if (readings.length) savingsDays = { context: structuredClone(context), householdAccountId, readings: newestSavingsDays([...readings,
      ...(savingsDays?.householdAccountId === householdAccountId && isDeepStrictEqual(savingsDays.context, context) ? savingsDays.readings : [])]) };
  };
  const provedBefore = (context, accountId, data) => accountId && savingsDays?.householdAccountId === accountId
    && isDeepStrictEqual(savingsDays.context, context) ? withEarlierSavings(savingsDays.readings, data) : data;
  const same = (entry, context, accountId) => isDeepStrictEqual(entry.context, context)
    && (accountId == null || entry.householdAccountId === accountId);
  const eligible = (entry, context, accountId) => !!entry && !unconfirmed(entry) && entry.credentialSource === 'env'
    && same(entry, context, accountId);
  const withKnownRows = (context, accountId, data, seals) =>
    withKnownCardRows([slot?.display, slot?.clearDisplay].find(entry => eligible(entry, context, accountId)), data, seals);
  const holders = (context, accountId) => [slot?.display, slot?.clearDisplay].filter(entry => eligible(entry, context, accountId))
    .concat([accepted, carried].filter(entry => entry && same(entry, context, accountId)));
  // What a new reading is judged against: the compatible pictures this process can serve in its place, plus
  // that delivery. With no such picture nothing is judged, so a refusal can never leave the page blank.
  // LANE-B3: `served` marks the picture a refusal serves on the page (server-live-refresh retainedDisplay, page
  // read): the newest, unless it is withheld and not the scoped card hold, then the last clear picture.
  const heldEvidence = (context, accountId) => {
    const display = eligible(slot?.display, context, accountId) ? slot.display : null;
    const clear = eligible(slot?.clearDisplay, context, accountId) ? slot.clearDisplay : null;
    if (!display && !clear) return [];
    const served = display && (!displayWithheld(display.data) || scopedCardHold(display.data) || !clear) ? display : clear;
    return [...[display, clear].filter(Boolean).map(entry => ({ stamp: evidenceStamp(entry.data, entry.checkedAt, entry.cashEvidenceAt,
      data => figuresOf.get(entry)?.figures || readyFigures(data)),
      purchases: periodPurchases(entry.data), period: readingPeriod(entry.data), picture: true, served: entry === served })),
      ...(accepted && same(accepted, context, accountId) ? [accepted] : [])];
  };
  // LANE-B3 (TL D1): a conflicting reading is installed only when its own Surplus is lower than the served picture's.
  // An unknown reading never wins (lane B's refusal stands). A served picture with no figure never keeps out a known
  // same-instant reading (`tie`); for a lost purchase it does (ruling 3: no figure stays rather than one that may be
  // missing the purchase).
  // LANE-B6 (B4 section 5 bound): in the same-instant tie, a served picture whose known pay period differs from the
  // reading's known period has no comparable figure (two periods' Surpluses are not comparable), so it keeps out no
  // known reading. With either period unknown, or outside the tie, the comparison is unchanged.
  const lowerThanServed = (next, held, tie = false, period = null, fallback = null) => {
    const served = held.find(entry => entry.served), mine = next.surplus();
    const otherPeriod = tie && !!period && !!served?.period
      && (served.period.start !== period.start || served.period.end !== period.end);
    const theirs = otherPeriod ? undefined : (served?.stamp.surplus() ?? fallback?.surplus);
    return Number.isFinite(mine) && (Number.isFinite(theirs) ? mine < theirs : tie);
  };
  const carriedRefs = (context, accountId, period) => carried && same(carried, context, accountId)
    && carried.start === period.start && carried.end === period.end ? carried.refs : [];
  // The lost purchases that still refuse this complete reading (F1 b), keeping each one's clock. Only a reading newer
  // than everything held moves a clock.
  const stillHeld = (context, accountId, period, lost, next, held) => {
    if (held.some(entry => evidenceOlder(next, entry.stamp, () => true))) return lost;
    const at = Date.parse(next.checkedAt), kept = missing && same(missing, context, accountId)
      && missing.start === period.start && missing.end === period.end ? missing.since : null;
    const since = new Map(lost.map(ref => [ref, kept?.get(ref) ?? at]));
    missing = { context: structuredClone(context), householdAccountId: accountId, start: period.start, end: period.end, since };
    return lost.filter(ref => !(at - since.get(ref) >= LOST_PURCHASE_HOLD_MS));
  };
  // What this process itself knows of the pay period that ended on `end`, before any picture (shownBefore): the session-only
  // delivery. `unseen`: it began reading after the period ended, so a purchase may have been shown that nobody remembers (a
  // restart after pictures were not being saved).
  const shownHere = (delivered, end) => ({ end, refs: delivered?.purchases?.end === end ? delivered.purchases.refs : [],
    ...(firstReadAt && Forecast.financialDate(firstReadAt) <= end ? {} : { unseen: true }) });
  return Object.freeze({
    // The newest question about two figures that has no answer yet, for whoever can put it to Forecast without holding up the page.
    // `settle` takes that answer; null when Forecast failed.
    // The picture whose last reading the next publication will want, unless it is answered already.
    ending(day) {
      const picture = slot?.clearDisplay;
      return picture && picture !== lastAnswered && ClosedPeriods.ending(picture.data, day) ? picture : null;
    },
    answered(list, picture = null) { ready.add(list); if (picture && list?.length) lastAnswered = picture; },
    recommend: ready.recommend,
    // For `rehearse`, or null when the next publication has nothing to ask. `same`: that reading has the rows of the last one.
    rehearsal(day, same = false) {
      const picture = this.ending(day), clear = slot?.clearDisplay, timed = timedRows?.lists || [];
      const lists = (slot?.display?.openRows || clear?.openRows || []).map(list => OpenRows.join(list, timed.find(row => row.end === list.end && OpenRows.readable(row))))
        .filter(list => list?.rows.some(row => !row.done));
      const refs = same && !carried ? [] : [...new Set([slot?.display, clear].flatMap(entry => { try { return entry ? periodPurchases(entry.data)?.refs || [] : []; } catch (_) { return []; } })
        .concat(carried?.refs || [], accepted?.purchases?.refs || []))];
      return picture || lists.length || refs.length ? { refs, last: picture?.data || null, lists, readings: clear?.data.liveOverlay.closedPeriods?.readings || [] } : null;
    },
    waiting() {
      const next = owed.findLast(one => !one.held.figures)?.held;
      return next ? { question: next.question, settle(figures) { settled(next, figures || NO_ANSWER); settleOwed(false); } } : null;
    },
    clear() { slot = null; pending = null; accepted = null; carried = null; missing = null; lastKnown = null; owed = []; firstReadAt = null; captureTimes.clear(); },
    // Ruling 4 order against every held entry (both pictures and the session-only delivery); a same-instant conflict
    // with any of them is decided once, against the served picture (LANE-B3), never against an unserved entry.
    // LANE-B5 (TL ruling 4: no lane serves a figure above BASE): only a held picture refuses an older reading. A
    // reading older than the session-only mark alone is a conflict too, decided the same way: it is installed only
    // when its Surplus is lower than the served picture (refusing it would keep a figure above it and above BASE).
    olderThanAccepted(context, accountId, data, checkedAt, cashEvidenceAt) {
      const next = evidenceStamp(data, checkedAt, cashEvidenceAt), held = heldEvidence(context, accountId);
      let conflict = false;
      for (const entry of held) {
        if (!evidenceOlder(next, entry.stamp, () => { conflict = true; return false; })) continue;
        if (entry.picture) return true;
        conflict = true; // Older than the session-only mark only.
      }
      return conflict && !lowerThanServed(next, held, true, readingPeriod(data));
    },
    // The purchases already observed in this pay period that the new reading lost without a linked explanation:
    // those of the held pictures, the session-only delivery, and the ones a lower install lost (LANE-B3 carried).
    // `seals`: what the reading knows of split purchases (split-purchase.js). One that was split is not lost.
    lostPurchases(context, accountId, data, checkedAt, cashEvidenceAt, planFingerprint, seals) {
      data = withKnownRows(context, accountId, data, seals);
      const current = withReplaced(periodPurchases(data), seals, holders(context, accountId)), held = heldEvidence(context, accountId);
      if (!current || !held.length) return [];
      const refs = new Set([...held.flatMap(entry => entry.purchases?.start === current.start
        && entry.purchases.end === current.end ? entry.purchases.refs : []), ...carriedRefs(context, accountId, current)]);
      const next = evidenceStamp(data, checkedAt, cashEvidenceAt, readyFigures);
      const missingRefs = [...refs].filter(ref => !current.present.has(ref));
      const cancelled = missingRefs.length ? cancelledPendingOffsets(current, withReplaced(closeReading(data, seals), seals, holders(context, accountId)),
        [slot?.display, slot?.clearDisplay].filter(entry => eligible(entry, context, accountId))) : new Set();
      const lost = stillHeld(context, accountId, current, missingRefs.filter(ref => !cancelled.has(ref)).sort(), next, held);
      if (!lost.length) return lost;
      // LANE-B2/B3 (TL D1, H1 and H1b): a reading that lost a purchase but reads LOWER than the served picture cannot
      // raise Surplus; refusing it would serve more than the reading itself (BASE's). It is installed, at the same
      // check instant or later, and what it lost is carried. Ordering still refuses anything older; equal or unknown
      // keeps the refusal, whose served picture is then not higher than the reading.
      const served = held.find(entry => entry.served), servedSpent = served?.stamp.spent();
      if (owed.length && !Number.isFinite(served?.stamp.surplus())) settleOwed();
      const fallback = !Number.isFinite(served?.stamp.surplus()) && lastKnown && same(lastKnown, context, accountId)
        && lastKnown.start === current.start && lastKnown.end === current.end
        && !!planFingerprint && lastKnown.planFingerprint === planFingerprint
        && Number.isFinite(servedSpent) && servedSpent <= lastKnown.spent && refs.size <= lastKnown.count ? lastKnown : null;
      if (lowerThanServed(next, held, false, null, fallback)) return [];
      // TL D104/D107 (F1 a): a reading that shows more spent than the served picture, and a Surplus that is not higher,
      // is installed too, and what it lost is carried. All four figures must be published, for the same pay period.
      const known = [next.spent(), fallback ? fallback.spent : servedSpent, next.surplus(), fallback ? fallback.surplus : served?.stamp.surplus()];
      if ((fallback || served?.period?.start === current.start && served.period.end === current.end) && known.every(Number.isFinite)
        && known[0] > known[1] && known[2] <= known[3]) return [];
      return lost;
    },
    // The bank list came back with no rows at all while a held picture of the same household lists some, or the session-only delivery or
    // the dated view the page keeps (`dated`) did. The list reaches months back, so that is a failed answer, whatever Surplus it would
    // give; the next answer with rows is accepted. `unread`: there may be a saved picture that nobody could read yet.
    emptiedList(context, accountId, data, dated = null, unread = false) {
      return listedRows(data) === 0 && (unread || listedRows(dated) > 0 || !!accepted?.listed && same(accepted, context, accountId)
        || [slot?.display, slot?.clearDisplay].some(entry => eligible(entry, context, accountId) && listedRows(entry.data) > 0));
    },
    // What the save after this reading of a new pay period needs to know whether it must wait (closeGap): asked before the
    // reading is published, while the outgoing picture still holds the rows it saw.
    closeWaits(context, accountId, data, seals) {
      let current;
      try { current = withReplaced(closeReading(data, seals), seals, holders(context, accountId)); } catch (_) { return 'unseen'; }
      const period = current && endedBefore(data, current.start);
      if (!period) return false;
      const scope = { context, accountId };
      const pictures = [...new Set([slot?.display, slot?.clearDisplay])]
        .filter(entry => entry?.credentialSource === 'env' && inCloseScope(entry, scope));
      const known = { ...shownBefore(shownHere(accepted && same(accepted, context, accountId) ? accepted : null, period.end), pictures),
        period, scope, purchaseCheck: purchaseCheck(period, pictures), openRows: openList(period, pictures, timedOpen(scope, period)) };
      const prior = endedBefore(data, period.start);
      const older = prior && { period: prior, purchaseCheck: purchaseCheck(prior, pictures), openRows: openList(prior, pictures, timedOpen(scope, prior)) };
      // Older ones still: a save that catches up asks for them too (period-history-refresh-capture.js catchUp).
      const earlier = endedPeriods(data, period.start).slice(1).map(ended => ({ period: ended, openRows: openList(ended, pictures, timedOpen(scope, ended)) }));
      const ready = [known, older, ...earlier].filter(row => (row?.purchaseCheck?.posted?.length || OpenRows.undecided(row?.openRows))
        && wholeForClose(row.period, current) && !postedLacks(row.period, row.purchaseCheck, current) && !openJudged(row, current).waits)
        .map(row => row.period.end).join(',');
      return { current, known, older, earlier, ready };
    },
    // The same knowledge for the timed save, which makes its own reading elsewhere. A restored picture that no refresh has
    // confirmed yet counts here: it can only make the close wait.
    closeKnown(context, end) {
      const pictures = [...new Set([slot?.display, slot?.clearDisplay])]
        .filter(entry => entry?.credentialSource === 'env' && same(entry, context, null));
      const period = pictures.length ? Forecast.spendingCycle(pictures[0].data.plan, end) : null;
      const scope = { context, accountId: pictures[0]?.householdAccountId ?? null };
      return { ...shownBefore(shownHere(accepted && same(accepted, context, null) ? accepted : null, end), pictures), scope,
        ...((pictures[0] || accepted)?.purchaseSeals ? { purchaseSeals: structuredClone((pictures[0] || accepted).purchaseSeals) } : {}),
        ...(period?.end === end ? { period, purchaseCheck: purchaseCheck(period, pictures) } : {}),
        openRows: openList(period?.end === end ? period : { end, start: end }, pictures, timedOpen(scope, { end })),
        ...(period?.end === end ? { earlier: endedPeriods(pictures[0].data, period.start).map(ended => ({ period: ended, openRows: openList(ended, pictures, timedOpen(scope, ended)) }))
          .filter(row => OpenRows.undecided(row.openRows)) } : {}) };
    },
    // What the timed save's own reading saw of the open rows. The page never gets that reading, but the rows it no longer listed are
    // missing from then on, also while nobody opens the page. Kept here, and with the next picture.
    noteTimedOpen(scope, list) {
      if (!scope || typeof list?.end !== 'string' || !Array.isArray(list.rows)) return;
      const kept = timedRows && sameScope(timedRows.scope, scope) ? timedRows.lists.filter(row => row.end !== list.end) : [];
      timedRows = { scope: structuredClone(scope), lists: [...kept, structuredClone(OpenRows.join(timedOpen(scope, list), list))].slice(-3) };
    },
    finishCloseChecks(scope, ends) {
      for (const picture of new Set([slot?.display, slot?.clearDisplay])) {
        if (!picture || !inCloseScope(picture, scope)) continue;
        const checks = picture.data.liveOverlay.closedPeriods?.purchaseChecks;
        if (!checks) continue;
        for (let i = 0; i < checks.length; i++) {
          if (ends.includes(checks[i].end)) checks[i] = { end: checks[i].end, final: true };
        }
      }
      for (const picture of new Set([slot?.display, slot?.clearDisplay])) {
        const lists = picture && inCloseScope(picture, scope) && picture.openRows;
        if (lists) picture.openRows = lists.map(list => (ends.includes(list.end) && !list.final ? OpenRows.finish(list) : list));
      }
    },
    noteDelivery(context, accountId, data, checkedAt, cashEvidenceAt, seals) {
      if (typeof accountId !== 'string') return;
      const stamp = evidenceStamp(data, checkedAt, cashEvidenceAt);
      if (accepted && accepted.householdAccountId === accountId && isDeepStrictEqual(accepted.context, context)
        && evidenceOlder(stamp, accepted.stamp)) return;
      const purchases = periodPurchases(data);
      accepted = { context: structuredClone(context), householdAccountId: accountId, stamp, listed: listedRows(data) > 0,
        ...(seals ? { purchaseSeals: structuredClone(seals) } : {}),
        purchases: purchases && { start: purchases.start, end: purchases.end, refs: purchases.refs } };
    },
    admitCapture(context, day, accountId, checkedAt, fetchedAt) {
      if (!context || checkedAt !== fetchedAt) return false;
      const at = Date.parse(checkedAt);
      if (!Number.isFinite(at)) return false;
      if (captureDay !== day) { captureDay = day; captureTimes.clear(); }
      const key = context + ':' + (accountId ?? 'source-only');
      if (at < captureTimes.get(key)) return false;
      captureTimes.set(key, at);
      return true;
    },
    clearCurrent() {
      if (slot) { slot.context = null; slot.evidence = null; slot.postedBills = null; }
    },
    read(context) {
      if (!slot || slot.context !== context) {
        if (slot) { slot.context = null; slot.evidence = null; }
        return null;
      }
      return structuredClone(slot.evidence);
    },
    replayHousehold(context, checkedAt) {
      return slot?.context === context && slot.evidence?.payload.fetchedAt === checkedAt
        ? slot.sourceHouseholdAccountId : null;
    },
    // A miss returns null and leaves the slot. read() clears a mismatched slot;
    // a live fetch must be able to look up an earlier proof list without that.
    peek(context) {
      if (!slot || slot.context !== context) return null;
      return structuredClone(slot.evidence);
    },
    readPostedBills(context) {
      return slot?.postedBills?.context === context ? structuredClone(slot.postedBills) : null;
    },
    readDisplay(context) {
      if (!slot?.display || unconfirmed(slot.display) || !isDeepStrictEqual(slot.display.context, context)) {
        // Incompatible reads cannot see the cohort; failed attempts never
        // erase its financial packet. Only a later complete publish replaces
        // it, or clear() when a newer evidence-day view supersedes it (OD-2).
        return null;
      }
      return structuredClone(slot.display);
    },
    // Dale, 2026-11-18: the last NON-WITHHELD complete publication, so a hold
    // raised on a complete refresh still shows the last full picture. Same
    // process memory and the same compatibility rule as readDisplay; it is
    // replaced only by a later non-withheld complete publication and is
    // served only as the retained picture (live-plan
    // withLatestCompleteRefresh). Retirement: ARCHITECTURE.md.
    readClearDisplay(context) {
      if (!slot?.clearDisplay || unconfirmed(slot.clearDisplay) || !isDeepStrictEqual(slot.clearDisplay.context, context)) return null;
      // Household attestation and the latest attempt are the current display's.
      const current = slot.display && isDeepStrictEqual(slot.display.context, context) ? slot.display : null;
      return structuredClone({ ...slot.clearDisplay,
        ...(current ? { lastBudgetAccountId: current.lastBudgetAccountId, attempt: current.attempt } : {}) });
    },
    // Retained-picture persistence (#821 7315017025; scripts/retained-picture-store.js). exportClear hands out a copy
    // of the last non-withheld picture; restoreClear installs a saved one at boot, and only into an EMPTY slot: a
    // picture this process already holds is newer than anything saved, so it is never replaced. The restored picture
    // is also the newest display, as after a good read in a long-lived process. No evidence is restored, so nothing
    // replays and nothing is fresh: it is dated display only.
    // True when memory already holds a picture (restored or published): nothing saved can replace it, so a boot load
    // that has not succeeded stops retrying.
    holdsPicture() { return !!(slot?.display || slot?.clearDisplay); },
    // Whether this is the picture that was restored at boot, and not one this process has read itself.
    wasRestored(picture) { return restoredAt !== null && picture?.checkedAt === restoredAt; },
    exportClear() {
      if (!slot?.clearDisplay || unconfirmed(slot.clearDisplay)) return null;
      const picture = structuredClone(slot.clearDisplay), state = slot.savingsItemOpenings;
      delete picture.finishedSavingsOpenings;
      // Never export a carried candidate from a different observation or link revision.
      const proved = finishedOpeningState(picture, state);
      if (proved) picture.finishedSavingsOpenings = { ...proved,
        rows: proved.rows.map(({ key, members, scope, opening, tallyOnly }) => ({ key, members, scope, opening, tallyOnly })) };
      return picture;
    },
    restoreClear(saved) {
      if (slot?.display || slot?.clearDisplay || !saved || typeof saved !== 'object') return false;
      slot = { context: null, evidence: null, postedBills: null, sourceHouseholdAccountId: null,
        display: structuredClone(saved), clearDisplay: structuredClone(saved), cardActivity: null,
        savingsItemOpenings: finishedOpeningState(saved, saved.finishedSavingsOpenings) };
      pending = { display: slot.display, clear: slot.clearDisplay, accountId: saved.householdAccountId };
      restoredAt = saved.checkedAt;
      noteSavings(saved);
      return true;
    },
    // What the saved picture knows of finished periods and this process, begun without it, does not (closed-period-display.js). Returns
    // the period that ended last as this process read it, following the saved picture's purchases, or null.
    keepKnown(saved) {
      const budget = slot?.previousBudget, whole = budget ? PreviousBudget.follow(budget, saved) : null;
      const followed = whole && { start: budget.start, ...whole };
      if (budget) slot.previousBudget = { ...budget, latest: null, ...(whole ? { whole } : {}) };
      for (const entry of new Set([slot?.display, slot?.clearDisplay])) if (entry) ClosedPeriods.keepKnown(entry, saved, followed);
      return followed;
    },
    // The same household confirmation, offered the moment the refresh's own /me read returns (#2242 option B, Dale
    // 2026-12-06), so a picture restored at boot is shown while the rest of the refresh is still running. It acts only on a
    // picture still waiting to be confirmed: with nothing pending it changes nothing (the usual confirmation at the end of a
    // refresh is unchanged). The same account confirms the picture; a different one drops it for good, exactly as
    // observeBudget does. Anything else (no /me answer, a malformed id) never reaches here, and the picture stays unconfirmed.
    confirmRestored(accountId) {
      if (!pending || typeof accountId !== 'string' || !/^\d+$/.test(accountId)) return false;
      const confirmed = accountId === pending.accountId;
      this.observeBudget(accountId);
      return confirmed;
    },
    observeBudget(accountId) {
      if (pending) {
        if (accountId === pending.accountId) pending = null;
        else {
          if (slot?.display === pending.display) slot.display = null;
          if (slot?.clearDisplay === pending.clear) slot.clearDisplay = null;
          if (slot) slot.savingsItemOpenings = null;
          pending = null;
        }
      }
      if (slot?.display) slot.display.lastBudgetAccountId = accountId;
      if (slot?.cardActivity && slot.cardActivity.householdAccountId !== accountId) slot.cardActivity = null;
      if (slot?.clearDisplay && slot.clearDisplay.householdAccountId !== accountId) delete slot.clearDisplay.savingsDisplay;
      if (slot?.clearDisplay && slot.clearDisplay.householdAccountId !== accountId) slot.savingsItemOpenings = null;
    },
    // A dated view is never kept here, yet the same bank reading proves the same order on every day it is shown.
    withEarlierSavings: provedBefore,
    withLastKnownSavingsDisplay(context, householdAccountId, checkedAt, data, current) {
      // Only this read may attach an opening under the current household attestation.
      if (data?.liveOverlay && Object.hasOwn(data.liveOverlay, 'savingsItemOpenings')) {
        const liveOverlay = { ...data.liveOverlay };
        delete liveOverlay.savingsItemOpenings;
        data = { ...data, liveOverlay };
      }
      const clear = slot?.clearDisplay;
      if (!clear || clear.householdAccountId !== householdAccountId || !isDeepStrictEqual(clear.context, context)
        || data?.liveOverlay?.applied !== true || planWithheld(data)) return data;
      data = provedBefore(context, householdAccountId, data);
      const previous = clear.savingsDisplay;
      // A fully dated fallback already uses the exact captured display. On a
      // replay or fresh result, recheck against the independently built rows.
      const view = current === undefined && clear.checkedAt === checkedAt
        ? previous : lastKnownSavingsDisplay(previous, current, checkedAt);
      const rows = view?.held.filter(entry => Date.parse(entry.observedAt) < Date.parse(checkedAt))
        .map(({ key, members, spend, asOf }) => ({ key, members, asOf, spend: {
          ...spend,
          // A packet-local row alias cannot identify a row on a later refresh.
          ...(spend.recon ? { recon: spend.recon.map(({ id, ...row }) => row) } : {}),
        } }));
      // The page's exact-picture path has no independently rebuilt rows. Its already observed, finished-only proof
      // can be joined to the same saved Spent/scope, never to an older or held row or a new allocation.
      const finished = current === undefined && clear.checkedAt === checkedAt && previous
        ? { ...previous, rows: previous.held.filter(row => row.observedAt === checkedAt && row.asOf === previous.asOf)
          .map(row => ({ ...row, tallyOnly: true })) } : null;
      const openings = !unconfirmed(clear) && !data.liveOverlay.retainedRefresh && !displayWithheld(data) && clear.checkedAt === checkedAt
        ? itemOpeningsForDisplay(slot.savingsItemOpenings, current || finished, checkedAt) : null;
      if (!rows?.length && !openings) return data;
      return { ...data, liveOverlay: { ...data.liveOverlay,
        ...(rows?.length ? { retainedSavingsSpend: structuredClone({ version: view.version, anchorRevision: view.anchorRevision, rows }) } : {}),
        ...(openings ? { savingsItemOpenings: structuredClone(openings) } : {}) } };
    },
    withLastKnownCardActivity(context, householdAccountId, checkedAt, data, seals) {
      data = withKnownRows(context, householdAccountId, data, seals);
      const budget = slot?.previousBudget;
      if (budget?.review && budget.householdAccountId === householdAccountId && isDeepStrictEqual(budget.context, context)
          && data?.liveOverlay?.applied && !data.liveOverlay.retainedRefresh && checkedAt === data.liveOverlay.fetchedAt
          && checkedAt === budget.checkedAt && !planWithheld(data)) {
        data = { ...data, liveOverlay: { ...data.liveOverlay, previousBudgetReview: structuredClone(budget.review) } };
      }
      // The dated figures of ended periods (closed-period-display.js) are the clear picture's; the lists of missing purchases are this one's own.
      const closed = slot?.clearDisplay;
      if (closed?.data.liveOverlay.closedPeriods && closed.householdAccountId === householdAccountId
          && isDeepStrictEqual(closed.context, context) && data?.liveOverlay?.applied) {
        // Waiting figures belong only to the qualified reading that made
        // them. Unlike saved/read history, never carry them from a prior picture.
        const { waitingPaymentFigures: _priorWait, cardWaits: _priorCardWaits, waitsOver: _priorWaitsOver, fiveDeliveredMinimumEnds: _priorFive, unsavedEnds: _priorUnsavedEnds, ...history } = closed.data.liveOverlay.closedPeriods;
        data = { ...data, liveOverlay: { ...data.liveOverlay,
          closedPeriods: structuredClone({ ...history, ...data.liveOverlay.closedPeriods }) } };
      }
      const held = slot?.cardActivity;
      if (!held || held.householdAccountId !== householdAccountId || !isDeepStrictEqual(held.context, context)
        || data?.liveOverlay?.applied !== true || planWithheld(data)) return data;
      const asOf = Forecast.budgetAsOf(data);
      const period = Forecast.spendingCycle(data.plan, asOf);
      if (!period || period.start !== held.start || period.end !== held.end) return data;
      const cards = held.cards.filter(card => card.asOf <= asOf && Date.parse(card.observedAt) < Date.parse(checkedAt));
      const balances = held.balances.filter(row => row.balance.asOf <= asOf && Date.parse(row.observedAt) < Date.parse(checkedAt));
      if (!cards.length && !balances.length) return data;
      return { ...data, liveOverlay: { ...data.liveOverlay,
        lastKnownCardActivity: structuredClone({ start: held.start, end: held.end, cards,
          ...(balances.length ? { balances } : {}) }) } };
    },
    noteAttempt(context, attempt) {
      if (slot?.display && isDeepStrictEqual(slot.display.context, context)) slot.display.attempt = structuredClone(attempt);
    },
    publish(context, evidence, display, billContext, activity, savingsDisplay, prepared) {
      if (evidence?.schema !== SCHEMA) throw new Error('observation-input-invalid');
      const incompleteCandidate = display && !completeTransactionCohort(display.data);
      const retained = display && display.context != null
        && completeTransactionCohort(display.data)
        && display.checkedAt === evidence.payload?.fetchedAt
        ? structuredClone(display) : null;
      if (retained) retained.data = withKnownRows(retained.context, retained.householdAccountId, retained.data, retained.purchaseSeals);
      const nextDisplay = retained || (display === undefined || incompleteCandidate ? slot?.display || null : null);
      // The clear slot follows the display slot, except that a withheld
      // publication keeps the earlier clear picture. When the display slot
      // empties (a newer publication that cannot be retained) the clear slot
      // empties too: no picture older than a superseding one is kept. A
      // withheld publication under a different display context also drops it,
      // so a return to the old context cannot revive a superseded picture.
      const kept = slot?.clearDisplay && isDeepStrictEqual(slot.clearDisplay.context, nextDisplay?.context)
        ? slot.clearDisplay : null;
      const clearDisplay = !nextDisplay ? null : displayWithheld(nextDisplay.data) ? kept : nextDisplay;
      let savingsItemOpenings = kept && kept.householdAccountId === clearDisplay?.householdAccountId
        ? slot.savingsItemOpenings : null;
      if (retained && clearDisplay === retained) {
        savingsItemOpenings = retained.householdAccountId && retained.credentialSource === 'env'
          && retained.lastBudgetAccountId === retained.householdAccountId && !retained.data.liveOverlay.retainedRefresh
          ? updateItemOpenings(savingsItemOpenings, savingsDisplay, retained.checkedAt) : null;
      }
      if (retained && clearDisplay === retained && savingsDisplay) {
        const prior = kept?.householdAccountId === retained.householdAccountId ? kept.savingsDisplay : null;
        retained.savingsDisplay = lastKnownSavingsDisplay(prior, savingsDisplay, retained.checkedAt);
      }
      if (retained && clearDisplay === retained) noteSavings(retained);
      const scoped = retained?.data.liveOverlay.scopedCardRefresh === true && !planWithheld(retained.data);
      const priorCardActivity = slot?.cardActivity;
      let cardActivity = priorCardActivity && (kept || scoped)
        && (!retained || retained.householdAccountId === priorCardActivity.householdAccountId)
        ? priorCardActivity : null;
      if (scoped && !cardActivity && kept?.householdAccountId === retained.householdAccountId
        && kept.credentialSource === 'env' && kept.lastBudgetAccountId === kept.householdAccountId) {
        // A restored clear picture can supply its own prior card lines after
        // this fresh read has confirmed the same household and context.
        try { cardActivity = lastKnownCardActivity(null, kept, Forecast.cardActivityForDisplay(kept.data)); }
        catch (_) { /* No qualified prior line. */ }
      }
      if (retained && (clearDisplay === retained || scoped))
        cardActivity = lastKnownCardActivity(cardActivity, retained, activity);
      const receipts = evidence.postedBillReceipts?.length ? structuredClone(evidence.postedBillReceipts) : null;
      const postedBills = receipts && billContext ? { ...billContext, receipts } : null;
      let previousBudget = kept?.householdAccountId === clearDisplay?.householdAccountId ? slot?.previousBudget : null, ended = null;
      if (retained && clearDisplay === retained) {
        try {
          previousBudget = PreviousBudget.advance(previousBudget, retained, activity, evidence.payload,
            kept?.householdAccountId === retained.householdAccountId ? kept : null);
        } catch (_) { previousBudget = null; } // A historical gap cannot block the live display.
        try { ended = ClosedPeriods.carry(kept?.householdAccountId === retained.householdAccountId ? kept : null, retained.data, previousBudget, ready.recommend); }
        catch (_) { /* As above. */ }
      }
      // LANE-B3: a new picture keeps every purchase this pay period's earlier pictures (and the session-only
      // delivery) observed and it does not show, so a later reading that still lacks it is judged as having lost it.
      // LANE-B4: a picture with no readable pay period shows no purchase of any period, so it keeps the memory of the
      // newest period seen (the carry plus what the outgoing pictures observed) instead of clearing it. One period at
      // most; it is consulted only by a reading of that same period, so it lapses when that pay period ends.
      if (retained) {
        let next = null;
        try { next = withReplaced(periodPurchases(retained.data), retained.purchaseSeals, holders(retained.context, retained.householdAccountId)); } catch (_) { next = null; } // No period: keep the newest one's.
        const who = retained.householdAccountId;
        const seen = [slot?.display, slot?.clearDisplay, accepted].flatMap(entry => {
          if (!entry || !(entry === accepted ? same(entry, retained.context, who) : eligible(entry, retained.context, who))) return [];
          let purchases = null;
          try { purchases = entry === accepted ? entry.purchases : periodPurchases(entry.data); } catch (_) { purchases = null; }
          return purchases ? [purchases] : [];
        });
        if (carried && same(carried, retained.context, who)) seen.push(carried);
        const period = next || seen.reduce((newest, p) => (!newest || p.start > newest.start ? p : newest), null);
        const missingRefs = period ? [...new Set(seen.filter(p => p.start === period.start && p.end === period.end)
          .flatMap(p => p.refs))].filter(ref => !next?.present.has(ref)).sort() : [];
        const cancelled = next && missingRefs.length ? cancelledPendingOffsets(next, withReplaced(closeReading(retained.data, retained.purchaseSeals),
          retained.purchaseSeals, holders(retained.context, who)), [slot?.display, slot?.clearDisplay].filter(entry => eligible(entry, retained.context, who))) : new Set();
        const refs = missingRefs.filter(ref => !cancelled.has(ref));
        carried = refs.length ? { context: structuredClone(retained.context), householdAccountId: who,
          start: period.start, end: period.end, refs,
          ...(retained.purchaseSeals ? { purchaseSeals: SplitPurchase.follow(retained.purchaseSeals, holders(retained.context, who)
            .map(entry => entry.purchaseSeals).filter(Boolean)) } : {}) } : null;
        if (next) {
          const since = missing && same(missing, retained.context, who) && missing.start === next.start ? missing.since : new Map();
          retained.data.liveOverlay.closedPeriods = {
            ...(ended ? structuredClone(ended) : {}),
            lost: Object.fromEntries(refs.map(ref => [ref, since.get(ref) ?? Date.parse(retained.checkedAt)])),
            missing: shownHere(accepted && same(accepted, retained.context, who) ? accepted : null, Forecast.addDays(next.start, -1)) };
          joinClosedPeriods(retained, [slot?.display, slot?.clearDisplay].filter(entry => eligible(entry, retained.context, who)),
            timedRows && sameScope(timedRows.scope, { context: retained.context, accountId: who }) ? timedRows.lists : [], ready.recommend);
        } else {
          // No readable pay period: it says nothing of any row, and what was known stays known.
          const known = [slot?.clearDisplay, slot?.display].find(entry => entry?.openRows?.length && eligible(entry, retained.context, who));
          if (known) retained.openRows = structuredClone(known.openRows);
        }
        // The dated figures of ended periods stand beside those lists.
        if (ended) retained.data.liveOverlay.closedPeriods = { ...structuredClone(ended), ...retained.data.liveOverlay.closedPeriods };
      }
      if (!nextDisplay) { lastKnown = null; owed = []; }
      else if (retained) {
        if (!lastKnown && !owed.length && eligible(slot?.display, retained.context, retained.householdAccountId)) rememberKnown(slot.display, null, slot.display);
        rememberKnown(retained, prepared, slot?.display);
      }
      firstReadAt ??= evidence.payload?.fetchedAt || null;
      slot = { context, evidence: { schema: SCHEMA, payload: sourceInputs(evidence.payload),
        ...(receipts ? { postedBillReceipts: receipts } : {}) }, postedBills,
        sourceHouseholdAccountId: retained?.credentialSource === 'env' ? retained.householdAccountId : null,
        display: nextDisplay, clearDisplay, cardActivity, savingsItemOpenings, previousBudget };
      ready.published();
      lastAnswered = null;
    },
  });
}
// CORE1-r4 R48 (A): the four page inputs period-history capture must carry (private-period-history.js capturePayload),
// cleaned by the same functions and the same rule as sourceInputs above, in the same order. Nothing else is kept.
function capturedPageInputs(payload) {
  return {
    ...(Object.hasOwn(payload, 'recurringItems') ? { recurringItems: recurring(payload.recurringItems) } : {}),
    ...(typeof payload.payrollRecurringItemId === 'string' && /^[1-9]\d{0,9}$/.test(payload.payrollRecurringItemId)
      ? { payrollRecurringItemId: payload.payrollRecurringItemId } : {}),
    ...(Object.hasOwn(payload, 'lunchMoneyBudgets') ? { lunchMoneyBudgets: budgets(payload.lunchMoneyBudgets) } : {}),
    ...(Object.hasOwn(payload, 'billPieces') ? { billPieces: billPieces(payload.billPieces) } : {}),
    ...(Object.hasOwn(payload, 'provedPayerReceipts')
      ? { provedPayerReceipts: provedPayerReceipts(payload.provedPayerReceipts) } : {}) };
}
module.exports = { SCHEMA, recommendForDisplay, figuresFor, rehearse, sameActiveQuestion, sourceInputs, capturedPageInputs, amountFixedDerivation, billPaymentHistory, billPieces, completeTransactionCohort,
  heldRowCohort, planWithheld, displayHoldCodes, displayWithheld, olderEvidence, periodPurchases, closeReading, closeGap, olderCloseGap, openJudged, decided, joinClosedPeriods, create };
