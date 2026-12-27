'use strict';
/* The Budget (Stack) page's start-up. Everything here was in plan.js, the previous page's script, and is what the
   Stack page uses from it: the settlement gate, the "how today's cash is worked out" panel and its info button,
   and the App.boot start-up. This file loads before the Stack scripts (index.html), and plan.js, while the previous
   page still exists, reads these as page globals. Moved unchanged (C1 S5, docs/C1_TEST_DISPOSITIONS.md). */

// Disclosure choices live only in this page session, never in financial data
// or browser storage. A shortfall does not make this choice for the reader.
const paydayDisclosuresOpen = new Set();

/* ATLAS-080 publication gating: the settlement evidence loader's
 * tri-state outcome reaches this page as a status carried ALONGSIDE
 * the evidence on the served data (d.settlementEvidenceStatus /
 * d.settlementEvidence) — never inside the evidence. The reason
 * vocabulary is the loader's stable set; anything outside it is
 * malformed. A malformed status, a qualified status without valid
 * effective evidence, or evidence under any non-qualified status
 * fails closed as unavailable('invalid-configuration') — never as
 * unconfigured, so a configured-but-broken store cannot masquerade
 * as "never configured" and publish settlement-dependent figures. */
const PLAN_SETTLEMENT_REASONS = new Set([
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
function planSettlementDateValid(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const parsed = new Date(value + 'T00:00:00Z');
  return Number.isFinite(parsed.getTime())
    && parsed.toISOString().slice(0, 10) === value;
}

function planSettlementEvidenceValid(evidence) {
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
      if (!planSettlementDateValid(link.effectiveDate)
        || !planSettlementDateValid(link.asOf)) return false;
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
        if (!planSettlementDateValid(reversal.date)) return false;
      }
    }
  }
  return true;
}

function planSettlementOutcome(d) {
  const status = d ? d.settlementEvidenceStatus : undefined;
  const evidence = d ? d.settlementEvidence : undefined;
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
    return hasEvidence && planSettlementEvidenceValid(evidence)
      ? { kind: 'qualified', evidence }
      : invalid;
  }
  if (status.status === 'unavailable') {
    if (hasEvidence) return invalid;
    return PLAN_SETTLEMENT_REASONS.has(status.reason)
      ? { kind: 'unavailable', reason: status.reason }
      : invalid;
  }
  return invalid;
}

// Show the bank evidence date when card coverage is the sole qualification.
function cardEstimateAsOfHtml(liveOverlay) {
  const date = providerBalanceDate(liveOverlay);
  if (!date) return null;
  const shown = escapeHtml('as of ' + fmtDateLong(date));
  return `<span data-trust="estimated" data-card-estimate-as-of>${shown}</span>`;
}

function providerBalanceDate(liveOverlay) {
  const overlayTrusted = !!(liveOverlay && liveOverlay.applied === true
    && liveOverlay.operatingPlan !== 'unavailable');
  if (!overlayTrusted) return null;
  const dates = [];
  const accounts = liveOverlay.observedCash && liveOverlay.observedCash.accounts;
  if (Array.isArray(accounts)) {
    for (const row of accounts) {
      const d = row && (row.evidenceDate || row.observedAsOf);
      if (d && /^\d{4}-\d{2}-\d{2}$/.test(String(d))) dates.push(String(d));
    }
  }
  const unique = [];
  for (const d of dates) {
    if (unique.indexOf(d) === -1) unique.push(d);
  }
  if (unique.length === 1) return unique[0];
  if (unique.length > 1) return null;
  const overlayDate = liveOverlay.observedAsOf;
  if (overlayDate && /^\d{4}-\d{2}-\d{2}$/.test(String(overlayDate))) {
    return String(overlayDate);
  }
  return null;
}

// Slice 12 cashDate guard: the publication contract is ISO date strings,
// but only an exact valid ISO calendar date may render. Manual
// days-in-month arithmetic (no Date parsing quirks, no timezone shifts)
// rejects impossible months/days and trailing junk deterministically.
function isValidIsoCalendarDate(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const year = Number(value.slice(0, 4));
  const month = Number(value.slice(5, 7));
  const day = Number(value.slice(8, 10));
  if (month < 1 || month > 12 || day < 1) return false;
  const leap = (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0;
  const dim = month === 2 ? (leap ? 29 : 28)
    : ([4, 6, 9, 11].includes(month) ? 30 : 31);
  return day <= dim;
}

function paydayInstructionShellHtml(advice, period, schedule, liveOverlay, { onlyMoneyAndBills = false } = {}) {
  // AMANDA SLICE 14 — PAYDAY ACTION IDENTITY & FUNDING PARITY.
  // The shell now keeps three identities visibly separate:
  //   1. Current position (today) — the paydayAllocation current-cash
  //      chain: what today's cash must do.
  //   2. Selected pay period — the pay-period waterfall below the shell
  //      (Payday balance, bills, Balance After Deductions). The shell
  //      names it and points at it; it never duplicates its figures.
  //   3. Exact payday plan — the schedule's first payday row, labelled
  //      with its exact date.
  // The planned-cost funding block shows the EXACT payday's plan: the
  // first payday row in the Forecast publication. The
  // schedule arrives on the Budget's active inputs (the caller
  // regenerates it through the incumbent Forecast chain via
  // budgetMonthPlanSpendSchedule, so knob changes recompute it; the
  // advice publication alone would stay on the recommended weekly).
  // Exact identity only: never period.start (the selected pay period's
  // opening, which can predate the forecast's first payday), never a
  // nearest-payday substitution. The row is labelled with its exact
  // date so it can never be read as the period's money. A trusted $0
  // contribution renders $0.00; unknown fails closed, never $0. Named
  // allocations are reprinted in Forecast order — never summed.
  //
  // AMANDA SLICE 2 — NEST MONEY EARMARK (P1 4117851665 repair).
  // The planned-spending block is the Nest Money funding plan: the exact
  // payday's Plan-Spend-attributable contribution, with its named
  // purposes, is rendered as an earmark/funding-plan amount only.
  // Everything else stays in the BILLS/chequing account. The block is
  // not a transfer or set-aside instruction, and the household is not
  // asked to subtract prior moves to make it safe — the engine
  // publishes no prior Nest Money move state, so neither a move
  // directive nor a subtract-to-be-safe instruction can be reconciled
  // against a later payday. The earmark carries an explicit blindness
  // qualifier instead. The earmark is a planning amount; it never
  // claims a transfer occurred.
  //
  // AMANDA SLICE 1 — PAYDAY INSTRUCTION SHELL.
  // One concise household-readable shell answering "where does this money
  // need to go?" Every figure is reprinted from Forecast-owned output; the
  // page does no financial arithmetic. In particular the shell never
  // subtracts a Plan-Spend-attributable portion from the protectedPath
  // hold: Forecast publishes the non-overlapping decomposition itself
  // (schedule contribution + nonPlanSpendProtected) and the page reprints
  // both. Unknown is not $0 — anything Forecast did not publish renders
  // as unavailable. Nothing here is a transfer or a payment made.
  //
  // A missing trust publication withholds the amount. A known amount may carry its evidence date.
  const alloc = advice?.paydayAllocation || {};
  if (!alloc.lines && !onlyMoneyAndBills) return '';
  const shellTrust = (advice && advice.paydayShellTrust) || {};
  const shellCause = (advice && advice.paydayShellEstimateCause) || {};
  const cardAsOf = cardEstimateAsOfHtml(liveOverlay);
  const asOfFor = key => {
    const trust = shellTrust[key];
    if (trust === 'estimated' && shellCause[key] === Forecast.CARD_ESTIMATE_CAUSE && cardAsOf) return ' ' + cardAsOf;
    return ['estimated', 'calculated'].includes(trust) ? '' : null;
  };
  const known = value => value != null && isFinite(Number(value)) ? Number(value) : null;
  const unavailableNote = label =>
    `<p class="operating-note">${label}: unavailable.</p>`;
  const block = (title, bodyHtml, options = {}) => {
    // Move the already-rendered headline into a compact native summary.
    // This is HTML presentation, not selection or arithmetic on money.
    const amount = bodyHtml.match(/<p class="instruction-amount">([\s\S]*?)<\/p>/);
    const headline = amount ? amount[1] : (options.headline || 'Unavailable');
    const attention = options.attention || '';
    const detail = bodyHtml.replace(amount ? amount[0] : '', '').replace(attention, '');
    const attentionText = attention.replace(/^<p[^>]*>/, '').replace(/<\/p>$/, '');
    const key = options.key || title;
    const escapedKey = key.replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
    return `<details class="instruction-block" data-payday-breakdown="${escapedKey}"${options.attrs || ''}${typeof paydayDisclosuresOpen !== 'undefined' && paydayDisclosuresOpen.has(key) ? ' open' : ''}>
      <summary><h3>${title}</h3><span class="${amount ? 'instruction-amount' : 'instruction-state'}">${headline}</span>${attentionText ? `<span class="instruction-warning">${attentionText}</span>` : ''}</summary>
      <div class="instruction-detail">${detail}</div>
    </details>`;
  };

  // #1720: while the Bills account holds less than the card purchases still to
  // repay (Forecast's Bills-backing shortfall estimate), alloc.available is the
  // full pooled cash with nothing held back for the cards. It is withheld here,
  // as #1696 withholds it in the packet, the operating answer and the hidden
  // payday answer. The basis is Forecast's own published one; nothing is computed.
  const cardBillsBackingShort = Forecast.cardCoverageEstimateBasis(advice && advice.cardPurchaseCoverage)
    === Forecast.CARD_BILLS_SHORTFALL_ESTIMATE_BASIS;
  const action = advice?.currentPeriodAction;
  const scheduledOnly = action?.scheduledActionsOnly === true;
  const cashDate = alloc.cashBasis?.asOf || alloc.asOf;
  const datedCash = scheduledOnly && isValidIsoCalendarDate(cashDate);
  const available = cardBillsBackingShort || (scheduledOnly && !datedCash) ? null : known(alloc.available);
  const availableTag = asOfFor('available');
  const availableBlock = block('Money available',
    available == null || availableTag == null ? unavailableNote('Money available')
      : `<p class="instruction-amount">${money2(available)}${availableTag}${datedCash ? ' as of ' + fmtDateLong(cashDate) : ''}</p>`);

  const obligations = alloc.obligations || {};
  // The heading names the requirement. The amount allocated toward it can
  // legitimately be zero while this same Forecast bucket reports a shortfall.
  // On a payday before the bank sync, Forecast advances the schedule while
  // the allocation still describes yesterday. Use the active period's
  // published remainder and trust, with no claim about today's funding.
  const activePeriod = scheduledOnly && !action.unavailable && Array.isArray(advice.payPeriodViews)
    ? advice.payPeriodViews.find(row => row?.timelineRole === 'current'
      && row.start === action.periodStart && row.end === action.periodEnd)
    : null;
  const billsValue = scheduledOnly ? activePeriod?.remainingBills : obligations.wanted;
  const billsShortfall = scheduledOnly ? null : obligations.shortfall;
  let billsTag = asOfFor('obligations');
  if (scheduledOnly) {
    billsTag = ['estimated', 'calculated'].includes(activePeriod?.periodBillLoadTrust) ? '' : null;
  }
  // With only the everyday account's balance a day behind, the requirement is still published and every bill of the current period has
  // its amount (its published trust; an unknown minimum would leave a total that is too low). Only the cash to pay it is unconfirmed (#2609).
  const fundingBehind = !scheduledOnly && alloc.openingCash?.lagOnly === true
    && !(alloc.openingCash.accounts || ['chequing-a']).includes('chequing-a') && ['estimated', 'calculated'].includes(
      (advice.payPeriodViews || []).find(row => row?.timelineRole === 'current')?.periodBillLoadTrust);
  if (fundingBehind) billsTag = '';
  const billsKnown = billsTag != null && Number.isFinite(billsValue);
  const billsAttention = billsTag != null && Number.isFinite(billsShortfall) && billsShortfall > 0
    ? `<p class="operating-note">Shortfall of ${money2(billsShortfall)} — bills are not fully covered.</p>` : '';
  const billsBlock = block('Bills & required minimums',
    (billsKnown ? `<p class="instruction-amount">${money2(billsValue)}${billsTag}</p>`
      : unavailableNote('Bills & required minimums'))
    + (scheduledOnly && billsKnown ? '<p class="operating-note">Scheduled for this pay period. Funding is unconfirmed.</p>' : '')
    + (fundingBehind && billsKnown && billsValue > 0 ? '<p class="operating-note">Funding is unconfirmed.</p>' : '')
    + billsAttention, { attention: billsAttention, headline: '<span role="img" aria-label="not available">—</span>' });
  if (onlyMoneyAndBills) {
    return `<div class="payday-instruction-shell"><div class="instruction-blocks">${availableBlock}${billsBlock}</div></div>`;
  }

  const essentials = alloc.essentials || {};
  const householdValue = known(essentials.allocated);
  const householdTag = asOfFor('household');
  const householdBlock = block('Current household spending',
    (householdValue == null || householdTag == null ? unavailableNote('Current household spending')
      : `<p class="instruction-amount">${money2(householdValue)}${householdTag}</p>`)
    );

  const start = period && period.start;
  // AMANDA SLICE 14 — EXACT-PAYDAY ROW SELECTION.
  // The schedule is the caller's same-input regeneration (never the
  // advice publication's copy here). The exact payday is the first
  // payday row in the Forecast publication. Never
  // period.start (the selected pay period's opening, which can predate
  // the forecast's first payday), never a nearest-payday substitution.
  const paydays = schedule && schedule.status !== 'unavailable' && Array.isArray(schedule.paydays)
    ? schedule.paydays : null;
  const row = paydays && paydays.length ? paydays[0] : null;
  const exactPayday = row && typeof row.payday === 'string' && isValidIsoCalendarDate(row.payday)
    ? row.payday : null;
  const exactPaydayLabel = exactPayday ? fmtDateLong(exactPayday) : null;
  const rowTrusted = ['estimated', 'calculated'].includes(row?.trust);
  const fundingTrusted = ['estimated', 'calculated'].includes(schedule?.fundingTrust);
  // AMANDA SLICE 14 — trust for the exact-payday funding figures
  // (contribution, named allocations). The live row carries its own
  // Forecast-published row trust (AMANDA SLICE 1); any other payday
  // carries only the schedule-level fundingTrust by Forecast's contract
  // — the page never borrows another figure's stamp,
  // and unpublished trust fails the block closed, never untagged.
  const isLiveRow = !!(exactPayday && schedule && exactPayday === schedule.asOf);
  const plannedTrusted = isLiveRow ? rowTrusted : fundingTrusted;
  // AMANDA SLICE 2 — NEST MONEY EARMARK (P1 4117851665 repair).
  // The exact payday's Plan-Spend-attributable part (schedule contribution
  // with its named allocations) is the money Forecast specifically
  // attributes to known future planned costs — that, and only that, is
  // the Nest Money earmark. The block presents the figure as an
  // earmark/funding-plan amount only: NOT a transfer or set-aside-into-
  // a-bucket instruction, and NOT a directive the household must
  // subtract prior moves to make safe. The engine publishes no prior-move
  // state (planSpendPaydayFunding.projectionOpeningProtected is a
  // hardcoded 0; startingCashAmount excludes designated savings), so a
  // displayed headline can still be the stale/full funding amount and
  // cannot be proved correct as an actionable instruction. General
  // protected cash (nonPlanSpendProtected), the buffer floor, bills,
  // household spending, extra debt, optional plans and unassigned money
  // stay in the BILLS/chequing account. The earmark is a planning
  // amount; Atlas moves nothing and claims no transfer occurred.
  let plannedBody;
  if (!paydays || !row || exactPayday == null) {
    // No schedule, an unavailable schedule, or no exact-payday row:
    // unknown is not $0, so the block fails closed.
    plannedBody = unavailableNote('Nest Money funding plan');
  } else {
    // AMANDA SLICE 14 (P1 repair, Systems Review 5361317547) — strict
    // funding validation, no coercion. Slice 11's contract is real finite
    // numbers only: Number() coercion would turn false/"" into $0.00 and
    // "50" into $50.00 — malformed data rendered as real-looking money.
    // The shared known() helper stays as-is for the incumbent shell
    // figures (out of this repair's bounds); the funding path validates
    // strictly and fails closed.
    const strictMoney = value => typeof value === 'number' && Number.isFinite(value) ? value : null;
    const contribution = strictMoney(row.contribution);
    if (contribution == null || !plannedTrusted || !Array.isArray(row.allocations)) {
      // Null contribution (Forecast publishes null only with estimated
      // trust), unpublished trust, or a malformed allocations collection:
      // fail closed — never $0, never a partial named list.
      plannedBody = unavailableNote('Nest Money funding plan');
    } else {
      // AMANDA SLICE 4 — PLANNED-SPENDING FUNDING STATUS.
      // The funding-status figures are Forecast reprints from the live
      // payday row and the schedule: the projected protected amount after
      // following this payday's plan, the amount still to fund, and the
      // overall funding status. The page selects and reprints; Forecast
      // computes. Each figure carries schedule.fundingTrust — the live
      // row's Slice 1 stamp is not reused (P1 repair). A projection is
      // not proof of money moved or saved — the copy says so explicitly,
      // and the Slice 2 blindness qualifier is preserved. The subsection
      // renders only when Forecast published both figures and their
      // trust; otherwise it is omitted (never invented, never $0).
      const protectedAfter = known(row.protectedAfterPayday);
      const stillToFund = known(row.stillToFund);
      let fundingStatusHtml = '';
      if (protectedAfter != null && stillToFund != null && fundingTrusted) {
        const statusLabel = schedule.status === 'ready' ? 'On track' : null;
        fundingStatusHtml = `<div class="operating-lines">
            <div class="operating-line"><span>Projected protected</span><span>${money2(protectedAfter)}</span></div>
            <div class="operating-line"><span>Still to fund</span><span>${money2(stillToFund)}</span></div>
            ${statusLabel ? `<div class="operating-line"><span>Status</span><span>${statusLabel}</span></div>` : ''}
          </div>`;
      }
      // A Forecast-published funding gap is exposed with its shortfall,
      // date, and affected named costs — whenever Forecast publishes it,
      // including a shortfall in a future payday. The shortfall figure
      // carries schedule.fundingTrust, not the live row's stamp. The
      // affected labels are a Forecast id-to-label lookup from
      // schedule.costs, not page-side assembly. Nothing is invented:
      // unknown parts are omitted, and an unknown shortfall is labelled
      // unavailable, never $0. Without published funding trust the block
      // is omitted rather than shown untagged.
      let gapHtml = '';
      const fundingGap = schedule.gap;
      if (schedule.status === 'funding-gap' && fundingGap && fundingTrusted) {
        const shortBy = known(fundingGap.shortBy);
        const labelById = new Map((schedule.costs || [])
          .filter(cost => cost && cost.id != null)
          .map(cost => [cost.id, cost.label]));
        const affectedLabels = (Array.isArray(fundingGap.affected) ? fundingGap.affected : [])
          .map(id => labelById.get(id))
          .filter(label => typeof label === 'string' && label.length > 0);
        const fmtGapDate = iso => {
          if (typeof iso !== 'string' || !/^\d{4}-\d{2}-\d{2}/.test(iso)) return null;
          try { return fmtDateLong(iso); } catch (e) { return null; }
        };
        const cashDateLabel = fmtGapDate(fundingGap.cashDate);
        const gapPaydayLabel = fmtGapDate(fundingGap.payday);
        const whenValue = cashDateLabel
          ? `${cashDateLabel}${fundingGap.payday == null ? ' — already due' : ''}`
          : (gapPaydayLabel ? `payday of ${gapPaydayLabel}` : null);
        gapHtml = `<p class="operating-lead">Funding shortfall ahead</p>
          <div class="operating-lines">
            ${shortBy == null
              ? `<div class="operating-line"><span>Short by</span><span>unavailable</span></div>`
              : `<div class="operating-line"><span>Short by</span><span>${money2(shortBy)}</span></div>`}
            ${whenValue ? `<div class="operating-line"><span>When</span><span>${whenValue}</span></div>` : ''}
            ${affectedLabels.length ? `<div class="operating-line"><span>Affected</span><span>${affectedLabels.join(', ')}</span></div>` : ''}
          </div>`;
      }
      // AMANDA SLICE 5 — UPCOMING FUNDING PRESSURE.
      // For every dated planned cost Forecast publishes in schedule.costs,
      // the shell shows whether this payday funds it now or later. Costs
      // with a live-payday allocation are "funding now": the named lines
      // gain their Forecast cash date ("Needed by"). Costs with no
      // allocation this payday are "still in the plan": the shell reprints
      // Forecast's next scheduled contribution and projected fully-funded
      // date. $0 today never means forgotten, complete, or cancelled — the
      // published future path is shown, and anything unpublished renders
      // unavailable, never $0. Overdue costs (cash date before this payday)
      // are not listed as "nothing required": the Slice 4 gap block already
      // names them as already due. The page keeps Forecast's publication
      // order; it does not rank, score, sort, or compute.
      const costById = new Map((schedule.costs || [])
        .filter(cost => cost && cost.id != null)
        .map(cost => [cost.id, cost]));
      // A malformed allocation amount (non-number, NaN, Infinity, coerced
      // string) never counts as funding now: only a real finite number > 0
      // puts the cost in the funded-now set.
      const fundedNowIds = new Set((row.allocations || [])
        .filter(item => item && strictMoney(item.amount) != null && item.amount > 0)
        .map(item => item.id));
      // AMANDA SLICE 14 (re-repair, Systems Review 5361504621) — ids
      // referenced by malformed allocation lines: the funded-now list
      // already renders a visible unavailable line for each of these, so
      // the same cost must not fall through into "No funding from this
      // payday" — that would convert malformed/unknown into a
      // zero-funding claim (unknown is never $0). Malformed here matches
      // the funded-now definition exactly: non-number/NaN/Infinity
      // amount, or a missing/empty/non-string label. A valid known-$0
      // allocation is NOT malformed and keeps its existing contract.
      const malformedAllocationIds = new Set((row.allocations || [])
        .filter(item => item && item.id != null
          && (typeof item.amount !== 'number' || !Number.isFinite(item.amount)
            || !(typeof item.label === 'string' && item.label.length)))
        .map(item => item.id));
      const fmtUpcomingDate = iso => {
        if (typeof iso !== 'string' || !/^\d{4}-\d{2}-\d{2}/.test(iso)) return null;
        try { return fmtDateLong(iso); } catch (e) { return null; }
      };
      const costDateKnown = confidence => confidence === 'estimated' || confidence === 'confirmed';
      // "Funding now": the incumbent named allocations plus the Forecast
      // cash date reprinted from schedule.costs. An unpublished or
      // unparseable date is omitted, never invented. Malformed allocation
      // lines (non-number/NaN/Infinity amount, bad label) are never
      // silently dropped and never rendered as dollars — they render as a
      // visible unavailable line (Slice 11 precedent). A valid known-$0
      // line stays out of the funded-now list, as before.
      const fundedNowLines = (row.allocations || [])
        .map(item => {
          const rawAmount = item ? item.amount : undefined;
          const label = item && typeof item.label === 'string' && item.label.length ? item.label : null;
          if (typeof rawAmount !== 'number' || !Number.isFinite(rawAmount) || !label) {
            return `<div class="operating-line"><span>${escapeHtml(label || 'Planned-cost allocation')}</span><span>unavailable — Forecast did not publish this allocation. Not $0.</span></div>`;
          }
          if (!(rawAmount > 0)) return '';
          const cost = costById.get(item.id);
          const neededBy = cost && costDateKnown(cost.confidence) ? fmtUpcomingDate(cost.date) : null;
          return `<div class="operating-line"><span>${escapeHtml(label)}</span><span>${money2(rawAmount)}</span></div>`
            + (neededBy ? `<div class="operating-line"><span>Needed by</span><span>${neededBy}</span></div>` : '');
        }).join('');
      // "Still in the plan": dated costs with no allocation this payday and
      // a cash date not before this payday, in Forecast's publication order.
      const stillPlannedLines = (schedule.costs || [])
        .filter(cost => cost && cost.id != null && !fundedNowIds.has(cost.id)
          && !malformedAllocationIds.has(cost.id)
          && typeof cost.date === 'string' && cost.date >= row.payday)
        .map(cost => {
          const label = typeof cost.label === 'string' && cost.label.length ? cost.label : cost.id;
          // The page states only the reprintable fact — "No funding from this
          // payday" — never the reason. The publication does not distinguish
          // "not yet scheduled" from "crowded out by nearer costs" or "the
          // payday could not fund what was required", so asserting a reason
          // (e.g. "nothing required") would misdescribe the $0.
          const head = `<div class="operating-line"><span>${escapeHtml(label)}</span><span>No funding from this payday</span></div>`;
          if (!costDateKnown(cost.confidence)) {
            return head + `<div class="operating-line"><span>Future funding details</span><span>unavailable — trust not published.</span></div>`;
          }
          // C6: the next contribution and the funded-by date are funding-path
          // projections, so they carry schedule.fundingTrust — never the
          // cost's own confidence (a confirmed cost can have an estimated
          // funding path). Unpublished
          // funding trust fails these two lines closed, never untagged.
          const next = cost.nextContribution;
          const nextAmount = next ? known(next.amount) : null;
          const nextPayday = next ? fmtUpcomingDate(next.payday) : null;
          const nextLine = !fundingTrusted
            ? `<div class="operating-line"><span>Next scheduled contribution</span><span>unavailable — trust not published. This is not $0.</span></div>`
            : next == null
              ? `<div class="operating-line"><span>Next scheduled contribution</span><span>none scheduled</span></div>`
              : nextAmount == null || nextPayday == null
                ? `<div class="operating-line"><span>Next scheduled contribution</span><span>unavailable — not published.</span></div>`
                : `<div class="operating-line"><span>Next scheduled contribution</span><span>${money2(nextAmount)} on ${nextPayday}</span></div>`;
          const fundedBy = fmtUpcomingDate(cost.projectedFullyFunded);
          const fundedByLine = !fundingTrusted
            ? `<div class="operating-line"><span>Projected funded by</span><span>unavailable — trust not published.</span></div>`
            : fundedBy == null
              ? `<div class="operating-line"><span>Projected funded by</span><span>not published</span></div>`
              : `<div class="operating-line"><span>Projected funded by</span><span>${fundedBy}</span></div>`;
          return head + nextLine + fundedByLine;
        }).join('');
      const stillPlannedHtml = stillPlannedLines
        ? `<p class="operating-lead">Still in the plan</p><div class="operating-lines">${stillPlannedLines}</div>` : '';
      if (!(contribution > 0)) {
        // A $0 contribution does not mean fully funded: Forecast may still
        // carry remaining funding, so the funding status renders alongside
        // the $0 earmark instead of replacing it.
        plannedBody = `<p class="instruction-amount">${money2(0)}</p>
          <p class="operating-note">No Nest Money earmark this payday.</p>
          ${stillPlannedHtml}
          ${fundingStatusHtml}${gapHtml}`;
      } else {
        plannedBody = `<p class="instruction-amount">${money2(contribution)}</p>
          ${fundedNowLines ? `<div class="operating-lines">${fundedNowLines}</div>` : ''}
          ${stillPlannedHtml}
          ${fundingStatusHtml}${gapHtml}`;
      }
    }
  }
  // AMANDA SLICE 14 — the planned block carries the exact payday's
  // identity in its title, so it can never be read as the selected
  // period's money.
  const plannedTitle = exactPaydayLabel
    ? `Nest Money funding plan — ${exactPaydayLabel} payday`
    : 'Nest Money funding plan';
  const plannedBlock = block(plannedTitle, plannedBody, {
    key: 'planned-cost-funding', attrs: ` data-exact-payday-plan="${exactPayday || ''}"`,
    attention: plannedBody.includes('<p class="operating-lead">Funding shortfall ahead</p>')
      ? '<p class="operating-lead">Funding shortfall ahead</p>' : '',
  });

  const bufferValue = known(advice.buffer);
  const bufferTag = asOfFor('buffer');
  const otherProtected = row ? known(row.nonPlanSpendProtected) : null;
  const protectedBlock = block('Protected cash',
    (bufferValue == null || bufferTag == null ? unavailableNote('Minimum cash floor')
      : `<p class="instruction-amount">Keep at least ${money2(bufferValue)}${bufferTag}</p>`)
    + (otherProtected == null || !rowTrusted ? unavailableNote('Other protected cash — keep in chequing')
      : `<p class="instruction-amount">${money2(otherProtected)}</p>
        <p class="operating-note">Other protected cash — keep in chequing.</p>`));

  // AMANDA SLICE 6 — FOCUS DEBT CONTINUITY.
  // The focus debt stays visible even when this payday allocates $0 extra
  // principal: the page reprints Forecast's published target, never a
  // reason for the $0 (a zero allocation is a fact, not automatically a
  // reason — the publication carries the fact, not the reason). When
  // Forecast publishes the next-target consequence, the shell reprints it
  // as conditional ("after this debt clears"), never as a current
  // payment. No published next target is silence, never "debt free".
  // Forecast's published strategy state (e.g. unknown pending exposure)
  // is reprinted verbatim as a separate strategy note whenever a focus
  // debt exists — uncertainty stays visible, never converted to $0 or
  // safe surplus, and never presented as the reason an allocation is $0.
  // With no target, the published strategy state (reason) renders as
  // published. The page does not choose, compare, rank, or reorder debts and
  // does no payoff or balance arithmetic; it reprints the publication
  // in place.
  const extra = alloc.extraDebt || {};
  const extraValue = known(extra.allocated);
  const extraTag = asOfFor('extraDebt');
  // Incumbent convention (plan.js renderers): the target is the
  // debtPriority object; the household name is target.label. Never
  // interpolate the raw object. Tolerate a plain string defensively.
  const debtLabel = raw => raw == null ? null
    : (typeof raw === 'string' ? raw : (raw.label || null));
  // Household names and Forecast's strategy text are plain text: escaped
  // once here, before they enter the block's markup.
  const focusLabel = debtLabel(extra.target) == null ? null : escapeHtml(debtLabel(extra.target));
  // Next target only from Forecast's published consequence, kept
  // conditional. Reading any other field for it would be page-side
  // target selection.
  const nextConsequence = extra.consequence && extra.consequence.kind === 'next-target'
    ? extra.consequence : null;
  const nextLabel = nextConsequence && debtLabel(nextConsequence.nextTarget) != null
    ? escapeHtml(debtLabel(nextConsequence.nextTarget)) : null;
  const afterClearsLine = nextLabel
    ? `<p class="operating-note">After this debt clears: ${nextLabel}.</p>` : '';
  // Forecast's published strategy state (e.g. unknown pending exposure),
  // reprinted verbatim and separately. It is the strategy's uncertainty /
  // state — never the reason an allocation is $0, and the page never
  // derives from or interprets it. Shown whenever a focus debt exists and
  // the publication carries it (in the $0 branch with no target the
  // reason already renders as the state line, so it is not repeated).
  const reasonText = typeof extra.reason === 'string' && extra.reason ? escapeHtml(extra.reason) : null;
  const strategyNote = reasonText && (extraValue > 0 || focusLabel)
    ? `<p class="operating-note">Strategy note: ${reasonText}</p>` : '';
  let extraBody;
  if (extraValue == null || extraTag == null) {
    extraBody = unavailableNote('Extra on focus debt');
  } else if (!(extraValue > 0)) {
    // $0 extra: the focus stays visible. No reason is given for the $0 —
    // the strategy note is Forecast's published state, shown separately,
    // not a causal claim about the zero.
    const stateLine = focusLabel
      ? `<p class="operating-note">Focus debt: ${focusLabel}. No extra principal this payday.</p>`
      : (reasonText
        ? `<p class="operating-note">${reasonText}</p>`
        : `<p class="operating-note">No extra principal this payday.</p>`);
    extraBody = `<p class="instruction-amount">${money2(0)}${extraTag}</p>
      ${stateLine}
      ${strategyNote}
      ${afterClearsLine}`;
  } else {
    const target = focusLabel ? ` on ${focusLabel}` : ' on the focus debt';
    extraBody = `<p class="instruction-amount">${money2(extraValue)}${extraTag}</p>
      <p class="operating-note">Optional extra${target}.</p>
      ${strategyNote}
      ${afterClearsLine}`;
  }
  const extraBlock = block('Extra on focus debt', extraBody, {
    attention: strategyNote || (!focusLabel && reasonText ? `<p class="operating-note">${reasonText}</p>` : ''),
  });

  // Funded optional plans are Forecast allocations taken from the same
  // remaining pool as the remainder. The shell must name them: otherwise a
  // funded optional destination disappears from "where does this money need
  // to go?" while the remainder still calls itself truly unassigned.
  // Reprint only — one line per Forecast row, no page-side total.
  const optionalRows = (Array.isArray(alloc.optional) ? alloc.optional : [])
    .filter(item => item && Number(item.allocated) > 0);
  const optionalTag = asOfFor('optional');
  const optionalBlock = optionalRows.length ? block('Optional plans',
    optionalTag == null ? unavailableNote('Optional plans')
    : `<div class="operating-lines">${optionalRows
      .map(item => `<div class="operating-line"><span>${escapeHtml(item.label)}</span><span>${money2(item.allocated)}${optionalTag}</span></div>`)
      .join('')}</div>`,
    { headline: optionalTag == null ? 'Unavailable' : 'Funded plans' }) : '';

  const remainderValue = known(alloc.remainder);
  const remainderTag = asOfFor('remainder');
  const unresolved = Array.isArray(alloc.unresolved) ? alloc.unresolved : [];
  const remainderAttention = unresolved.length
    ? `<p class="operating-note">${unresolved.length} planned cost${unresolved.length === 1 ? ' is' : 's are'} still unresolved.</p>` : '';
  const remainderBlock = block('Truly unassigned',
    (remainderValue == null || remainderTag == null ? unavailableNote('Truly unassigned')
      : `<p class="instruction-amount">${money2(remainderValue)}${remainderTag}</p>`)
    + (remainderAttention || ''),
    { attention: remainderAttention });

  const paydayAttr = alloc.payday || start || '';
  return `<section class="payday-instruction-shell" data-payday-instruction-shell="${paydayAttr}">
    <h2>Today's money — current position</h2>
    <div class="instruction-blocks">
      ${availableBlock}${billsBlock}${householdBlock}${plannedBlock}${protectedBlock}${extraBlock}${optionalBlock}${remainderBlock}
    </div>
  </section>`;
}

function budgetCashInfoButtonHtml(retained, evidenceId, evidenceOpen) {
  return `<button type="button" class="budget-cash-how" data-budget-cash-how aria-controls="${evidenceId}" aria-expanded="${evidenceOpen}"><span aria-hidden="true">ⓘ</span><span class="budget-cash-sr">Cash forecast, ${retained ? 'dated' : 'current'} balance and bills</span></button>`;
}

if (typeof App !== 'undefined') {
  App.boot({ periods: true, history: true });
}
